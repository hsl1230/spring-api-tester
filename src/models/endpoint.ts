export interface Endpoint {
    method: string;
    path: string;
    file: string;
    line: number;
    pathParams?: string[];   // extracted path variables
    bodyType?: string;        // Java class name of request body (already unwrapped from wrappers)
    headers?: string[];
    queryParams?: string[];
    hasBody?: boolean;
    consumes?: string[];      // media types declared on mapping (resolved to actual MIME strings)
    formParts?: FormPart[];   // @RequestPart / @RequestParam MultipartFile parameters
    modelAttributeType?: string; // Java class name from @ModelAttribute parameter
}

/** A single @RequestPart or @RequestParam MultipartFile parameter in a multipart endpoint. */
export interface FormPart {
    name: string;             // part name from annotation value or param name
    type: string;             // Java type, e.g. "MultipartFile", "String", "CreateRequest"
    isFile: boolean;          // true when type is MultipartFile
}

export interface Controller {
    name: string;
    basePath: string;
    file: string;
    line: number;
    endpoints: Endpoint[];
}
