import { parse as javaParser } from 'java-parser';
import * as vscode from 'vscode';

/**
 * Generates a JSON example for a given Java class name by scanning the
 * workspace. Uses `java-parser` AST when possible for accuracy and falls
 * back to regex if parsing fails, which makes the code both accurate and
 * robust.
 */
export class BodyGenerator {
    private cache = new Map<string, any>();

    /** Clear cached body examples so the next generate() re-reads source files. */
    clearCache(): void {
        this.cache.clear();
    }

    /**
     * Evict only cache entries whose simple class name matches.
     * E.g. clearType('MyDto') removes both 'MyDto' and 'com.example.MyDto'.
     */
    clearType(simpleName: string): void {
        for (const key of this.cache.keys()) {
            const simple = key.includes('.') ? key.split('.').pop() : key;
            if (simple === simpleName) {
                this.cache.delete(key);
            }
        }
    }

    async generate(typeName: string): Promise<any> {
        if (!typeName) return {};

        // support fully-qualified names: e.g. com.example.MyDto
        const parts = typeName.split('.');
        const simpleName = parts.pop()!;
        const packageHint = parts.length ? parts.join('.') : undefined;

        if (this.cache.has(typeName)) return this.cache.get(typeName);
        const example: any = {};
        this.cache.set(typeName, example);

        const pattern = `**/${simpleName}.java`;
        // look for any matching file rather than limiting to one result
        let files = await vscode.workspace.findFiles(pattern, '**/target/**');

        if (files.length > 1) {
            // try to pick the file whose package declaration matches the hint
            if (packageHint) {
                let chosen: vscode.Uri | null = null;
                const pkgRegex = /^\s*package\s+([\w\.]+);/m;
                for (const f of files) {
                    const doc = await vscode.workspace.openTextDocument(f);
                    const text = doc.getText();
                    const m = pkgRegex.exec(text);
                    if (m && m[1] === packageHint) {
                        chosen = f;
                        break;
                    }
                }
                if (chosen) {
                    files = [chosen];
                }
            }
            // if still multiple left, fall back to first file that actually
            // declares a class with the simple name (ignores package).
            if (files.length > 1) {
                for (const f of files) {
                    const doc = await vscode.workspace.openTextDocument(f);
                    const text = doc.getText();
                    const classRegex = new RegExp(`class\\s+${simpleName}\\b`);
                    if (classRegex.test(text)) {
                        files = [f];
                        break;
                    }
                }
            }
        }

        if (files.length === 0) return example;

        const doc = await vscode.workspace.openTextDocument(files[0]);
        const text = doc.getText();

        // try AST approach first (more precise for nested/annotated types)
        const astResult = await this.parseWithAst(text, typeName);
        if (astResult) {
            Object.assign(example, astResult);
            return example;
        }

        // fallback to regex if AST fails or isn't available
        const regexResult = await this.parseWithRegex(text, typeName);
        Object.assign(example, regexResult);
        return example;
    }

    private async parseWithAst(text: string, typeName: string): Promise<any | null> {
        try {
            const cst = javaParser(text);
            const classNode = this.findClassNode(cst, typeName);
            if (!classNode) return null;

            const result: any = {};
            const fields = this.getFieldDeclarations(classNode);
            for (const f of fields) {
                if (f.modifiers.some((m: string) => /static|transient/.test(m))) continue;
                if (f.annotations.includes('JsonIgnore')) continue;
                result[f.name] = await this.defaultForType(f.type);
            }
            return result;
        } catch {
            return null;
        }
    }

    private async parseWithRegex(text: string, typeName: string): Promise<any> {
        const example: any = {};
        const lines = text.split(/\r?\n/);
        let inClass = false;
        let braceDepth = 0;

        // ---- Two-pass approach ----
        // Pass 1: collect ALL field declarations and ALL public getters with their annotations.
        // Pass 2: merge field + getter annotations and decide inclusion per Jackson rules.

        interface FieldInfo {
            type: string;
            annotationLines: string[];
            annotations: string[];
            isPublic: boolean;
            isStatic: boolean;
            isTransient: boolean;
            hasJsonIgnore: boolean;
            hasJsonProperty: boolean;
        }

        interface GetterInfo {
            returnType: string;
            annotationLines: string[];
            annotations: string[];
            hasJsonIgnore: boolean;
            hasJsonProperty: boolean;
            backingField: string; // actual field name from return statement
        }

        const fields = new Map<string, FieldInfo>();       // fieldName → info
        const getters = new Map<string, GetterInfo>();      // fieldName (from getter) → getter info

        // Collect annotations from preceding lines
        let pendingAnnotations: string[] = [];
        let pendingAnnotationLines: string[] = [];

        // Track when we're inside a getter body to capture the return statement
        let currentGetterJsonName: string | null = null;

        for (const ln of lines) {
            const trimmed = ln.trim();

            if (!inClass) {
                if (new RegExp(`class\\s+${typeName}\\b`).test(trimmed)) {
                    inClass = true;
                    braceDepth += (ln.match(/\{/g) || []).length;
                    braceDepth -= (ln.match(/\}/g) || []).length;
                }
                continue;
            }

            // Track depth BEFORE counting this line's braces so that a line
            // like "public int getQuarter() {" is recognised at class-body level
            // (depth 1) even though the { on that same line opens a method body.
            const depthBeforeLine = braceDepth;
            braceDepth += (ln.match(/\{/g) || []).length;
            braceDepth -= (ln.match(/\}/g) || []).length;

            if (braceDepth <= 0) break;

            // Inside a getter body — look for "return this.xxx;" or "return xxx;"
            // to discover the backing field name (which may differ from the getter name)
            if (depthBeforeLine > 1 && currentGetterJsonName) {
                const retMatch = /^\s*return\s+(?:this\.)?(\w+)\s*;/.exec(trimmed);
                if (retMatch) {
                    const backingField = retMatch[1];
                    const getter = getters.get(currentGetterJsonName);
                    if (getter) {
                        getter.backingField = backingField;
                    }
                }
                continue;
            }

            if (depthBeforeLine > 1) continue;

            // Reset getter tracking when we're back at class level
            currentGetterJsonName = null;

            // Accumulate annotations from their own lines
            const annoMatch = /^@(\w+)/.exec(trimmed);
            if (annoMatch && !/(?:private|public|protected)\s/.test(trimmed) && !trimmed.includes(';')) {
                pendingAnnotations.push(annoMatch[1]);
                pendingAnnotationLines.push(trimmed);
                continue;
            }

            const inlineAnnos = [...trimmed.matchAll(/@(\w+)/g)].map(m => m[1]);
            const allAnnotations = [...pendingAnnotations, ...inlineAnnos];
            const allLines = [...pendingAnnotationLines, trimmed];

            // Detect public getter: public Type getXxx() or public boolean isXxx()
            const getterMatch = /^public\s+(\S+)\s+(get|is)([A-Z]\w*)\s*\(/.exec(trimmed);
            if (getterMatch) {
                const returnType = getterMatch[1];
                const namePart = getterMatch[3];
                const jsonName = namePart.charAt(0).toLowerCase() + namePart.slice(1);

                getters.set(jsonName, {
                    returnType,
                    annotationLines: [...allLines],
                    annotations: [...allAnnotations],
                    hasJsonIgnore: allAnnotations.includes('JsonIgnore'),
                    hasJsonProperty: allAnnotations.includes('JsonProperty'),
                    backingField: jsonName // default: assume field name matches getter
                });
                currentGetterJsonName = jsonName;
                pendingAnnotations = [];
                pendingAnnotationLines = [];
                continue;
            }

            // Detect setter (skip, but reset pending annotations)
            if (/^public\s+void\s+set[A-Z]\w*\s*\(/.test(trimmed)) {
                pendingAnnotations = [];
                pendingAnnotationLines = [];
                continue;
            }

            // Collect ALL field declarations — even those with @JsonIgnore,
            // because a getter's @JsonProperty can override field-level ignore.
            const fieldMatch = /(?:(private|public|protected)\s+)?([A-Za-z0-9_<>,\s\[\]?]+?)\s+([A-Za-z0-9_]+)\s*(?:=.*)?;/.exec(trimmed);
            if (fieldMatch) {
                let ftype = fieldMatch[2].replace(/\b(final)\b/g, '').trim();
                ftype = ftype.replace(/@\w+\s*/g, '').trim();
                const fname = fieldMatch[3];
                const access = fieldMatch[1] || '';
                if (ftype && fname && !/^(class|interface|enum|return|if|for|while|void)\b/.test(ftype)) {
                    fields.set(fname, {
                        type: ftype,
                        annotationLines: [...allLines],
                        annotations: [...allAnnotations],
                        isPublic: access === 'public',
                        isStatic: /\bstatic\b/.test(trimmed),
                        isTransient: /\btransient\b/.test(trimmed),
                        hasJsonIgnore: allAnnotations.includes('JsonIgnore'),
                        hasJsonProperty: allAnnotations.includes('JsonProperty')
                    });
                }
            }

            pendingAnnotations = [];
            pendingAnnotationLines = [];
        }

        // ---- Build JSON example using Jackson-like visibility rules ----
        //
        // Jackson serialization rules (simplified):
        //  - static / transient fields → always excluded
        //  - @JsonIgnore on getter → excluded (getter wins over field)
        //  - @JsonIgnore on field + no getter override → excluded
        //  - @JsonProperty on field OR getter → included regardless of visibility
        //  - public getter present (without @JsonIgnore) → included
        //  - public field (without getter) → included
        //
        // Annotations from BOTH field AND getter are merged to determine
        // the example value, with field annotations taking priority (they're
        // typically where @Schema, @JsonFormat etc. are placed).

        // Gather all JSON property names.
        // For getters: the JSON name is derived from the getter (getXxx → xxx).
        // For fields without a getter: the JSON name is the field name.
        // A getter's backingField tells us which field declaration it corresponds to.
        const allJsonNames = new Set<string>();

        // Every getter contributes its JSON name
        for (const jsonName of getters.keys()) {
            allJsonNames.add(jsonName);
        }
        // Fields without a corresponding getter contribute their own name
        // A field is "backing a getter" if any getter.backingField === fieldName
        const fieldsBacking = new Set<string>();
        for (const getter of getters.values()) {
            fieldsBacking.add(getter.backingField);
        }
        for (const fieldName of fields.keys()) {
            if (!fieldsBacking.has(fieldName)) {
                allJsonNames.add(fieldName);
            }
        }

        for (const propName of allJsonNames) {
            const getter = getters.get(propName);
            // Resolve the backing field: use getter.backingField if available, else propName
            const backingFieldName = getter?.backingField ?? propName;
            const field = fields.get(backingFieldName);

            // Always skip static / transient
            if (field?.isStatic || field?.isTransient) continue;
            // @Transient annotation (JPA) on the field
            if (field?.annotations.includes('Transient')) continue;

            // Determine exclusion:
            // If getter has @JsonIgnore → excluded (unless field has @JsonProperty)
            if (getter?.hasJsonIgnore && !field?.hasJsonProperty) continue;
            // If field has @JsonIgnore → excluded unless getter has @JsonProperty
            if (field?.hasJsonIgnore && !getter?.hasJsonProperty) continue;

            // Determine eligibility:
            const hasPublicGetter = getter !== undefined && !getter.hasJsonIgnore;
            const isPublicField = field?.isPublic ?? false;
            const hasJsonProperty = (field?.hasJsonProperty ?? false) || (getter?.hasJsonProperty ?? false);
            if (!hasPublicGetter && !isPublicField && !hasJsonProperty) continue;

            // Merge annotations: field first, then getter (field annotations take priority)
            const mergedAnnotationLines = [
                ...(field?.annotationLines || []),
                ...(getter?.annotationLines || [])
            ];

            // Resolve type: prefer field type (more precise), fall back to getter return type
            const resolvedType = field?.type || getter?.returnType || 'Object';

            // Resolve JSON key name
            const jsonKey = this.extractJsonPropertyName(mergedAnnotationLines) || propName;

            // Generate example value
            const annotationExample = this.extractAnnotationExample(mergedAnnotationLines, resolvedType);
            if (annotationExample !== undefined) {
                example[jsonKey] = annotationExample;
            } else {
                example[jsonKey] = await this.defaultForType(resolvedType);
            }
        }

        return example;
    }

    private findClassNode(cst: any, name: string): any {
        let found: any = null;
        const visit = (node: any) => {
            if (!node || typeof node !== 'object') return;
            if (node.name === 'normalClassDeclaration') {
                const id = node.normalClassDeclaration?.identifier?.[0]?.image;
                if (id === name) { found = node; return; }
            }
            for (const k in node) {
                const ch = node[k];
                if (Array.isArray(ch)) ch.forEach(visit);
                else visit(ch);
            }
        };
        visit(cst);
        return found;
    }

    private getFieldDeclarations(classNode: any): Array<{name:string,type:string,modifiers:string[],annotations:string[]}> {
        const result: any[] = [];
        const members = classNode.normalClassDeclaration?.classBody?.classBodyDeclarations || [];
        members.forEach((m: any) => {
            if (m.fieldDeclaration) {
                const mods = (m.fieldDeclaration.modifiers || []).map((x: any) => x.annotation ? x.annotation.typeName.identifier : x[0]?.image).filter(Boolean);
                const ann = (m.fieldDeclaration.modifiers || []).filter((x: any) => x.annotation).map((x: any) => x.annotation.typeName.identifier);
                const typeNode = m.fieldDeclaration.typeType?.classOrInterfaceType || m.fieldDeclaration.typeType?.primitiveType;
                const type = typeNode?.identifier ? typeNode.identifier[0].image : (m.fieldDeclaration.typeType?.primitiveType?.[0]?.image || 'Object');
                const vars = m.fieldDeclaration.variableDeclarators?.variableDeclarator || [];
                vars.forEach((v: any) => {
                    const n = v.variableDeclaratorId.identifier[0].image;
                    result.push({name:n,type,modifiers:mods,annotations:ann});
                });
            }
        });
        return result;
    }

    // ----------------------------------------------------------------
    // Annotation-driven example extraction
    // ----------------------------------------------------------------

    /** Extract @JsonProperty("name") to override the JSON field name. */
    private extractJsonPropertyName(annotationLines: string[]): string | undefined {
        for (const line of annotationLines) {
            if (!/@JsonProperty\b/.test(line)) continue;
            // @JsonProperty("altName") or @JsonProperty(value = "altName")
            const m = /\bvalue\s*=\s*"([^"]*)"/.exec(line) || /@JsonProperty\(\s*"([^"]*)"/.exec(line);
            if (m) return m[1];
        }
        return undefined;
    }

    /**
     * Extract an example value from field annotations.
     *
     * Handles:
     *  - OpenAPI / Swagger: @Schema, @ApiModelProperty, @ApiParam
     *  - Jackson:           @JsonFormat
     *  - Spring:            @DateTimeFormat, @NumberFormat
     *  - Bean Validation:   @Email, @Pattern, @Min, @Max, @Size,
     *                       @Positive, @Negative, @PositiveOrZero, @NegativeOrZero,
     *                       @Digits, @DecimalMin, @DecimalMax,
     *                       @Past, @PastOrPresent, @Future, @FutureOrPresent
     *  - JPA:               @Temporal
     *
     * Priority:
     *  1. Explicit example from @Schema / @ApiModelProperty / @ApiParam
     *  2. Date/time pattern from @JsonFormat / @DateTimeFormat
     *  3. Constraint-driven value from Bean Validation annotations
     *  4. undefined (caller falls back to defaultForType)
     */
    private extractAnnotationExample(annotationLines: string[], fieldType: string): any {
        // Merge all annotation lines into one string for multi-line annotation args
        const joined = annotationLines.join(' ');

        // ------ 1. Explicit example value ------

        // @Schema(example = "...")
        const schemaEx = this.extractAttr(joined, 'Schema', 'example');
        if (schemaEx !== undefined) return this.coerceValue(schemaEx);

        // @ApiModelProperty(example = "...")  (Swagger 2)
        const apiModelEx = this.extractAttr(joined, 'ApiModelProperty', 'example');
        if (apiModelEx !== undefined) return this.coerceValue(apiModelEx);

        // @ApiParam(example = "...")  (Swagger 2)
        const apiParamEx = this.extractAttr(joined, 'ApiParam', 'example');
        if (apiParamEx !== undefined) return this.coerceValue(apiParamEx);

        // ------ 2. Date/time format patterns ------

        // @JsonFormat(pattern = "M/d/yyyy")
        const jsonFmtPat = this.extractAttr(joined, 'JsonFormat', 'pattern');
        if (jsonFmtPat !== undefined) return this.generateDateFromPattern(jsonFmtPat);

        // @JsonFormat(shape = JsonFormat.Shape.STRING) without pattern — leave for defaultForType
        // @DateTimeFormat(pattern = "...")
        const dtfPat = this.extractAttr(joined, 'DateTimeFormat', 'pattern');
        if (dtfPat !== undefined) return this.generateDateFromPattern(dtfPat);

        // @DateTimeFormat(iso = DateTimeFormat.ISO.DATE | DATE_TIME | TIME)
        const dtfIso = this.extractAttr(joined, 'DateTimeFormat', 'iso');
        if (dtfIso !== undefined) {
            const ref = this.referenceDate();
            const d = this.isoDate(ref);
            if (/DATE_TIME/.test(dtfIso)) return `${d}T${this.isoTime(ref)}`;
            if (/TIME/.test(dtfIso)) return this.isoTime(ref);
            if (/DATE/.test(dtfIso)) return d;
        }

        // @Temporal(TemporalType.DATE | TIME | TIMESTAMP)
        if (/@Temporal\b/.test(joined)) {
            const ref = this.referenceDate();
            const d = this.isoDate(ref);
            if (/TemporalType\.TIME/.test(joined)) return this.isoTime(ref);
            if (/TemporalType\.TIMESTAMP/.test(joined)) return `${d}T${this.isoTime(ref)}`;
            if (/TemporalType\.DATE/.test(joined)) return d;
        }

        // @NumberFormat(pattern = "..." | style = ...)
        const numFmtPat = this.extractAttr(joined, 'NumberFormat', 'pattern');
        if (numFmtPat !== undefined) return 0;

        // ------ 3. Bean Validation constraints ------

        // @Email → produce email example
        if (/@Email\b/.test(joined)) return 'user@example.com';

        // @Pattern(regexp = "...") → return the regex as hint (can't auto-generate)
        // but if it looks like a common format, try to be helpful
        if (/@Pattern\b/.test(joined)) {
            const regexpVal = this.extractAttr(joined, 'Pattern', 'regexp');
            if (regexpVal !== undefined) {
                // Common phone pattern
                if (/\\d.*\\d/.test(regexpVal) && regexpVal.includes('-')) return '123-456-7890';
                // IP-like
                if (/\\d{1,3}/.test(regexpVal) && (regexpVal.match(/\\\./g) || []).length >= 3) return '192.168.1.1';
                // Just return empty string — the user will fill it in
            }
        }

        // @Min / @Max — generate a value that satisfies the constraint
        const minVal = this.extractAttr(joined, 'Min', 'value') ?? this.extractSingleArgAnnotation(joined, 'Min');
        const maxVal = this.extractAttr(joined, 'Max', 'value') ?? this.extractSingleArgAnnotation(joined, 'Max');
        if (minVal !== undefined || maxVal !== undefined) {
            const lo = minVal !== undefined ? parseInt(minVal, 10) : undefined;
            const hi = maxVal !== undefined ? parseInt(maxVal, 10) : undefined;
            if (lo !== undefined && hi !== undefined) return lo;
            if (lo !== undefined) return lo;
            if (hi !== undefined) return hi;
        }

        // @DecimalMin / @DecimalMax
        const decMinVal = this.extractAttr(joined, 'DecimalMin', 'value') ?? this.extractSingleArgAnnotation(joined, 'DecimalMin');
        const decMaxVal = this.extractAttr(joined, 'DecimalMax', 'value') ?? this.extractSingleArgAnnotation(joined, 'DecimalMax');
        if (decMinVal !== undefined || decMaxVal !== undefined) {
            const lo = decMinVal !== undefined ? parseFloat(decMinVal) : undefined;
            const hi = decMaxVal !== undefined ? parseFloat(decMaxVal) : undefined;
            if (lo !== undefined) return lo;
            if (hi !== undefined) return hi;
        }

        // @Positive → 1, @PositiveOrZero → 0, @Negative → -1, @NegativeOrZero → 0
        if (/@PositiveOrZero\b/.test(joined)) return 0;
        if (/@Positive\b/.test(joined)) return 1;
        if (/@NegativeOrZero\b/.test(joined)) return 0;
        if (/@Negative\b/.test(joined)) return -1;

        // @Digits(integer = N, fraction = M) → e.g. 123.45
        if (/@Digits\b/.test(joined)) {
            const intPart = this.extractAttr(joined, 'Digits', 'integer');
            const fracPart = this.extractAttr(joined, 'Digits', 'fraction');
            const iPart = intPart ? '1'.repeat(Math.min(parseInt(intPart, 10), 5)) : '0';
            const fPart = fracPart ? '1'.repeat(Math.min(parseInt(fracPart, 10), 5)) : '';
            return parseFloat(fPart ? `${iPart}.${fPart}` : iPart);
        }

        // @Size(min = N, max = M) — for strings, generate a string of appropriate length
        if (/@Size\b/.test(joined) && /String/.test(fieldType)) {
            const sizeMin = this.extractAttr(joined, 'Size', 'min');
            const sizeMax = this.extractAttr(joined, 'Size', 'max');
            if (sizeMin) return 'a'.repeat(Math.min(parseInt(sizeMin, 10), 10));
        }

        // @Past / @PastOrPresent → date in the past
        if (/@Past\b/.test(joined) || /@PastOrPresent\b/.test(joined)) {
            const past = this.referenceDate(-7);
            const d = this.isoDate(past);
            if (/LocalDateTime|ZonedDateTime|OffsetDateTime/.test(fieldType)) return `${d}T${this.isoTime(past)}`;
            if (/LocalTime/.test(fieldType)) return this.isoTime(past);
            return d;
        }

        // @Future / @FutureOrPresent → date in the future
        if (/@Future\b/.test(joined) || /@FutureOrPresent\b/.test(joined)) {
            const future = this.referenceDate(7);
            const d = this.isoDate(future);
            if (/LocalDateTime|ZonedDateTime|OffsetDateTime/.test(fieldType)) return `${d}T${this.isoTime(future)}`;
            if (/LocalTime/.test(fieldType)) return this.isoTime(future);
            return d;
        }

        return undefined;
    }

    // ----------------------------------------------------------------
    // Annotation attribute helpers
    // ----------------------------------------------------------------

    /**
     * Extract a named attribute from an annotation.
     * e.g. extractAttr(line, 'Schema', 'example') for @Schema(example = "...")
     */
    private extractAttr(text: string, annotationName: string, attrName: string): string | undefined {
        const re = new RegExp(`@${annotationName}\\b[^)]*\\b${attrName}\\s*=\\s*"([^"]*)"`, 's');
        const m = re.exec(text);
        return m ? m[1] : undefined;
    }

    /**
     * Extract the single unnamed argument from an annotation.
     * e.g. @Min(5) → "5"
     */
    private extractSingleArgAnnotation(text: string, annotationName: string): string | undefined {
        const re = new RegExp(`@${annotationName}\\(\\s*([^")]+?)\\s*\\)`);
        const m = re.exec(text);
        if (m && !/=/.test(m[1])) return m[1].trim();
        return undefined;
    }

    /** Coerce a string value to the most appropriate JSON type. */
    private coerceValue(val: string): any {
        if (/^-?\d+$/.test(val)) return parseInt(val, 10);
        if (/^-?\d+\.\d+$/.test(val)) return parseFloat(val);
        if (val === 'true') return true;
        if (val === 'false') return false;
        return val;
    }

    // ----------------------------------------------------------------
    // Date helpers
    // ----------------------------------------------------------------

    /** Return a reference Date close to now, optionally offset by `daysDelta` days. */
    private referenceDate(daysDelta = 0): Date {
        const d = new Date();
        if (daysDelta) d.setDate(d.getDate() + daysDelta);
        // Fix time to 10:30:00 for deterministic examples
        d.setHours(10, 30, 0, 0);
        return d;
    }

    /** Format as yyyy-MM-dd */
    private isoDate(d: Date): string {
        const pad = (n: number) => n.toString().padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    /** Format as HH:mm:ss */
    private isoTime(d: Date): string {
        const pad = (n: number) => n.toString().padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    /**
     * Generate a sample date string from a Java date format pattern.
     * Uses a reference date close to the current date to produce the example.
     */
    private generateDateFromPattern(pattern: string): string {
        const ref = this.referenceDate();
        const pad = (n: number, len = 2) => n.toString().padStart(len, '0');

        // Map Java DateTimeFormatter tokens to values
        return pattern
            .replace(/yyyy/g, ref.getFullYear().toString())
            .replace(/yy/g, (ref.getFullYear() % 100).toString().padStart(2, '0'))
            .replace(/MMMM/g, ref.toLocaleString('en', { month: 'long' }))
            .replace(/MMM/g, ref.toLocaleString('en', { month: 'short' }))
            .replace(/MM/g, pad(ref.getMonth() + 1))
            .replace(/M/g, (ref.getMonth() + 1).toString())
            .replace(/dd/g, pad(ref.getDate()))
            .replace(/d/g, ref.getDate().toString())
            .replace(/HH/g, pad(ref.getHours()))
            .replace(/H/g, ref.getHours().toString())
            .replace(/hh/g, pad(ref.getHours() % 12 || 12))
            .replace(/h/g, (ref.getHours() % 12 || 12).toString())
            .replace(/mm/g, pad(ref.getMinutes()))
            .replace(/ss/g, pad(ref.getSeconds()))
            .replace(/a/g, ref.getHours() < 12 ? 'AM' : 'AM');
    }

    private async defaultForType(type: string): Promise<any> {
        if (/String/.test(type)) return '';
        if (/\b(int|Integer|long|Long|short|Short|byte|Byte)\b/.test(type)) return 0;
        if (/\b(double|Double|float|Float|BigDecimal)\b/.test(type)) return 0.0;
        if (/\b(boolean|Boolean)\b/.test(type)) return false;
        // Java date/time types — return a sensible string example close to now
        const ref = this.referenceDate();
        const d = this.isoDate(ref);
        const dt = `${d}T${this.isoTime(ref)}`;
        if (/\b(LocalDate)\b/.test(type)) return d;
        if (/\b(LocalDateTime)\b/.test(type)) return dt;
        if (/\b(LocalTime)\b/.test(type)) return this.isoTime(ref);
        if (/\b(ZonedDateTime|OffsetDateTime)\b/.test(type)) return `${dt}Z`;
        if (/\b(Instant)\b/.test(type)) return `${dt}Z`;
        if (/\b(Date)\b/.test(type)) return d;
        // UUID
        if (/\b(UUID)\b/.test(type)) return '00000000-0000-0000-0000-000000000000';
        // Map
        if (/\bMap\b/.test(type)) return {};
        const listMatch = /(List|Set|Collection)<([^>]+)>/.exec(type);
        if (listMatch) {
            const inner = listMatch[2].trim();
            return [await this.generate(inner)];
        }
        if (type.endsWith('[]')) {
            const inner = type.replace(/\[\]$/, '');
            return [await this.generate(inner)];
        }
        const simple = type.replace(/<.*>/, '');
        return await this.generate(simple);
    }
}
