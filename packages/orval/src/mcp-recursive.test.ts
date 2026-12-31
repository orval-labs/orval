import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  noopReporter,
  type OpenApiDocument,
  type OutputOptions,
  withReporter,
} from '@orval/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateContentMapperOutput } from './content-mapper/generate';
import { generate } from './generate';
import { normalizeOptions } from './utils';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (schema: object) => ({ 'application/json': { schema } });
const operation = (operationId: string, schema: object) => ({
  post: {
    operationId,
    requestBody: { required: true, content: content(schema) },
    responses: { 200: { description: 'ok', content: content(schema) } },
  },
});

// Binds the type parameters of `FolderTemplate`.
const folderTypes = {
  folderType: { $dynamicAnchor: 'folderType', ...ref('bound-folder') },
  resourceType: { $dynamicAnchor: 'resourceType', ...ref('Resource') },
};

const spec = {
  openapi: '3.1.0',
  info: { title: 'Recursive', version: '1.0.0' },
  paths: {
    '/node': operation('saveNode', ref('Node')),
    '/nodes': operation('saveNodes', { type: 'array', items: ref('Node') }),
    '/mutual': operation('saveMutual', ref('A')),
    '/nullable': operation('saveNullable', ref('Linked')),
    '/empty-defaults': operation('saveEmptyDefaults', ref('EmptyDefaults')),
    '/empty-list': operation('saveEmptyList', ref('EmptyList')),
    '/sibling-part': operation('saveSiblingPart', ref('SiblingPart')),
    '/extended': operation('saveExtended', ref('Extended')),
    '/json': operation('saveJson', ref('Json')),
    '/folder': operation('saveFolder', ref('Folder')),
    '/required': operation('saveRequired', ref('Chain')),
    '/marked': operation('saveMarked', ref('Marked')),
    // The names of these two would join to the same one.
    '/save': operation('save', ref('FooBodyBar')),
    '/save-foo': operation('saveBodyFoo', ref('Bar')),
    '/child-required': operation('saveChildRequired', ref('ChildRequired')),
    '/child-default': operation('saveChildDefault', ref('ChildDefault')),
    '/child-renamed': operation('saveChildRenamed', ref('ChildRenamed')),
    '/child-renamed-default': operation(
      'saveChildRenamedDefault',
      ref('ChildRenamedDefault'),
    ),
    '/tree': operation('saveTree', {
      allOf: [
        ref('Tree'),
        { type: 'object', properties: { note: { type: 'string' } } },
      ],
    }),
    '/child-label-default': operation(
      'saveChildLabelDefault',
      ref('ChildLabelDefault'),
    ),
    '/child-optional-label': operation(
      'saveChildOptionalLabel',
      ref('ChildOptionalLabel'),
    ),
    '/child-union-label': operation(
      'saveChildUnionLabel',
      ref('ChildUnionLabel'),
    ),
    '/child-required-default': operation(
      'saveChildRequiredDefault',
      ref('ChildRequiredDefault'),
    ),
    '/child-label': operation('saveChildLabel', ref('ChildLabel')),
    '/child-read-only': operation('saveChildReadOnly', ref('ChildReadOnly')),
    '/localized': operation('saveLocalized', ref('LocalizedCategory')),
    '/dated': operation('saveDated', ref('DatedCategory')),
    '/featuring': operation('saveFeaturing', ref('Featuring')),
    '/tagged': operation('saveTagged', ref('Tagged')),
    '/category-link': operation('saveCategoryLink', ref('CategoryLink')),
    '/bound-folder': operation('saveBoundFolder', ref('bound-folder')),
    '/resource': operation('saveResource', ref('Resource')),
    '/folder-page': operation('saveFolderPage', ref('FolderPage')),
    '/search': {
      get: {
        operationId: 'search',
        parameters: [
          {
            name: 'filter',
            in: 'query',
            style: 'deepObject',
            explode: true,
            schema: ref('Filter'),
          },
        ],
        responses: { 204: { description: 'ok' } },
      },
    },
  },
  components: {
    schemas: {
      Node: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string' },
          parent: ref('Node'),
          children: { type: 'array', items: ref('Node') },
        },
      },
      A: { type: 'object', properties: { b: ref('B') } },
      B: {
        type: 'object',
        required: ['list'],
        properties: { list: { type: 'array', items: ref('A') } },
      },
      Linked: {
        type: 'object',
        required: ['next'],
        properties: { next: { oneOf: [ref('Linked'), { type: 'null' }] } },
      },
      Extended: {
        allOf: [
          ref('Node'),
          { type: 'object', properties: { next: ref('Extended') } },
        ],
      },
      Json: {
        oneOf: [
          { type: 'string' },
          { type: 'array', items: ref('Json') },
          { type: 'object', additionalProperties: ref('Json') },
        ],
      },
      Folder: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'string', readOnly: true },
          name: { type: 'string' },
          folders: { type: 'array', items: ref('Folder') },
        },
      },
      Chain: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          next: {
            allOf: [ref('Chain'), { type: 'object', required: ['name'] }],
          },
        },
      },
      Marked: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['__REF_Marked__', 'b'] },
          next: ref('Marked'),
        },
      },
      FooBodyBar: { type: 'object', properties: { next: ref('FooBodyBar') } },
      Bar: { type: 'object', properties: { next: ref('Bar') } },
      Link: {
        type: 'object',
        properties: { name: { type: 'string' }, next: ref('Link') },
      },
      ChildRequired: {
        type: 'object',
        properties: { child: { ...ref('Link'), required: ['name'] } },
      },
      ChildDefault: {
        type: 'object',
        properties: { child: { ...ref('Link'), default: { name: 'new' } } },
      },
      ChildLabel: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            properties: { label: { type: 'string' } },
            required: ['label'],
          },
        },
      },
      // In camelCase the two names would be the same, so both stay as they are.
      Renamed: {
        type: 'object',
        properties: {
          'foo-bar': { type: 'string' },
          fooBar: { type: 'string' },
          next: ref('Renamed'),
        },
      },
      ChildRenamed: {
        type: 'object',
        properties: {
          child: { allOf: [ref('Renamed')], required: ['foo-bar'] },
        },
      },
      Item: {
        type: 'object',
        properties: {
          'item-name': { type: 'string' },
          'foo-bar': { type: 'string' },
          fooBar: { type: 'string' },
          'sub-items': { type: 'array', items: ref('Item') },
          'next-item': ref('Item'),
        },
      },
      ChildRenamedDefault: {
        type: 'object',
        properties: {
          child: {
            ...ref('Item'),
            default: {
              'item-name': 'a',
              'foo-bar': 'b',
              'other-key': 'c',
              'next-item': { 'item-name': 'd' },
              'sub-items': [{ 'item-name': 'e' }],
            },
          },
          list: {
            type: 'array',
            items: ref('Item'),
            default: [{ 'item-name': 'f', 'next-item': { 'item-name': 'g' } }],
          },
        },
      },
      Tree: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', readOnly: true },
          'sub-tree': {
            allOf: [
              ref('Tree'),
              {
                type: 'object',
                required: ['size'],
                properties: { size: { type: 'number' } },
              },
            ],
          },
        },
      },
      ChildLabelDefault: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            properties: {
              name: { type: 'string' },
              label: { type: 'string' },
            },
            required: ['label'],
            default: { label: 'new' },
          },
        },
      },
      ChildOptionalLabel: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            type: ['object', 'null'],
            properties: { label: { type: 'string' } },
            default: { label: 'new' },
          },
        },
      },
      LinkOrText: {
        oneOf: [
          { type: 'object', properties: { next: ref('LinkOrText') } },
          { type: 'string' },
        ],
      },
      ChildUnionLabel: {
        type: 'object',
        properties: {
          child: {
            ...ref('LinkOrText'),
            properties: { label: { type: 'string' } },
            default: { label: 'new' },
          },
        },
      },
      ChildRequiredDefault: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            required: ['name'],
            default: { name: 'new' },
          },
        },
      },
      ChildReadOnly: {
        type: 'object',
        required: ['child'],
        properties: { child: { ...ref('Link'), readOnly: true } },
      },
      BaseCategory: {
        $dynamicAnchor: 'category',
        type: 'object',
        required: ['label', 'children'],
        properties: {
          label: { type: 'string' },
          children: { type: 'array', items: { $dynamicRef: '#category' } },
        },
      },
      LocalizedCategory: {
        $dynamicAnchor: 'category',
        allOf: [
          ref('BaseCategory'),
          {
            type: 'object',
            required: ['locale'],
            properties: { locale: { type: 'string' } },
          },
        ],
      },
      DatedCategory: {
        $dynamicAnchor: 'category',
        allOf: [
          ref('LocalizedCategory'),
          {
            type: 'object',
            required: ['date'],
            properties: { date: { type: 'string' } },
          },
        ],
      },
      // A component that refers to the one that extends it.
      Featuring: {
        $dynamicAnchor: 'featuring',
        type: 'object',
        required: ['label'],
        properties: {
          label: { type: 'string' },
          next: { $dynamicRef: '#featuring' },
          featured: ref('Featured'),
        },
      },
      Featured: {
        $dynamicAnchor: 'featuring',
        allOf: [
          ref('Featuring'),
          {
            type: 'object',
            required: ['badge'],
            properties: { badge: { type: 'string' } },
          },
        ],
      },
      Tag: {
        type: 'object',
        required: ['key'],
        properties: { key: { type: 'string' } },
      },
      ValueTag: {
        type: 'object',
        required: ['key', 'value'],
        properties: { key: { type: 'string' }, value: { type: 'number' } },
      },
      BaseTagged: {
        $defs: { tag: { $dynamicAnchor: 'tag', ...ref('Tag') } },
        $dynamicAnchor: 'tagged',
        type: 'object',
        required: ['tag'],
        properties: {
          tag: { $dynamicRef: '#tag' },
          next: { $dynamicRef: '#tagged' },
        },
      },
      Tagged: {
        $defs: { tag: { $dynamicAnchor: 'tag', ...ref('ValueTag') } },
        $dynamicAnchor: 'tagged',
        allOf: [
          ref('BaseTagged'),
          { type: 'object', properties: { extra: { type: 'boolean' } } },
        ],
      },
      CategoryLink: {
        $dynamicAnchor: 'link',
        type: 'object',
        properties: {
          label: { type: 'string' },
          next: { $dynamicRef: '#link', required: ['label'] },
        },
      },
      Document: {
        type: 'object',
        required: ['title'],
        properties: { title: { type: 'string' } },
      },
      FolderTemplate: {
        $defs: {
          folderType: { $dynamicAnchor: 'folderType', not: {} },
          resourceType: { $dynamicAnchor: 'resourceType', not: {} },
        },
        type: 'object',
        required: ['name', 'children'],
        properties: {
          name: { type: 'string' },
          children: {
            type: 'array',
            items: { oneOf: [ref('Document'), { $dynamicRef: '#folderType' }] },
          },
          shortcuts: { type: 'array', items: { $dynamicRef: '#resourceType' } },
        },
      },
      'bound-folder': {
        allOf: [
          { $defs: folderTypes, ...ref('FolderTemplate') },
          {
            type: 'object',
            required: ['access'],
            properties: { access: { type: 'string', enum: ['a', 'b'] } },
          },
        ],
      },
      Resource: {
        type: 'object',
        oneOf: [ref('Document'), ref('bound-folder')],
      },
      FolderPage: {
        allOf: [
          { $defs: folderTypes, ...ref('FolderTemplate') },
          { type: 'object', properties: { page: { type: 'number' } } },
        ],
      },
      EmptyDefaults: {
        type: 'object',
        properties: {
          tags: { type: 'array', items: { type: 'string' }, default: [] },
          children: { type: 'array', items: ref('EmptyDefaults'), default: [] },
          rows: {
            type: 'array',
            items: { type: 'array', items: { type: 'string' } },
            default: [[]],
          },
          nested: {
            type: 'object',
            properties: { tags: { type: 'array', items: { type: 'string' } } },
            default: { tags: [] },
          },
          next: { ...ref('EmptyDefaults'), default: { tags: [] } },
        },
      },
      EmptyList: { type: 'array', items: ref('EmptyList'), default: [] },
      SiblingPart: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          next: {
            ...ref('SiblingPart'),
            allOf: [ref('Parts/properties/meta')],
          },
        },
      },
      Parts: {
        type: 'object',
        properties: {
          meta: {
            type: 'object',
            required: ['tag'],
            properties: { tag: { type: 'string' } },
          },
        },
      },
      Filter: {
        type: 'object',
        properties: { field: { type: 'string' }, not: ref('Filter') },
      },
    },
  },
} as unknown as OpenApiDocument;

interface JsonSchema {
  $ref?: string;
  $defs?: Record<string, JsonSchema | undefined>;
  properties?: Record<string, JsonSchema | undefined>;
  items?: JsonSchema;
}
interface Reply {
  id?: number;
  error?: { message: string };
  result?: {
    tools?: {
      name: string;
      inputSchema: JsonSchema;
      outputSchema?: JsonSchema;
    }[];
    content?: { type: 'text'; text: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
}
type Request = (method: string, params: object) => Promise<Reply>;
interface Transport {
  onmessage?: (message: Reply) => void;
  start: () => Promise<void>;
  send: (message: object) => Promise<void>;
}

describe('mcp recursive schemas (#5004)', () => {
  let root: string;

  beforeAll(async () => {
    // Under `tests/`, so the generated code resolves the MCP SDK and Zod.
    root = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-mcp-recursive-'),
    );
  });

  beforeAll(async () => {
    // Mutators that have the names the generated code picks for its own.
    await writeFile(
      path.join(root, 'names.ts'),
      `export const models = (_context: unknown) => ({ error: 'invalid' });
export const NodeSchema = models;
`,
    );
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const generateServer = async (
    name: string,
    output: OutputOptions,
    target: Record<string, unknown> = spec,
  ) => {
    await mkdir(path.join(root, name));
    await withReporter(noopReporter, () =>
      generate(
        {
          input: { target },
          output: {
            target: `./${name}/handlers.ts`,
            client: 'mcp',
            baseUrl: 'http://localhost',
            ...output,
          },
        },
        root,
        { throwOnError: true },
      ),
    );
  };

  const check = (files: string[], zod = 'zod') =>
    typeCheck(Object.fromEntries(files.map((file) => [file, undefined])), {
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
        paths: { zod: [`../node_modules/${zod}`] },
      },
    });

  it.each<[string, OutputOptions]>([
    ['default', {}],
    ['schemas', { schemas: './schemas/models' }],
    [
      'strict',
      { override: { zod: { strict: { body: true, response: true } } } },
    ],
    [
      'camel-case',
      { override: { namingConvention: { properties: 'camelCase' } } },
    ],
    [
      'strict-camel-case',
      {
        override: {
          namingConvention: { properties: 'camelCase' },
          zod: { strict: { body: true, response: true } },
        },
      },
    ],
    ['readonly-arrays', { override: { useReadonlyArrays: true } }],
    [
      'models-import',
      { override: { zod: { params: { path: './names.ts', name: 'models' } } } },
    ],
    [
      'schema-import',
      {
        override: {
          zod: { params: { path: './names.ts', name: 'NodeSchema' } },
        },
      },
    ],
  ])('compiles with %s', async (name, output) => {
    await generateServer(name, output);
    const files = await readdir(path.join(root, name), { recursive: true });

    expect(
      check(
        files
          .filter((file) => file.endsWith('.ts'))
          .map((file) => `${name}/${file}`),
      ),
    ).toEqual([]);
  });

  it.each<[string, OutputOptions]>([
    ['without schemas', {}],
    ['with schemas', { schemas: './two-tags-with-schemas/models' }],
  ])('compiles two tags that share a schema %s', async (title, output) => {
    const name = `two-tags-${title.replace(' ', '-')}`;
    const tagged = (tag: string, operationId: string) => ({
      post: { ...operation(operationId, ref('Node')).post, tags: [tag] },
    });
    await generateServer(
      name,
      { mode: 'single', ...output },
      {
        ...spec,
        paths: {
          '/pets': tagged('pets', 'savePet'),
          '/files': tagged('files', 'saveFile'),
        },
      },
    );
    const files = await readdir(path.join(root, name), { recursive: true });

    expect(
      check(
        files
          .filter((file) => file.endsWith('.ts'))
          .map((file) => `${name}/${file}`),
      ),
    ).toEqual([]);
  });

  // The MCP SDK does not take these schemas, so only their own module compiles.
  it.each<[string, OutputOptions['override'], string, Record<string, unknown>]>(
    [
      [
        'zod-3',
        { zod: { version: 3 } },
        'zod/v3',
        // The input type of a component with a default does not fit its model.
        { ...spec, paths: { ...spec.paths, '/empty-list': {} } },
      ],
      ['zod-mini', { zod: { version: 4, variant: 'mini' } }, 'zod', spec],
    ],
  )('compiles the schemas of %s', async (name, override, zod, target) => {
    const output = { override, schemas: `./${name}/models` };
    await generateServer(name, output, target);

    expect(check([`${name}/tool-schemas.zod.ts`], zod)).toEqual([]);
  });

  it.each<[string, OutputOptions]>([
    ['default', {}],
    [
      'an import that has the name of a schema',
      {
        override: {
          zod: { params: { path: './names.ts', name: 'NodeSchema' } },
        },
      },
    ],
  ])('compiles as the module of a spec with %s', async (_, output) => {
    const options = await normalizeOptions(
      {
        input: { target: spec },
        output: { target: './module.ts', client: 'mcp', ...output },
      },
      root,
    );
    await writeFile(
      path.join(root, 'module.ts'),
      await generateContentMapperOutput(root, options),
    );

    expect(check(['module.ts'])).toEqual([]);
  });

  describe('a running server', () => {
    let request: Request;
    const fetchMock = vi.fn<typeof fetch>();

    const startServer = async (name: string, output: OutputOptions = {}) => {
      await generateServer(name, output);
      const directory = path.join(root, name);
      const { createMcpServer } = (await import(
        /* @vite-ignore */ pathToFileURL(path.join(directory, 'mcp-server.ts'))
          .href
      )) as {
        createMcpServer: () => {
          server: { connect: (transport: Transport) => Promise<void> };
        };
      };
      const { InMemoryTransport } = (await import(
        /* @vite-ignore */ pathToFileURL(
          path.resolve(
            root,
            '../node_modules/@modelcontextprotocol/server/dist/index.mjs',
          ),
        ).href
      )) as {
        InMemoryTransport: { createLinkedPair: () => [Transport, Transport] };
      };

      const [client, server] = InMemoryTransport.createLinkedPair();
      const pending = new Map<number, (reply: Reply) => void>();
      client.onmessage = (reply) => {
        if (reply.id !== undefined) pending.get(reply.id)?.(reply);
      };
      await createMcpServer().server.connect(server);
      await client.start();

      let id = 0;
      const request: Request = (method, params) =>
        new Promise((resolve, reject) => {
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
      return request;
    };

    beforeAll(async () => {
      request = await startServer('running');
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      fetchMock.mockReset();
    });

    afterAll(() => {
      vi.unstubAllGlobals();
    });

    const call = async (
      name: string,
      body: unknown,
      answer = body,
      send = request,
    ) => {
      fetchMock.mockImplementation(() =>
        Promise.resolve(Response.json(answer)),
      );
      return send('tools/call', { name, arguments: { bodyParams: body } });
    };
    const sent = () => fetchMock.mock.calls[0]?.[1]?.body;

    it('lists the recursion in the JSON Schemas', async () => {
      const { result } = await request('tools/list', {});
      const tool = result?.tools?.find(({ name }) => name === 'saveNode');

      const input = tool?.inputSchema;
      const child = input?.properties?.bodyParams?.properties?.children?.items;
      expect(child?.$ref).toMatch(/^#\/(\$defs|definitions)\//);
      const key = child?.$ref?.split('/').at(-1) ?? '';
      expect(input?.$defs?.[key]?.properties).toMatchObject({
        name: { type: 'string' },
        parent: { $ref: child?.$ref },
        children: { type: 'array', items: { $ref: child?.$ref } },
      });
      expect(JSON.stringify(tool?.outputSchema)).toContain('"$ref"');
    });

    it.each([
      [
        'saveNode',
        { name: 'a', children: [{ name: 'b', parent: { name: 'c' } }] },
        { name: 'a', children: [{ name: 'b', parent: { name: 1 } }] },
      ],
      [
        'saveNodes',
        [{ name: 'a', children: [{ name: 'b' }] }],
        [{ name: 'a', children: [{ name: 'b', children: [{}] }] }],
      ],
      [
        'saveMutual',
        { b: { list: [{ b: { list: [] } }] } },
        { b: { list: [{ b: {} }] } },
      ],
      [
        'saveNullable',
        { next: { next: { next: null } } },
        { next: { next: {} } },
      ],
      [
        'saveExtended',
        { name: 'a', next: { name: 'b', next: { name: 'c' } } },
        { name: 'a', next: { name: 'b', next: {} } },
      ],
      [
        'saveSiblingPart',
        { label: 'a', next: { tag: 'x' } },
        { label: 'a', next: { label: 'b' } },
      ],
      [
        'saveRequired',
        { next: { name: 'a', next: { name: 'b' } } },
        { next: { name: 'a', next: { name: 'b', next: {} } } },
      ],
      [
        'saveMarked',
        { next: { next: { kind: '__REF_Marked__' } } },
        { next: { next: { kind: 'NodeSchema' } } },
      ],
      ['saveJson', { a: [{ b: ['c'] }] }, { a: [{ b: [1] }] }],
    ])('checks the nested input of %s', async (name, valid, invalid) => {
      const accepted = await call(name, valid);
      expect(accepted.result?.isError).toBeUndefined();
      expect(accepted.result?.content).toEqual([
        { type: 'text', text: JSON.stringify(valid) },
      ]);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(valid));

      fetchMock.mockClear();
      const rejected = await call(name, invalid);
      expect(JSON.stringify(rejected)).toContain('Input validation error');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('keywords next to a circular ref', () => {
      it.each([
        ['required', 'saveChildRequired', { child: { name: 'a' } }],
        ['properties', 'saveChildLabel', { child: { label: 'a' } }],
      ])('checks `%s` in both directions', async (_, name, valid) => {
        const invalid = { child: {} };

        const accepted = await call(name, valid);
        expect(sent()).toBe(JSON.stringify(valid));
        expect(accepted.result?.structuredContent).toEqual(valid);

        fetchMock.mockClear();
        const rejected = await call(name, invalid);
        expect(JSON.stringify(rejected)).toContain('Input validation error');
        expect(fetchMock).not.toHaveBeenCalled();

        const reply = await call(name, valid, invalid);
        expect(reply.result?.structuredContent).toBeUndefined();
        expect(reply.result?.isError).toBe(true);
      });

      it.each([
        ['alone', 'saveChildDefault', { name: 'new' }],
        ['with `required`', 'saveChildRequiredDefault', { name: 'new' }],
        ['of an added property', 'saveChildLabelDefault', { label: 'new' }],
        [
          'of an added property that is optional',
          'saveChildOptionalLabel',
          { label: 'new' },
        ],
      ])('applies `default` %s in both directions', async (_, name, child) => {
        const { result } = await call(name, {});

        expect(sent()).toBe(JSON.stringify({ child }));
        expect(result?.structuredContent).toEqual({ child });
      });

      it('renames the keys of a default at every level', async () => {
        const name = 'running-camel-case';
        const send = await startServer(name, {
          override: { namingConvention: { properties: 'camelCase' } },
        });
        const value = {
          child: {
            itemName: 'a',
            'foo-bar': 'b',
            'other-key': 'c',
            nextItem: { itemName: 'd' },
            subItems: [{ itemName: 'e' }],
          },
          list: [{ itemName: 'f', nextItem: { itemName: 'g' } }],
        };

        await call('saveChildRenamedDefault', {}, {}, send);
        expect(sent()).toBe(JSON.stringify(value));

        // A tool with renamed keys has no structured content to look at.
        const { SaveChildRenamedDefaultResponse } = (await import(
          /* @vite-ignore */ pathToFileURL(
            path.join(root, name, 'tool-schemas.zod.ts'),
          ).href
        )) as {
          SaveChildRenamedDefaultResponse: {
            parse: (data: unknown) => unknown;
          };
        };
        expect(SaveChildRenamedDefaultResponse.parse({})).toEqual(value);
      });

      it('applies `readOnly` to the request only', async () => {
        const answer = { child: { name: 'a' } };

        const { result } = await call('saveChildReadOnly', answer);
        expect(sent()).toBe('{}');
        expect(result?.structuredContent).toEqual(answer);

        fetchMock.mockClear();
        const reply = await call('saveChildReadOnly', {});
        expect(sent()).toBe('{}');
        expect(reply.result?.isError).toBe(true);
      });
    });

    describe('$dynamicRef', () => {
      const base = { label: 'c', children: [] };
      const localized = { ...base, locale: 'nl' };
      const dated = { ...localized, date: 'today' };
      const folder = { name: 'f', children: [], access: 'a' };
      const { access: _access, ...page } = folder;

      it.each([
        ['saveLocalized', localized, localized, base],
        ['saveDated', dated, dated, localized],
        ['saveBoundFolder', folder, folder, page],
        ['saveResource', folder, folder, page],
        ['saveFolderPage', page, folder, page],
      ])('checks each level of %s', async (name, root, valid, invalid) => {
        const nest = (value: object) => ({
          ...root,
          children: [{ ...valid, children: [{ ...valid, children: [value] }] }],
        });

        await call(name, nest(valid));
        expect(sent()).toBe(JSON.stringify(nest(valid)));

        fetchMock.mockClear();
        const rejected = await call(name, nest(invalid));
        expect(JSON.stringify(rejected)).toContain('Input validation error');
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it.each([
        [
          'a component that extends the one around it',
          'saveFeaturing',
          (last: object) => ({
            label: 'a',
            featured: { label: 'b', next: last, badge: 'c' },
          }),
          { label: 'd', badge: 'e' },
          { label: 'd' },
        ],
        [
          'an anchor in the `$defs` of the extending component',
          'saveTagged',
          (last: object) => ({
            tag: { key: 'a', value: 1 },
            next: { tag: { key: 'b', value: 2 }, next: { tag: last } },
          }),
          { key: 'c', value: 3 },
          { key: 'c' },
        ],
      ])('checks %s', async (_, name, nest, valid, invalid) => {
        await call(name, nest(valid));
        expect(sent()).toBe(JSON.stringify(nest(valid)));

        fetchMock.mockClear();
        const rejected = await call(name, nest(invalid));
        expect(JSON.stringify(rejected)).toContain('Input validation error');
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('checks the keywords next to one', async () => {
        const nest = (value: object) => ({
          next: { label: 'a', next: { label: 'b', next: value } },
        });

        await call('saveCategoryLink', nest({ label: 'c' }));
        expect(fetchMock).toHaveBeenCalledOnce();

        fetchMock.mockClear();
        await call('saveCategoryLink', nest({}));
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('checks the second type parameter', async () => {
        const send = (shortcut: object) =>
          call(
            'saveBoundFolder',
            { ...folder, shortcuts: [{ ...folder, shortcuts: [shortcut] }] },
            folder,
          );

        await send({ title: 'd' });
        expect(fetchMock).toHaveBeenCalledOnce();

        fetchMock.mockClear();
        await send(page);
        expect(fetchMock).not.toHaveBeenCalled();
      });
    });

    it('expects a nested readOnly property in the response only', async () => {
      const { result } = await call(
        'saveFolder',
        { name: 'a', folders: [{ name: 'b' }] },
        { id: '1', name: 'a', folders: [{ id: '2', name: 'b' }] },
      );
      expect(result?.structuredContent).toEqual({
        id: '1',
        name: 'a',
        folders: [{ id: '2', name: 'b' }],
      });
    });

    it('does not pass on a response that is invalid deep down', async () => {
      const reply = await call(
        'saveNode',
        { name: 'a' },
        { name: 'a', children: [{ name: 'b', children: [{ name: 1 }] }] },
      );
      expect(reply.result?.structuredContent).toBeUndefined();
      expect(reply.result?.isError).toBe(true);
    });
  });
});
