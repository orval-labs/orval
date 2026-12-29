# Schema Validation (Zod, Valibot, Effect)

Orval generates standalone validation schemas for **Zod** (`client: 'zod'`), **Valibot** (`client: 'valibot'`), and **Effect Schema** (`client: 'effect'`), and can also emit them alongside HTTP clients via `output.schemas`.

## Standalone Schema Generation

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'react-query',
      target: 'src/api/endpoints',
      schemas: 'src/api/models',
    },
  },
  petstoreZod: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'zod', // or 'valibot' | 'effect'
      target: 'src/api/endpoints',
      fileExtension: '.zod.ts',
    },
  },
});
```

Generated Zod operation exports use **PascalCase** (`{PascalName}Body`, `{PascalName}QueryParams`, `{PascalName}Params`, `{PascalName}Header`, `{PascalName}Response`):

```ts
export const CreatePetsBody = zod.object({
  id: zod.number(),
  name: zod.string(),
  tag: zod.string().optional(),
});
```

## Schema-Backed Models & Runtime Validation

Use `output.schemas` with `type: 'zod' | 'valibot' | 'effect'` to emit schemas for model definitions and enable runtime validation:

- `fetch` and Fetch-backed query clients (`react-query`, `vue-query`, `svelte-query`, `solid-query`, `pinia-colada`, `swr` with `httpClient: 'fetch'` — not `'axios'`): set `override.fetch.runtimeValidation`.
- `angular`: set `override.angular.runtimeValidation`.
- `angular-query`: set `override.query.runtimeValidation`.

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'fetch',
      target: 'src/api/endpoints.ts',
      schemas: {
        path: 'src/api/model',
        type: 'zod', // 'zod' | 'valibot' | 'effect'
      },
      override: {
        fetch: {
          runtimeValidation: {
            strategy: 'throw', // 'throw' | 'both' (log then throw)
          },
        },
      },
    },
  },
});
```

`runtimeValidation` also accepts `true` (shorthand for `{ strategy: 'throw' }`), `standardSchema`, `streamEvents` (validates each SSE event and NDJSON line, `override.fetch` only), and `errorResponses` (`errorResponses` validates JSON error bodies on `fetch` and Fetch-backed query/SWR clients via `override.fetch.runtimeValidation`, and is skipped when a custom `mutator`, `forceSuccessResponse: true`, `includeHttpResponseReturnType: false`, `useDatesTransform`, or binary/non-JSON response handling is active; Angular and Angular Query warn and return error bodies unvalidated).

## Zod Options (`override.zod`)

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstoreZod: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'zod',
      target: 'src/api/schemas.ts',
      override: {
        modelTypeChecks: { models: './src/api/models' }, // Requires client: 'zod' | 'valibot', generateReusableSchemas: true, no output.schemas, and generated models at ./src/api/models (e.g. from the petstore project above)
        zod: {
          version: 'auto', // 'auto' (default: detects installed Zod 3/4, falls back to 4) | 4 | 3
          variant: 'classic', // 'classic' | 'mini' (Zod 4 mini)
          generateReusableSchemas: true, // Share component schemas instead of inlining
          generateCompanionTypes: true, // Emit inferred z.input / z.output types
          generateDiscriminatedUnion: true,
          exactOptional: false, // Set true (Zod >= 4.3) when tsconfig enables exactOptionalPropertyTypes with modelTypeChecks
          strict: {
            response: true, // Zod 4 emits z.strictObject(); Zod 3 emits .strict()
            query: true,
            param: true,
            header: true,
            body: true,
          },
          coerce: {
            query: ['string', 'number', 'boolean'],
          },
          generate: {
            param: true,
            body: true,
            response: true,
            query: true,
            header: true,
          },
          preprocess: {
            response: {
              name: 'stripNill',
              path: './src/mutators.ts',
            },
          },
          generateEachHttpStatus: true,
        },
      },
    },
  },
});
```

Other `override.zod` options: `generateMeta`, `generateXor` (strict exclusive `oneOf` — rejects payloads matching multiple subtypes), `params`, `schemaExtension`, `unsupported`, `dateTimeOptions`, and `timeOptions`.

Preprocess helper for stripping `null`/`undefined` before validation:

```ts
export const stripNill = (object: unknown) =>
  !!object && typeof object === 'object' && !Array.isArray(object)
    ? Object.fromEntries(
        Object.entries(object).filter(
          ([_, value]) => value !== null && value !== undefined,
        ),
      )
    : object;
```

## Valibot & Effect Options

- **Valibot (`client: 'valibot'` / `override.valibot`):** Generates `valibot` schemas with `strict`, `generate`, `exactOptional`, `generateReusableSchemas`, and `unsupported` (`'warn' | 'error'`).
- **Effect (`client: 'effect'` / `override.effect`):** Generates Effect Schema definitions with `strict`, `generate`, `generateEachHttpStatus`, `useBrandedTypes`, `exactOptional`, `generateReusableSchemas`, and `version` (`3 | 4 | 'auto'`).
- **`schemas.mode: 'single'`:** Emits all schema models in a single file (note: passing a filename to `schemas` requires `mode: 'single'`).
