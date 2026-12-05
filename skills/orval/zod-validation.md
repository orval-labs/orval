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

Use `output.schemas` with `type: 'zod' | 'valibot' | 'effect'` to emit schemas for model definitions and enable runtime validation on supported clients (`fetch`, `angular`, `angular-query`, `react-query`, `vue-query`, `svelte-query`, `solid-query`, `pinia-colada`, `swr`):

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
        modelTypeChecks: { models: './src/api/models' }, // Verify schemas match TS models (zod/valibot)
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

`runtimeValidation` also accepts `true` (shorthand for `{ strategy: 'throw' }`), `standardSchema`, and `errorResponses`.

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
        zod: {
          version: 4, // 4 (default) | 3 | 'auto'
          variant: 'classic', // 'classic' | 'mini' (Zod 4 mini)
          generateReusableSchemas: true, // Share component schemas instead of inlining
          generateCompanionTypes: true, // Emit inferred z.input / z.output types
          generateDiscriminatedUnion: true,
          exactOptional: false,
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

- **Valibot (`client: 'valibot'` / `override.valibot`):** Generates `valibot` schemas with `strict`, `coerce`, `generate`, `generateEachHttpStatus`, `preprocess`, `dateTimeOptions`, and `timeOptions`.
- **Effect (`client: 'effect'` / `override.effect`):** Generates Effect Schema definitions (supports Effect 3 and Effect 4 via `override.effect.version`).
- **`schemas.mode: 'single'`:** Emits all schema models in a single file (note: passing a filename to `schemas` requires `mode: 'single'`).
