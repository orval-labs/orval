# Tooling & Workflow

## MCP (AI Agent Tools)

Generate Model Context Protocol servers from OpenAPI specs for AI agent integration:

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstoreMcp: {
    input: { target: './petstore.yaml' },
    output: {
      mode: 'single', // Recommended for MCP servers
      client: 'mcp',
      baseUrl: 'https://petstore3.swagger.io/api/v3',
      target: 'src/handlers.ts',
      schemas: 'src/http-schemas',
    },
  },
});
```

Generated files: `src/http-schemas/` (types), `src/handlers.ts` (MCP handlers), `src/http-client.ts` (fetch client), `src/server.ts` (MCP server & tools using stdio by default), `src/tool-schemas.zod.ts` (Zod input schemas).

Additional `override.mcp` options: `server` (custom transport module `{ path, name }`), `handler` (custom handler wrapper), `cacheHints` (MCP `McpServer` cache hints), and `skills` (serve an Agent Skills directory via the MCP Skills extension, requires `@modelcontextprotocol/server` >= 2.4.0).

## NDJSON Streaming

Type-safe newline-delimited JSON streaming (Fetch client only). Declare `application/x-ndjson` in your OpenAPI response:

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

Read the generated `TypedResponse<StreamEntry>` stream line-by-line:

```ts
export const readStream = async <T extends object>(
  response: Response & { json(): Promise<T> },
  processLine: (value: T) => void,
): Promise<void> => {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      if (buffer.length > 0) processLine(JSON.parse(buffer) as T);
      return;
    }
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n/);
    buffer = parts.pop() ?? '';
    for (const part of parts.filter(Boolean)) {
      processLine(JSON.parse(part) as T);
    }
  }
};
```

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

`orval` is an ESM-only package (`"type": "module"`, Node >= 22.18). Use `import` (never `require('orval')`):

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
