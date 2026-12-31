import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  defineSchemaExtension,
  noopReporter,
  type OutputOptions,
  withReporter,
} from '@orval/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generate } from './generate';

const testsDirectory = path.resolve(import.meta.dirname, '../../../tests');
// One more than a number can hold exactly.
const LARGE = '9007199254740993';

type Schemas = Record<
  string,
  {
    parse: (input: unknown) => Record<string, unknown>;
    safeParse: (input: unknown) => { success: boolean };
  }
>;
interface Message {
  id?: number;
  result?: { tools?: unknown[]; isError?: boolean };
}
interface Transport {
  onmessage?: (message: Message) => void;
  start: () => Promise<void>;
  send: (message: object) => Promise<void>;
}

const load = (...file: string[]): Promise<unknown> =>
  import(/* @vite-ignore */ pathToFileURL(path.join(...file)).href);

const INT64 = { type: 'integer', format: 'int64' };
const spec = {
  openapi: '3.1.0',
  info: { title: 'Pets', version: '1.0.0' },
  paths: {
    '/pets/{pid}': {
      put: {
        operationId: 'savePet',
        parameters: [
          { name: 'pid', in: 'path', required: true, schema: INT64 },
          { name: 'after', in: 'query', schema: INT64 },
          {
            name: 'ids',
            in: 'query',
            schema: { type: 'array', items: INT64 },
          },
          { name: 'X-Owner', in: 'header', schema: INT64 },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
        responses: { 204: { description: 'ok' } },
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['id'],
        properties: {
          id: INT64,
          unsigned: { type: 'integer', format: 'uint64', minimum: 0 },
          numeric: { type: 'number', format: 'int64' },
          nullable: { type: ['integer', 'null'], format: 'int64' },
          limited: { ...INT64, minimum: 2, maximum: 10, multipleOf: 2 },
          exclusive: { ...INT64, exclusiveMinimum: 2, exclusiveMaximum: 10 },
          defaulted: { ...INT64, default: 5 },
          composed: { allOf: [INT64, { ...INT64, minimum: 2 }] },
          settings: {
            type: 'object',
            properties: { size: INT64 },
            default: { size: 7 },
          },
          union: { anyOf: [INT64, { type: 'boolean' }], default: 7 },
          objects: {
            anyOf: [
              { type: 'object', properties: { size: INT64 } },
              { type: 'object', properties: { name: { type: 'string' } } },
            ],
            default: { size: 7 },
          },
          intersection: {
            allOf: [INT64, { ...INT64, minimum: 2 }],
            default: 7,
          },
          merged: {
            allOf: [
              { type: 'object', properties: { key: INT64 } },
              { type: 'object', properties: { Key: { type: 'number' } } },
            ],
          },
          tenths: { ...INT64, multipleOf: 0.1 },
          halves: { ...INT64, multipleOf: 1.5 },
          small: { type: 'integer', format: 'int32' },
          choice: { ...INT64, enum: [1, 2] },
        },
      },
    },
  },
};

describe('mcp inputs with useBigInt (#5163)', () => {
  let root: string;

  beforeAll(async () => {
    // Under `tests/`, so the generated code resolves the MCP SDK and Zod.
    root = await mkdtemp(path.join(testsDirectory, '.orval-mcp-bigint-'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const generateClient = async (
    name: string,
    override: OutputOptions['override'],
    client: 'mcp' | 'zod' = 'mcp',
  ) => {
    await mkdir(path.join(root, name));
    await withReporter(noopReporter, () =>
      generate(
        {
          input: { target: structuredClone(spec) },
          output: {
            target: `./${name}/handlers.ts`,
            client,
            baseUrl: 'http://localhost',
            headers: true,
            override,
          },
        },
        root,
        { throwOnError: true },
      ),
    );
  };

  const check = (files: string[]) =>
    typeCheck(Object.fromEntries(files.map((file) => [file, undefined])), {
      cwd: root,
      compilerOptions: {
        strict: true,
        skipLibCheck: true,
        types: ['node'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
        lib: ['ES2022', 'DOM'],
        // The SDK nests its own Zod.
        paths: { zod: ['../node_modules/zod'] },
      },
    });

  it('does not change the zod client', async () => {
    await generateClient('zod-number', {}, 'zod');
    await generateClient('zod-bigint', { useBigInt: true }, 'zod');
    const [withNumbers, withBigInts] = await Promise.all(
      ['zod-number', 'zod-bigint'].map((name) =>
        readFile(path.join(root, name, 'handlers.ts'), 'utf8'),
      ),
    );

    expect(withBigInts).toBe(withNumbers);
  });

  it('gives a `bigint` to the refinements of `schemaExtension`', async () => {
    await generateClient('extension', {
      useBigInt: true,
      zod: {
        schemaExtension: [
          defineSchemaExtension({
            type: 'integer',
            format: 'int64',
            validatorsGenerator: () => ({
              callable: (value) => typeof value === 'bigint',
              bindings: null,
            }),
          }),
        ],
      },
    });
    const schemas = (await load(
      root,
      'extension/tool-schemas.zod.ts',
    )) as Schemas;

    expect(
      schemas.SavePetInput.parse({
        pathParams: { pid: 1 },
        queryParams: {},
        headerParams: {},
        bodyParams: { id: 1 },
      }),
    ).toMatchObject({ pathParams: { pid: 1n } });
  });

  it('rejects a fraction in a property that is renamed to a `bigint`', async () => {
    await generateClient('renamed', {
      useBigInt: true,
      namingConvention: { properties: 'camelCase' },
    });
    const schemas = (await load(
      root,
      'renamed/tool-schemas.zod.ts',
    )) as Schemas;
    const accepts = (merged: object) =>
      schemas.SavePetInput.safeParse({
        pathParams: { pid: 1 },
        queryParams: {},
        headerParams: {},
        bodyParams: { id: 1, merged },
      }).success;

    expect(accepts({ key: 1, Key: 1 })).toBe(true);
    expect(accepts({ key: 1, Key: 1.5 })).toBe(false);
  });

  describe.each<[string, OutputOptions['override']]>([
    ['zod-4', {}],
    ['zod-4-strict', { zod: { strict: { body: true } } }],
    ['zod-4-coerce', { zod: { coerce: { body: true, param: true } } }],
    ['zod-mini', { zod: { variant: 'mini' } }],
  ])('a %s server', (name, override) => {
    let schemas: Schemas;

    beforeAll(async () => {
      await generateClient(name, { useBigInt: true, ...override });
      schemas = (await load(root, name, 'tool-schemas.zod.ts')) as Schemas;
    });

    const input = (pet: object) => ({
      pathParams: { pid: 1 },
      queryParams: {},
      headerParams: {},
      bodyParams: { id: 1, ...pet },
    });
    const parsePet = (pet: object) =>
      schemas.SavePetInput.parse(input(pet)).bodyParams;
    const accepts = (pet: object) =>
      schemas.SavePetInput.safeParse(input(pet)).success;

    it('compiles', () => {
      // The types of the MCP SDK do not take the schemas of Zod Mini.
      const files =
        name === 'zod-mini'
          ? ['tool-schemas.zod.ts']
          : ['handlers.ts', 'server.ts'];
      expect(check(files.map((file) => `${name}/${file}`))).toEqual([]);
    });

    it('converts to JSON Schema', async () => {
      const { toJSONSchema } = (await load(
        testsDirectory,
        'node_modules/zod/index.js',
      )) as { toJSONSchema: (schema: unknown, options: object) => object };

      expect(toJSONSchema(schemas.SavePetInput, { io: 'input' })).toMatchObject(
        {
          properties: {
            pathParams: {
              properties: {
                pid: {
                  anyOf: [
                    { type: 'string', pattern: String.raw`^-?\d+$` },
                    { type: 'integer' },
                  ],
                },
              },
            },
            bodyParams: {
              properties: {
                limited: { anyOf: [{}, { type: 'integer', minimum: 2 }] },
                defaulted: { default: 5 },
              },
            },
          },
        },
      );
    });

    it('takes a number or a string of digits', () => {
      expect(
        parsePet({
          id: LARGE,
          unsigned: '18446744073709551615',
          numeric: -3,
          nullable: null,
          composed: LARGE,
          settings: { size: LARGE },
          small: 4,
          choice: 2,
        }),
      ).toEqual({
        id: 9007199254740993n,
        unsigned: 18446744073709551615n,
        numeric: -3n,
        nullable: null,
        defaulted: 5n,
        union: 7n,
        objects: { size: 7n },
        intersection: 7n,
        composed: 9007199254740993n,
        settings: { size: 9007199254740993n },
        small: 4,
        choice: 2,
      });
    });

    it('converts defaults', () => {
      expect(parsePet({})).toEqual({
        id: 1n,
        defaulted: 5n,
        union: 7n,
        objects: { size: 7n },
        intersection: 7n,
        settings: { size: 7n },
      });
    });

    it.each(['one', '1.5', 1.5])('rejects %j', (id) => {
      expect(accepts({ id })).toBe(false);
    });

    // `coerce` turns both into 0, as it does for any other integer.
    it.skipIf(name === 'zod-4-coerce').each(['', null])('rejects %j', (id) => {
      expect(accepts({ id })).toBe(false);
    });

    it.each([
      ['limited', [2, 10], [0, 12, 5]],
      ['exclusive', [3, 9], [2, 10]],
      ['unsigned', [0], [-1]],
      ['composed', [2], [1]],
      ['tenths', [1, 3], []],
      ['halves', [3, '9007199254740993'], [1, '9007199254740995']],
    ])('checks the limits of %s', (key, valid, invalid) => {
      for (const value of valid) {
        expect(accepts({ [key]: value })).toBe(true);
        expect(accepts({ [key]: String(value) })).toBe(true);
      }
      for (const value of invalid) {
        expect(accepts({ [key]: value })).toBe(false);
        expect(accepts({ [key]: String(value) })).toBe(false);
      }
    });

    it('sends the exact value', async () => {
      const { createMcpServer } = (await load(root, name, 'mcp-server.ts')) as {
        createMcpServer: () => {
          server: { connect: (transport: Transport) => Promise<void> };
        };
      };
      const { InMemoryTransport } = (await load(
        testsDirectory,
        'node_modules/@modelcontextprotocol/server/dist/index.mjs',
      )) as {
        InMemoryTransport: { createLinkedPair: () => [Transport, Transport] };
      };
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);

      const [client, server] = InMemoryTransport.createLinkedPair();
      const pending = new Map<number, (message: Message) => void>();
      client.onmessage = (message) => {
        if (message.id !== undefined) pending.get(message.id)?.(message);
      };
      await createMcpServer().server.connect(server);
      await client.start();
      let id = 0;
      const request = (method: string, params: object) =>
        new Promise<Message>((resolve, reject) => {
          pending.set(++id, resolve);
          client.send({ jsonrpc: '2.0', id, method, params }).catch(reject);
        });
      await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      });
      await client.send({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });

      const list = await request('tools/list', {});
      expect(list.result?.tools).toHaveLength(1);

      const call = await request('tools/call', {
        name: 'savePet',
        arguments: {
          pathParams: { pid: LARGE },
          queryParams: { after: LARGE, ids: [1, LARGE] },
          headerParams: { 'X-Owner': LARGE },
          bodyParams: { id: '12' },
        },
      });
      vi.unstubAllGlobals();
      expect(call.result?.isError).toBeUndefined();

      const [target, init] = fetchMock.mock.calls[0];
      const url = new URL(target as string);
      expect(url.pathname).toBe(`/pets/${LARGE}`);
      expect(url.searchParams.get('after')).toBe(LARGE);
      expect(url.searchParams.getAll('ids')).toEqual(['1', LARGE]);
      expect(new Headers(init?.headers).get('X-Owner')).toBe(LARGE);
      // The fetch client writes a `bigint` in a JSON body as a number.
      expect(JSON.parse(init?.body as string)).toMatchObject({ id: 12 });
    });
  });
});
