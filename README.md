# Spring API Tester

A VS Code extension that scans your workspace for **Spring Boot REST controllers** and lets you test endpoints directly in [HTTP Forge](https://marketplace.visualstudio.com/items?itemName=henry-huang.http-forge) — with pre-populated method, URL, path/query parameters, headers, and request body.

## Features

- **Automatic endpoint discovery** — detects `@RestController` / `@Controller` classes and their `@GetMapping`, `@PostMapping`, `@PutMapping`, `@DeleteMapping`, `@PatchMapping`, `@RequestMapping` methods. A lightweight regex pre-check (`@RestController|@Controller|@*Mapping`) skips non-controller files before expensive AST parsing.
- **Multi-app support** — detects multiple Spring Boot projects (via `pom.xml` / `build.gradle`) and groups controllers in a 3-level tree: **App → Controller → Endpoint**.
- **Additional paths** — configure `springApiTester.additionalPaths` to scan external Spring Boot repositories beyond the current workspace. Accepts both Linux and Windows absolute paths.
- **Context-path & port resolution** — reads `server.servlet.context-path` and `server.port` from `application.properties` / `application.yml` and applies them to endpoint URLs.
- **Smart request body generation** — builds JSON example bodies from Java source using AST parsing ([java-parser](https://www.npmjs.com/package/java-parser)) with regex fallback:
  - Jackson visibility rules (public fields, getters, `@JsonProperty`, `@JsonIgnore`)
  - Lombok support (`@Data`, `@Getter`, `@Value`, `@Setter`)
  - `@Schema(example)`, `@ApiModelProperty`, `@ApiParam` example extraction
  - Date/time annotations (`@JsonFormat`, `@DateTimeFormat`, `@Temporal`)
  - Bean Validation constraints (`@Email`, `@Min`, `@Max`, `@Pattern`, `@Size`, etc.)
  - Nested/recursive types with cycle detection
  - Standard JavaBean field extraction (getter-based discovery with backing field resolution)
- **OpenAPI schema generation** — generates `bodySchema` and `responseSchema` from Java source annotations and pushes them to HTTP Forge's Schema tabs:
  - **Body schema** from `@RequestBody` type — full JSON Schema with nested object structures
  - **Response schema** from `@ApiResponse` / `@ApiResponses` annotations — per-status-code schemas (200, 400, 500, etc.)
  - Nested `@ApiResponses({ @ApiResponse(...), @ApiResponse(...) })` container annotations are recursively parsed
  - Generic type resolution (`ResponseEntity<T>`, `Page<T>`, etc.) for return types
- **Multipart & form support** — `@RequestPart`, `MultipartFile`, and `@ModelAttribute` generate the correct content type.
- **GraphQL detection** — recognises GraphQL endpoints and generates the appropriate body format.
- **Inline actions** — each endpoint shows **Test** (beaker) and **Go to Source** (file) buttons directly in the tree view.
- **Live refresh** — file watchers re-parse on save, detect `application.properties` / `application.yml` changes, and react to `additionalPaths` config changes automatically with incremental scanning (only added/removed paths are processed).

## Configuration

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `springApiTester.additionalPaths` | `string[]` | `[]` | Absolute paths to external Spring Boot repositories to scan (Linux or Windows). The current workspace is always scanned. |

### Example

```jsonc
// .vscode/settings.json
{
  "springApiTester.additionalPaths": [
    "/home/user/projects/order-service",
    "C:\\Users\\user\\projects\\user-service"
  ]
}
```

## Commands

| Command | Description |
|---------|-------------|
| `Spring API Tester: List Endpoints` | Quick pick of all discovered endpoints — opens in HTTP Forge |
| `Spring API Tester: Generate API Spec` | Generates a basic `api.yml` specification |
| `Spring API Tester: Show API Panel` | Opens the webview API panel |

## Requirements

- **HTTP Forge** extension (`henry-huang.http-forge`) — installed automatically as a dependency.
- Java source files must be in the workspace (or in configured `additionalPaths`).

## Development

```bash
cd spring-api-tester
npm install
npm run watch
# launch Extension Development Host
code --extensionDevelopmentPath=$(pwd) .
```

## Architecture

- **models** — `Endpoint`, `Controller`, `SpringApp` interfaces.
- **services** — `EndpointParser` (AST + regex dual parsing with lightweight controller pre-check), `BodyGenerator` (Strategy Pattern with `FieldExtractionStrategy` implementations), `SchemaGenerator` (JSON Schema + response schema from annotations), `ControllerVisitor` (CST visitor with nested annotation support for `@ApiResponses`), `SpringAppResolver` (project detection & metadata), `ForgeService` (HTTP Forge integration — pushes `bodySchema`/`responseSchema`), `FileWatcher`, `CommandRegistrar`, `ApiTreeProvider`.
- **extension.ts** — activation, dependency wiring, initial scan.
