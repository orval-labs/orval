import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import type { OpenApiDocument, OutputOptions } from '@orval/core';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import {
  type TypeCheckDiagnostic,
  typeCheckDiagnostics,
} from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (name: string) => ({ 'application/json': { schema: ref(name) } });
const ok = (content: object) => ({ 200: { description: 'OK', content } });
const binary = { type: 'string', format: 'binary' };
// An enum becomes a type and a constant, so it shadows both uses of a built-in.
const letters = { type: 'string', enum: ['a', 'b'] };

const createSpec = (
  paths: object,
  schemas: object,
  components: object = {},
): OpenApiDocument => ({
  openapi: '3.1.0',
  info: { title: 'Globals', version: '1.0.0' },
  paths: paths as OpenApiDocument['paths'],
  components: { schemas, ...components } as OpenApiDocument['components'],
});

const SPEC = createSpec(
  {
    '/promises': {
      get: {
        operationId: 'listPromises',
        tags: ['json'],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer' } },
          { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
        ],
        responses: ok(json('Promise')),
      },
      post: {
        operationId: 'createPromise',
        tags: ['json'],
        requestBody: { required: true, content: json('Record') },
        responses: ok(json('Totals')),
      },
    },
    // Imports the models of these names next to the code that uses the built-ins.
    '/globals': {
      get: {
        operationId: 'listGlobals',
        tags: ['json', 'file', 'lines', 'stream'],
        parameters: [
          {
            name: 'letters',
            in: 'query',
            schema: { type: 'array', items: ref('Partial') },
          },
          {
            name: 'filter',
            in: 'query',
            style: 'deepObject',
            explode: true,
            schema: {
              type: 'object',
              properties: {
                dates: {
                  type: 'array',
                  items: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        ],
        responses: ok(json('Response')),
      },
      put: {
        operationId: 'globalThis',
        tags: ['json', 'file', 'lines', 'stream'],
        requestBody: { required: true, content: json('Totals') },
        responses: ok(json('Array')),
      },
    },
    '/files': {
      get: {
        operationId: 'getFile',
        tags: ['file'],
        responses: ok({ 'application/octet-stream': { schema: binary } }),
      },
      post: {
        operationId: 'uploadFile',
        tags: ['file'],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file', 'note'],
                properties: {
                  file: binary,
                  note: { type: 'string' },
                  totals: ref('Totals'),
                },
              },
              encoding: {
                note: { contentType: 'text/plain' },
                totals: { contentType: 'application/json' },
              },
            },
          },
        },
        responses: ok(json('Blob')),
      },
    },
    '/uploads': {
      post: {
        operationId: 'uploadAny',
        tags: ['file'],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                oneOf: [
                  {
                    type: 'object',
                    properties: {
                      cover: binary,
                      pages: { type: 'array', items: binary },
                    },
                  },
                  { type: 'object', properties: { totals: ref('Totals') } },
                ],
              },
              encoding: { totals: { contentType: 'application/json' } },
            },
          },
        },
        responses: ok(json('Totals')),
      },
    },
    '/covers': {
      post: {
        operationId: 'uploadCover',
        tags: ['file'],
        requestBody: {
          required: true,
          content: { ...json('Totals'), 'image/png': { schema: binary } },
        },
        responses: ok(json('Totals')),
      },
    },
    '/covers/{globalThis}': {
      put: {
        operationId: 'replaceCover',
        tags: ['file'],
        parameters: [
          {
            name: 'globalThis',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            ...json('Totals'),
            'text/plain': { schema: { type: 'string' } },
            'image/png': { schema: binary },
          },
        },
        responses: ok(json('Totals')),
      },
    },
    '/archive': {
      get: {
        operationId: 'getArchive',
        tags: ['file'],
        responses: {
          ...ok({ 'application/octet-stream': { schema: binary } }),
          204: { description: 'No archive' },
        },
      },
    },
    '/lines': {
      get: {
        operationId: 'streamLines',
        tags: ['lines'],
        responses: ok({ 'application/x-ndjson': { schema: ref('Totals') } }),
      },
    },
    '/events': {
      get: {
        operationId: 'streamEvents',
        tags: ['stream'],
        responses: ok({ 'text/event-stream': { schema: ref('Promise') } }),
      },
    },
  },
  {
    Promise: letters,
    Record: letters,
    Blob: letters,
    File: letters,
    Response: letters,
    Array: letters,
    Partial: letters,
    Totals: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', readOnly: true },
        counts: {
          type: 'object',
          propertyNames: { enum: ['open', 'closed'] },
          additionalProperties: { type: 'integer' },
        },
      },
    },
  },
);

type TestOutput = Omit<OutputOptions, 'target'>;

const query = {
  usePrefetch: true,
  useInvalidate: true,
  mutationInvalidates: [
    { onMutations: ['createPromise'], invalidates: ['listPromises'] },
  ],
};

const withQuery = (
  client: 'react-query' | 'vue-query' | 'svelte-query' | 'solid-query',
  httpClient: 'fetch' | 'axios',
): [string, TestOutput] => [
  `${client}-${httpClient}`,
  { client, httpClient, override: { query } },
];

const CLIENTS: [name: string, output: TestOutput, tags?: string[]][] = [
  ['axios', { client: 'axios' }],
  ['axios-functions', { client: 'axios-functions' }],
  ['fetch-headers', { client: 'fetch', headers: true }],
  ['fetch-dates', { client: 'fetch', override: { useDates: true } }],
  [
    'fetch-shared',
    {
      client: 'fetch',
      override: { fetch: { runtimeImplementationStyle: 'shared' } },
    },
  ],
  [
    'fetch-return-errors',
    {
      client: 'fetch',
      override: {
        fetch: { runtimeImplementationStyle: 'shared', returnErrors: true },
      },
    },
  ],
  ['fetch-factory', { client: 'fetch', factoryMethods: {} }],
  ['fetch-mock', { client: 'fetch', mock: true }],
  ['ky', { client: 'fetch', httpClient: 'ky' }, ['json', 'file']],
  withQuery('react-query', 'fetch'),
  withQuery('react-query', 'axios'),
  withQuery('vue-query', 'fetch'),
  withQuery('svelte-query', 'fetch'),
  withQuery('solid-query', 'fetch'),
  [
    'angular-static-headers',
    {
      client: 'angular',
      headers: true,
      override: { requestOptions: { headers: { 'X-App': 'web' } } },
    },
  ],
  [
    'angular-resource',
    {
      client: 'angular',
      override: { angular: { retrievalClient: 'httpResource' } },
    },
  ],
  ['angular-query', { client: 'angular-query', override: { query } }],
  ['swr-fetch', { client: 'swr' }],
  ['swr-axios', { client: 'swr', httpClient: 'axios' }],
  ['solid-start', { client: 'solid-start', headers: true }],
  [
    'solid-start-dates',
    { client: 'solid-start', override: { useDates: true } },
  ],
  ['mcp', { client: 'mcp' }, ['json', 'lines']],
  ['hono', { client: 'hono' }, ['json']],
  [
    'fetch-zod',
    {
      client: 'fetch',
      schemas: { type: 'zod', path: './fetch-zod/model', mode: 'single' },
    },
  ],
];

describe('schemas named like the built-ins (#5001)', () => {
  let workspace: string;

  beforeAll(async () => {
    // Inside `tests`, so that the clients resolve their libraries.
    workspace = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-globals-'),
    );
  });

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const generate = async (
    name: string,
    spec: OpenApiDocument,
    output: TestOutput,
    tags?: string[],
  ): Promise<string> => {
    const options = await normalizeOptions(
      {
        input: { target: spec, ...(tags && { filters: { tags } }) },
        output: { target: `./${name}/client.ts`, ...output },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    return readFile(path.join(workspace, name, 'client.ts'), 'utf8');
  };

  const check = (...files: string[]): TypeCheckDiagnostic[] =>
    typeCheckDiagnostics(
      Object.fromEntries(files.map((file) => [file, undefined])),
      {
        cwd: workspace,
        compilerOptions: {
          strict: true,
          skipLibCheck: true,
          types: ['node'],
          module: 'Preserve',
          moduleResolution: 'Bundler',
          target: 'ES2022',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          experimentalDecorators: true,
          // The MCP SDK nests its own Zod, see `tests/tsconfig.json`.
          paths: { zod: ['../node_modules/zod'] },
        },
      },
    );

  describe('clients', () => {
    let diagnostics: TypeCheckDiagnostic[];

    beforeAll(async () => {
      for (const [name, output, tags] of CLIENTS) {
        await generate(name, SPEC, output, tags);
      }
      const files: string[] = [];
      for (const [name] of CLIENTS) {
        for (const file of [
          'client.ts',
          'server.ts',
          'client.msw.ts',
          'client.faker.ts',
        ]) {
          const exists = await access(path.join(workspace, name, file)).then(
            () => true,
            () => false,
          );
          if (exists) files.push(`${name}/${file}`);
        }
      }
      // One compiler run covers all clients.
      diagnostics = check(...files);
    }, 60_000);

    it.each(CLIENTS)('compiles %s', (name) => {
      expect(
        diagnostics.filter(({ file }) => !file || file.includes(`${name}/`)),
      ).toEqual([]);
    });
  });

  it('qualifies the built-ins of pinia-colada', async () => {
    const client = await generate('pinia', SPEC, { client: 'pinia-colada' });

    expect(client).toContain(
      'TContext extends globalThis.Record<string, unknown> = globalThis.Record<string, never>',
    );
  });

  it('compiles the event stream of a custom mutator', async () => {
    await writeFile(
      path.join(workspace, 'mutator.ts'),
      `export const request = async <T>(url: string, init?: RequestInit): Promise<T> =>
  (await fetch(url, init)) as T;
`,
    );
    const client = await generate(
      'mutator',
      SPEC,
      {
        client: 'fetch',
        override: { mutator: { path: './mutator.ts', name: 'request' } },
      },
      ['stream'],
    );

    expect(client).toContain('request<globalThis.Response>(');
    expect(client).toContain('onOpen?: (response: globalThis.Response) =>');
    expect(check('mutator/client.ts')).toEqual([]);
  });

  it('compiles generic schemas', async () => {
    const generic = {
      $defs: { T: { $dynamicAnchor: 'T', not: {} } },
      type: 'object',
      properties: { items: { type: 'array', items: { $dynamicRef: '#T' } } },
    };
    const bind = (name: string) => ({
      $defs: { T: { $dynamicAnchor: 'T', ...ref('User') } },
      ...ref(name),
    });
    const spec = createSpec(
      {
        '/users': {
          get: {
            operationId: 'listUsers',
            parameters: [
              { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
            ],
            responses: ok(json('Users')),
          },
          post: { operationId: 'createUser', responses: ok(json('Created')) },
        },
      },
      {
        User: { type: 'object', properties: { id: { type: 'string' } } },
        Record: generic,
        Promise: generic,
        Users: bind('Record'),
        Created: bind('Promise'),
      },
    );
    const client = await generate('generic', spec, {
      client: 'fetch',
      headers: true,
    });

    expect(client).toContain('Record<User>');
    expect(client).toContain('Promise<User>');
    expect(check('generic/client.ts')).toEqual([]);
  });

  it('ignores declarations in descriptions', async () => {
    const spec = createSpec(
      {
        '/users': {
          get: { operationId: 'getUser', responses: ok(json('User')) },
        },
      },
      {
        User: {
          type: 'object',
          description: 'Mirrors\nexport type Promise<T> = T;\n',
          properties: { id: { type: 'string' } },
        },
      },
    );
    const client = await generate('description', spec, { client: 'fetch' });

    expect(client).not.toContain('globalThis.Promise<getUserResponse>');
    expect(check('description/client.ts')).toEqual([]);
  });

  it('keeps the text of the user', async () => {
    const header = 'type Loader = () => Promise<Record<string, Blob>>;';
    const value = '((): Record<string, Blob> => ({}))';
    const client = await generate('user-text', SPEC, {
      client: 'fetch',
      mock: true,
      override: {
        header: () => [header],
        mock: { properties: { counts: value } },
      },
    });
    const mocks = await readFile(
      path.join(workspace, 'user-text/client.msw.ts'),
      'utf8',
    ).catch(() => client);

    expect(client).toContain(header);
    expect(mocks).toContain(value);
  });

  it('keeps the code in existing Hono handlers', async () => {
    const output: TestOutput = { client: 'hono', mode: 'split' };
    const file = path.join(workspace, 'handlers/client.handlers.ts');
    const code =
      'const cache: Record<string, Promise<Blob>> = {}; new Blob([]);';

    await generate('handlers', SPEC, output, ['json']);
    const generated = await readFile(file, 'utf8');
    const edited = generated.replace(/(=> \{\n)\n/, `$1${code}\n`);
    expect(edited).toContain(code);
    await writeFile(file, edited);
    await generate('handlers', SPEC, output, ['json']);

    expect(await readFile(file, 'utf8')).toContain(code);
  });

  it('keeps the defaults of binary components next to a schema named Blob', async () => {
    const file = (value: string) => ({
      schema: { ...binary, default: value },
    });
    const generateModels = async (schemaName: string) => {
      const name = `binary-${schemaName}`;
      await mkdir(path.join(workspace, name), { recursive: true });
      const content = {
        'application/octet-stream': file('a'),
        'application/pdf': file('b'),
      };
      const spec = createSpec(
        {
          '/file': {
            post: {
              operationId: 'convertFile',
              requestBody: { $ref: '#/components/requestBodies/Upload' },
              responses: { 200: { $ref: '#/components/responses/Download' } },
            },
          },
          '/letters': {
            get: { operationId: 'getLetters', responses: ok(json(schemaName)) },
          },
        },
        { [schemaName]: letters },
        {
          requestBodies: { Upload: { required: true, content } },
          responses: { Download: { description: 'OK', content } },
        },
      );
      const client = await generate(name, spec, {
        client: 'fetch',
        schemas: { type: 'zod', path: `./${name}/model`, mode: 'single' },
      });
      const models = await readFile(
        path.join(workspace, name, 'model/index.zod.ts'),
        'utf8',
      );
      expect(check(`${name}/client.ts`)).toEqual([]);
      return `${client}\n${models}`
        .replaceAll('globalThis.Blob', '<binary>')
        .replaceAll(schemaName, '<letters>')
        .replaceAll('Blob', '<binary>');
    };

    expect(await generateModels('Blob')).toBe(await generateModels('Kind'));
  });

  describe('binary response component named Blob', () => {
    const generateDownload = (
      directory: string,
      output: TestOutput,
      media: object = { schema: binary },
    ) => {
      const download = { $ref: '#/components/responses/Blob' };
      const spec = createSpec(
        {
          '/file': {
            get: {
              operationId: 'getFile',
              responses: { 200: download, 204: { description: 'No file' } },
            },
          },
          '/copy': {
            get: { operationId: 'getCopy', responses: { 200: download } },
          },
        },
        {},
        {
          responses: {
            Blob: {
              description: 'OK',
              content: { 'application/octet-stream': media },
            },
          },
        },
      );
      return generate(directory, spec, {
        ...output,
        override: {
          ...output.override,
          components: { responses: { suffix: '' } },
        },
      });
    };

    it.each(['httpClient', 'httpResource', 'both'] as const)(
      'keeps the angular %s methods without an accept parameter',
      async (retrievalClient) => {
        const name = `download-${retrievalClient}`;
        const client = await generateDownload(name, {
          client: 'angular',
          override: { angular: { retrievalClient } },
        });
        const files = [`${name}/client.ts`];
        let resource = client;
        if (retrievalClient === 'both') {
          files.push(`${name}/client.resource.ts`);
          resource = await readFile(path.join(workspace, files[1]), 'utf8');
        }

        expect(client).not.toContain('GetFileAccept');
        if (retrievalClient !== 'httpResource') {
          expect(client).toContain('getCopy( options?');
        }
        if (retrievalClient !== 'httpClient') {
          expect(resource).not.toContain('GetFileAccept');
          expect(resource).toContain(
            'httpResource.arrayBuffer<ArrayBuffer | void>',
          );
        }
        expect(check(...files)).toEqual([]);
      },
    );

    it.each([
      ['200', '201'],
      ['201', '200'],
    ])(
      'reads the component as %s and an inline file as %s as one type',
      async (component, inline) => {
        const files = {
          [component]: { $ref: '#/components/responses/Blob' },
          [inline]: {
            description: 'OK',
            content: { 'application/octet-stream': { schema: binary } },
          },
        };
        const spec = createSpec(
          {
            '/file': {
              get: {
                operationId: 'getFile',
                responses: { ...files, 204: { description: 'No file' } },
              },
            },
            '/copy': { get: { operationId: 'getCopy', responses: files } },
          },
          {},
          { responses: { Blob: files[inline] } },
        );
        const generateAngular = (
          retrievalClient: 'httpClient' | 'httpResource',
        ) =>
          generate(`files-${retrievalClient}-${component}`, spec, {
            client: 'angular',
            override: {
              angular: { retrievalClient },
              components: { responses: { suffix: '' } },
            },
          });

        expect(await generateAngular('httpResource')).toContain(
          'httpResource.arrayBuffer<ArrayBuffer | void>',
        );
        expect(await generateAngular('httpClient')).toContain(
          'getCopy( options?',
        );
        expect(
          check(
            `files-httpResource-${component}/client.ts`,
            `files-httpClient-${component}/client.ts`,
          ),
        ).toEqual([]);
      },
    );

    it('mocks the file when the component has no schema', async () => {
      await generateDownload(
        'download-mock',
        { client: 'fetch', mock: true },
        {},
      );
      const file = 'download-mock/client.msw.ts';

      expect(await readFile(path.join(workspace, file), 'utf8')).toContain(
        'new globalThis.Blob([',
      );
      expect(check(file)).toEqual([]);
    });
  });

  it('qualifies Blob in the url-encoded body of a shared schema', async () => {
    const value = {
      anyOf: [binary, { type: 'string', format: 'date-time' }],
    };
    const form = (name: string) => ({
      required: true,
      content: { 'application/x-www-form-urlencoded': { schema: ref(name) } },
    });
    const spec = createSpec(
      {
        '/form': {
          post: {
            operationId: 'sendForm',
            requestBody: form('Form'),
            responses: ok(json('Blob')),
          },
        },
        '/list': {
          post: {
            operationId: 'sendList',
            requestBody: form('List'),
            responses: ok(json('Blob')),
          },
        },
      },
      {
        Blob: letters,
        Form: {
          type: 'object',
          properties: { value, values: { type: 'array', items: value } },
        },
        List: { type: 'array', items: value },
      },
    );
    const client = await generate('url-encoded', spec, {
      client: 'fetch',
      override: { useDates: true },
    });

    expect(client.match(/instanceof globalThis\.Blob/g)).toHaveLength(3);
    expect(check('url-encoded/client.ts')).toEqual([]);
  });

  it.each(['zod', 'valibot', 'effect'] as const)(
    'exports the %s schema of a response component named Blob',
    async (type) => {
      const name = `response-${type}`;
      await mkdir(path.join(workspace, name), { recursive: true });
      const spec = createSpec(
        {
          '/blob': {
            get: {
              operationId: 'getBlob',
              responses: { 200: { $ref: '#/components/responses/Blob' } },
            },
          },
        },
        {},
        {
          responses: {
            Blob: {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { sha: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      );
      await generate(name, spec, {
        client: 'fetch',
        schemas: { type, path: `./${name}/model` },
        override: { components: { responses: { suffix: '' } } },
      });

      expect(check(`${name}/client.ts`)).toEqual([]);
    },
  );
});
