import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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
  beforeAll,
  afterEach,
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
const problem = {
  type: 'object',
  required: ['message'],
  properties: { message: { type: 'string' } },
};
const json = (schema: object) => ({ 'application/json': { schema } });
const sse = { 'text/event-stream': { schema: item } };
const ndjson = { 'application/x-ndjson': { schema: item } };

const operation = (
  operationId: string,
  responses: Record<string, object | undefined>,
) => ({
  operationId,
  responses: Object.fromEntries(
    Object.entries(responses).map(([status, content]) => [
      status,
      { description: status, content },
    ]),
  ),
});

const spec = {
  openapi: '3.1.0',
  info: { title: 'Streams', version: '1.0.0' },
  paths: {
    '/sse': { get: operation('sse', { 200: sse }) },
    '/sse-errors': {
      get: operation('sseErrors', {
        200: sse,
        204: undefined,
        default: json(problem),
      }),
    },
    '/ndjson': { get: operation('ndjson', { 200: ndjson }) },
    '/ndjson-errors': {
      get: operation('ndjsonErrors', {
        200: ndjson,
        400: { 'application/x-ndjson': { schema: problem } },
        default: json(problem),
      }),
    },
    '/json-or-ndjson': {
      get: operation('jsonOrNdjson', { 200: { ...json(item), ...ndjson } }),
    },
    '/json-or-ndjson-error': {
      get: operation('jsonOrNdjsonError', {
        200: json(item),
        400: { 'application/x-ndjson': { schema: problem } },
      }),
    },
    '/json': { get: operation('json', { 200: json(item) }) },
  },
} as unknown as OpenApiDocument;

interface ToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}
type Handler = (
  options: RequestInit,
  toStructuredContent: (data: unknown) => { success: true; data: undefined },
) => Promise<ToolResult>;

const text = (value: string) => [{ type: 'text', text: value }];

describe('mcp streaming responses (#5004)', () => {
  let root: string;
  let server: Server;
  let baseUrl: string;
  let requests: string[];

  beforeAll(async () => {
    // Under `tests/`, so the generated code resolves the MCP SDK and Zod.
    root = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-mcp-stream-'),
    );
    await writeFile(
      path.join(root, 'fetch.ts'),
      `export const customFetch = async <T>(url: string, init: RequestInit): Promise<T> => {
  const res = await fetch(url, init);
  if (new URL(url).pathname.startsWith('/sse')) return res as T;
  return (res.headers.get('content-type') === 'application/x-ndjson'
    ? { status: res.status, stream: res, headers: res.headers }
    : { status: res.status, data: await res.json(), headers: res.headers }) as T;
};
`,
    );

    // The `x-mode` header picks the answer. Without it a stream sends two items.
    server = createServer((request, response) => {
      const url = new URL(request.url ?? '', 'http://localhost');
      requests.push(url.pathname);
      const mode = request.headers['x-mode'];
      if (mode === 'error') {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('{"message":"gone"}');
        return;
      }
      if (mode === 'empty') {
        response.writeHead(204).end();
        return;
      }
      if (mode === 'json' || url.pathname === '/json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"id":1}');
        return;
      }
      const isSse = url.pathname.startsWith('/sse');
      response.writeHead(200, {
        'content-type': isSse ? 'text/event-stream' : 'application/x-ndjson',
      });
      response.write(isSse ? 'data: {"id":1}\n\n' : '{"id":1}\n{"i');
      if (mode === 'endless') return;
      setTimeout(() => {
        response.end(isSse ? 'data: {"id":2}\n\n' : 'd":2}\n');
      }, 10);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    requests = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });

  const generateServer = async (name: string, override: OverrideOutput) => {
    const directory = path.join(root, name);
    await mkdir(directory);
    await withReporter(noopReporter, () =>
      generate(
        {
          input: { target: spec },
          output: {
            target: `./${name}/handlers.ts`,
            client: 'mcp',
            baseUrl,
            override,
          },
        },
        root,
        { throwOnError: true },
      ),
    );
    return directory;
  };

  describe.each<[string, OverrideOutput]>([
    ['default', {}],
    ['mutator', { mutator: { path: './fetch.ts', name: 'customFetch' } }],
    ['force-success', { fetch: { forceSuccessResponse: true } }],
    [
      'mutator-force-success',
      {
        mutator: { path: './fetch.ts', name: 'customFetch' },
        fetch: { forceSuccessResponse: true },
      },
    ],
  ])('%s', (name, override) => {
    let directory: string;
    let handlers: Record<string, Handler>;

    beforeAll(async () => {
      directory = await generateServer(name, override);
      handlers = (await import(
        /* @vite-ignore */ pathToFileURL(path.join(directory, 'handlers.ts'))
          .href
      )) as Record<string, Handler>;
    });

    const call = (handler: string, init: RequestInit = {}) =>
      handlers[`${handler}Handler`](init, () => ({
        success: true,
        data: undefined,
      }));

    it('compiles', async () => {
      const files = (await readdir(directory)).map(
        (file) => [`${name}/${file}`, undefined] as const,
      );
      expect(
        typeCheck(Object.fromEntries(files), {
          cwd: root,
          compilerOptions: {
            strict: true,
            skipLibCheck: true,
            noUncheckedIndexedAccess: true,
            types: ['node'],
            module: 'ESNext',
            moduleResolution: 'Bundler',
            target: 'ES2022',
            lib: ['ES2022', 'DOM'],
            // The SDK nests its own Zod.
            paths: { zod: ['../node_modules/zod'] },
          },
        }),
      ).toEqual([]);
    });

    it('declares an output schema unless a success can stream', async () => {
      const definition = await readFile(
        path.join(directory, 'mcp-server.ts'),
        'utf8',
      );
      expect(definition.match(/outputSchema: \w+/g)).toEqual([
        'outputSchema: JsonOrNdjsonErrorResponse',
        'outputSchema: JsonResponse',
      ]);
    });

    it.each(['sse', 'sseErrors', 'ndjson', 'ndjsonErrors', 'jsonOrNdjson'])(
      'returns every item of %s and requests it once',
      async (handler) => {
        expect(await call(handler)).toEqual({
          content: text('[{"id":1},{"id":2}]'),
          structuredContent: undefined,
        });
        expect(requests).toHaveLength(1);
      },
    );

    // A client without request options sends no headers, and only
    // `forceSuccessResponse` throws.
    const sendsHeaders = override.requestOptions !== false;
    const returnsErrors = !override.fetch?.forceSuccessResponse;

    it
      .runIf(sendsHeaders && returnsErrors)
      .each(['sse', 'sseErrors', 'ndjson', 'ndjsonErrors', 'jsonOrNdjson'])(
      'returns the error of %s',
      async (handler) => {
        expect(await call(handler, { headers: { 'x-mode': 'error' } })).toEqual(
          {
            content: text('{"message":"gone"}'),
            isError: true,
          },
        );
      },
    );

    it('returns the JSON of either', async () => {
      const init = { headers: { 'x-mode': 'json' } };
      expect((await call('jsonOrNdjson', init)).content).toEqual(
        text('{"id":1}'),
      );
    });

    it('returns nothing for a 204', async () => {
      const init = { headers: { 'x-mode': 'empty' } };
      expect((await call('sseErrors', init)).content).toEqual(text('null'));
    });

    it.each(['sse', 'ndjson'])(
      'rejects when an endless %s is aborted',
      async (handler) => {
        const controller = new AbortController();
        // The server sends the headers with the first item, so the abort lands
        // in an open stream.
        const { fetch } = globalThis;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
          const response = await fetch(...args);
          setImmediate(() => {
            controller.abort();
          });
          return response;
        });
        const result = call(handler, {
          headers: { 'x-mode': 'endless' },
          signal: controller.signal,
        });
        await expect(result).rejects.toThrow('aborted');
        expect(requests).toHaveLength(1);
      },
    );
  });
});
