import { BaseJavaCstVisitorWithDefaults } from 'java-parser';
import { Controller, Endpoint, FormPart } from '../models/endpoint';
import { isMultipartFileType, unwrapBodyType } from '../utils/springTypes';

// utility shared by parser and visitor
export function extractPathParams(path: string): string[] {
    // Support both express-style ":param" and brace-style "{param}" paths.
    // The older regex required a trailing '}' even for ":param" which was
    // incorrect and confusing.  Use alternation to capture the name from
    // either form, then push whichever group matched.
    const results: string[] = [];
    const re = /:(\w+)|\{(\w+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(path)) !== null) {
        results.push(m[1] || m[2]);
    }
    return results;
}

// `java-parser` is a CommonJS module and the visitor base class is
// only available at runtime, so require it here.
// const { BaseJavaCstVisitorWithDefaults } = require('java-parser');

// -----------------------------------------------------------------------------
// Context and helper types used by the visitor
// -----------------------------------------------------------------------------
export interface AnnotationInfo {
    name: string;
    attributes: Map<string, string | string[]>;
}

export interface ClassContext {
    type: 'class';
    name: string;
    line: number;
    annotations: AnnotationInfo[];
    endpoints: Endpoint[];
    basePath?: string; // will be set after processing
}

export interface MethodContext {
    type: 'method';
    name: string;
    line: number;
    annotations: AnnotationInfo[];
}

// -----------------------------------------------------------------------------
// Visitor implementation separated from EndpointParser for single responsibility
// -----------------------------------------------------------------------------
export class ControllerVisitor extends BaseJavaCstVisitorWithDefaults {
    controllers: Controller[] = [];
    private contextStack: (ClassContext | MethodContext)[] = [];

    constructor() {
        super();
        this.validateVisitor();
    }

    // ------------------------------------------------------------
    // Annotation visitor – the proven working method
    // ------------------------------------------------------------
    annotation(ctx: any) {
        if (this.contextStack.length === 0) return;

        const typeName = ctx.typeName[0].children.Identifier[0].image;
        const attributes = new Map<string, string | string[]>();

        if (ctx.elementValuePairList) {
            const pairs = ctx.elementValuePairList[0].children.elementValuePair;
            for (const pair of pairs) {
                const key = pair.children.Identifier[0].image;
                const value = this.extractElementValue(pair.children.elementValue[0]);
                if (value !== undefined) {
                    attributes.set(key, value);
                }
            }
        } else if (ctx.elementValue) {
            const value = this.extractElementValue(ctx.elementValue[0]);
            if (value !== undefined) {
                attributes.set('value', value);
            }
        }

        const current = this.contextStack[this.contextStack.length - 1];
        current.annotations.push({ name: typeName, attributes });
    }

    typeIdentifier(ctx: any) {
        if (this.contextStack.length === 0) return;

        const className = ctx.Identifier[0].image;
        const line = ctx.Identifier[0].startLine;

        const current = this.contextStack[this.contextStack.length - 1];
        current.name = className;
        current.line = line;
        return;
    }

    classDeclaration(ctx: any) {
        const classCtx: ClassContext = {
            type: 'class',
            name: '',
            line: 0,
            annotations: [],
            endpoints: []
        };

        this.contextStack.push(classCtx);
        
        // Visit class modifiers first — this collects all class-level
        // annotations (including @RestController, @RequestMapping, etc.)
        for (const classModifier of ctx.classModifier || []) {
            this.visit(classModifier);
        }

        // Compute basePath NOW, before visiting the class body, so that
        // methodDeclaration → buildEndpoint can prepend it to endpoint paths.
        const requestMapping = classCtx.annotations.find(a => a.name === 'RequestMapping');
        if (requestMapping) {
            const pathAttr = requestMapping.attributes.get('value') || requestMapping.attributes.get('path');
            if (pathAttr && typeof pathAttr === 'string') {
                classCtx.basePath = pathAttr.replace(/^['\"]|['\"]$/g, '');
            }
        }

        // Now visit the class body (normalClassDeclaration contains classBody
        // with method declarations).  basePath is already available on classCtx.
        for (const normalClassDeclaration of ctx.normalClassDeclaration || []) {
            this.visit(normalClassDeclaration);
        }

        this.contextStack.pop();

        const isController = classCtx.annotations.some(a =>
            a.name === 'RestController' || a.name === 'Controller'
        );
        if (isController) {
            const controller: Controller = {
                name: classCtx.name,
                basePath: classCtx.basePath || '',
                file: '',
                line: classCtx.line,
                endpoints: classCtx.endpoints
            };
            this.controllers.push(controller);
        }
    }

    methodDeclarator(ctx: any) {
        if (this.contextStack.length === 0) return;

        const methodName = ctx.Identifier[0].image;
        const line = ctx.Identifier[0].startLine;

        const current = this.contextStack[this.contextStack.length - 1];
        current.name = methodName;
        current.line = line;
        return;
    }

    methodDeclaration(ctx: any) {
        if (this.contextStack.length === 0 || this.contextStack[this.contextStack.length - 1].type !== 'class') {
            return;
        }

        const classCtx = this.contextStack[this.contextStack.length - 1] as ClassContext;
        const methodCtx: MethodContext = {
            type: 'method',
            name: '',
            line: 0,
            annotations: []
        };

        this.contextStack.push(methodCtx);

        for (const methodHeader of ctx.methodHeader || []) {
            this.visit(methodHeader);
        }

        for (const methodModifier of ctx.methodModifier || []) {
            this.visit(methodModifier);
        }

        this.contextStack.pop();

        const mappingAnnotations = methodCtx.annotations.filter(a => /Mapping$/.test(a.name));
        if (mappingAnnotations.length === 0) return;

        for (const mapping of mappingAnnotations) {
            const endpoint = this.buildEndpoint(mapping, methodCtx, ctx, classCtx);
            if (endpoint) {
                classCtx.endpoints.push(endpoint);
            }
        }
    }

    /**
     * Recursively collect all tokens from a CST subtree, sorted by position.
     * This is the most robust way to extract text from deeply nested expression trees.
     */
    private collectTokens(node: any): any[] {
        if (!node) return [];
        // If it's a token (has .image), return it directly
        if (node.image !== undefined) return [node];
        const tokens: any[] = [];
        if (node.children) {
            for (const key of Object.keys(node.children)) {
                for (const child of node.children[key]) {
                    tokens.push(...this.collectTokens(child));
                }
            }
        }
        tokens.sort((a: any, b: any) => a.startOffset - b.startOffset);
        return tokens;
    }

    /**
     * Extract the value from an `elementValue` CST node.
     *
     * The java-parser CST structure for elementValue is:
     *   elementValue
     *     └─ conditionalExpression  (for single values: strings, identifiers, enums)
     *     └─ elementValueArrayInitializer  (for array values like {"a","b"})
     *
     * String literals are deeply nested:
     *   conditionalExpression → binaryExpression → unaryExpression →
     *   primary → primaryPrefix → literal → StringLiteral
     *
     * Enum references (e.g. RequestMethod.GET) are similarly nested:
     *   ... → primaryPrefix → fqnOrRefType → (tokens: RequestMethod . GET)
     */
    private extractElementValue(elmCtx: any): string | string[] | undefined {
        if (!elmCtx) return undefined;
        const children = elmCtx.children;
        if (!children) return undefined;

        // Array values: elementValueArrayInitializer → elementValueList → elementValue[]
        if (children.elementValueArrayInitializer) {
            const arrayInit = children.elementValueArrayInitializer[0];
            const elementValues = arrayInit.children?.elementValueList?.[0]?.children?.elementValue;
            if (elementValues) {
                const values = elementValues
                    .map((ev: any) => this.extractElementValue(ev))
                    .filter((v: any): v is string => typeof v === 'string');
                return values;
            }
            return [];
        }

        // Single value: conditionalExpression → deeply nested expression tree
        if (children.conditionalExpression) {
            const tokens = this.collectTokens(children.conditionalExpression[0]);
            if (tokens.length === 0) return undefined;
            return tokens.map((t: any) => t.image).join('');
        }

        return undefined;
    }

    private buildEndpoint(
        mapping: AnnotationInfo,
        methodCtx: MethodContext,
        methodDeclCtx: any,
        classCtx: ClassContext
    ): Endpoint | null {
        let method = mapping.name.replace('Mapping', '').toUpperCase();
        if (method === 'REQUEST') method = '';

        let path = '';
        let consumes: string[] = [];

        for (const [key, value] of mapping.attributes.entries()) {
            if (key === 'value' || key === 'path') {
                if (typeof value === 'string') {
                    path = value.replace(/^['\"]|['\"]$/g, '');
                }
            } else if (key === 'consumes') {
                if (Array.isArray(value)) {
                    consumes = value.map(v => v.replace(/^['\"]|['\"]$/g, ''));
                } else if (typeof value === 'string') {
                    consumes = [value.replace(/^['\"]|['\"]$/g, '')];
                }
            } else if (key === 'method' && mapping.name === 'RequestMapping') {
                if (typeof value === 'string') {
                    const methodMatch = value.match(/RequestMethod\.([A-Z]+)/);
                    if (methodMatch) method = methodMatch[1];
                }
            }
        }

        if (!method && mapping.name === 'RequestMapping') {
            method = 'GET';
        }

        let fullPath = path;
        if (classCtx.basePath) {
            if (fullPath && !fullPath.startsWith('/')) {
                fullPath = classCtx.basePath + '/' + fullPath;
            } else {
                fullPath = classCtx.basePath + fullPath;
            }
        }
        if (fullPath && !fullPath.startsWith('/')) {
            fullPath = '/' + fullPath;
        }

        const params = this.extractParameters(methodDeclCtx);

        return {
            method,
            path: fullPath,
            file: '',
            line: methodCtx.line,
            pathParams: extractPathParams(fullPath),
            consumes,
            headers: params.headers,
            queryParams: params.queryParams,
            hasBody: params.hasBody,
            bodyType: params.bodyType,
            formParts: params.formParts.length > 0 ? params.formParts : undefined,
            modelAttributeType: params.modelAttributeType
        };
    }

    /**
     * Extract parameter metadata from a methodDeclaration CST node's children.
     *
     * CST path to parameters:
     *   methodDeclaration.children (= methodDeclCtx)
     *     → methodHeader[0].children
     *       → methodDeclarator[0].children
     *         → formalParameterList[0].children
     *           → formalParameter[]
     *
     * Each formalParameter has:
     *   formalParameter.children
     *     → variableParaRegularParameter[0].children
     *       → variableModifier[] (contains annotations)
     *       → unannType[0] (the type)
     *       → variableDeclaratorId[0].children.Identifier[0].image (the name)
     */
    private extractParameters(methodDeclCtx: any): {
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

        // Navigate: methodHeader → methodDeclarator → formalParameterList → formalParameter[]
        const formalParams = methodDeclCtx.methodHeader?.[0]?.children
            ?.methodDeclarator?.[0]?.children
            ?.formalParameterList?.[0]?.children
            ?.formalParameter;
        if (!formalParams) return { headers, queryParams, hasBody, bodyType, formParts, modelAttributeType };

        for (const param of formalParams) {
            // Each formalParameter wraps variableParaRegularParameter
            const regularParam = param.children?.variableParaRegularParameter?.[0]?.children;
            if (!regularParam) continue;

            // Extract parameter name from variableDeclaratorId
            const paramName = regularParam.variableDeclaratorId?.[0]?.children?.Identifier?.[0]?.image || '';

            // Extract annotations from variableModifier[]
            const variableModifiers = regularParam.variableModifier || [];
            const paramAnnotations = this.collectAnnotationsFromModifiers(variableModifiers);

            // Extract type name from unannType
            const unannType = regularParam.unannType?.[0];
            const typeName = unannType ? this.extractUnannTypeName(unannType) : '';

            for (const ann of paramAnnotations) {
                if (ann.name === 'RequestHeader') {
                    // Use annotation value attribute if present, otherwise use param name
                    const headerName = this.getAnnotationStringValue(ann) || paramName;
                    headers.push(headerName);
                } else if (ann.name === 'RequestParam') {
                    if (isMultipartFileType(typeName)) {
                        // @RequestParam("file") MultipartFile → treat as form-data file part
                        hasBody = true;
                        const partName = this.getAnnotationStringValue(ann) || paramName;
                        formParts.push({ name: partName, type: typeName, isFile: true });
                    } else {
                        const queryName = this.getAnnotationStringValue(ann) || paramName;
                        queryParams.push(queryName);
                    }
                } else if (ann.name === 'RequestBody') {
                    hasBody = true;
                    if (typeName) {
                        // Unwrap wrapper types: HttpEntity<Foo> → Foo
                        bodyType = unwrapBodyType(typeName);
                    }
                } else if (ann.name === 'RequestPart') {
                    hasBody = true;
                    const partName = this.getAnnotationStringValue(ann) || paramName;
                    const isFile = isMultipartFileType(typeName);
                    formParts.push({ name: partName, type: typeName, isFile });
                } else if (ann.name === 'ModelAttribute') {
                    // @ModelAttribute binds form data to a POJO
                    hasBody = true;
                    if (typeName) {
                        modelAttributeType = typeName;
                    }
                }
            }
        }

        return { headers, queryParams, hasBody, bodyType, formParts, modelAttributeType };
    }

    /**
     * Get the string value from an annotation's "value" attribute, stripping quotes.
     */
    private getAnnotationStringValue(ann: AnnotationInfo): string {
        const val = ann.attributes.get('value');
        if (typeof val === 'string') {
            return val.replace(/^['"]|['"]$/g, '');
        }
        return '';
    }

    /**
     * Extract a type name from an unannType CST node.
     *
     * unannType → unannReferenceType → unannClassOrInterfaceType → unannClassType → Identifier
     * unannType → unannPrimitiveTypeWithOptionalDimsSuffix → ...
     */
    private extractUnannTypeName(unannType: any): string {
        const tokens = this.collectTokens(unannType);
        // Filter out dimension brackets for cleaner output
        return tokens.map((t: any) => t.image).join('');
    }

    private collectAnnotationsFromModifiers(modifiers: any[]): AnnotationInfo[] {
        const result: AnnotationInfo[] = [];
        for (const mod of modifiers) {
            const ann = mod.children?.annotation;
            if (!ann) continue;
            const ctx = ann[0].children;
            const typeName = ctx.typeName[0].children.Identifier[0].image;
            const attributes = new Map<string, string | string[]>();

            if (ctx.elementValuePairList) {
                const pairs = ctx.elementValuePairList[0].children.elementValuePair;
                for (const pair of pairs) {
                    const key = pair.children.Identifier[0].image;
                    const value = this.extractElementValue(pair.children.elementValue[0]);
                    if (value !== undefined) attributes.set(key, value);
                }
            } else if (ctx.elementValue) {
                const value = this.extractElementValue(ctx.elementValue[0]);
                if (value !== undefined) attributes.set('value', value);
            }

            result.push({ name: typeName, attributes });
        }
        return result;
    }

    private extractTypeName(typeType: any): string {
        if (!typeType) return '';
        if (typeType.primitiveType) {
            return typeType.primitiveType[0].children?.literal?.[0]?.image || '';
        }
        if (typeType.classOrInterfaceType) {
            const classType = typeType.classOrInterfaceType[0];
            let name = '';
            const identifiers = classType.Identifier || [];
            for (let i = 0; i < identifiers.length; i++) {
                if (i > 0) name += '.';
                name += identifiers[i].image;
            }
            const typeArgs = classType.typeArguments?.[0]?.typeArgument;
            if (typeArgs) {
                name += '<';
                name += typeArgs.map((ta: any) => {
                    if (ta.typeType) return this.extractTypeName(ta.typeType[0]);
                    return '?';
                }).join(',');
                name += '>';
            }
            return name;
        }
        if (typeType.typeType && typeType.dims) {
            const base = this.extractTypeName(typeType.typeType[0]);
            const dimCount = typeType.dims.length;
            return base + '[]'.repeat(dimCount);
        }
        return '';
    }
}
