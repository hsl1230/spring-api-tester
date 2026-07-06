# Spring API Tester

<div align="center">

**The Spring Boot API discovery layer for HTTP Forge.**

Find Spring REST endpoints, open them in HTTP Forge as runnable requests, and reuse the same API contract for docs, QA, and automation.

[![Marketplace](https://img.shields.io/visual-studio-marketplace/v/henry-huang.spring-api-tester?label=VS%20Code%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=henry-huang.spring-api-tester)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![HTTP Forge](https://img.shields.io/badge/uses-HTTP%20Forge-blue)](https://marketplace.visualstudio.com/items?itemName=henry-huang.http-forge)

</div>

Spring API Tester scans Spring Boot source code, finds controller endpoints, extracts request and response metadata, and turns them into runnable requests in [HTTP Forge](https://marketplace.visualstudio.com/items?itemName=henry-huang.http-forge). That makes Spring Boot API discovery, OpenAPI reuse, and team collaboration much faster inside VS Code.

## What It Does

- Finds Spring endpoints from `@GetMapping`, `@PostMapping`, `@PutMapping`, `@DeleteMapping`, `@PatchMapping`, and `@RequestMapping`.
- Opens the endpoint in HTTP Forge with method, URL, path/query parameters, headers, body, and schemas already filled in.
- Extracts OpenAPI-style metadata from `@Operation`, `@ApiResponse`, `@Parameter`, `@Tag`, and `@SecurityRequirement` annotations.
- Supports multiple Spring Boot applications in one workspace.
- Refreshes automatically when files change.
- Feeds **HTTP Forge** so the exported `openapi.yaml` / `openapi.json` can include tags, servers, responses, and security metadata for reuse in your own docs, QA, and automation.

## Why Use It

- Faster than copying URLs and headers by hand.
- Better than starting from a blank request.
- Useful for Spring Boot API exploration, contract testing, and OpenAPI-driven documentation.
- A practical way to get the benefits of HTTP Forge: prefilled requests, reusable OpenAPI metadata, and smoother collaboration for developers, QA, and the wider team.
- A stronger alternative to Swagger UI when you want discovery, testing, and sharing directly in VS Code.

## Key Features

### Endpoint Discovery

- Scans `@RestController` and `@Controller` classes across the workspace.
- Uses a lightweight pre-check before AST parsing, so non-controller files are skipped early.
- Detects multiple Spring Boot projects by looking for `pom.xml` and `build.gradle`.
- Shows results as **App → Controller → Endpoint** in the sidebar tree.

### Request Preparation

- Pre-populates method, URL, path params, query params, headers, and request body.
- Resolves `server.servlet.context-path` and `server.port` from `application.properties` and `application.yml`.
- Supports multipart and form endpoints through `@RequestPart`, `MultipartFile`, and `@ModelAttribute`.
- Detects GraphQL endpoints and prepares the correct request format.

### OpenAPI Metadata

- Reads `@Operation(operationId, summary, description, tags, deprecated)`.
- Reads `@ApiResponse` and nested `@ApiResponses`.
- Reads `@Parameter` metadata and validation constraints.
- Reads `@SecurityRequirement` and response examples/headers.
- Passes the metadata to HTTP Forge so OpenAPI export stays rich and accurate.

### Body and Schema Generation

- Generates example request bodies from Java source with AST parsing and regex fallback.
- Supports Jackson rules, Lombok, date/time annotations, Bean Validation, and nested/recursive types.
- Produces `bodySchema` and `responseSchema` for HTTP Forge schema tabs.

### Workflow Shortcuts

- Adds inline **Test** and **Go to Source** actions in the tree view.
- Lets you scan external repositories through `springApiTester.additionalPaths`.

## Quick Start

1. Open a workspace that contains Spring Boot source code.
2. Open the Spring API Tester view in the VS Code sidebar.
3. Select an endpoint and click **Test** to open it in HTTP Forge.
4. Run the request, inspect the response, and iterate.

## OpenAPI Bridge

Spring API Tester is the discovery layer. HTTP Forge is the editing, execution, and export layer.

- Spring API Tester extracts endpoint metadata from Java annotations.
- HTTP Forge receives that metadata and turns it into a runnable request with the method, URL, parameters, headers, body, and schemas already prepared.
- HTTP Forge can then export the collection as a full OpenAPI spec for reuse and sharing across your own docs, QA, and automation workflows.
- This gives the team a faster path from code to testable API work, with less manual setup and less dependence on Swagger UI.

## Why teams switch

- Your Spring API workspace stays close to the code.
- Endpoints are discovered directly from Spring Boot source.
- The same API contract can be reused for docs, QA, and automation.
- HTTP Forge keeps the request, environment, and OpenAPI workflow in one place.

## Architecture

```mermaid
flowchart LR
  A[Spring Boot source code] --> B[Spring API Tester]
  B --> C[Endpoint metadata]
  C --> D[HTTP Forge]
  D --> E[Runnable requests]
  D --> F[OpenAPI export]
  D --> G[Developer, QA, and team collaboration]
```

Spring API Tester discovers endpoints from Spring Boot code and passes the metadata to HTTP Forge. HTTP Forge turns that into runnable requests, reusable OpenAPI output, and a shared workflow that other tools and team members can build on.

## Example Setup

To scan repositories outside the current workspace, add them to your VS Code settings:

```jsonc
// .vscode/settings.json
{
  "springApiTester.additionalPaths": [
    "/home/user/projects/order-service",
    "C:\\Users\\user\\projects\\user-service"
  ]
}
```

## Configuration

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `springApiTester.additionalPaths` | `string[]` | `[]` | Absolute paths to external Spring Boot repositories to scan. The current workspace is always included. |

## Commands

| Command | Description |
|---------|-------------|
| `Spring API Tester: List Endpoints` | Shows all discovered endpoints and opens the selected one in HTTP Forge |
| `Spring API Tester: Generate API Spec` | Generates a basic `api.yml` specification |
| `Spring API Tester: Show API Panel` | Opens the webview API panel |

## Requirements

- Java source files must be in the current workspace or in configured `additionalPaths`.

## Performance Notes

- Caches project roots so `pom.xml` and `build.gradle` scans are not repeated unnecessarily.
- Uses `workspace.fs.readFile` for bulk scanning to avoid expensive document-model registration.
- Parses Java files in batches and walks directories in parallel where possible.
- Caches Java type lookups so body and schema generation do not re-scan the same files repeatedly.
- Generates body and response schemas concurrently.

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
- **services** — `EndpointParser`, `BodyGenerator`, `SchemaGenerator`, `ControllerVisitor`, `SpringAppResolver`, `ForgeService`, `FileWatcher`, `CommandRegistrar`, `ApiTreeProvider`.
- **utils** — `fileUtils.ts` helpers for file loading, recursive discovery, and Java type caching.
- **extension.ts** — activation, dependency wiring, and initial scan.

## Related Links

- [HTTP Forge](https://marketplace.visualstudio.com/items?itemName=henry-huang.http-forge)
- [HTTP Forge README](https://github.com/hsl1230/http-forge/blob/main/README.md)
- [HTTP Forge MCP Server Guide](https://github.com/hsl1230/http-forge/blob/main/docs/user-guide/mcp-server.md)
