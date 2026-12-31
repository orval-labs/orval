import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  noopReporter,
  type OpenApiDocument,
  type OverrideOutput,
  withReporter,
} from '@orval/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generate } from './generate';

const item = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer' } },
};
const textOrJson = {
  200: {
    description: 'ok',
    content: {
      'text/plain': { schema: { type: 'string' } },
      'application/json': { schema: item },
    },
  },
};
const spec = {
  openapi: '3.1.0',
  info: { title: 'Accept', version: '1.0.0' },
  paths: {
    '/mixed': { get: { operationId: 'mixed', responses: textOrJson } },
    '/with-param': {
      get: {
        operationId: 'withParam',
        parameters: [
          { name: 'accept', in: 'header', schema: { type: 'string' } },
        ],
        responses: textOrJson,
      },
    },
    '/with-static': {
      get: { operationId: 'withStatic', responses: textOrJson },
    },
  },
} as unknown as OpenApiDocument;

type ToolHandler = (...args: unknown[]) => Promise<{
  structuredContent?: unknown;
  isError?: boolean;
}>;
interface McpServerModule {
  createMcpServer: (options?: RequestInit) => {
    tools: Record<string, { handler: ToolHandler }>;
  };
}

const ctx = { mcpReq: { signal: new AbortController().signal } };
const operations = {
  withStatic: { requestOptions: { headers: { accept: 'text/plain' } } },
};
const mutator = { path: './fetch.ts', name: 'customFetch' };

describe('mcp Accept header of a text or JSON response (#5113)', () => {
  let root: string;
  let accepted: (string | null)[];

  beforeAll(async () => {
    // Under `tests/`, so the generated code resolves the MCP SDK and Zod.
    root = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-mcp-accept-'),
    );
    await writeFile(
      path.join(root, 'fetch.ts'),
      `export const customFetch = async <T>(url: string, init: RequestInit): Promise<T> => {
  const res = await fetch(url, init);
  const isJson = res.headers.get('content-type') === 'application/json';
  return { status: res.status, data: await (isJson ? res.json() : res.text()), headers: res.headers } as T;
};
`,
    );
    await writeFile(
      path.join(root, 'handler.ts'),
      `type Fetcher = (overrides?: RequestInit) => Promise<{ data: unknown }>;
type Result = { success: true; data: Record<string, unknown> | undefined } | { success: false };
export const customHandler = async (fetcher: Fetcher, _ctx: unknown, toStructuredContent: (data: unknown) => Result) => {
  const result = toStructuredContent((await fetcher()).data);
  // The second request replaces the header.
  await fetcher({ headers: { accept: 'text/csv' } });
  return result.success
    ? { content: [], structuredContent: result.data }
    : { content: [], isError: true };
};
`,
    );
  });

  beforeEach(() => {
    accepted = [];
    // A server that prefers text, unless the client accepts only JSON.
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const accept = new Request(input, init).headers.get('accept');
      accepted.push(accept);
      return accept === 'application/json'
        ? Response.json({ id: 1 })
        : new Response('one', { headers: { 'content-type': 'text/plain' } });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(() => rm(root, { recursive: true, force: true }));

  describe.each<[string, OverrideOutput]>([
    ['default', {}],
    ['mutator', { mutator }],
    ['force-success', { fetch: { forceSuccessResponse: true } }],
    [
      'custom-handler',
      { mcp: { handler: { path: './handler.ts', name: 'customHandler' } } },
    ],
  ])('%s', (name, override) => {
    let createMcpServer: McpServerModule['createMcpServer'];

    beforeAll(async () => {
      await withReporter(noopReporter, () =>
        generate(
          {
            input: { target: spec },
            output: {
              target: `./${name}/handlers.ts`,
              client: 'mcp',
              baseUrl: 'http://localhost',
              headers: true,
              override: { ...override, operations },
            },
          },
          root,
          { throwOnError: true },
        ),
      );
      ({ createMcpServer } = (await import(
        /* @vite-ignore */ pathToFileURL(path.join(root, name, 'mcp-server.ts'))
          .href
      )) as McpServerModule);
    });

    it('compiles', async () => {
      const files = (await readdir(path.join(root, name))).map(
        (file) => [`${name}/${file}`, undefined] as const,
      );
      expect(
        typeCheck(Object.fromEntries(files), {
          cwd: root,
          compilerOptions: {
            strict: true,
            skipLibCheck: true,
            types: ['node'],
            module: 'ESNext',
            moduleResolution: 'Bundler',
            target: 'ES2022',
            lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            // The SDK nests its own Zod.
            paths: { zod: ['../node_modules/zod'] },
          },
        }),
      ).toEqual([]);
    });

    it('asks for the JSON that the output schema describes', async () => {
      const { tools } = createMcpServer();
      const results = [
        await tools.mixed.handler(ctx),
        await tools.withParam.handler({}, ctx),
        await tools.withParam.handler({ headerParams: {} }, ctx),
      ];
      expect(results.map((result) => result.structuredContent)).toEqual([
        { id: 1 },
        { id: 1 },
        { id: 1 },
      ]);
      expect(accepted[0]).toBe('application/json');
    });

    it('sends the Accept header of the caller instead', async () => {
      const { tools } = createMcpServer({ headers: { accept: 'text/html' } });
      await tools.mixed.handler(ctx);
      expect(accepted[0]).toBe('text/html');
    });

    it('sends the Accept header parameter instead', async () => {
      const { tools } = createMcpServer();
      await tools.withParam.handler(
        { headerParams: { accept: 'text/plain' } },
        ctx,
      );
      expect(accepted[0]).toBe('text/plain');
    });

    it('sends the Accept header of `requestOptions` instead', async () => {
      const { tools } = createMcpServer();
      await tools.withStatic.handler(ctx);
      expect(accepted[0]).toBe('text/plain');
    });

    it.runIf(override.mcp?.handler)(
      'sends the Accept header that the handler passes instead',
      async () => {
        await createMcpServer().tools.mixed.handler(ctx);
        expect(accepted).toEqual(['application/json', 'text/csv']);
      },
    );
  });
});
