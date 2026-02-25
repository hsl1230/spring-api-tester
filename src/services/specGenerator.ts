// js-yaml doesn't ship with types in this workspace; use import and cast to any.
import * as jsYaml from 'js-yaml';
import { Controller } from '../models/endpoint';
import { BodyGenerator } from './bodyGenerator';
const yaml: any = jsYaml;

/**
 * Generates a minimal OpenAPI spec from controller metadata.  Designed for
 * testing/documentation; not a full-featured generator.
 */
export class SpecGenerator {
    private bodyGen?: BodyGenerator;
    constructor(bodyGen?: BodyGenerator) {
        this.bodyGen = bodyGen;
    }

    async generate(controllers: Controller[]): Promise<string> {
        const openapi: any = {
            openapi: '3.0.0',
            info: {
                title: 'Spring API',
                version: '1.0.0'
            },
            paths: {}
        };

        for (const ctrl of controllers) {
            for (const ep of ctrl.endpoints) {
                const fullPath = ep.path || '/';
                openapi.paths[fullPath] = openapi.paths[fullPath] || {};
                const operation: any = {
                    summary: ep.method + ' ' + fullPath,
                    parameters: [
                        ...this.pathParameters(fullPath),
                        ...this.headerParameters(ep.headers),
                        ...this.queryParameters(ep.queryParams)
                    ],
                    responses: {
                        '200': { description: 'Successful response' }
                    }
                };

                if (ep.hasBody) {
                    const media = (ep.consumes && ep.consumes.length) ? ep.consumes : ['application/json'];
                    const content: any = {};
                    media.forEach((m: string) => {
                        content[m] = { schema: {} };
                    });
                    // include example if we can generate it
                    if (this.bodyGen && ep.bodyType) {
                        try {
                            const example = await this.bodyGen.generate(ep.bodyType);
                            if (media.length) {
                                content[media[0]].example = example;
                            }
                        } catch {
                            // ignore generation errors
                        }
                    }
                    operation.requestBody = { content };
                }

                openapi.paths[fullPath][ep.method.toLowerCase()] = operation;
            }
        }

        return yaml.dump(openapi);
    }

    private pathParameters(path: string) {
        const params: any[] = [];
        // Match both :param (colon-style) and {param} (brace-style) path variables
        const re = /:([a-zA-Z0-9_]+)|\{([a-zA-Z0-9_]+)\}/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(path)) !== null) {
            params.push({
                name: m[1] || m[2],
                in: 'path',
                required: true,
                schema: { type: 'string' }
            });
        }
        return params;
    }

    private headerParameters(headers?: string[]) {
        if (!headers) return [];
        return headers.filter(h => !!h).map(h => ({
            name: h,
            in: 'header',
            required: false,
            schema: { type: 'string' }
        }));
    }

    private queryParameters(qs?: string[]) {
        if (!qs) return [];
        return qs.filter(q => !!q).map(q => ({
            name: q,
            in: 'query',
            required: false,
            schema: { type: 'string' }
        }));
    }
}
