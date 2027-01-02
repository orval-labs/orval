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
export const useSend = () => <T>(url: string, init: RequestInit) => send<T>(url, init);
type Schema = { parse: (data: unknown) => unknown };
export const validate = async <T>(url: string, { schema, ...init }: RequestInit & { schema: Schema }) => {
  const res = await send<{ data: unknown }>(url, init);
  return { ...res, data: schema.parse(res.data) } as T;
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

  const check = () =>
    typeCheck(
      { 'client.ts': undefined },
      {
        cwd: workspace,
        compilerOptions: {
          strict: true,
          noUnusedLocals: true,
          noUncheckedIndexedAccess: true,
          skipLibCheck: true,
          types: ['node'],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          target: 'ES2022',
          allowSyntheticDefaultImports: true,
          experimentalDecorators: true,
        },
      },
    );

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

    expect(check()).toEqual([]);
  });

  it('compiles for media types that differ only by a parameter', async () => {
    await generate(
      spec({
        'application/json;profile=a': object({ createdAt: at }),
        'application/json;profile=b': object({ failedAt: at }),
        'text/plain': { type: 'string' },
      }),
      { client: 'fetch' },
    );

    expect(check()).toEqual([]);
  });

  it.each([
    ['angular-query', ['data as MixedResponse, $contentType']],
    // It dispatches on the media type that it asked for.
    ['angular', ['data as MixedResponse, accept']],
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

  type Read = (type: string | undefined, data: unknown) => Promise<unknown>;
  const readFetch: Read = (type, data) =>
    read({}, () => {
      const response = new Response(data as string);
      response.headers.delete('content-type');
      if (type) response.headers.set('content-type', type);
      return response;
    });
  // An adapter may return the headers with any casing.
  const readAxios: Read = (type, data) =>
    read(
      {
        adapter: (config: unknown) =>
          Promise.resolve({
            data,
            status: 200,
            statusText: 'OK',
            headers: type ? { 'Content-Type': type } : {},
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

  const text: OpenApiSchemaObject = { type: 'string' };
  // Each type rejects a body of the other one, and one that it did not convert.
  const first = object({ when: at, detail: text, a: text }, [
    'when',
    'detail',
    'a',
  ]);
  const second = object({ when: text, detail: at, b: text }, [
    'when',
    'detail',
    'b',
  ]);
  const firstBody = { when: iso, detail: iso, a: 'a' };
  const secondBody = { when: iso, detail: iso, b: 'b' };
  const firstConverted = { ...firstBody, when: date };
  const secondConverted = { ...secondBody, detail: date };
  const twoTypes = spec({
    'application/json': first,
    'application/problem+json': second,
  });
  const twoProfiles = spec({
    'application/json;profile=a': first,
    'application/json; Profile="B"; charset=utf-8': second,
  });

  const zod = ({ override, ...output }: OutputOptions): OutputOptions => ({
    ...output,
    schemas: { path: './model', type: 'zod' },
    override: {
      ...override,
      fetch: { ...override?.fetch, runtimeValidation: true },
    },
  });
  const validated = [
    ...readers,
    ...readers.slice(0, 2).map(({ name, output, send }) => ({
      name: `${name} with runtime validation`,
      output: zod(output),
      send,
    })),
  ];

  it.each(validated)(
    'tells media types apart by a parameter in $name',
    async ({ output, send }) => {
      await generate(twoProfiles, output);

      for (const type of [
        'application/json;profile=a',
        'Application/JSON; charset=utf-8; Profile="A"',
        // Without the parameter the first type applies.
        'application/json; charset=utf-8',
      ]) {
        expect(await send(type, JSON.stringify(firstBody))).toStrictEqual(
          firstConverted,
        );
      }
      expect(
        await send(
          'application/json; version=1; profile=b',
          JSON.stringify(secondBody),
        ),
      ).toStrictEqual(secondConverted);
    },
  );

  it.each(readers)(
    'converts a body without a media type as the first JSON type in $name',
    async ({ output, send }) => {
      await generate(twoTypes, output);

      expect(await send(undefined, JSON.stringify(firstBody))).toStrictEqual(
        firstConverted,
      );
    },
  );

  // Node labels a string body `text/plain;charset=UTF-8`.
  it.each(readers.slice(0, 3))(
    'converts a mocked JSON body without headers as the first JSON type in $name',
    async ({ output }) => {
      await generate(twoTypes, output);

      expect(
        await read({}, () => new Response(JSON.stringify(firstBody))),
      ).toStrictEqual(firstConverted);
    },
  );

  it('gives a fetch mutator a schema that accepts the first JSON type', async () => {
    await generate(
      twoTypes,
      zod({
        client: 'fetch',
        override: {
          mutator: { path: './mutator.ts', name: 'validate' },
          includeSchemaInArguments: true,
        },
      }),
    );

    expect(check()).toEqual([]);
    expect(
      await readFetch('application/json', JSON.stringify(firstBody)),
    ).toStrictEqual(firstConverted);
  });

  it.each<[string, OutputOptions]>([
    ['typescript', {}],
    ['zod', { schemas: { path: './model', type: 'zod' } }],
  ])(
    'converts the first JSON type in httpResource with %s schemas',
    async (_, output) => {
      await generate(twoTypes, {
        ...output,
        client: 'angular',
        override: {
          angular: { retrievalClient: 'httpResource', runtimeValidation: true },
        },
      });
      // Angular needs an injector, and `parse` does not.
      await writeFile(
        path.join(workspace, 'http.ts'),
        `export class HttpHeaders {}
export const httpResource = (_: unknown, options: unknown) => options;`,
      );
      const client = path.join(workspace, 'client.ts');
      const source = await readFile(client, 'utf8');
      await writeFile(
        client,
        source.replaceAll("'@angular/common/http'", "'./http'"),
      );
      const { readXResource } = await dynamicImport<{
        readXResource: () => { parse: (raw: unknown) => unknown };
      }>('./client.ts', workspace, false);

      expect(readXResource().parse({ ...firstBody })).toStrictEqual(
        firstConverted,
      );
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
      const json = JSON.stringify({ createdAt: iso });

      expect(
        await read({}, () => ({
          ok: true,
          status: 200,
          text: () => Promise.resolve(json),
        })),
      ).toEqual({ createdAt: date });
    },
  );

  it.each(
    readers.slice(0, 3).flatMap((reader) =>
      ['application/x-ndjson', 'application/jsonl'].map((type) => ({
        ...reader,
        type,
      })),
    ),
  )(
    'converts a JSON body declared beside $type in $name',
    async ({ output, send, type }) => {
      const event = object({ createdAt: at }, ['createdAt']);
      await generate(
        spec({ 'application/json': event, [type]: event }),
        output,
      );
      const json = JSON.stringify({ createdAt: iso });

      expect(check()).toEqual([]);
      expect(await send('application/json', json)).toStrictEqual({
        createdAt: date,
      });
    },
  );

  it.each(
    (['inline', 'shared'] as const).flatMap((style) =>
      [undefined, 'send', 'useSend'].flatMap((name) =>
        [true, false].flatMap((envelope) =>
          (['typescript', 'zod'] as const).map((schemas) => ({
            style,
            name,
            envelope,
            schemas,
          })),
        ),
      ),
    ),
  )(
    'compiles for JSON beside JSON Lines with the $style runtime, mutator $name, envelope $envelope and $schemas schemas',
    async ({ style, name, envelope, schemas }) => {
      const event = object({ createdAt: at }, ['createdAt']);
      await generate(
        spec({ 'application/json': event, 'application/jsonl': event }),
        {
          client: 'fetch',
          schemas: { path: './model', type: schemas },
          override: {
            ...(name ? { mutator: { path: './mutator.ts', name } } : {}),
            fetch: {
              runtimeImplementationStyle: style,
              includeHttpResponseReturnType: envelope,
            },
          },
        },
      );

      expect(check()).toEqual([]);
    },
  );

  it('keeps the stream that a fetch mutator returns beside JSON', async () => {
    const event = object({ createdAt: at }, ['createdAt']);
    await writeFile(
      path.join(workspace, 'stream-mutator.ts'),
      `export const sendStream = async <T>(url: string, init: RequestInit) => {
  const res = await fetch(url, init);
  return { status: res.status, headers: res.headers, stream: res } as T;
};`,
    );
    await generate(
      spec({ 'application/json': event, 'application/jsonl': event }),
      {
        client: 'fetch',
        override: {
          mutator: { path: './stream-mutator.ts', name: 'sendStream' },
        },
      },
    );
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}\n')));
    const { readX } = await dynamicImport<{ readX: () => Promise<object> }>(
      './client.ts',
      workspace,
      false,
    );

    expect(Object.keys(await readX())).toEqual(['status', 'headers', 'stream']);
  });

  // The shared runtime does not call a hook mutator.
  it.each([
    { style: 'inline', name: 'sendRaw' },
    { style: 'inline', name: 'useSendRaw' },
    { style: 'shared', name: 'sendRaw' },
  ] as const)(
    'returns the bare stream of the mutator $name untouched with the $style runtime',
    async ({ style, name }) => {
      // `Response.url` has only a getter, so converting it throws.
      const event = object({ url: at }, ['url']);
      await writeFile(
        path.join(workspace, 'raw-mutator.ts'),
        `export const sendRaw = async <T>(url: string, init: RequestInit) => {
  const res = await fetch(url, init);
  return (res.headers.get('content-type') === 'application/jsonl' ? res : await res.json()) as T;
};
export const useSendRaw = () => sendRaw;`,
      );
      await generate(
        spec({ 'application/json': event, 'application/jsonl': event }),
        {
          client: 'fetch',
          override: {
            mutator: { path: './raw-mutator.ts', name },
            fetch: {
              runtimeImplementationStyle: style,
              includeHttpResponseReturnType: false,
            },
          },
        },
      );
      const respond = (type: string) => {
        const response = new Response(JSON.stringify({ url: iso }), {
          headers: { 'Content-Type': type },
        });
        Object.defineProperty(response, 'url', { get: () => iso });
        vi.stubGlobal('fetch', () => Promise.resolve(response));
        return response;
      };
      const client = await dynamicImport<
        Record<string, () => Promise<unknown>>
      >('./client.ts', workspace, false);
      const readX =
        name === 'sendRaw'
          ? client.readX
          : (client.useReadXHook() as unknown as () => Promise<unknown>);

      expect(check()).toEqual([]);
      const stream = respond('application/jsonl');
      expect(await readX()).toBe(stream);
      respond('application/json');
      expect(await readX()).toStrictEqual({ url: date });
    },
  );

  it.each(readers.slice(0, 2))(
    'leaves the lines of a stream declared beside JSON alone in $name',
    async ({ output }) => {
      const event = object({ createdAt: at }, ['createdAt']);
      await generate(
        spec({ 'application/json': event, 'application/jsonl': event }),
        output,
      );
      const line = JSON.stringify({ createdAt: iso });
      vi.stubGlobal('fetch', () =>
        Promise.resolve(
          new Response(`${line}\n${line}\n`, {
            headers: { 'Content-Type': 'application/jsonl' },
          }),
        ),
      );
      const { readX } = await dynamicImport<{
        readX: () => Promise<{ stream: AsyncIterable<unknown> }>;
      }>('./client.ts', workspace, false);

      const entries: unknown[] = [];
      for await (const entry of (await readX()).stream) entries.push(entry);
      expect(entries).toStrictEqual([{ createdAt: iso }, { createdAt: iso }]);
    },
  );

  it('does not take the requested media type for the received one in angular-query', async () => {
    await generate(twoTypes, { client: 'angular-query' });
    const source = await readFile(path.join(workspace, 'client.ts'), 'utf8');
    const [helper] =
      /^const deserializeReadXResponse = [^]*?^};$/m.exec(source) ?? [];
    const [, convertBody] =
      /map\(\(\{ headers, body: data \}\) => \{([^]*?)\}\)\)/.exec(source) ??
      [];
    expect(source).toContain("observe: 'response'");
    await writeFile(
      path.join(workspace, 'convert.ts'),
      `type MixedResponse = any; type MixedResponseOne = any; type MixedResponseTwo = any;
${helper}
export function convert(data: unknown, $accept: string, receivedType?: string) {
  const headers = new Headers(receivedType ? { 'Content-Type': receivedType } : {});
  ${convertBody}
}`,
    );
    const { convert } = await dynamicImport<{
      convert: (
        data: unknown,
        accept: string,
        receivedType?: string,
      ) => unknown;
    }>('./convert.ts', workspace, false);
    expect(
      convert({ ...firstBody }, 'application/problem+json', 'application/json'),
    ).toStrictEqual(firstConverted);
    expect(
      convert(
        { ...secondBody },
        'application/json',
        'Application/Problem+JSON; charset=utf-8',
      ),
    ).toStrictEqual(secondConverted);
    expect(
      convert({ ...secondBody }, 'application/problem+json'),
    ).toStrictEqual(secondConverted);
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
