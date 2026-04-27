// js-yaml doesn't ship with types in this workspace; use import and cast to any.
import * as jsYaml from 'js-yaml';
import { Controller } from '../models/endpoint';
import { BodyGenerator } from './bodyGenerator';
import { SchemaGenerator } from './schemaGenerator';
const yaml: any = jsYaml;

/**
 * Generates a full OpenAPI 3.0 spec from controller metadata.
 * Extracts schema information from Java classes and annotations to produce
 * accurate type definitions, request/response schemas, and parameter metadata.
 */
export class SpecGenerator {
    private bodyGen?: BodyGenerator;
    private schemaGen: SchemaGenerator;

    constructor(bodyGen?: BodyGenerator) {
        this.bodyGen = bodyGen;
        this.schemaGen = new SchemaGenerator();
    }

    async generate(controllers: Controller[]): Promise<string> {
        const openapi: any = {
            openapi: '3.0.3',
            info: {
                title: 'Spring API',
                version: '1.0.0'
            },
            paths: {},
            components: { schemas: {} }
        };

        // Collect all tags from controllers
        const tags = new Set<string>();

        for (const ctrl of controllers) {
            for (const ep of ctrl.endpoints) {
                const fullPath = ep.path || '/';
                // Convert Spring {param} to OpenAPI {param} (they're the same format)
                openapi.paths[fullPath] = openapi.paths[fullPath] || {};
                const operation: any = {
                    parameters: [
                        ...this.pathParameters(fullPath, ep.parameterMeta),
                        ...this.headerParameters(ep.headers, ep.parameterMeta),
                        ...this.queryParameters(ep.queryParams, ep.parameterMeta)
                    ],
                    responses: {}
                };

                // OpenAPI metadata from annotations
                if (ep.summary) operation.summary = ep.summary;
                if (ep.description) operation.description = ep.description;
                if (ep.operationId) operation.operationId = ep.operationId;
                if (ep.deprecated) operation.deprecated = true;
                if (ep.tags && ep.tags.length > 0) {
                    operation.tags = ep.tags;
                    ep.tags.forEach(t => tags.add(t));
                }
                if (ep.security && ep.security.length > 0) {
                    operation.security = ep.security.map(s => ({ [s]: [] }));
                }

                // Request body
                if (ep.hasBody) {
                    const media = (ep.consumes && ep.consumes.length) ? ep.consumes : ['application/json'];
                    const content: any = {};
                    const typeName = ep.bodyType || ep.modelAttributeType;
                    let bodySchema: any = undefined;

                    if (typeName) {
                        bodySchema = await this.schemaGen.generate(typeName);
                    }

                    for (const m of media) {
                        const mediaObj: any = {};
                        if (bodySchema) {
                            mediaObj.schema = bodySchema;
                        }
                        // Also include example if we can generate it
                        if (this.bodyGen && typeName) {
                            try {
                                const example = await this.bodyGen.generate(typeName);
                                if (example && Object.keys(example).length > 0) {
                                    mediaObj.example = example;
                                }
                            } catch {
                                // ignore generation errors
                            }
                        }
                        content[m] = mediaObj;
                    }
                    operation.requestBody = { content };
                }

                // Responses from @ApiResponse annotations
                if (ep.responses && ep.responses.length > 0) {
                    for (const resp of ep.responses) {
                        const responseObj: any = {
                            description: resp.description || `${resp.statusCode} response`
                        };
                        if (resp.schemaType) {
                            const schema = await this.schemaGen.generate(resp.schemaType);
                            if (schema) {
                                const ct = resp.contentType || 'application/json';
                                responseObj.content = { [ct]: { schema } };
                            }
                        }
                        operation.responses[resp.statusCode] = responseObj;
                    }
                }

                // If no responses defined, infer from return type
                if (Object.keys(operation.responses).length === 0) {
                    if (ep.returnType && ep.returnType !== 'void') {
                        const schema = await this.schemaGen.generateResponseSchema(ep.returnType);
                        const produces = ep.produces || ['application/json'];
                        operation.responses['200'] = {
                            description: 'Successful response',
                            content: { [produces[0]]: { schema: schema || {} } }
                        };
                    } else {
                        operation.responses['200'] = { description: 'Successful response' };
                    }
                }

                openapi.paths[fullPath][ep.method.toLowerCase()] = operation;
            }
        }

        // Add tags to top level
        if (tags.size > 0) {
            openapi.tags = [...tags].map(t => ({ name: t }));
        }

        // Clean up empty components
        if (Object.keys(openapi.components.schemas).length === 0) {
            delete openapi.components;
        }

        return yaml.dump(openapi);
    }

    private pathParameters(path: string, parameterMeta?: import('../models/endpoint').ParameterMeta[]) {
        const params: any[] = [];
        const re = /:([a-zA-Z0-9_]+)|\{([a-zA-Z0-9_]+)\}/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(path)) !== null) {
            const name = m[1] || m[2];
            const meta = parameterMeta?.find(p => p.in === 'path' && p.name === name);
            const schema: any = meta?.schemaType
                ? { type: SchemaGenerator.javaTypeToParamType(meta.schemaType), ...(SchemaGenerator.javaTypeToFormat(meta.schemaType) ? { format: SchemaGenerator.javaTypeToFormat(meta.schemaType) } : {}) }
                : { type: 'string' };
            if (meta) this.applySchemaConstraints(schema, meta);
            const param: any = { name, in: 'path', required: true, schema };
            if (meta?.description) param.description = meta.description;
            if (meta?.example) param.example = meta.example;
            if (meta?.deprecated) param.deprecated = true;
            params.push(param);
        }
        return params;
    }

    private headerParameters(headers?: string[], parameterMeta?: import('../models/endpoint').ParameterMeta[]) {
        if (!headers) return [];
        return headers.filter(h => !!h).map(h => {
            const meta = parameterMeta?.find(p => p.in === 'header' && p.name === h);
            const schema: any = meta?.schemaType
                ? { type: SchemaGenerator.javaTypeToParamType(meta.schemaType), ...(SchemaGenerator.javaTypeToFormat(meta.schemaType) ? { format: SchemaGenerator.javaTypeToFormat(meta.schemaType) } : {}) }
                : { type: 'string' };
            if (meta) this.applySchemaConstraints(schema, meta);
            const param: any = { name: h, in: 'header', required: meta?.required ?? false, schema };
            if (meta?.description) param.description = meta.description;
            if (meta?.example) param.example = meta.example;
            if (meta?.deprecated) param.deprecated = true;
            return param;
        });
    }

    private queryParameters(qs?: string[], parameterMeta?: import('../models/endpoint').ParameterMeta[]) {
        if (!qs) return [];
        return qs.filter(q => !!q).map(q => {
            const meta = parameterMeta?.find(p => p.in === 'query' && p.name === q);
            const schema: any = meta?.schemaType
                ? { type: SchemaGenerator.javaTypeToParamType(meta.schemaType), ...(SchemaGenerator.javaTypeToFormat(meta.schemaType) ? { format: SchemaGenerator.javaTypeToFormat(meta.schemaType) } : {}) }
                : { type: 'string' };
            if (meta) this.applySchemaConstraints(schema, meta);
            const param: any = { name: q, in: 'query', required: meta?.required ?? false, schema };
            if (meta?.description) param.description = meta.description;
            if (meta?.example) param.example = meta.example;
            if (meta?.deprecated) param.deprecated = true;
            return param;
        });
    }

    /** Apply constraint fields from ParameterMeta to a schema object. */
    private applySchemaConstraints(schema: any, meta: import('../models/endpoint').ParameterMeta): void {
        // Override format if annotation-level format is more specific than Java-type format
        if (meta.format) schema.format = meta.format;
        if (meta.pattern) schema.pattern = meta.pattern;
        if (meta.enum && meta.enum.length > 0) schema.enum = meta.enum;
        if (meta.minimum !== undefined) schema.minimum = meta.minimum;
        if (meta.maximum !== undefined) schema.maximum = meta.maximum;
        if (meta.exclusiveMinimum !== undefined) schema.exclusiveMinimum = meta.exclusiveMinimum;
        if (meta.exclusiveMaximum !== undefined) schema.exclusiveMaximum = meta.exclusiveMaximum;
        if (meta.minLength !== undefined) schema.minLength = meta.minLength;
        if (meta.maxLength !== undefined) schema.maxLength = meta.maxLength;
    }
}
