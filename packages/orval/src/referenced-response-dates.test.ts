import { mkdtemp, rm } from 'node:fs/promises';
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
): OpenApiSchemaObject => ({ type: 'object', properties });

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

const mixed = spec({
  'application/json': object({
    createdAt: at,
    // An inline enum has a type of its own to import.
    status: { type: 'string', enum: ['open', 'closed'] },
  }),
  'application/problem+json': object({ failedAt: at }),
  'application/xml': object({ label: { type: 'string' } }),
  'text/plain': { type: 'string' },
  'application/octet-stream': { type: 'string', format: 'binary' },
});

const iso = '2026-11-25T12:00:00.000Z';
const date = new Date(iso);

describe('useDatesTransform - referenced response with several media types', () => {
  let workspace: string;

  beforeEach(async () => {
    // Inside `tests`, where the generated imports resolve.
    workspace = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-dates-'),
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

  const body = { createdAt: iso, failedAt: iso };
  const asJson = { createdAt: date, failedAt: iso };
  const asProblem = { createdAt: iso, failedAt: date };

  it.each([
    { style: 'inline', problem: asProblem },
    // The shared runtime does not pass the content type on.
    { style: 'shared', problem: asJson },
  ] as const)(
    'converts only the JSON bodies of the $style fetch client',
    async ({ style, problem }) => {
      await generate(mixed, {
        client: 'fetch',
        override: { fetch: { runtimeImplementationStyle: style } },
      });
      const { readX } = await dynamicImport<{
        readX: () => Promise<{ data: unknown }>;
      }>('./client.ts', workspace, false);
      const read = async (type: string, text: string) => {
        const headers = { 'content-type': type };
        vi.stubGlobal('fetch', () =>
          Promise.resolve(new Response(text, { headers })),
        );
        return (await readX()).data;
      };

      const json = JSON.stringify(body);
      expect(await read('application/json; charset=utf-8', json)).toEqual(
        asJson,
      );
      expect(await read('application/problem+json', json)).toEqual(problem);
      expect(await read('application/octet-stream', iso)).toBeInstanceOf(Blob);
    },
  );

  const axiosReader = async (target: OpenApiDocument) => {
    await generate(target, { client: 'react-query', httpClient: 'axios' });
    const { readX } = await dynamicImport<{
      readX: (options: {
        adapter: (config: unknown) => Promise<unknown>;
      }) => Promise<{ data: unknown }>;
    }>('./client.ts', workspace, false);
    return async (type: string, data: string) => {
      const response = await readX({
        adapter: (config) =>
          Promise.resolve({
            data,
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': type },
            config,
          }),
      });
      return response.data;
    };
  };

  it('converts only the JSON bodies of the axios request', async () => {
    const read = await axiosReader(mixed);
    const json = JSON.stringify(body);

    expect(await read('application/json', json)).toEqual(asJson);
    expect(await read('application/problem+json', json)).toEqual(asProblem);
    expect(await read('text/plain', iso)).toBe(iso);
    expect(await read('application/xml', '<x/>')).toBe('<x/>');
  });

  it('tells a text body from a root date in the axios request', async () => {
    const read = await axiosReader(
      spec({ 'application/json': at, 'text/plain': { type: 'string' } }),
    );

    expect(await read('application/json', JSON.stringify(iso))).toEqual(date);
    expect(await read('text/plain', 'hello')).toBe('hello');
  });
});
