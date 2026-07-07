# Changelog

All notable changes to the **Spring API Forge** extension will be documented in this file.

## [0.1.12] - 2026-07-06

### Added

- **Brand refresh to Spring API Forge** — updated extension display name, command palette labels, and README product naming while keeping package identity (`spring-api-tester`) and existing setting keys stable.

- **Generate HTTP Forge collection from controllers** — new command creates a full HTTP Forge collection from the detected Spring application instead of opening one endpoint at a time.
- **Application picker for multi-app workspaces** — when multiple Spring Boot apps are detected, the command lets you choose which app to export.
- **Controller-grouped collection structure** — generated collections are organized into folders by controller and pre-populated with request metadata, schemas, parameters, and example bodies.
- **Default base URL collection variable** — generated collections include a per-application base URL variable seeded from the detected Spring port and context path.
- **Append/replace generation modes for existing collections** — when a collection with the same app name already exists, generation now supports replacing it, appending to it, or creating a new incremented collection.
- **Collision-safe append behavior** — appended folder/request IDs are de-duplicated to avoid ID conflicts when generating into the same collection multiple times.
- **Target any existing collection during generation** — replace/append flows now support selecting any existing HTTP Forge collection, not only the same-name app collection.
- **Pre-save generation preview** — collection generation now shows a modal confirmation summary (mode, target collection, controller count, generated requests, and resulting request total) before writing changes.
- **Configurable confirmation behavior** — added `springApiTester.confirmBeforeGenerateCollection` (default `true`) so power users can disable the pre-save confirmation modal for one-click generation.
- **Large replace safeguard** — replacing large existing collections now triggers an additional destructive-action warning based on configurable threshold `springApiTester.largeCollectionReplaceWarningThreshold` (default `200`).
- **Generation telemetry-style logs** — structured generation lifecycle events are now emitted in extension host logs, controlled by `springApiTester.enableGenerationTelemetryLogs` (default `true`).
- **README onboarding expansion** — documentation now includes a generation walkthrough, command usage guidance, and settings presets (cautious/fast/monorepo) to improve discoverability and adoption.
- **Vitest test harness** — added unit-test scaffolding (`vitest`, `vitest.config.mjs`) and initial coverage for generation utilities (`countRequestsInItems`, `collectItemIds`, `uniqueId`, `dedupeItemIds`) to protect collection append/merge behavior.
- **Decision-flow test coverage** — extracted generation decision rules (`chooseCollectionName`, mode labels, resulting-count math, large-replace warning rule) into pure helpers and added focused Vitest coverage for mode selection outcomes.
- **Integration-style generation flow tests** — added `generationFlowUtils` and corresponding tests covering append mode collisions, replace/create behavior, resulting request counts, and large-replace warning evaluation as combined scenarios.
- **GitHub Actions CI workflow** — added `.github/workflows/test.yml` to run `npm ci`, `npm test`, and `npm run compile` on push to `main` and all pull requests.
- **Manual CI runs + debug artifacts** — CI now supports `workflow_dispatch` and uploads test/compile logs as build artifacts for easier troubleshooting in GitHub Actions.
- **Node version matrix in CI** — GitHub Actions now runs tests/build on Node `18` and `20`, with per-version log artifacts for faster environment-specific debugging.

## [0.1.11] - 2026-07-05

### Changed

- **README repositioned as the Spring discovery layer for HTTP Forge** — the main README now leads with Spring Boot API discovery, HTTP Forge integration, OpenAPI reuse, and team collaboration instead of reading like a generic endpoint scanner.
- **Architecture and OpenAPI messaging clarified** — documentation now explains more directly how Spring metadata flows into HTTP Forge and how the resulting OpenAPI contract can be reused for docs, QA, and automation.
- **Package metadata improved for discoverability** — extension description and keywords now better match searches around Spring Boot APIs, OpenAPI, Swagger UI alternatives, and HTTP Forge integration.
- **Operation ID fallback generation** now uses `method + normalized path` to provide stable IDs when `@Operation(operationId=...)` is absent.
- **Bridge model alignment with HTTP Forge/core** — outbound request payloads now match the metadata fields consumed by OpenAPI exporter logic.
- **Response metadata mapping** — `ForgeService` now propagates response-level examples and headers into exported operation response definitions.

### Added

- **Full OpenAPI metadata pass-through to HTTP Forge** — `ForgeService` now sends enriched request metadata in addition to request shape:
  - `operationId` (explicit annotation value or generated fallback)
  - `summary`
  - `tags` (from Spring OpenAPI/Swagger annotations)
  - `responses` (per-status response metadata merged from annotations and inferred response schema)
  - `security` (mapped from `@SecurityRequirement`)

- **Deep `@ApiResponse` extraction** — `ControllerVisitor.parseApiResponse()` now extracts richer response metadata from annotation payloads:
  - `contentType` from `@Content(mediaType=...)`
  - `schemaType` from `@Schema(implementation=...)`
  - `examples` from `@ExampleObject(name=..., value=...)`
  - `headers` from nested `@Header(...)` definitions

## [0.1.4] - 2026-04-28

### Performance

- **Cached project root detection** — `detectProjectRoots()` results are now cached across tree refreshes and click-to-test operations, eliminating repeated `workspace.findFiles` scans for `pom.xml` / `build.gradle` on every interaction. Cache invalidates automatically when `clearCache()` is called (e.g. on config or properties changes).
- **Lightweight file reading** — replaced all `workspace.openTextDocument` calls in `EndpointParser`, `SchemaGenerator`, and `BodyGenerator` with `workspace.fs.readFile` + `TextDecoder`. This avoids registering files with VS Code's document model and triggering language features, significantly reducing IPC overhead during bulk scanning.
- **Parallel file parsing** — uncached Java files are now parsed in parallel batches (30 files per batch via `Promise.all`) instead of sequentially in `parseControllers()`, dramatically reducing initial scan time in large workspaces.
- **Cached Java type file lookups** — `findJavaTypeFiles()` results are cached with a 30-second TTL, preventing duplicate `workspace.findFiles` calls when the same class is resolved multiple times during a single operation (e.g. body + body schema + response schema all resolving the same DTO).
- **Parallel directory walking** — `findFilesRecursive()` now processes all directories at the same depth concurrently (parallel BFS) instead of sequentially, improving scan speed for external paths with deep directory trees.
- **Parallel schema generation** — `buildBodySchema()` and `buildResponseSchema()` in `ForgeService.open()` now run concurrently via `Promise.all` instead of sequentially.
- **HTTP Forge pre-activation** — after initial tree population, HTTP Forge is pre-activated in the background so the first "Test" click doesn't pay the extension activation cost.

### Added

- **`readFileText()` utility** — shared lightweight file reader in `fileUtils.ts` used across `SchemaGenerator` and `BodyGenerator` for consistent, fast file access.
- **`clearJavaTypeFileCache()` utility** — exported function to invalidate the Java type file cache; called automatically by `FileWatcher` on Java file create/change/delete events.

## [0.1.3] - 2026-03-01

### Added

- **Nested `@ApiResponses` parsing** — the CST visitor now recurses into container annotations like `@ApiResponses({ @ApiResponse(responseCode = "400", ...), @ApiResponse(responseCode = "500", ...) })`. Previously only the outer annotation was captured; inner `@ApiResponse` entries were silently dropped, causing only the 200 response schema to appear in HTTP Forge.
- **Lightweight controller pre-check** — a fast regex scan (`@RestController|@Controller|@*Mapping`) runs before the expensive AST parse. Files that clearly aren't controllers (DTOs, services, utilities) are skipped immediately, reducing scan time for large workspaces.
- **OpenAPI response schema generation** — `buildResponseSchema()` in `ForgeService` now generates per-status-code response schemas from `@ApiResponse` annotations (including nested ones inside `@ApiResponses`) and pushes them to HTTP Forge's Response Schema tab. Generic return types (`ResponseEntity<T>`, `Page<T>`, etc.) are resolved.
- **OpenAPI body schema generation** — `buildBodySchema()` generates JSON Schema from `@RequestBody` parameter types and pushes it to HTTP Forge's Body Schema tab, enabling "Generate Example" and "Validate Body" actions without manual schema authoring.
- **Standard JavaBean field extraction** — the body generator now discovers fields via getter-based analysis with backing field resolution, improving accuracy for standard Java POJOs without Lombok.

### Fixed

- **400/500 response schemas not visible** — nested `@ApiResponse` entries inside `@ApiResponses` container annotations are now recursively extracted, so all status codes appear in HTTP Forge's Response Schema tab.

## [0.1.2] - 2026-02-26

### Added

- **Configuration change listener** — changing `springApiTester.additionalPaths` in settings now triggers an immediate rescan. Only added paths are scanned and only removed paths are evicted — existing caches for unchanged paths are preserved.

### Fixed

- **External path scanning not working** — `vscode.workspace.findFiles` silently returns nothing for paths outside the workspace. Additional paths now use a recursive directory walker (`vscode.workspace.fs.readDirectory`) that works for any absolute path on any OS.
- **Cross-platform path support** — path comparisons and splitting used hardcoded `/`, which breaks on Windows where `fsPath` uses `\`. All path operations now normalise separators so both Linux (`/home/user/...`) and Windows (`C:\Users\...`) paths work in `additionalPaths`.

## [0.1.1] - 2026-02-25

### Added

- **Multi-app support** — detects multiple Spring Boot projects in the same workspace via `pom.xml` / `build.gradle` and groups controllers per application in a 3-level tree (App → Controller → Endpoint).
- **Additional paths configuration** — new `springApiTester.additionalPaths` setting lets you scan external Spring Boot repositories beyond the current workspace. The workspace is always scanned; configured paths are additive.
- **Context-path resolution** — reads `server.servlet.context-path` from `application.properties` / `application.yml` and prepends it to endpoint URLs when opening in HTTP Forge.
- **Port resolution** — reads `server.port` from application config and displays it in the tree view.
- **Application properties watcher** — monitors `application.properties` / `application.yml` for changes and automatically refreshes app metadata (port, context-path).
- **Lombok support** — recognises `@Data`, `@Getter`, `@Value`, and `@Setter` class-level annotations; private fields are now included in generated request bodies.
- **Tree view inline actions** — each endpoint now shows **Test** (beaker icon) and **Go to Source** (file icon) buttons inline.
- **Go to Source command** — opens the controller Java file and jumps to the exact line of the endpoint method.

### Fixed

- **Empty request body for Lombok classes** — body generator returned `{}` for classes using `@Data` because Lombok-generated getters are not present in source. Now detects Lombok annotations and treats private fields as accessible.
- **AST fallthrough** — when the AST parser returned an empty object, the richer regex-based parser was never tried. Now falls through to regex when AST produces `{}`.
- **Wrong application name from `pom.xml`** — was matching the `<artifactId>` inside `<parent>` block (e.g. `spring-boot-starter-parent`). Now strips `<parent>` block before matching and prioritises `<name>` over `<artifactId>`.

## [0.1.0] - 2026-02-24

### Added

- **Endpoint scanning** — automatically discovers Spring Boot REST controllers (`@RestController`, `@Controller`) and their `@GetMapping`, `@PostMapping`, `@PutMapping`, `@DeleteMapping`, `@PatchMapping`, `@RequestMapping` endpoints.
- **Tree view** — dedicated activity bar panel with method-coloured icons, controller grouping, and endpoint details (path params, query params, body type).
- **HTTP Forge integration** — opens endpoints directly in HTTP Forge's Request Tester with pre-populated method, URL, path parameters, query parameters, headers, and request body.
- **Request body generation** — builds JSON example bodies from Java source using AST parsing (java-parser) with regex fallback. Supports:
  - Jackson visibility rules (public fields, getters, `@JsonProperty`, `@JsonIgnore`)
  - Getter-based field names with backing field discovery
  - `@Schema(example = ...)`, `@ApiModelProperty`, `@ApiParam` example extraction
  - Date/time annotations (`@JsonFormat`, `@DateTimeFormat`, `@Temporal`)
  - Bean Validation constraints (`@Email`, `@Min`, `@Max`, `@Pattern`, `@Size`, `@Positive`, `@Negative`, `@Past`, `@Future`, `@Digits`)
  - Spring MediaType constant resolution (30+ constants)
  - Wrapper type unwrapping (`HttpEntity`, `RequestEntity`, `Mono`, `Flux`, `Optional`, etc.)
  - Nested/recursive type generation with cycle detection
- **Multipart support** — `@RequestPart` and `MultipartFile` parameters generate `multipart/form-data` bodies.
- **`@ModelAttribute` support** — generates form-urlencoded bodies from model classes.
- **GraphQL detection** — recognises GraphQL endpoints and generates appropriate body format.
- **Base path resolution** — combines class-level `@RequestMapping` paths with method-level paths.
- **Per-file incremental parsing** — only re-parses changed files on save, with class-level body cache eviction.
- **Environment variable mapping** — generates camelCase base URL variables per application for HTTP Forge environments.
- **API spec generation** — command to generate a basic `api.yml` specification from discovered endpoints.
- **Custom activity bar icon** — Spring leaf logo with request/response arrows.
