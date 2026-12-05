# Hono Server Client

Generate type-safe Hono server routes, context types, handler stubs, and Zod validators from OpenAPI specs.

```bash
npm install hono @hono/zod-validator zod
```

## Configuration Options

| Option                      | Type                          | Default     | Description                                                                                                                                                                                          |
| --------------------------- | ----------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `handlers`                  | `string`                      | —           | Directory for per-operation handler files (one file per operation).                                                                                                                                  |
| `handlerGenerationStrategy` | `'smart' \| 'skip' \| 'full'` | `'smart'`   | `'smart'` reconciles imports and `zValidator` calls while keeping handler logic; `'skip'` leaves existing files untouched; `'full'` rebuilds the handler preamble. Also supported per operation/tag. |
| `compositeRoute`            | `string`                      | `''`        | Combined routes file (used with `tags-split` mode).                                                                                                                                                  |
| `validator`                 | `boolean \| 'hono'`           | `true`      | `true` emits Orval's `zValidator` (adds `'response'` target); `'hono'` uses `@hono/zod-validator` directly (no response validation); `false` disables validators.                                    |
| `validatorOutputPath`       | `string`                      | `''` (auto) | Custom output path for the generated validator file.                                                                                                                                                 |

## Split Mode with Handlers

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      mode: 'split',
      client: 'hono',
      target: 'src/petstore.ts',
      formatter: 'prettier',
      override: {
        hono: {
          handlers: 'src/handlers',
          handlerGenerationStrategy: 'smart',
        },
        zod: {
          strict: { response: true },
          preprocess: {
            response: {
              name: 'stripNill',
              path: './src/mutators.ts',
            },
          },
        },
      },
    },
  },
});
```

See [zod-validation.md](zod-validation.md) for `stripNill` and additional `override.zod` options (`strict` emits `z.strictObject()` in Zod 4 default, `.strict()` in Zod 3).

### Generated File Layout (`split` with `handlers`)

```
src/
├── handlers/
│   ├── listPets.ts           # Reconciled per handlerGenerationStrategy
│   └── createPets.ts
├── petstore.ts               # Hono app with routes (regenerated)
├── petstore.context.ts       # Context<E, path, { in, out }> types (regenerated)
├── petstore.schemas.ts       # TypeScript types (regenerated)
├── petstore.validator.ts     # Custom zValidator wrapper (regenerated)
└── petstore.zod.ts           # PascalCase Zod schemas (regenerated)
```

## Generated Route, Handler & Context

OpenAPI path params (`{petId}`) convert to Hono format (`:petId`). Generated Zod exports use **PascalCase**:

| Target           | Pattern                   | Example               |
| ---------------- | ------------------------- | --------------------- |
| Query params     | `{PascalName}QueryParams` | `ListPetsQueryParams` |
| Path params      | `{PascalName}Params`      | `ShowPetByIdParams`   |
| Request headers  | `{PascalName}Header`      | `ListPetsHeader`      |
| Request body     | `{PascalName}Body`        | `CreatePetsBody`      |
| Array body items | `{PascalName}BodyItem`    | `CreatePetsBodyItem`  |
| Response         | `{PascalName}Response`    | `ListPetsResponse`    |

```ts
// src/handlers/createPets.ts
import { createFactory } from 'hono/factory';

import { CreatePetsContext } from '../petstore.context';
import { zValidator } from '../petstore.validator';
import { CreatePetsBody, CreatePetsResponse } from '../petstore.zod';

const factory = createFactory();

export const createPetsHandlers = factory.createHandlers(
  zValidator('json', CreatePetsBody),
  zValidator('response', CreatePetsResponse),
  async (c: CreatePetsContext) => {
    const body = c.req.valid('json');
    return c.json({ id: 1, ...body });
  },
);
```

Validator order in generated handlers: `header` → `param` → `query` → `json` → `response` (omitted when `validator: 'hono'`).

### `zValidator('response', ...)` Behavior (`validator: true`)

- Runs as post-middleware (`await next()` first) and only validates HTTP 200 responses with `Content-Type: application/json`.
- Uses `safeParseAsync` (supports Zod v3 and v4); returns HTTP 400 on parse failure or malformed JSON.
- Accepts an optional `hook` callback for custom error handling.

## Tags-Split with Composite Routes & Full-Stack

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstoreClient: {
    input: { target: './petstore.yaml' },
    output: {
      mode: 'tags-split',
      client: 'fetch',
      target: 'next-app/app/gen/',
      schemas: 'next-app/app/gen/models',
      clean: true,
      baseUrl: 'http://localhost:8787',
      mock: true,
    },
  },
  petstoreApi: {
    input: { target: './petstore.yaml' },
    output: {
      mode: 'tags-split',
      client: 'hono',
      target: 'hono-app/src/endpoints',
      schemas: 'hono-app/src/schemas',
      clean: true,
      override: {
        hono: {
          handlers: 'hono-app/src/handlers', // Keep hand-edited handlers outside cleaned endpoints dir
          compositeRoute: 'hono-app/src/routes.ts',
          validatorOutputPath: 'hono-app/src/endpoints/validator.ts',
        },
      },
    },
  },
});
```

Mount `routes.ts` in your app entry point:

```ts
import { Hono } from 'hono';

import routes from './routes';

const app = new Hono();
app.route('/', routes);

export default app;
```
