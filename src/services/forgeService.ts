import * as vscode from 'vscode';
import { Endpoint } from '../models/endpoint';
import { isBinaryType, isRawTextType } from '../utils/springTypes';

// lightweight typings recreated here to avoid circular imports
interface KeyValueEntry { key: string; value: string; enabled?: boolean; type?: string; }
interface RequestBody { type: string; format?: string; content: any; }
interface ForgeRequest {
    id: string;
    name: string;
    method: string;
    url: string;
    headers?: KeyValueEntry[];
    query?: KeyValueEntry[];
    params?: Record<string,string>;
    body?: RequestBody | null;
}
interface RequestContextInput { request: ForgeRequest; readonly?: boolean; allowSave?: boolean; title?: string; collectionName?: string; }
interface ForgeApi { openRequestContext(options: RequestContextInput): void; }

export class ForgeService {
    async open(endpoint: Endpoint, nameResolver: any, bodyGen: any) {
        const forgeExt = vscode.extensions.getExtension('henry-huang.http-forge');
        if (!forgeExt) {
            vscode.window.showErrorMessage('HTTP Forge not installed');
            return;
        }
        const forgeApi = (await forgeExt.activate()) as ForgeApi;
        if (!forgeApi || typeof forgeApi.openRequestContext !== 'function') {
            vscode.window.showErrorMessage('HTTP Forge API unavailable');
            return;
        }

        // convert Spring-style {id} placeholders into colon syntax used by Forge
        const urlPath = endpoint.path.replace(/\{([^}]+)\}/g, ':$1');
        const params = extractPathParams(urlPath);
        const headers: KeyValueEntry[] = [];
        const query: KeyValueEntry[] = [];
        if (endpoint.headers) endpoint.headers.forEach(h => { if (h) headers.push({ key:h, value:'', enabled:true }); });
        if (endpoint.queryParams) endpoint.queryParams.forEach(q => { if (q) query.push({ key:q, value:'', enabled:true }); });

        const body = await this.buildBody(endpoint, bodyGen);

        const payloadRequest: ForgeRequest = {
            id: `spring-${endpoint.method}-${endpoint.path}`,
            name: `${endpoint.method} ${endpoint.path}`,
            method: endpoint.method,
            url: urlPath,
            headers,
            query,
            params,
            body
        };

        const appName = await nameResolver.resolve() || 'Spring API';

        // build a camelCase variable name for the base URL so that each
        // application/collection can have its own environment setting in
        // HTTP Forge.  e.g. "My App" -> myAppBaseUrl
        const baseVar = toCamelCase(appName) + 'BaseUrl';

        // prepend the environment variable reference to the path unless the
        // caller already provided an absolute URL.  We treat any string
        // beginning with "http://" or "https://" as complete; everything else
        // should be resolved against the base URL.  Insert a slash between the
        // variable and the path if one isn't already present.
        if (!/^https?:\/\//i.test(urlPath)) {
            const sep = urlPath.startsWith('/') ? '' : '/';
            payloadRequest.url = `{{${baseVar}}}${sep}${urlPath}`;
        } else {
            payloadRequest.url = urlPath;
        }

        forgeApi.openRequestContext({
            title: `Spring: ${endpoint.method} ${endpoint.path}`,
            readonly: true,
            allowSave: true,
            collectionName: appName,
            request: payloadRequest
        });
    }

    // ----------------------------------------------------------------
    // Body building — supports all major Spring parameter binding styles
    // ----------------------------------------------------------------

    /**
     * Build the request body for Forge based on the endpoint metadata.
     *
     * Priority (first match wins):
     *  1. @RequestBody with a type → generate example per consumes/type
     *  2. @RequestPart parameters → form-data with file and non-file parts
     *  3. @ModelAttribute → form-urlencoded (or form-data if consumes says multipart)
     *  4. hasBody flag (fallback) → empty JSON body
     */
    private async buildBody(endpoint: Endpoint, bodyGen: any): Promise<RequestBody | null> {
        const consumes = endpoint.consumes || [];

        // --- Helper predicates for content-type matching ---
        const isForm = consumes.some(c => c.includes('x-www-form-urlencoded'));
        const isMultipart = consumes.some(c => c.includes('form-data') || c.includes('multipart'));
        const isGraphql = consumes.some(c => c.includes('graphql'));
        const isBinaryConsumes = consumes.some(c => c.includes('octet-stream') || c.includes('binary'));
        const isXml = consumes.some(c => c.includes('xml'));
        const isHtml = consumes.some(c => c.includes('html'));
        const isJs = consumes.some(c => c.includes('javascript') || c.includes('/js'));
        const isText = consumes.some(c => c.includes('text/plain'));

        // ============================================================
        // 1. @RequestBody — explicit body binding
        // ============================================================
        if (endpoint.bodyType) {
            const bt = endpoint.bodyType;

            // 1a. Content-type-specific handling (takes priority over raw type detection)
            //     When consumes explicitly declares a content type, honor it even for
            //     simple types like String or byte[].
            if (isGraphql) {
                // GraphQL endpoint — body is a query string
                return { type: 'graphql', content: '' };
            }
            if (isBinaryConsumes) {
                return { type: 'binary', content: '' };
            }

            // 1b. Raw text types: String, CharSequence (no class to generate from)
            if (isRawTextType(bt)) {
                const format = isXml ? 'xml' : isHtml ? 'html' : isJs ? 'javascript' : isText ? 'text' : 'text';
                return { type: 'raw', format, content: '' };
            }

            // 1c. Binary types: byte[], InputStream, Resource, etc.
            if (isBinaryType(bt)) {
                return { type: 'binary', content: '' };
            }

            // 1d. Generate example from class
            const example = await bodyGen.generate(bt);

            // 1e. Pick body type based on consumes
            if (isForm) {
                return { type: 'x-www-form-urlencoded', content: toFormContent(example) };
            }
            if (isMultipart) {
                return { type: 'form-data', content: toFormContent(example) };
            }

            // 1e. Raw format (JSON / XML / text / etc.)
            let content: string;
            try { content = JSON.stringify(example, null, 2); } catch { content = String(example); }

            // Spring defaults to application/json for @RequestBody
            let format: 'json'|'text'|'xml'|'html'|'javascript' = consumes.length === 0 ? 'json' : 'text';
            if (consumes.some(c => c.includes('json'))) format = 'json';
            else if (isXml) format = 'xml';
            else if (isHtml) format = 'html';
            else if (isJs) format = 'javascript';
            else if (isText) format = 'text';

            return { type: 'raw', format, content };
        }

        // ============================================================
        // 2. @RequestPart parameters → multipart form-data
        // ============================================================
        if (endpoint.formParts && endpoint.formParts.length > 0) {
            const content: KeyValueEntry[] = [];

            for (const part of endpoint.formParts) {
                if (part.isFile) {
                    // File upload part
                    content.push({ key: part.name, value: '', enabled: true, type: 'file' });
                } else if (isRawTextType(part.type)) {
                    // Simple text part
                    content.push({ key: part.name, value: '', enabled: true });
                } else {
                    // POJO / complex type part — generate JSON example
                    const example = await bodyGen.generate(part.type);
                    let val: string;
                    try { val = JSON.stringify(example, null, 2); } catch { val = String(example); }
                    content.push({ key: part.name, value: val, enabled: true });
                }
            }

            return { type: 'form-data', content };
        }

        // ============================================================
        // 3. @ModelAttribute → form-urlencoded (or form-data if multipart)
        // ============================================================
        if (endpoint.modelAttributeType) {
            const example = await bodyGen.generate(endpoint.modelAttributeType);
            const formContent = toFormContent(example);

            if (isMultipart) {
                return { type: 'form-data', content: formContent };
            }
            // Default for @ModelAttribute is x-www-form-urlencoded
            return { type: 'x-www-form-urlencoded', content: formContent };
        }

        // ============================================================
        // 4. Fallback: hasBody flag without specific type info
        // ============================================================
        if (endpoint.hasBody) {
            return { type: 'raw', format: 'json', content: '{}' };
        }

        return null;
    }
}

/** Convert a generated example object into form key-value entries. */
function toFormContent(example: any): KeyValueEntry[] {
    if (!example || typeof example !== 'object') return [];
    return Object.entries(example).map(([k, v]) => ({
        key: k,
        value: typeof v === 'object' ? JSON.stringify(v) : String(v),
        enabled: true
    }));
}

function toCamelCase(str: string): string {
    // simple camel-case converter: remove non-alphanumerics, uppercase letter
    // after separators and ensure first character is lowercase.
    return str
        .replace(/[^a-zA-Z0-9]+(.)/g, (_m, chr) => chr.toUpperCase())
        .replace(/^[A-Z]/, c => c.toLowerCase());
}

function extractPathParams(path: string): Record<string,string> {
    const params: Record<string,string> = {};
    // Match both :param (colon-style) and {param} (brace-style) path variables
    const re = /:([a-zA-Z0-9_]+)|\{([a-zA-Z0-9_]+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(path)) !== null) {
        params[m[1] || m[2]] = '';
    }
    return params;
}
