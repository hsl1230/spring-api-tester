import * as vscode from 'vscode';
import { Controller, Endpoint, SpringApp } from '../models/endpoint';
import { isBinaryType, isRawTextType, resolveMediaType } from '../utils/springTypes';
import {
    chooseCollectionName,
    computeResultingRequestCount,
    describeGenerationMode,
    type GenerationMode,
} from './generationDecisionUtils';
import { applyGenerationMode, summarizeGenerationFlow } from './generationFlowUtils';
import { countRequestsInItems } from './generationUtils';
import { SchemaGenerator } from './schemaGenerator';
import { SpringAppResolver } from './springAppResolver';

// lightweight typings recreated here to avoid circular imports
interface KeyValueEntry {
    key: string;
    value: string;
    enabled?: boolean;
    type?: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'file';
    required?: boolean;
    description?: string;
    format?: string;
    enum?: string[];
    deprecated?: boolean;
    pattern?: string;
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    minLength?: number;
    maxLength?: number;
}
interface PathParamEntry {
    value: string;
    type?: 'string' | 'integer' | 'number' | 'boolean';
    description?: string;
    format?: string;
    enum?: string[];
    deprecated?: boolean;
    pattern?: string;
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    minLength?: number;
    maxLength?: number;
}
interface RequestBody { type: string; format?: string; content: any; }
type JSONSchema = Record<string, any>;
interface ContentDefinition {
    schema?: JSONSchema;
    examples?: Record<string, { summary?: string; value: any }>;
    encoding?: Record<string, any>;
}
interface ResponseDefinition {
    description?: string;
    contentType?: string;
    schema?: JSONSchema;
    examples?: Record<string, any>;
    headers?: Record<string, KeyValueEntry>;
    content?: Record<string, ContentDefinition>;
}
interface OperationExample {
    name: string;
    description?: string;
    value: any;
}
interface OperationResponse {
    description: string;
    contentType?: string;
    schema?: JSONSchema;
    examples?: Record<string, any>;
    headers?: Record<string, KeyValueEntry>;
}
interface ResponseSchemaDefinition {
    responses: Record<string, ResponseDefinition>;
    components?: Record<string, JSONSchema>;
}
interface BodySchemaDefinition {
    contentType?: string;
    schema: JSONSchema;
    components?: Record<string, JSONSchema>;
    content?: Record<string, ContentDefinition>;
}
interface ForgeRequest {
    id: string;
    name: string;
    method: string;
    url: string;
    headers?: KeyValueEntry[];
    query?: KeyValueEntry[];
    params?: Record<string, string | PathParamEntry>;
    body?: RequestBody | null;
    description?: string;
    deprecated?: boolean;
    operationId?: string;
    summary?: string;
    tags?: string[];
    examples?: OperationExample[];
    responses?: Record<string, OperationResponse>;
    security?: Record<string, string[]>[];
    responseSchema?: ResponseSchemaDefinition;
    bodySchema?: BodySchemaDefinition;
}
interface RequestContextInput { request: ForgeRequest; readonly?: boolean; allowSave?: boolean; title?: string; collectionName?: string; }
interface ForgeCollectionRequestItem extends ForgeRequest { type: 'request'; }
interface ForgeCollectionFolderItem {
    type: 'folder';
    id: string;
    name: string;
    description?: string;
    items: ForgeCollectionItem[];
}
type ForgeCollectionItem = ForgeCollectionRequestItem | ForgeCollectionFolderItem;
interface ForgeCollection {
    id: string;
    name: string;
    description?: string;
    version?: string;
    variables?: Record<string, string>;
    items: ForgeCollectionItem[];
}
interface ForgeApi {
    openRequestContext(options: RequestContextInput): void;
    createCollection(name: string): Promise<ForgeCollection>;
    saveCollection(collection: ForgeCollection): Promise<void>;
    getAllCollections?(): ForgeCollection[];
    openCollectionEditor?(collectionId: string): void;
    refreshCollections?(): void;
}

interface GenerationPlan {
    mode: GenerationMode;
    targetCollection?: ForgeCollection;
}

interface QuickPickGenerationChoice extends vscode.QuickPickItem {
    mode: GenerationMode;
    targetCollection?: ForgeCollection;
    requiresTargetSelection?: boolean;
}

export class ForgeService {
    private schemaGen = new SchemaGenerator();

    async open(endpoint: Endpoint, appResolver: SpringAppResolver, bodyGen: any) {
        const forgeApi = await this.getForgeApi();
        if (!forgeApi) {
            return;
        }

        const appMeta = await appResolver.resolveAppForFile(endpoint.file);
        const appName = appMeta?.name || 'Spring API';
        const payloadRequest = await this.buildForgeRequest(endpoint, appName, appMeta?.contextPath || '', bodyGen);

        forgeApi.openRequestContext({
            title: `Spring: ${endpoint.method} ${endpoint.path}`,
            readonly: true,
            allowSave: true,
            collectionName: appName,
            request: payloadRequest
        });
    }

    async generateCollection(app: SpringApp, bodyGen: any) {
        this.logGenerationEvent('generate_collection_start', { appName: app.name });

        const forgeApi = await this.getForgeApi();
        if (!forgeApi) {
            this.logGenerationEvent('generate_collection_abort_no_api', { appName: app.name });
            return;
        }

        const endpointCount = app.controllers.reduce((total, controller) => total + controller.endpoints.length, 0);
        if (endpointCount === 0) {
            vscode.window.showInformationMessage(`No endpoints found for ${app.name}`);
            this.logGenerationEvent('generate_collection_abort_no_endpoints', { appName: app.name });
            return;
        }

        const allCollections = forgeApi.getAllCollections?.() || [];
        const plan = await this.selectGenerationPlan(app.name, allCollections);
        if (!plan) {
            this.logGenerationEvent('generate_collection_cancelled_mode_selection', { appName: app.name });
            return;
        }

        const existingNames = new Set(allCollections.map((collection) => collection.name));
        const collectionName = plan.mode === 'create-new'
            ? chooseCollectionName(app.name, existingNames)
            : plan.targetCollection!.name;
        const existingRequestCount = plan.targetCollection
            ? countRequestsInItems(plan.targetCollection.items || [])
            : 0;

        this.logGenerationEvent('generate_collection_mode_selected', {
            appName: app.name,
            mode: plan.mode,
            targetCollection: collectionName,
            existingRequestCount,
            generatedRequestCount: endpointCount,
        });

        const replaceWarnThreshold = vscode.workspace
            .getConfiguration('springApiTester')
            .get<number>('largeCollectionReplaceWarningThreshold', 200);

        const shouldConfirm = vscode.workspace
            .getConfiguration('springApiTester')
            .get<boolean>('confirmBeforeGenerateCollection', true);

        const baseVar = this.getBaseUrlVariableName(app.name);
        const generatedItems = await this.buildCollectionItems(app.controllers, app.name, app.contextPath || '', bodyGen);
        const flowSummary = summarizeGenerationFlow({
            mode: plan.mode,
            existingItems: plan.targetCollection?.items || [],
            generatedItems,
            replaceWarningThreshold: replaceWarnThreshold,
        });

        if (flowSummary.shouldWarnBeforeReplace) {
            const proceedLargeReplace = await vscode.window.showWarningMessage(
                `"${collectionName}" currently has ${flowSummary.existingRequestCount} request${flowSummary.existingRequestCount === 1 ? '' : 's'}. Replacing it will overwrite all existing generated/manual structure in that collection. Continue?`,
                { modal: true },
                'Continue'
            );
            if (proceedLargeReplace !== 'Continue') {
                this.logGenerationEvent('generate_collection_cancelled_large_replace_warning', {
                    appName: app.name,
                    mode: plan.mode,
                    targetCollection: collectionName,
                    existingRequestCount: flowSummary.existingRequestCount,
                    threshold: replaceWarnThreshold,
                });
                return;
            }
        }

        if (shouldConfirm) {
            const shouldContinue = await this.confirmGenerationPlan({
                appName: app.name,
                mode: plan.mode,
                collectionName,
                controllerCount: app.controllers.length,
                generatedRequestCount: endpointCount,
                existingRequestCount,
            });
            if (!shouldContinue) {
                this.logGenerationEvent('generate_collection_cancelled_confirmation', {
                    appName: app.name,
                    mode: plan.mode,
                    targetCollection: collectionName,
                });
                return;
            }
        }

        let collection: ForgeCollection;
        if (plan.mode === 'create-new') {
            collection = await forgeApi.createCollection(collectionName);
        } else {
            collection = plan.targetCollection!;
        }

        collection.description = `Generated from Spring controllers in ${app.name} by Spring API Forge.`;
        collection.variables = {
            ...(collection.variables || {}),
            [baseVar]: this.buildDefaultBaseUrl(app),
        };

        collection.items = applyGenerationMode(plan.mode, collection.items || [], generatedItems);

        await forgeApi.saveCollection(collection);
        forgeApi.refreshCollections?.();
        forgeApi.openCollectionEditor?.(collection.id);

        this.logGenerationEvent('generate_collection_saved', {
            appName: app.name,
            mode: plan.mode,
            targetCollection: collectionName,
            generatedRequestCount: endpointCount,
            resultingRequestCount: countRequestsInItems(collection.items || []),
        });

        if (plan.mode === 'append-existing') {
            vscode.window.showInformationMessage(
                `Appended ${endpointCount} request${endpointCount === 1 ? '' : 's'} to HTTP Forge collection "${collectionName}".`
            );
        } else if (plan.mode === 'replace-existing') {
            vscode.window.showInformationMessage(
                `Replaced HTTP Forge collection "${collectionName}" with ${endpointCount} request${endpointCount === 1 ? '' : 's'} from ${app.controllers.length} controller${app.controllers.length === 1 ? '' : 's'}.`
            );
        } else {
            const suffix = collectionName !== app.name ? ` as "${collectionName}"` : '';
            vscode.window.showInformationMessage(
                `Created HTTP Forge collection${suffix} with ${endpointCount} request${endpointCount === 1 ? '' : 's'} from ${app.controllers.length} controller${app.controllers.length === 1 ? '' : 's'}.`
            );
        }
    }

    private async selectGenerationPlan(appName: string, collections: ForgeCollection[]): Promise<GenerationPlan | undefined> {
        const exact = collections.find((collection) => collection.name === appName);

        const choices: QuickPickGenerationChoice[] = [];
        if (exact) {
            choices.push({
                label: `Replace existing collection: ${exact.name}`,
                description: 'Overwrite existing requests/folders with freshly generated Spring endpoints',
                mode: 'replace-existing',
                targetCollection: exact,
            });
            choices.push({
                label: `Append to existing collection: ${exact.name}`,
                description: 'Keep existing requests/folders and add new generated controller folders',
                mode: 'append-existing',
                targetCollection: exact,
            });
        }

        if (collections.length > 0) {
            choices.push({
                label: 'Replace another existing collection…',
                description: 'Choose any collection and overwrite it with generated Spring endpoints',
                mode: 'replace-existing',
                requiresTargetSelection: true,
            });
            choices.push({
                label: 'Append to another existing collection…',
                description: 'Choose any collection and append generated controller folders',
                mode: 'append-existing',
                requiresTargetSelection: true,
            });
        }

        choices.push({
            label: 'Create a new collection',
            description: 'Create another collection with an auto-incremented name',
            mode: 'create-new',
        });

        if (!exact && collections.length === 0) {
            return { mode: 'create-new' };
        }

        const choice = await vscode.window.showQuickPick(choices, {
            title: exact ? 'HTTP Forge collection already exists' : 'Choose collection generation mode',
            placeHolder: `Choose how to generate collection for ${appName}`,
        });

        if (!choice) {
            return undefined;
        }

        if (choice.requiresTargetSelection && !choice.targetCollection) {
            const selectedTarget = await vscode.window.showQuickPick(
                collections.map((collection) => {
                    const requestCount = countRequestsInItems(collection.items || []);
                    return {
                        label: collection.name,
                        description: `${requestCount} existing request${requestCount === 1 ? '' : 's'}`,
                        detail: collection.description || undefined,
                        collection,
                    };
                }),
                {
                    title: 'Select target collection',
                    placeHolder: choice.mode === 'replace-existing'
                        ? 'Select collection to replace'
                        : 'Select collection to append generated endpoints into',
                }
            );

            if (!selectedTarget) {
                return undefined;
            }

            return {
                mode: choice.mode,
                targetCollection: selectedTarget.collection,
            };
        }

        return {
            mode: choice.mode,
            targetCollection: choice.targetCollection,
        };
    }

    private async confirmGenerationPlan(input: {
        appName: string;
        mode: GenerationMode;
        collectionName: string;
        controllerCount: number;
        generatedRequestCount: number;
        existingRequestCount: number;
    }): Promise<boolean> {
        const modeLabel = describeGenerationMode(input.mode);
        const resultingRequestCount = computeResultingRequestCount(
            input.mode,
            input.generatedRequestCount,
            input.existingRequestCount
        );

        const message =
            `Generate HTTP Forge collection now?\n` +
            `Application: ${input.appName}\n` +
            `Mode: ${modeLabel}\n` +
            `Target: ${input.collectionName}\n` +
            `Controllers: ${input.controllerCount}\n` +
            `Generated requests: ${input.generatedRequestCount}\n` +
            (input.mode === 'append-existing'
                ? `Existing requests in target: ${input.existingRequestCount}\n`
                : '') +
            `Resulting requests in target: ${resultingRequestCount}`;

        const proceed = await vscode.window.showWarningMessage(
            message,
            { modal: true },
            'Continue'
        );

        return proceed === 'Continue';
    }

    private logGenerationEvent(eventName: string, payload?: Record<string, unknown>): void {
        const enabled = vscode.workspace
            .getConfiguration('springApiTester')
            .get<boolean>('enableGenerationTelemetryLogs', true);
        if (!enabled) {
            return;
        }

        const stamp = new Date().toISOString();
        if (payload && Object.keys(payload).length > 0) {
            console.info(`[SpringApiTester][Generation][${eventName}] ${stamp}`, payload);
            return;
        }
        console.info(`[SpringApiTester][Generation][${eventName}] ${stamp}`);
    }

    private async getForgeApi(): Promise<ForgeApi | undefined> {
        const forgeExt = vscode.extensions.getExtension('henry-huang.http-forge');
        if (!forgeExt) {
            vscode.window.showErrorMessage('HTTP Forge not installed');
            return undefined;
        }

        const forgeApi = (await forgeExt.activate()) as ForgeApi;
        if (!forgeApi || typeof forgeApi.openRequestContext !== 'function') {
            vscode.window.showErrorMessage('HTTP Forge API unavailable');
            return undefined;
        }

        return forgeApi;
    }

    private async buildForgeRequest(
        endpoint: Endpoint,
        appName: string,
        contextPath: string,
        bodyGen: any
    ): Promise<ForgeRequest> {
        const endpointPath = this.applyContextPath(endpoint.path, contextPath);
        const urlPath = endpointPath.replace(/\{([^}]+)\}/g, ':$1');
        const params = this.extractPathParams(urlPath, endpoint);
        const headers = this.buildHeaders(endpoint);
        const query = this.buildQuery(endpoint);
        const body = await this.buildBody(endpoint, bodyGen);

        const [bodySchema, responseSchema] = await Promise.all([
            this.buildBodySchema(endpoint),
            this.buildResponseSchema(endpoint),
        ]);
        const operationResponses = this.buildOperationResponses(endpoint, responseSchema || undefined);

        const request: ForgeRequest = {
            id: this.buildRequestId(appName, endpoint),
            name: `${endpoint.method} ${endpoint.path}`,
            method: endpoint.method,
            url: this.prefixBaseUrlVariable(urlPath, appName),
            headers,
            query,
            params,
            body,
            description: endpoint.description || endpoint.summary,
            deprecated: endpoint.deprecated,
            operationId: endpoint.operationId || this.generateOperationId(endpoint.method, endpoint.path),
            summary: endpoint.summary,
            tags: endpoint.tags && endpoint.tags.length > 0 ? endpoint.tags : undefined,
            responses: operationResponses,
            security: this.mapSecurityRequirements(endpoint.security),
            bodySchema: bodySchema || undefined,
            responseSchema: responseSchema || undefined,
        };

        return request;
    }

    private async buildCollectionItems(
        controllers: Controller[],
        appName: string,
        contextPath: string,
        bodyGen: any
    ): Promise<ForgeCollectionItem[]> {
        const folders: ForgeCollectionItem[] = [];

        for (const controller of controllers) {
            const requests = await Promise.all(
                controller.endpoints.map(async (endpoint): Promise<ForgeCollectionRequestItem> => ({
                    ...(await this.buildForgeRequest(endpoint, appName, contextPath, bodyGen)),
                    type: 'request',
                }))
            );

            folders.push({
                type: 'folder',
                id: this.buildFolderId(controller),
                name: controller.name,
                description: controller.basePath || undefined,
                items: requests,
            });
        }

        return folders;
    }

    private applyContextPath(endpointPath: string, contextPath: string): string {
        if (!contextPath) {
            return endpointPath;
        }

        const cp = contextPath.endsWith('/') ? contextPath.slice(0, -1) : contextPath;
        const ep = endpointPath.startsWith('/') ? endpointPath : '/' + endpointPath;
        return cp + ep;
    }

    private getBaseUrlVariableName(appName: string): string {
        return toCamelCase(appName) + 'BaseUrl';
    }

    private prefixBaseUrlVariable(urlPath: string, appName: string): string {
        if (/^https?:\/\//i.test(urlPath)) {
            return urlPath;
        }

        const sep = urlPath.startsWith('/') ? '' : '/';
        const baseVar = this.getBaseUrlVariableName(appName);
        return `{{${baseVar}}}${sep}${urlPath}`;
    }

    private buildDefaultBaseUrl(app: SpringApp): string {
        const port = app.port || 8080;
        const contextPath = app.contextPath
            ? (app.contextPath.startsWith('/') ? app.contextPath : `/${app.contextPath}`)
            : '';
        return `http://localhost:${port}${contextPath}`;
    }

    private buildRequestId(appName: string, endpoint: Endpoint): string {
        return `spring-${slugify(appName)}-${endpoint.line}-${slugify(`${endpoint.method}-${endpoint.path}`)}`;
    }

    private buildFolderId(controller: Controller): string {
        return `spring-folder-${controller.line}-${slugify(controller.name)}`;
    }

    // ----------------------------------------------------------------
    // Path parameter building — with OpenAPI metadata
    // ----------------------------------------------------------------

    private extractPathParams(
        path: string,
        endpoint: Endpoint
    ): Record<string, string | PathParamEntry> {
        const params: Record<string, string | PathParamEntry> = {};
        const re = /:([a-zA-Z0-9_]+)|\{([a-zA-Z0-9_]+)\}/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(path)) !== null) {
            const name = m[1] || m[2];
            // Look for @Parameter metadata for this path param
            const meta = endpoint.parameterMeta?.find(
                p => p.in === 'path' && p.name === name
            );
            if (meta && (meta.description || meta.example || meta.schemaType || this.hasConstraints(meta))) {
                const entry: PathParamEntry = {
                    value: meta.example || '',
                    description: meta.description,
                    deprecated: meta.deprecated,
                };
                if (meta.schemaType) {
                    entry.type = SchemaGenerator.javaTypeToParamType(meta.schemaType) as any;
                    entry.format = SchemaGenerator.javaTypeToFormat(meta.schemaType);
                }
                // Override format if @Schema(format=...) or @Email provided a specific value
                if (meta.format) entry.format = meta.format;
                this.applyConstraints(entry, meta);
                params[name] = entry;
            } else {
                params[name] = '';
            }
        }
        return params;
    }

    // ----------------------------------------------------------------
    // Header building — with OpenAPI metadata
    // ----------------------------------------------------------------

    private buildHeaders(endpoint: Endpoint): KeyValueEntry[] {
        const headers: KeyValueEntry[] = [];
        if (!endpoint.headers) return headers;

        for (const h of endpoint.headers) {
            if (!h) continue;
            const entry: KeyValueEntry = { key: h, value: '', enabled: false };
            // Look for @Parameter metadata for this header
            const meta = endpoint.parameterMeta?.find(
                p => p.in === 'header' && p.name === h
            );
            if (meta) {
                if (meta.description) entry.description = meta.description;
                if (meta.required !== undefined) entry.required = meta.required;
                if (meta.deprecated) entry.deprecated = true;
                if (meta.schemaType) {
                    entry.type = SchemaGenerator.javaTypeToParamType(meta.schemaType);
                    entry.format = SchemaGenerator.javaTypeToFormat(meta.schemaType);
                }
                // Override format if @Schema(format=...) or @Email provided a specific value
                if (meta.format) entry.format = meta.format;
                if (meta.example) entry.value = meta.example;
                this.applyConstraints(entry, meta);
            }
            headers.push(entry);
        }
        return headers;
    }

    // ----------------------------------------------------------------
    // Query parameter building — with OpenAPI metadata
    // ----------------------------------------------------------------

    private buildQuery(endpoint: Endpoint): KeyValueEntry[] {
        const query: KeyValueEntry[] = [];
        if (!endpoint.queryParams) return query;

        for (const q of endpoint.queryParams) {
            if (!q) continue;
            const entry: KeyValueEntry = { key: q, value: '', enabled: false };
            // Look for @Parameter metadata for this query param
            const meta = endpoint.parameterMeta?.find(
                p => p.in === 'query' && p.name === q
            );
            if (meta) {
                if (meta.description) entry.description = meta.description;
                if (meta.required !== undefined) entry.required = meta.required;
                if (meta.deprecated) entry.deprecated = true;
                if (meta.schemaType) {
                    entry.type = SchemaGenerator.javaTypeToParamType(meta.schemaType);
                    entry.format = SchemaGenerator.javaTypeToFormat(meta.schemaType);
                }
                // Override format if @Schema(format=...) or @Email provided a specific value
                if (meta.format) entry.format = meta.format;
                if (meta.example) entry.value = meta.example;
                this.applyConstraints(entry, meta);
            }
            query.push(entry);
        }
        return query;
    }

    // ----------------------------------------------------------------
    // Body Schema building — JSON Schema from Java class
    // ----------------------------------------------------------------

    private async buildBodySchema(endpoint: Endpoint): Promise<BodySchemaDefinition | null> {
        if (!endpoint.bodyType && !endpoint.modelAttributeType) return null;

        const typeName = endpoint.bodyType || endpoint.modelAttributeType!;
        const schema = await this.schemaGen.generate(typeName);
        if (!schema) return null;

        const consumes = endpoint.consumes || [];
        let contentType = 'application/json';
        if (consumes.length > 0) {
            contentType = resolveMediaType(consumes[0]);
        }

        return {
            contentType,
            schema,
        };
    }

    // ----------------------------------------------------------------
    // Response Schema building — from annotations + return type
    // ----------------------------------------------------------------

    private async buildResponseSchema(endpoint: Endpoint): Promise<ResponseSchemaDefinition | null> {
        const responses: Record<string, ResponseDefinition> = {};

        // From @ApiResponse annotations
        if (endpoint.responses) {
            for (const resp of endpoint.responses) {
                const entry: ResponseDefinition = {};
                if (resp.description) entry.description = resp.description;
                if (resp.contentType) entry.contentType = resolveMediaType(resp.contentType);
                if (resp.examples && Object.keys(resp.examples).length > 0) {
                    entry.examples = resp.examples;
                }
                if (resp.headers && Object.keys(resp.headers).length > 0) {
                    entry.headers = this.mapResponseHeaders(resp.headers);
                }
                if (resp.schemaType) {
                    const schema = await this.schemaGen.generate(resp.schemaType);
                    if (schema) entry.schema = schema;
                }
                responses[resp.statusCode] = entry;
            }
        }

        // If 200 response has no schema but we have a return type, infer it
        // This covers @ApiResponse(responseCode="200", description="...") without @Content/@Schema
        if (endpoint.returnType && endpoint.returnType !== 'void') {
            const existing200 = responses['200'];
            if (!existing200 || !existing200.schema) {
                const schema = await this.schemaGen.generateResponseSchema(endpoint.returnType);
                if (schema) {
                    const produces = endpoint.produces || ['application/json'];
                    if (existing200) {
                        // Merge: keep the annotation description, add inferred schema + contentType
                        existing200.schema = schema;
                        if (!existing200.contentType) {
                            existing200.contentType = resolveMediaType(produces[0]);
                        }
                    } else {
                        responses['200'] = {
                            description: 'Successful response',
                            contentType: resolveMediaType(produces[0]),
                            schema,
                        };
                    }
                }
            }
        }

        if (Object.keys(responses).length === 0) return null;

        // Ensure all responses have a contentType from produces (error responses included)
        const produces = endpoint.produces || ['application/json'];
        const defaultContentType = resolveMediaType(produces[0]);
        for (const entry of Object.values(responses)) {
            if (!entry.contentType) {
                entry.contentType = defaultContentType;
            }
        }

        return { responses };
    }

    private buildOperationResponses(
        endpoint: Endpoint,
        responseSchema?: ResponseSchemaDefinition
    ): Record<string, OperationResponse> | undefined {
        const result: Record<string, OperationResponse> = {};

        for (const resp of endpoint.responses || []) {
            const statusCode = resp.statusCode || '200';
            const mapped: OperationResponse = {
                description: resp.description || 'Response',
            };
            if (resp.contentType) {
                mapped.contentType = resolveMediaType(resp.contentType);
            }
            result[statusCode] = mapped;
        }

        for (const [statusCode, schemaResp] of Object.entries(responseSchema?.responses || {})) {
            const mapped: OperationResponse = {
                description: schemaResp.description || result[statusCode]?.description || 'Response',
            };
            if (schemaResp.contentType || result[statusCode]?.contentType) {
                mapped.contentType = schemaResp.contentType || result[statusCode]?.contentType;
            }
            if (schemaResp.schema) {
                mapped.schema = schemaResp.schema;
            }
            if (schemaResp.examples && Object.keys(schemaResp.examples).length > 0) {
                mapped.examples = schemaResp.examples;
            } else if (result[statusCode]?.examples && Object.keys(result[statusCode].examples || {}).length > 0) {
                mapped.examples = result[statusCode].examples;
            }
            if (schemaResp.headers && Object.keys(schemaResp.headers).length > 0) {
                mapped.headers = schemaResp.headers;
            } else if (result[statusCode]?.headers && Object.keys(result[statusCode].headers || {}).length > 0) {
                mapped.headers = result[statusCode].headers;
            }
            result[statusCode] = mapped;
        }

        return Object.keys(result).length > 0 ? result : undefined;
    }

    private mapSecurityRequirements(securityNames?: string[]): Record<string, string[]>[] | undefined {
        if (!securityNames || securityNames.length === 0) {
            return undefined;
        }
        return securityNames
            .filter((name): name is string => !!name)
            .map((name) => ({ [name]: [] }));
    }

    private mapResponseHeaders(headers: Record<string, any>): Record<string, KeyValueEntry> {
        const mapped: Record<string, KeyValueEntry> = {};

        for (const [name, header] of Object.entries(headers || {})) {
            const h = header as any;
            mapped[name] = {
                key: name,
                value: '',
                ...(h.description && { description: h.description }),
                ...(h.format && { format: h.format }),
                ...(h.required !== undefined && { required: h.required }),
                ...(h.deprecated !== undefined && { deprecated: h.deprecated }),
                ...(h.schemaType && { type: SchemaGenerator.javaTypeToParamType(h.schemaType) })
            };
        }

        return mapped;
    }

    private generateOperationId(method: string, path: string): string {
        const normalizedPath = path
            .replace(/\{([^}]+)\}/g, '$1')
            .replace(/[^a-zA-Z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .toLowerCase();
        const safeMethod = (method || 'get').toLowerCase();
        return `${safeMethod}_${normalizedPath || 'root'}`;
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
        // Resolve consumes constants (e.g. Constants.APPLICATION_JSON → application/json)
        // before using them for content-type detection
        const consumes = (endpoint.consumes || []).map(resolveMediaType);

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

    // ----------------------------------------------------------------
    // Constraint helpers
    // ----------------------------------------------------------------

    /** Check if a ParameterMeta has any constraint fields set. */
    private hasConstraints(meta: import('../models/endpoint').ParameterMeta): boolean {
        return !!(meta.pattern || meta.format || meta.enum ||
            meta.minimum !== undefined || meta.maximum !== undefined ||
            meta.exclusiveMinimum !== undefined || meta.exclusiveMaximum !== undefined ||
            meta.minLength !== undefined || meta.maxLength !== undefined);
    }

    /** Apply constraint fields from ParameterMeta to a KeyValueEntry or PathParamEntry. */
    private applyConstraints(
        entry: KeyValueEntry | PathParamEntry,
        meta: import('../models/endpoint').ParameterMeta
    ): void {
        if (meta.pattern) entry.pattern = meta.pattern;
        if (meta.enum && meta.enum.length > 0) (entry as KeyValueEntry).enum = meta.enum;
        if (meta.minimum !== undefined) entry.minimum = meta.minimum;
        if (meta.maximum !== undefined) entry.maximum = meta.maximum;
        if (meta.exclusiveMinimum !== undefined) entry.exclusiveMinimum = meta.exclusiveMinimum;
        if (meta.exclusiveMaximum !== undefined) entry.exclusiveMaximum = meta.exclusiveMaximum;
        if (meta.minLength !== undefined) entry.minLength = meta.minLength;
        if (meta.maxLength !== undefined) entry.maxLength = meta.maxLength;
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

function slugify(value: string): string {
    return value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        || 'item';
}
