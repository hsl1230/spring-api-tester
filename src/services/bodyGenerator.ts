import * as vscode from 'vscode';
import { findJavaTypeFiles } from '../utils/fileUtils';

// ════════════════════════════════════════════════════════════════════════
//  Types
// ════════════════════════════════════════════════════════════════════════

/** A parsed property ready for example-value generation. */
interface ParsedProperty {
    /** JSON key name (after @JsonProperty override). */
    jsonKey: string;
    /** Java type string (e.g. "String", "List<Integer>"). */
    type: string;
    /** Raw annotation lines for extracting example values / formats. */
    annotationLines: string[];
}

/** Strategy for extracting serialisable properties from a Java class. */
interface ClassParsingStrategy {
    parse(text: string, className: string): ParsedProperty[];
}

// ════════════════════════════════════════════════════════════════════════
//  Shared helpers (used by both strategies)
// ════════════════════════════════════════════════════════════════════════

/** Extract @JsonProperty("name") override from annotation lines. */
function extractJsonPropertyName(annotationLines: string[]): string | undefined {
    for (const line of annotationLines) {
        if (!/@JsonProperty\b/.test(line)) continue;
        const m = /\bvalue\s*=\s*"([^"]*)"/.exec(line) || /@JsonProperty\(\s*"([^"]*)"/.exec(line);
        if (m) return m[1];
    }
    return undefined;
}

/** Match a field declaration line and return access / type / name. */
function matchFieldDeclaration(trimmed: string): { access: string; type: string; name: string } | null {
    const m = /(?:(private|public|protected)\s+)?([A-Za-z0-9_<>,\s\[\]?]+?)\s+([A-Za-z0-9_]+)\s*(?:=.*)?;/.exec(trimmed);
    if (!m) return null;
    const ftype = m[2].replace(/\b(final)\b/g, '').trim().replace(/@\w+\s*/g, '').trim();
    const fname = m[3];
    if (!ftype || !fname || /^(class|interface|enum|return|if|for|while|void)\b/.test(ftype)) return null;
    return { access: m[1] || '', type: ftype, name: fname };
}

/** Collect all @Annotation names from a set of raw annotation lines. */
function collectAnnotationNames(lines: string[]): string[] {
    return lines.flatMap(l => [...l.matchAll(/@(\w+)/g)].map(m => m[1]));
}

/** Test whether an annotation-only line (no field / method declaration). */
function isAnnotationLine(trimmed: string): boolean {
    return /^@\w+/.test(trimmed)
        && !/(?:private|public|protected)\s/.test(trimmed)
        && !trimmed.includes(';');
}

// ════════════════════════════════════════════════════════════════════════
//  Strategy: Lombok classes
// ════════════════════════════════════════════════════════════════════════

/**
 * Handles classes annotated with Lombok @Data, @Getter, @Value, or @Setter.
 *
 * Lombok generates public getters/setters at compile time, so every
 * non-static, non-transient field is serialisable by Jackson. Only field
 * declarations are scanned; explicit getters in source are ignored because
 * Lombok generates them anyway.
 */
class LombokClassStrategy implements ClassParsingStrategy {
    parse(text: string, className: string): ParsedProperty[] {
        const lines = text.split(/\r?\n/);
        const properties: ParsedProperty[] = [];
        let inClass = false;
        let braceDepth = 0;
        let pendingAnnotationLines: string[] = [];

        for (const ln of lines) {
            const trimmed = ln.trim();

            // ── Find class declaration ──
            if (!inClass) {
                if (new RegExp(`class\\s+${className}\\b`).test(trimmed)) {
                    inClass = true;
                    braceDepth += (ln.match(/\{/g) || []).length;
                    braceDepth -= (ln.match(/\}/g) || []).length;
                }
                continue;
            }

            // ── Track brace depth ──
            const depthBefore = braceDepth;
            braceDepth += (ln.match(/\{/g) || []).length;
            braceDepth -= (ln.match(/\}/g) || []).length;
            if (braceDepth <= 0) break;         // left class body
            if (depthBefore > 1) continue;      // inside method / block

            // ── Accumulate annotations ──
            if (isAnnotationLine(trimmed)) {
                pendingAnnotationLines.push(trimmed);
                continue;
            }

            // ── Field declaration ──
            const field = matchFieldDeclaration(trimmed);
            if (field) {
                const allLines = [...pendingAnnotationLines, trimmed];
                const annos = collectAnnotationNames(allLines);

                // Exclusion rules
                const skip =
                    /\bstatic\b/.test(trimmed) ||
                    /\btransient\b/.test(trimmed) ||
                    annos.includes('Transient') ||
                    (annos.includes('JsonIgnore') && !annos.includes('JsonProperty'));

                if (!skip) {
                    properties.push({
                        jsonKey: extractJsonPropertyName(allLines) || field.name,
                        type: field.type,
                        annotationLines: allLines,
                    });
                }
            }

            pendingAnnotationLines = [];
        }

        return properties;
    }
}

// ════════════════════════════════════════════════════════════════════════
//  Strategy: Standard JavaBean
// ════════════════════════════════════════════════════════════════════════

/**
 * Handles standard JavaBeans — classes where serialisable properties are
 * determined by public getters (`getXxx` / `isXxx`) following the JavaBean
 * convention, rather than Lombok code-generation.
 *
 * A property is included when any of the following is true:
 *  1. A public getter exists (and is not @JsonIgnore'd)
 *  2. The field itself is public (and not @JsonIgnore'd)
 *  3. @JsonProperty is present on the field or getter
 *
 * Annotations from the backing field AND the getter are merged, with field
 * annotations taking priority (they're typically where @Schema, @JsonFormat,
 * etc. are placed).
 */
class StandardBeanStrategy implements ClassParsingStrategy {
    parse(text: string, className: string): ParsedProperty[] {
        const lines = text.split(/\r?\n/);

        // ──── Internal data structures ────
        interface FieldInfo {
            type: string; annotationLines: string[]; annotations: string[];
            isPublic: boolean; isStatic: boolean; isTransient: boolean;
            hasJsonIgnore: boolean; hasJsonProperty: boolean;
        }
        interface GetterInfo {
            returnType: string; annotationLines: string[]; annotations: string[];
            hasJsonIgnore: boolean; hasJsonProperty: boolean;
            backingField: string;
        }

        const fields = new Map<string, FieldInfo>();
        const getters = new Map<string, GetterInfo>();

        // ──── Pass 1: scan class body for fields & getters ────
        let inClass = false;
        let braceDepth = 0;
        let pendingAnnotationNames: string[] = [];
        let pendingAnnotationLines: string[] = [];
        let currentGetterJsonName: string | null = null;

        for (const ln of lines) {
            const trimmed = ln.trim();

            if (!inClass) {
                if (new RegExp(`class\\s+${className}\\b`).test(trimmed)) {
                    inClass = true;
                    braceDepth += (ln.match(/\{/g) || []).length;
                    braceDepth -= (ln.match(/\}/g) || []).length;
                }
                continue;
            }

            const depthBefore = braceDepth;
            braceDepth += (ln.match(/\{/g) || []).length;
            braceDepth -= (ln.match(/\}/g) || []).length;
            if (braceDepth <= 0) break;

            // Inside getter body → capture return statement for backing field
            if (depthBefore > 1 && currentGetterJsonName) {
                const retMatch = /^\s*return\s+(?:this\.)?(\w+)\s*;/.exec(trimmed);
                if (retMatch) {
                    const getter = getters.get(currentGetterJsonName);
                    if (getter) getter.backingField = retMatch[1];
                }
                continue;
            }
            if (depthBefore > 1) continue;

            currentGetterJsonName = null;

            // Accumulate annotations
            if (isAnnotationLine(trimmed)) {
                pendingAnnotationNames.push(trimmed.match(/@(\w+)/)![1]);
                pendingAnnotationLines.push(trimmed);
                continue;
            }

            const inlineAnnos = [...trimmed.matchAll(/@(\w+)/g)].map(m => m[1]);
            const allAnnotations = [...pendingAnnotationNames, ...inlineAnnos];
            const allLines = [...pendingAnnotationLines, trimmed];

            // ── Public getter: public Type getXxx() / isXxx() ──
            const getterMatch = /^public\s+(\S+)\s+(get|is)([A-Z]\w*)\s*\(/.exec(trimmed);
            if (getterMatch) {
                const jsonName = getterMatch[3].charAt(0).toLowerCase() + getterMatch[3].slice(1);
                getters.set(jsonName, {
                    returnType: getterMatch[1],
                    annotationLines: [...allLines],
                    annotations: [...allAnnotations],
                    hasJsonIgnore: allAnnotations.includes('JsonIgnore'),
                    hasJsonProperty: allAnnotations.includes('JsonProperty'),
                    backingField: jsonName,
                });
                currentGetterJsonName = jsonName;
                pendingAnnotationNames = [];
                pendingAnnotationLines = [];
                continue;
            }

            // ── Setter (skip) ──
            if (/^public\s+void\s+set[A-Z]\w*\s*\(/.test(trimmed)) {
                pendingAnnotationNames = [];
                pendingAnnotationLines = [];
                continue;
            }

            // ── Field declaration ──
            const field = matchFieldDeclaration(trimmed);
            if (field) {
                fields.set(field.name, {
                    type: field.type,
                    annotationLines: [...allLines],
                    annotations: [...allAnnotations],
                    isPublic: field.access === 'public',
                    isStatic: /\bstatic\b/.test(trimmed),
                    isTransient: /\btransient\b/.test(trimmed),
                    hasJsonIgnore: allAnnotations.includes('JsonIgnore'),
                    hasJsonProperty: allAnnotations.includes('JsonProperty'),
                });
            }

            pendingAnnotationNames = [];
            pendingAnnotationLines = [];
        }

        // ──── Pass 2: merge & apply Jackson visibility rules ────

        // Gather all candidate property names
        const fieldsBacking = new Set<string>();
        for (const g of getters.values()) fieldsBacking.add(g.backingField);

        const allPropNames = new Set<string>();
        for (const name of getters.keys()) allPropNames.add(name);
        for (const name of fields.keys()) {
            if (!fieldsBacking.has(name)) allPropNames.add(name);
        }

        const properties: ParsedProperty[] = [];

        for (const propName of allPropNames) {
            const getter = getters.get(propName);
            const backingFieldName = getter?.backingField ?? propName;
            const field = fields.get(backingFieldName);

            // Always skip static / transient
            if (field?.isStatic || field?.isTransient) continue;
            if (field?.annotations.includes('Transient')) continue;

            // @JsonIgnore on getter → excluded (unless field has @JsonProperty)
            if (getter?.hasJsonIgnore && !field?.hasJsonProperty) continue;
            // @JsonIgnore on field → excluded (unless getter has @JsonProperty)
            if (field?.hasJsonIgnore && !getter?.hasJsonProperty) continue;

            // Eligibility: public getter, public field, or @JsonProperty
            const hasPublicGetter = getter !== undefined && !getter.hasJsonIgnore;
            const isPublicField = field?.isPublic ?? false;
            const hasJsonProperty = (field?.hasJsonProperty ?? false) || (getter?.hasJsonProperty ?? false);
            if (!hasPublicGetter && !isPublicField && !hasJsonProperty) continue;

            // Merge annotation lines: field first (priority), then getter
            const mergedLines = [
                ...(field?.annotationLines || []),
                ...(getter?.annotationLines || []),
            ];
            const resolvedType = field?.type || getter?.returnType || 'Object';
            const jsonKey = extractJsonPropertyName(mergedLines) || propName;

            properties.push({ jsonKey, type: resolvedType, annotationLines: mergedLines });
        }

        return properties;
    }
}

// ════════════════════════════════════════════════════════════════════════
//  Strategy selection
// ════════════════════════════════════════════════════════════════════════

/**
 * Detect whether a class uses Lombok and return the appropriate strategy.
 *
 * Looks for @Data, @Getter, @Value (class-level) in the ~500 chars
 * preceding the class declaration. These Lombok annotations generate
 * public getters at compile time, which fundamentally changes how
 * Jackson discovers serialisable properties.
 */
function selectStrategy(text: string, className: string): ClassParsingStrategy {
    const classIdx = text.search(new RegExp(`class\\s+${className}\\b`));
    if (classIdx >= 0) {
        const preamble = text.substring(Math.max(0, classIdx - 500), classIdx);
        if (/@(?:lombok\.)?(?:Data|Getter|Value)\b/.test(preamble)) {
            return new LombokClassStrategy();
        }
    }
    return new StandardBeanStrategy();
}

// ════════════════════════════════════════════════════════════════════════
//  BodyGenerator  (public API unchanged)
// ════════════════════════════════════════════════════════════════════════

/**
 * Generates a JSON example for a given Java class name by scanning the
 * workspace for the source file, detecting the class style (Lombok vs
 * standard JavaBean), and delegating to the appropriate parsing strategy.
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

        // Support fully-qualified names: e.g. com.example.MyDto
        const parts = typeName.split('.');
        const simpleName = parts.pop()!;
        const packageHint = parts.length ? parts.join('.') : undefined;

        if (this.cache.has(typeName)) return this.cache.get(typeName);
        const example: any = {};
        this.cache.set(typeName, example);

        const pattern = `**/${simpleName}.java`;
        let files = await findJavaTypeFiles(simpleName);

        if (files.length > 1) {
            // Try to pick the file whose package declaration matches the hint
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
            // If still multiple, fall back to first file that declares the class
            if (files.length > 1) {
                for (const f of files) {
                    const doc = await vscode.workspace.openTextDocument(f);
                    const text = doc.getText();
                    if (new RegExp(`class\\s+${simpleName}\\b`).test(text)) {
                        files = [f];
                        break;
                    }
                }
            }
        }

        if (files.length === 0) return example;

        const doc = await vscode.workspace.openTextDocument(files[0]);
        const text = doc.getText();

        // Select strategy based on Lombok detection and parse properties
        const strategy = selectStrategy(text, simpleName);
        const properties = strategy.parse(text, simpleName);

        // Generate example values from parsed properties
        for (const prop of properties) {
            const annotationExample = this.extractAnnotationExample(prop.annotationLines, prop.type);
            if (annotationExample !== undefined) {
                example[prop.jsonKey] = annotationExample;
            } else {
                example[prop.jsonKey] = await this.defaultForType(prop.type);
            }
        }

        return example;
    }

    // ────────────────────────────────────────────────────────────────
    // Annotation-driven example extraction
    // ────────────────────────────────────────────────────────────────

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
