---
name: orval
description: Generate type-safe API clients, TanStack Query/Pinia Colada/SWR hooks, Zod/Valibot/Effect schemas, MSW mocks, Hono server handlers, MCP servers, and SolidStart actions from OpenAPI specs using Orval. Covers all clients (React/Vue/Svelte/Solid/Angular Query, Pinia Colada, Fetch, Axios, Angular), custom HTTP mutators, authentication patterns, NDJSON streaming, programmatic ESM API, and advanced configuration.
---

# Orval — OpenAPI to TypeScript Code Generator

Orval generates type-safe TypeScript clients, hooks, validation schemas, mocks, and server handlers from OpenAPI v3/Swagger v2 specifications (ESM-only, Node >= 22.19).

## Quick Start

```bash
npm install orval -D
# Optional peers when enabling formatter/mock below:
# npm install prettier msw @faker-js/faker -D
# (or bun add / pnpm add / yarn add)
```

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: {
      target: './petstore.yaml',
    },
    output: {
      target: './src/api/petstore.ts',
      schemas: './src/api/model',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'tags-split',
      formatter: 'prettier',
      mock: true,
    },
  },
});
```

```bash
npx orval
npx orval --config ./orval.config.ts --project petstore
npx orval --outdated   # CI check: exit 1 if generated files are stale
```

## Client Selection Guide

| Use Case                          | `client`                       | `httpClient`                    | Notes                                       |
| --------------------------------- | ------------------------------ | ------------------------------- | ------------------------------------------- |
| React server state                | `react-query`                  | `fetch` \| `axios` \| `ky`      | TanStack Query hooks (`fetch` is default)   |
| Vue 3 server state                | `vue-query`                    | `fetch` \| `axios` \| `ky`      | TanStack Query for Vue                      |
| Vue 3 + Pinia                     | `pinia-colada`                 | `fetch` \| `axios` \| `ky`      | `@pinia/colada` queries & mutations         |
| Svelte server state               | `svelte-query`                 | `fetch` \| `axios` \| `ky`      | TanStack Query for Svelte                   |
| SolidJS standalone                | `solid-query`                  | `fetch` \| `axios` \| `ky`      | TanStack Query for Solid                    |
| SolidStart full-stack             | `solid-start`                  | native fetch                    | `@solidjs/router` `query()` / `action()`    |
| Angular signals + Query           | `angular-query`                | `angular` \| `fetch` \| `axios` | Signal-reactive `inject*` functions         |
| Angular services / `httpResource` | `angular`                      | —                               | `HttpClient` services and/or `httpResource` |
| React with SWR                    | `swr`                          | `fetch` \| `axios` \| `ky`      | Vercel SWR hooks                            |
| Lightweight / Edge                | `fetch`                        | `fetch` \| `ky`                 | Zero deps with `fetch`, NDJSON streaming    |
| Axios functions / DI              | `axios-functions` \| `axios`   | —                               | Functions (default) or injectable instance  |
| Validation schemas only           | `zod` \| `valibot` \| `effect` | —                               | Standalone schema generation                |
| Backend API server                | `hono`                         | —                               | Hono routes + handlers + Zod validation     |
| AI agent tools                    | `mcp`                          | —                               | Model Context Protocol servers              |

## Mode Selection Guide

- **`single`** — Everything in one file (default; small APIs). The only mode `mcp` supports; any other mode fails generation.
- **`split`** — Separate client, schemas, and mock files.
- **`tags`** — One file per OpenAPI tag + shared schemas.
- **`tags-split`** — Folder per tag with split files (recommended for large APIs).
- **`tags-operations`** — One file per operation grouped inside tag folders. Supports `react-query`, `svelte-query`, `vue-query`, `swr`, and `fetch` (cannot be combined with `override.fetch.httpClientInjection: 'factory'`).
- **`tags-operations-split`** — Folder per tag with per-operation split files. Same client restrictions as `tags-operations`.

## Key Input & Output Options

- **`input.target`** — Path, URL, inline OpenAPI object, or ordered fallback array of paths/URLs (required). Supports `input.filters` (`mode`, `tags`, `schemas`, `operationIds`, `includeUnreferencedSchemas`), `input.override.transformer`, and `input.parserOptions` (`headers`, `externalRefs`).
- **`input.unsafeDisableValidation`** — Disables OpenAPI validation; unsupported and may break generation on malformed specs.
- **`output.target`** — Entry output path (optional when `output.schemas` is set for schema-only generation).
- **`output.schemas`** — Path string or `{ path, type: 'typescript' | 'zod' | 'valibot' | 'effect', mode?, splitByTags? }`. Use `output.operationSchemas` to split operation-derived params/responses.
- **`output.formatter`** — `'prettier' | 'biome' | 'oxfmt'` (replaces removed `prettier`/`biome` booleans).
- **`output.mock`** — `true` (MSW + Faker), options object, or custom generator function (singular `mock`, not `mocks`).
- **`output.clean`** — Deletes existing files in the target/schemas directories before writing; never point it at a directory holding hand-written source.
- **`output.skipIfUnchanged`** — Skips generating when the config, the files the last run read and its generated files are unchanged (default `false`). URL specs and configs with functions or transformers always generate.
- **`output.baseUrl`** — String, `{ getBaseUrlFromSpecification: true, ... }`, or `{ runtime, imports }`.
- **Other output flags:** `workspace`, `fileExtension`, `namingConvention`, `indexFiles`, `headers`, `docs`, `allParamsOptional`, `urlEncodeParameters`, `optionsParamRequired`, `propertySortOrder`, `tsconfig`, `operationManifest`, `contentMapper`, `factoryMethods`, `tagsSplitDeduplication`, and `override` (see guides below).

## Detailed Guides

Read the matching guide in this directory when the user asks about a specific topic:

| Topic                               | File                                             | Load when user asks about...                                                                        |
| ----------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| TanStack Query / Pinia Colada / SWR | [tanstack-query.md](tanstack-query.md)           | React/Vue/Svelte/Solid Query, Pinia Colada, SWR, invalidation, infinite queries, suspense, prefetch |
| Angular                             | [angular.md](angular.md)                         | Angular Query, `HttpClient`, `httpResource`, signals, `provideIn`, DI `baseUrl`                     |
| SolidStart                          | [solid-start.md](solid-start.md)                 | SolidStart, `@solidjs/router`, `query()`, `action()`, `createAsync`, `revalidate`                   |
| Custom HTTP / Auth                  | [custom-http-clients.md](custom-http-clients.md) | Custom mutator, auth tokens, interceptors, hook-based mutator, Fetch options, `baseUrl`             |
| Schema Validation                   | [zod-validation.md](zod-validation.md)           | Zod (v4/v3/mini), Valibot, Effect schemas, runtime validation, `coerce`, `strict`, `preprocess`     |
| Mocking / MSW                       | [mocking-msw.md](mocking-msw.md)                 | MSW mocks, Faker factories, Vitest setup, fixtures, `useExamples`, `indexMockFiles`                 |
| Hono Server                         | [hono.md](hono.md)                               | Hono handlers, `handlerGenerationStrategy`, `zValidator`, composite routes, context types           |
| Advanced Config                     | [advanced-config.md](advanced-config.md)         | Enums, per-operation/tag overrides, FormData, JSDoc, `operationManifest`, `contentMapper`           |
| Tooling / Workflow                  | [tooling-workflow.md](tooling-workflow.md)       | MCP servers, NDJSON streaming, `defineTransformer`, hooks, programmatic ESM API                     |

## CLI Reference

```bash
orval                                          # Auto-discover orval.config.{ts,js,mjs}
orval --config ./orval.config.ts               # Explicit config file
orval --project petstore                       # Run specific project(s)
orval --input ./spec.yaml --output ./api.ts    # Direct generation without config
orval --client react-query --mode tags-split   # Default client / mode (used when unset in config)
orval --mock                                   # Enable MSW + Faker mocks
orval --clean                                  # Clean output directories before writing
orval --skip-if-unchanged                      # Skip projects where nothing changed (--no-skip-if-unchanged forces a run)
orval --formatter prettier                     # Format with prettier | biome | oxfmt
orval --watch ./specs                          # Watch mode
orval --tsconfig ./tsconfig.json               # Custom tsconfig path
orval --outdated                               # Compare with existing files (CI; install prettier locally so it formats in-memory rather than falling back to CLI --write)
orval --fail-on-warnings                       # Exit 1 when warnings are emitted
orval --log-level warn                         # Log level (or --verbose / --quiet)
orval --print-content-mapper ./spec.yaml       # Print TypeScript content mapper output
```

## OpenAPI Spec Best Practices

1. **Unique `operationId`** per operation for predictable function and hook names.
2. **Reusable `components/schemas`** to minimize duplicated generated types.
3. **Tags** on operations when using `tags`, `tags-split`, `tags-operations`, or `tags-operations-split`.
4. **`x-enumNames` / `x-enumDescriptions`** for readable const enums, and **`example`** values for `useExamples: true` mocks.
5. **`application/x-ndjson`** responses for typed Fetch streaming.
