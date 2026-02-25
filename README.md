# Spring API Tester

This VS Code extension scans the workspace for Spring Boot REST controllers
and lets you launch HTTP Forge requests for each endpoint. It is designed with
SOLID principles in mind and can be extended to eventually replace Swagger's
"try it out" testing features.

## Architecture

* **models** – defines `Endpoint` and `Controller` interfaces.
* **services** – encapsulates parsing logic (`EndpointParser`) and application-name
  resolution (`AppNameResolver`).  `EndpointParser` now uses the `java-parser` AST
  library for accurate source analysis, with a regex fallback for resilience.
* **extension.ts** – activation code and command registration; depends only on
  abstract service interfaces.

The parser currently uses regex scanning, but the structure isolates this so you
can later replace it with a proper Java AST library without affecting the rest
of the code.

## Commands

* `Spring API Tester: List Endpoints` – displays a quick pick of discovered
  endpoints. Selecting one opens a request in HTTP Forge, with all path/query
  parameters, headers and body template populated.

## Development

```bash
cd spring-api-tester
npm install
npm run watch
# open in dev window
code --extensionDevelopmentPath=$(pwd) .
```

## Future Work

* Migrate `EndpointParser` to an AST-based implementation using [`java-parser`](https://www.npmjs.com/package/java-parser).
* Add a tree view grouping endpoints under controllers.
* Generate OpenAPI/Swagger spec from the model.
* Provide editing and mock‑server features.
