import { parse as javaParser } from 'java-parser';
import * as vscode from 'vscode';
import { Controller, Endpoint, FormPart, SpringApp } from '../models/endpoint';
import { baseName, findFilesRecursive, normalizePath } from '../utils/fileUtils';
import { isMultipartFileType, resolveMediaTypes, unwrapBodyType } from '../utils/springTypes';
import { ControllerVisitor, extractPathParams } from './controllerVisitor';
import { SpringAppResolver } from './springAppResolver';

export class EndpointParser {
    // Per-file cache: maps fsPath → controllers found in that file.
    // This allows incremental updates — only the changed file is re-parsed.
    private fileCache = new Map<string, Controller[]>();
    private generatedRe = /_[0-9a-zA-Z]+\.java$/;
    private appResolver: SpringAppResolver;

    constructor(appResolver?: SpringAppResolver) {
        this.appResolver = appResolver ?? new SpringAppResolver();
    }

    /** Clear the per-file cache so the next scan re-parses everything. */
    clearCache() {
        this.fileCache.clear();
    }

    /**
     * Evict all cached files whose path starts with any of the given
     * directory prefixes, then rebuild apps from remaining cache.
     */
    async evictPaths(dirs: string[]): Promise<SpringApp[]> {
        const normDirs = dirs.map(d => normalizePath(d.trim()));
        for (const cachedPath of [...this.fileCache.keys()]) {
            const norm = normalizePath(cachedPath);
            if (normDirs.some(dir => norm.startsWith(dir + '/'))) {
                this.fileCache.delete(cachedPath);
            }
        }
        return this.appResolver.resolveApps(this.getAllCached());
    }

    /**
     * Scan only the given directories for Java files, parse them,
     * add to cache, and rebuild the full app list.
     */
    async scanPaths(dirs: string[]): Promise<SpringApp[]> {
        for (const dir of dirs) {
            const trimmed = dir.trim();
            if (!trimmed) continue;
            try {
                const uris = await findFilesRecursive(
                    vscode.Uri.file(trimmed),
                    /\.java$/,
                );
                for (const uri of uris) {
                    const path = uri.fsPath;
                    if (this.generatedRe.test(baseName(path))) continue;
                    if (this.fileCache.has(path)) continue;
                    try {
                        const ctrls = await this.parseFile(uri);
                        this.fileCache.set(path, ctrls);
                    } catch { /* ignore */ }
                }
            } catch { /* ignore invalid dirs */ }
        }
        return this.appResolver.resolveApps(this.getAllCached());
    }

    async parseControllers(): Promise<Controller[]> {
        // 1. Scan current workspace
        const uris = await vscode.workspace.findFiles('**/*.java', '**/{target,build,.history}/**');

        // 2. Scan additional configured paths (outside workspace —
        // vscode.workspace.findFiles does not cover external directories)
        const extraPaths: string[] = vscode.workspace.getConfiguration('springApiTester').get('additionalPaths', []);
        for (const dir of extraPaths) {
            if (!dir) continue;
            const trimmed = dir.trim();
            if (!trimmed) continue;
            try {
                const extraUris = await findFilesRecursive(
                    vscode.Uri.file(trimmed),
                    /\.java$/,
                );
                uris.push(...extraUris);
            } catch {
                // ignore invalid paths
            }
        }

        const controllers: Controller[] = [];
        const seenFiles = new Set<string>();

        // Separate URIs into cached (instant) and uncached (need parsing)
        const toParse: vscode.Uri[] = [];

        for (const uri of uris) {
            const path = uri.fsPath;
            const base = baseName(path);
            if (this.generatedRe.test(base)) continue;
            if (seenFiles.has(path)) continue;
            seenFiles.add(path);

            // Use cached result if available
            if (this.fileCache.has(path)) {
                controllers.push(...this.fileCache.get(path)!);
                continue;
            }

            toParse.push(uri);
        }

        // Parse uncached files in parallel batches for significantly faster scanning
        const BATCH_SIZE = 30;
        for (let i = 0; i < toParse.length; i += BATCH_SIZE) {
            const batch = toParse.slice(i, i + BATCH_SIZE);
            const results = await Promise.all(
                batch.map(uri =>
                    this.parseFile(uri)
                        .then(ctrls => ({ uri, ctrls }))
                        .catch(() => ({ uri, ctrls: [] as Controller[] }))
                )
            );
            for (const { uri, ctrls } of results) {
                this.fileCache.set(uri.fsPath, ctrls);
                controllers.push(...ctrls);
            }
        }

        // Remove stale cache entries for files that no longer exist
        for (const cachedPath of this.fileCache.keys()) {
            if (!seenFiles.has(cachedPath)) {
                this.fileCache.delete(cachedPath);
            }
        }

        return controllers;
    }

    /**
     * Parse all controllers and group them into SpringApp instances
     * (one per detected project root).
     */
    async parseApps(): Promise<SpringApp[]> {
        const controllers = await this.parseControllers();
        return this.appResolver.resolveApps(controllers);
    }

    /**
     * Re-parse a single file and update the cache.
     * Returns the grouped SpringApp list so callers can refresh the tree.
     */
    async reparseFile(uri: vscode.Uri): Promise<SpringApp[]> {
        const path = uri.fsPath;
        try {
            const ctrls = await this.parseFile(uri);
            this.fileCache.set(path, ctrls);
        } catch {
            this.fileCache.delete(path);
        }
        return this.appResolver.resolveApps(this.getAllCached());
    }

    /** Remove a file from the cache (e.g. on delete). */
    removeFile(fsPath: string): Promise<SpringApp[]> {
        this.fileCache.delete(fsPath);
        return this.appResolver.resolveApps(this.getAllCached());
    }

    /** Return the SpringAppResolver for direct access. */
    getAppResolver(): SpringAppResolver {
        return this.appResolver;
    }

    /** Return all cached controllers across all files. */
    private getAllCached(): Controller[] {
        const all: Controller[] = [];
        for (const ctrls of this.fileCache.values()) {
            all.push(...ctrls);
        }
        return all;
    }

    /**
     * Lightweight regex pre-check: returns true if the file text likely
     * contains a Spring controller.  This avoids the expensive AST parse
     * for the vast majority of Java files (DTOs, services, utils, etc.).
     *
     * Checks for:
     *  - @RestController or @Controller class-level annotations
     *  - @RequestMapping / @GetMapping / @PostMapping / etc.
     */
    private static readonly CONTROLLER_HINT_RE =
        /@(?:RestController|Controller)\b|@(?:Request|Get|Post|Put|Delete|Patch)Mapping\b/;

    private looksLikeController(text: string): boolean {
        return EndpointParser.CONTROLLER_HINT_RE.test(text);
    }

    /** Parse a single file and return the controllers found in it. */
    private async parseFile(uri: vscode.Uri): Promise<Controller[]> {
        const path = uri.fsPath;
        // Use lightweight fs.readFile instead of openTextDocument to avoid
        // registering the document with VS Code's model and triggering
        // language features — significantly faster for bulk scanning.
        const raw = await vscode.workspace.fs.readFile(uri);
        const text = new TextDecoder().decode(raw);

        // Fast pre-check: skip expensive AST parsing for non-controller files
        if (!this.looksLikeController(text)) {
            return [];
        }

        const parsed = this.parseWithAst(text);
        if (parsed) {
            for (const ctrl of parsed) {
                ctrl.file = path;
                for (const ep of ctrl.endpoints) {
                    ep.file = path;
                }
            }
            return parsed;
        }

        return this.parseWithRegex(text, path);
    }

    async findEndpoints(): Promise<Endpoint[]> {
        const ctrls = await this.parseControllers();
        return ctrls.flatMap(c => c.endpoints);
    }

    // ------------------------------------------------------------------------
    // AST-based parsing using visitor with context stack
    // ------------------------------------------------------------------------
    private parseWithAst(source: string): Controller[] | null {
        try {
            const cst = javaParser(source);

            const visitor = new ControllerVisitor();
            visitor.visit(cst);

            if (visitor.controllers.length > 0) {
                // Deduplicate endpoints in each controller
                for (const controller of visitor.controllers) {
                    const seen = new Set<string>();
                    controller.endpoints = controller.endpoints.filter((e: Endpoint) => {
                        const key = `${e.method}:${e.path}:${e.line}`;
                        if (seen.has(key)) return false;
                        seen.add(key);
                        return true;
                    });
                }
                return visitor.controllers;
            }
            return null;
        } catch (err: any) {
            console.error('[SpringAPI] AST parse failed:', err?.message ?? err);
            return null;
        }
    }

    // ------------------------------------------------------------------------
    // Fallback regex parser – aims for parity with AST-based parsing
    // ------------------------------------------------------------------------

    private parseWithRegex(text: string, filePath: string): Controller[] {
        const controllers: Controller[] = [];
        const lines = text.split(/\r?\n/);

        // Accumulate annotations seen before a class or method declaration so
        // we can check them when we encounter the declaration line itself.
        let pendingAnnotations: string[] = [];
        let pendingAnnotationArgs = new Map<string, string>(); // annotation name → raw args

        let currentCtrl: Controller | null = null;
        let classBraceDepth = 0;
        let inClass = false;

        for (let i = 0; i < lines.length; i++) {
            const ln = lines[i];
            const trimmed = ln.trim();

            // ---- collect annotations that precede a class or method --------
            const annoMatch = /^@(\w+)\s*(?:\(([^)]*)\))?/.exec(trimmed);
            if (annoMatch && !/\b(class|interface|enum)\b/.test(trimmed)) {
                pendingAnnotations.push(annoMatch[1]);
                if (annoMatch[2] !== undefined) {
                    pendingAnnotationArgs.set(annoMatch[1], annoMatch[2]);
                }
                // An annotation-only line — don't fall through to other matchers
                if (!/(private|public|protected|static|final|void|class)\b/.test(trimmed)) {
                    continue;
                }
            }

            // ---- class declaration -----------------------------------------
            const classMatch = /\bclass\s+(\w+)/.exec(trimmed);
            if (classMatch) {
                // finish previous controller if any
                if (currentCtrl) {
                    this.deduplicateEndpoints(currentCtrl);
                    controllers.push(currentCtrl);
                    currentCtrl = null;
                }

                const isController = pendingAnnotations.some(a =>
                    a === 'RestController' || a === 'Controller'
                );

                if (isController) {
                    let basePath = '';
                    const rmArgs = pendingAnnotationArgs.get('RequestMapping');
                    if (rmArgs !== undefined) {
                        basePath = this.extractPathFromArgs(rmArgs);
                    }
                    currentCtrl = {
                        name: classMatch[1],
                        basePath,
                        file: filePath,
                        line: i + 1,
                        endpoints: []
                    };
                }

                inClass = true;
                classBraceDepth = 0;
                // count braces on this line
                classBraceDepth += (ln.match(/\{/g) || []).length;
                classBraceDepth -= (ln.match(/\}/g) || []).length;
                pendingAnnotations = [];
                pendingAnnotationArgs = new Map();
                continue;
            }

            // ---- brace tracking inside a class ----------------------------
            if (inClass) {
                classBraceDepth += (ln.match(/\{/g) || []).length;
                classBraceDepth -= (ln.match(/\}/g) || []).length;
                if (classBraceDepth <= 0) {
                    inClass = false;
                    if (currentCtrl) {
                        this.deduplicateEndpoints(currentCtrl);
                        controllers.push(currentCtrl);
                        currentCtrl = null;
                    }
                    pendingAnnotations = [];
                    pendingAnnotationArgs = new Map();
                    continue;
                }
            }

            // ---- method-level mapping annotations -------------------------
            if (!currentCtrl) {
                // Not inside a controller class — reset and skip
                if (!annoMatch) {
                    pendingAnnotations = [];
                    pendingAnnotationArgs = new Map();
                }
                continue;
            }

            // Check if any pending annotation is a mapping annotation
            const mappingAnno = pendingAnnotations.find(a => /Mapping$/.test(a));
            // Also check inline on this line (when annotation + method on same line)
            const inlineMapping = /^@(GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping)\s*(?:\(([^)]*)\))?/.exec(trimmed);

            if (mappingAnno || inlineMapping) {
                // Collect the full method signature from this line forward
                const sigStartIdx = inlineMapping ? i : i;
                const sig = this.collectMethodSignature(lines, sigStartIdx);

                // Determine which mapping annotation(s) to process
                const mappingsToProcess: Array<{ name: string; args: string }> = [];

                if (inlineMapping) {
                    mappingsToProcess.push({
                        name: inlineMapping[1],
                        args: inlineMapping[2] || ''
                    });
                }
                // Also process any pending mapping annotations (from preceding lines)
                for (const pa of pendingAnnotations) {
                    if (/Mapping$/.test(pa) && (!inlineMapping || pa !== inlineMapping[1])) {
                        mappingsToProcess.push({
                            name: pa,
                            args: pendingAnnotationArgs.get(pa) || ''
                        });
                    }
                }

                for (const mapping of mappingsToProcess) {
                    let method = mapping.name.replace('Mapping', '').toUpperCase();
                    if (method === 'REQUEST') method = '';

                    let path = '';
                    let consumes: string[] = [];
                    const args = mapping.args;

                    if (args) {
                        path = this.extractPathFromArgs(args);

                        // consumes: collect all quoted strings from consumes = ...
                        const consumesMatch = /consumes\s*=\s*\{?\s*([^}]*)\}?/.exec(args);
                        if (consumesMatch) {
                            const raw = consumesMatch[1];
                            // Capture both quoted strings and MediaType.* constants
                            const quoted = [...raw.matchAll(/["']([^"']+)["']/g)].map(m => m[1]);
                            const constants = [...raw.matchAll(/MediaType\.([A-Z_]+)/g)].map(m => `MediaType.${m[1]}`);
                            consumes = resolveMediaTypes([...quoted, ...constants]);
                        }

                        // method attribute for @RequestMapping
                        if (mapping.name === 'RequestMapping') {
                            const methodAttr = /method\s*=\s*(?:\{?\s*)?RequestMethod\.([A-Z]+)/.exec(args);
                            if (methodAttr) method = methodAttr[1];
                        }
                    }

                    if (!method && mapping.name === 'RequestMapping') {
                        method = 'GET';
                    }

                    // Compose full path with basePath
                    let fullPath = path;
                    if (currentCtrl.basePath) {
                        if (fullPath && !fullPath.startsWith('/')) {
                            fullPath = currentCtrl.basePath + '/' + fullPath;
                        } else {
                            fullPath = currentCtrl.basePath + fullPath;
                        }
                    }
                    if (fullPath && !fullPath.startsWith('/')) {
                        fullPath = '/' + fullPath;
                    }

                    // Extract parameter info from full method signature
                    const metadata = this.extractParameterMetadataFromSig(sig);

                    currentCtrl.endpoints.push({
                        method,
                        path: fullPath,
                        file: filePath,
                        line: i + 1,
                        pathParams: extractPathParams(fullPath),
                        consumes,
                        bodyType: metadata.bodyType,
                        headers: metadata.headers,
                        queryParams: metadata.queryParams,
                        hasBody: metadata.hasBody,
                        formParts: metadata.formParts.length > 0 ? metadata.formParts : undefined,
                        modelAttributeType: metadata.modelAttributeType
                    });
                }

                pendingAnnotations = [];
                pendingAnnotationArgs = new Map();
                continue;
            }

            // Reset pending annotations when we hit a non-annotation, non-mapping line
            if (!annoMatch) {
                pendingAnnotations = [];
                pendingAnnotationArgs = new Map();
            }
        }

        // Handle file ending without closing brace
        if (currentCtrl) {
            this.deduplicateEndpoints(currentCtrl);
            controllers.push(currentCtrl);
        }

        return controllers;
    }

    /**
     * Extract a path value from annotation arguments string.
     * Handles: "path", value = "path", path = "path"
     */
    private extractPathFromArgs(args: string): string {
        // Try named attributes first
        const named = /(?:value|path)\s*=\s*["']([^"']+)["']/.exec(args);
        if (named) return named[1];
        // Fall back to bare string
        const bare = /^\s*["']([^"']+)["']/.exec(args);
        if (bare) return bare[1];
        return '';
    }

    /**
     * Collect the full method signature starting from a line, spanning
     * across continuation lines until we hit the opening `{`.
     */
    private collectMethodSignature(lines: string[], startIdx: number): string {
        let sig = '';
        for (let j = startIdx; j < lines.length; j++) {
            sig += lines[j] + ' ';
            if (lines[j].includes('{')) break;
        }
        return sig;
    }

    /**
     * Extract @RequestHeader, @RequestParam, @RequestBody, @RequestPart,
     * @ModelAttribute and body type from a full method signature string.
     */
    private extractParameterMetadataFromSig(sig: string): {
        headers: string[];
        queryParams: string[];
        hasBody: boolean;
        bodyType?: string;
        formParts: FormPart[];
        modelAttributeType?: string;
    } {
        const headers: string[] = [];
        const queryParams: string[] = [];
        const formParts: FormPart[] = [];
        let hasBody = false;
        let bodyType: string | undefined;
        let modelAttributeType: string | undefined;

        // Match @RequestHeader with optional value/name attribute, then the param name
        const headerRe = /@RequestHeader\s*(?:\(\s*(?:(?:value|name)\s*=\s*)?["']([^"']+)["']\s*\))?\s+(?:[A-Za-z0-9_<>\[\]]+)\s+(\w+)/g;
        let m: RegExpExecArray | null;
        while ((m = headerRe.exec(sig)) !== null) {
            headers.push(m[1] || m[2]); // annotation value or param variable name
        }

        // Match @RequestParam — distinguish MultipartFile (file upload) from query params
        const queryRe = /@RequestParam\s*(?:\(\s*(?:(?:value|name)\s*=\s*)?["']([^"']+)["']\s*\))?\s+([A-Za-z0-9_<>\[\]]+)\s+(\w+)/g;
        while ((m = queryRe.exec(sig)) !== null) {
            const paramType = m[2];
            if (isMultipartFileType(paramType)) {
                // @RequestParam("file") MultipartFile → file upload part
                hasBody = true;
                const partName = m[1] || m[3];
                formParts.push({ name: partName, type: paramType, isFile: true });
            } else {
                queryParams.push(m[1] || m[3]);
            }
        }

        // Match @RequestBody followed by type and param name
        const bodyRe = /@RequestBody\s+([A-Za-z0-9_<>\[\]]+)\s+\w+/;
        const bodyMatch = bodyRe.exec(sig);
        if (bodyMatch) {
            hasBody = true;
            // Unwrap wrapper types: HttpEntity<Foo> → Foo
            bodyType = unwrapBodyType(bodyMatch[1]);
        } else if (/@RequestBody/.test(sig)) {
            hasBody = true;
        }

        // Match @RequestPart with optional value/name attribute, then type and param name
        const partRe = /@RequestPart\s*(?:\(\s*(?:(?:value|name)\s*=\s*)?["']([^"']+)["']\s*\))?\s+([A-Za-z0-9_<>\[\]]+)\s+(\w+)/g;
        while ((m = partRe.exec(sig)) !== null) {
            hasBody = true;
            const partName = m[1] || m[3]; // annotation value or param variable name
            const partType = m[2];
            const isFile = isMultipartFileType(partType);
            formParts.push({ name: partName, type: partType, isFile });
        }

        // Match @ModelAttribute followed by type and param name
        const modelAttrRe = /@ModelAttribute\s+([A-Za-z0-9_<>\[\]]+)\s+\w+/;
        const modelAttrMatch = modelAttrRe.exec(sig);
        if (modelAttrMatch) {
            hasBody = true;
            modelAttributeType = modelAttrMatch[1];
        } else if (/@ModelAttribute/.test(sig)) {
            hasBody = true;
        }

        return { headers, queryParams, hasBody, bodyType, formParts, modelAttributeType };
    }

    private deduplicateEndpoints(ctrl: Controller) {
        const seen = new Set<string>();
        ctrl.endpoints = ctrl.endpoints.filter((e: Endpoint) => {
            const key = `${e.method}:${e.path}:${e.line}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }
}
