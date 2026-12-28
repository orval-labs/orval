import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  dynamicImport,
  type OpenApiDocument,
  type OpenApiSchemaObject,
  type OutputOptions,
} from '@orval/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const at: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
const object = (
  properties: Record<string, OpenApiSchemaObject>,
  required: string[] = [],
): OpenApiSchemaObject => ({ type: 'object', properties, required });

// #4978: one alias, `MixedResponse`, joins the types of all the media types.
const spec = (content: Record<string, OpenApiSchemaObject>) =>
  ({
    openapi: '3.1.0',
    info: { title: 'Referenced responses', version: '1.0.0' },
    paths: {
      '/x': {
        get: {
          operationId: 'readX',
          responses: { '200': { $ref: '#/components/responses/Mixed' } },
        },
      },
    },
    components: {
      responses: {
        Mixed: {
          description: 'ok',
          content: Object.fromEntries(
            Object.entries(content).map(([type, schema]) => [type, { schema }]),
          ),
        },
      },
    },
  }) as OpenApiDocument;

const file = {
  'application/octet-stream': { type: 'string', format: 'binary' },
} satisfies Record<string, OpenApiSchemaObject>;

const readable = {
  'application/json': object(
    {
      createdAt: at,
      // An inline enum has a type of its own to import.
      status: { type: 'string', enum: ['open', 'closed'] },
    },
    ['createdAt'],
  ),
  'application/problem+json': object({ failedAt: at }, ['failedAt']),
  'application/xml': object({ label: { type: 'string' } }),
  'text/plain': { type: 'string' },
} satisfies Record<string, OpenApiSchemaObject>;
const mixed = spec({ ...readable, ...file });

const iso = '2026-11-25T12:00:00.000Z';
const date = new Date(iso);

describe('useDatesTransform - referenced response with several media types', () => {
  let workspace: string;

  beforeEach(async () => {
    // Inside `tests`, where the generated imports resolve.
    workspace = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-dates-'),
    );
    await writeFile(
      path.join(workspace, 'mutator.ts'),
      `export const send = async <T>(url: string, init: RequestInit) => {
  const res = await fetch(url, init);
  return { status: res.status, headers: res.headers, data: await res.json() } as T;
};
export const sendSerialized = async <T>(url: string, init: RequestInit) => {
  const { headers, ...res } = await send<{ headers: Headers }>(url, init);
  return { ...res, headers: { 'Content-Type': headers.get('content-type') } } as T;
};
`,
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(workspace, { recursive: true, force: true });
  });

  const generate = async (
    target: OpenApiDocument,
    { override, ...output }: OutputOptions,
  ) => {
    const options = await normalizeOptions(
      {
        input: { target },
        output: {
          target: './client.ts',
          ...output,
          override: { useDatesTransform: true, ...override },
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
  };

  const mutator = (file: string, name: string) => ({
    mutator: {
      path: path.resolve(import.meta.dirname, '../../../tests/mutators', file),
      name,
    },
  });

  const clients: [string, OutputOptions][] = [
    ['fetch', { client: 'fetch' }],
    [
      'fetch with the shared runtime',
      {
        client: 'fetch',
        override: { fetch: { runtimeImplementationStyle: 'shared' } },
      },
    ],
    [
      'fetch with a mutator',
      { client: 'fetch', override: mutator('custom-fetch.ts', 'customFetch') },
    ],
    ['react-query over fetch', { client: 'react-query' }],
    ['react-query over axios', { client: 'react-query', httpClient: 'axios' }],
    [
      'react-query with an axios mutator',
      {
        client: 'react-query',
        httpClient: 'axios',
        override: mutator('custom-instance.ts', 'customInstance'),
      },
    ],
    ['angular-query', { client: 'angular-query' }],
    ['angular HttpClient', { client: 'angular' }],
    ['mcp', { client: 'mcp' }],
    ['swr', { client: 'swr' }],
    ['axios', { client: 'axios' }],
    [
      'angular httpResource',
      {
        client: 'angular',
        override: { angular: { retrievalClient: 'httpResource' } },
      },
    ],
  ];

  it.each(
    clients.flatMap(([name, output]) => [
      { name, schemas: 'typescript' as const, output },
      { name, schemas: 'zod' as const, output },
    ]),
  )('compiles for $name with $schemas schemas', async ({ schemas, output }) => {
    await generate(mixed, {
      ...output,
      schemas: { path: './model', type: schemas },
    });

    expect(
      typeCheck(
        { 'client.ts': undefined },
        {
          cwd: workspace,
          compilerOptions: {
            strict: true,
            noUnusedLocals: true,
            skipLibCheck: true,
            types: ['node'],
            module: 'ESNext',
            moduleResolution: 'Bundler',
            target: 'ES2022',
            allowSyntheticDefaultImports: true,
            experimentalDecorators: true,
          },
        },
      ),
    ).toEqual([]);
  });

  it.each([
    // It knows only the media type that it asked for.
    ['angular-query', ['data as MixedResponse']],
    [
      'angular',
      [
        "event.body as MixedResponse, event.headers.get('content-type')",
        "response.body as MixedResponse, response.headers.get('content-type')",
      ],
    ],
  ] as const)('tells the media type in %s', async (client, calls) => {
    await generate(mixed, { client });
    const source = await readFile(path.join(workspace, 'client.ts'), 'utf8');

    for (const call of calls) {
      expect(source).toContain(`deserializeReadXResponse(${call})`);
    }
  });

  const read = async (
    options: Record<string, unknown>,
    respond: () => unknown,
  ): Promise<unknown> => {
    vi.stubGlobal('fetch', () => Promise.resolve(respond()));
    const { readX } = await dynamicImport<{
      readX: (options: object) => Promise<{ data: unknown }>;
    }>('./client.ts', workspace, false);
    const response = await readX(options);
    return response.data;
  };

  type Read = (type: string, data: unknown) => Promise<unknown>;
  const readFetch: Read = (type, data) =>
    read(
      {},
      () =>
        new Response(data as string, {
          headers: { 'content-type': type },
        }),
    );
  // An adapter may return the headers with any casing.
  const readAxios: Read = (type, data) =>
    read(
      {
        adapter: (config: unknown) =>
          Promise.resolve({
            data,
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': type },
            config,
          }),
      },
      () => undefined,
    );

  const readers: { name: string; output: OutputOptions; send: Read }[] = [
    { name: 'the fetch client', output: { client: 'fetch' }, send: readFetch },
    {
      name: 'the shared fetch runtime',
      output: {
        client: 'fetch',
        override: { fetch: { runtimeImplementationStyle: 'shared' } },
      },
      send: readFetch,
    },
    {
      name: 'a fetch mutator that returns the headers',
      output: {
        client: 'fetch',
        override: { mutator: { path: './mutator.ts', name: 'send' } },
      },
      send: readFetch,
    },
    {
      name: 'a fetch mutator that returns the headers as an object',
      output: {
        client: 'fetch',
        override: {
          mutator: { path: './mutator.ts', name: 'sendSerialized' },
          fetch: { serializeResponseHeaders: true },
        },
      },
      send: readFetch,
    },
    {
      name: 'the axios request',
      output: { client: 'react-query', httpClient: 'axios' },
      send: readAxios,
    },
  ];

  it.each(readers)(
    'converts a JSON body by its own media type in $name',
    async ({ output, send }) => {
      await generate(spec(readable), output);
      const json = JSON.stringify({ createdAt: iso });
      const problem = JSON.stringify({ failedAt: iso });

      expect(await send('Application/JSON; charset=utf-8', json)).toStrictEqual(
        { createdAt: date },
      );
      expect(await send('application/problem+json', problem)).toStrictEqual({
        failedAt: date,
      });
      // Not a declared media type.
      expect(await send('application/vnd.x+json', json)).toStrictEqual({
        createdAt: iso,
      });
    },
  );

  it.each(readers)(
    'adds no property to a body of another shape in $name',
    async ({ output, send }) => {
      await generate(
        spec({
          'application/json': object({ createdAt: at }, ['createdAt']),
          'text/plain': { type: 'string' },
        }),
        output,
      );

      expect(await send('application/json', '{"a":1}')).toStrictEqual({ a: 1 });
    },
  );

  it.each(readers)(
    'converts media types that differ only by a parameter in $name',
    async ({ output, send }) => {
      await generate(
        spec({
          'application/json;profile=a': object({ createdAt: at }, [
            'createdAt',
          ]),
          'application/json;profile=b': object({ failedAt: at }, ['failedAt']),
        }),
        output,
      );

      expect(
        await send(
          'application/json;profile=b',
          JSON.stringify({ failedAt: iso }),
        ),
      ).toStrictEqual({ failedAt: date });
    },
  );

  it.each(readers)(
    'converts no root date that a parameter tells from a string in $name',
    async ({ output, send }) => {
      await generate(
        spec({
          'application/json;profile=a': at,
          'application/json;profile=b': { type: 'string' },
        }),
        output,
      );

      expect(await send('application/json;profile=b', '"hello"')).toBe('hello');
    },
  );

  it.each(readers.slice(0, 2))(
    'reads a response without headers in $name',
    async ({ output }) => {
      await generate(
        spec({
          'application/json': object({ createdAt: at }),
          'application/problem+json': object({ failedAt: at }),
        }),
        output,
      );
      const text = JSON.stringify({ failedAt: iso });

      expect(
        await read({}, () => ({
          ok: true,
          status: 200,
          text: () => Promise.resolve(text),
        })),
      ).toEqual({ failedAt: date });
    },
  );

  it('does not take the requested media type for the received one in angular-query', async () => {
    await generate(
      spec({
        'application/json': object({ createdAt: at, when: at }),
        'application/problem+json': object({
          failedAt: at,
          when: { type: 'string' },
        }),
      }),
      { client: 'angular-query' },
    );
    const source = await readFile(path.join(workspace, 'client.ts'), 'utf8');
    const [helper] =
      /^const deserializeReadXResponse = [^]*?^};$/m.exec(source) ?? [];
    const [, call] =
      /map\(\(data\) => (deserializeReadXResponse\(.*?\))\)/.exec(source) ?? [];
    await writeFile(
      path.join(workspace, 'convert.ts'),
      `type MixedResponse = any; type MixedResponseOne = any; type MixedResponseTwo = any;
${helper}
export const convert = (data: unknown, $accept: string) => ${call};`,
    );
    const { convert } = await dynamicImport<{
      convert: (data: unknown, accept: string) => unknown;
    }>('./convert.ts', workspace, false);

    expect(
      convert(
        { failedAt: iso, when: 'maintenance window' },
        'application/json',
      ),
    ).toEqual({ failedAt: date, when: 'maintenance window' });
  });

  it('leaves the binary and text bodies of the axios request alone', async () => {
    await generate(
      spec({
        'application/json': object({ createdAt: at }, ['createdAt']),
        ...file,
      }),
      { client: 'react-query', httpClient: 'axios' },
    );

    for (const binary of [new ArrayBuffer(2), new Uint8Array(2)]) {
      const keys = Reflect.ownKeys(binary);
      expect(await readAxios('application/octet-stream', binary)).toBe(binary);
      expect(Reflect.ownKeys(binary)).toEqual(keys);
    }
  });

  it('tells a text body from a root date in the axios request', async () => {
    await generate(
      spec({ 'application/json': at, 'text/plain': { type: 'string' } }),
      { client: 'react-query', httpClient: 'axios' },
    );

    expect(await readAxios('application/json', JSON.stringify(iso))).toEqual(
      date,
    );
    expect(await readAxios('text/plain', 'hello')).toBe('hello');
  });
});
