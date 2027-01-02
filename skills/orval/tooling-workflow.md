# Tooling & Workflow

## MCP (AI Agent Tools)

Generate Model Context Protocol servers from OpenAPI specs for AI agent integration:

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstoreMcp: {
    input: { target: './petstore.yaml' },
    output: {
      mode: 'single', // Required for MCP (the default when omitted)
      client: 'mcp',
      baseUrl: 'https://petstore3.swagger.io/api/v3',
      target: 'src/handlers.ts',
      schemas: 'src/http-schemas',
    },
  },
});
```

Generated files: `src/http-schemas/` (types), `src/handlers.ts` (MCP handlers), `src/http-client.ts` (fetch client), `src/mcp-server.ts` (MCP server & tools, exports `createMcpServer`), `src/server.ts` (starts it, using stdio by default), `src/tool-schemas.zod.ts` (Zod input schemas).

Additional `override.mcp` options: `server` (custom transport module `{ path, name }`), `generateServer` (`false` skips `server.ts`; cannot be combined with `server`), `handler` (custom handler wrapper), `cacheHints` (MCP `McpServer` cache hints), and `skills` (serve an Agent Skills directory via the MCP Skills extension, requires `@modelcontextprotocol/server` >= 2.6.0).

## NDJSON Streaming

Type-safe newline-delimited JSON streaming (Fetch client, or a query client using it). Declare `application/x-ndjson` in your OpenAPI response:

```yaml
paths:
  /stream:
    get:
      responses:
        '200':
          content:
            application/x-ndjson:
              schema:
                $ref: '#/components/schemas/StreamEntry'
```

The returned `stream` is the raw `Response` and also an `AsyncIterable<StreamEntry>`:

```ts
const response = await stream();
for await (const entry of response.stream) {
  console.log(entry); // typed as StreamEntry
}
```

An error status declared as another media type (e.g. JSON) returns `data` instead of `stream`; iterating any other error response throws `{ status, info }`. A custom mutator's result is not made iterable.

With `httpClient: 'fetch'` and TanStack Query >= 5.86.0 (detected), `react-query`, `vue-query`, `svelte-query` and `solid-query` generate a hook for streaming `GET`s (NDJSON and SSE) via `experimental_streamedQuery`; `data` is the array of entries received so far. SSE suspense hooks need React Query >= 5.102.0. Older versions, `angular-query` and `swr` get no hook for streams. Opt out per operation with `useQuery: false`. A refetch clears `data` (newer TanStack Query versions restore `initialData` if set); set `override.query.streamedQuery.refetchMode` to `'append'` or `'replace'` (finite streams only) to keep it. Those modes also keep entries across a user or tenant change, because the generated query key has no request headers: use a separate key or `QueryClient` for each. Each hook also takes `streamedQuery: { refetchMode, reducer, initialValue }`, which overrides the config; `reducer` and `initialValue` go together and the data stays an array of entries (`reducer: (_prev, entry) => [entry], initialValue: []` keeps only the latest). Hooks sharing a query key share the cache, so pass them the same options.

## Input Transformers

Use `defineTransformer` in ESM to transform an OpenAPI document before generation:

```ts
// transformers/add-auth-header.ts
import { defineTransformer } from 'orval';

export default defineTransformer((openAPIDocument) => {
  return openAPIDocument;
});
```

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: {
      target: './petstore.yaml',
      override: {
        transformer: './transformers/add-auth-header.ts',
      },
    },
    output: {
      target: './src/petstore.ts',
    },
  },
});
```

## Hooks (`afterAllFilesWrite`)

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: './petstore.yaml',
    output: './petstore.ts',
    hooks: {
      afterAllFilesWrite: {
        command: 'prettier --write .',
        injectGeneratedDirsAndFiles: false,
      },
    },
  },
});
```

`afterAllFilesWrite` also accepts a command string (`'prettier --write'`) or string array (`['prettier --write', 'eslint --fix']`).

## Programmatic API (ESM)

`orval` is an ESM-only package (`"type": "module"`, Node >= 22.19). Use `import` (never `require('orval')`):

```ts
import { generate, type GlobalOptions, type Options } from 'orval';

// From config file
await generate('./orval.config.ts');

// Direct configuration
const config: Options = {
  input: { target: './api-spec.yaml' },
  output: { target: './src/api.ts', client: 'axios' },
};
await generate(config);

// With global option overrides
const globalOptions: GlobalOptions = {
  watch: true,
  clean: true,
  skipIfUnchanged: true,
  formatter: 'prettier',
  client: 'fetch',
  mode: 'split',
  mock: true,
  tsconfig: './tsconfig.json',
  failOnWarnings: true,
  outdated: false,
};

await generate('./orval.config.ts', process.cwd(), globalOptions);
```
