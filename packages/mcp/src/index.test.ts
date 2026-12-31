import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  GetterPropType,
  type OpenApiInfoObject,
  OutputHttpClient,
} from '@orval/core';
import { afterEach, describe, expect, it } from 'vite-plus/test';

import {
  type CreateTestContextSpecOptions,
  createTestContextSpec,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  generateExtraFiles,
  generateMcp,
  generateMcpServerDefinition,
  generateServer,
  getMcpHeader,
} from './index';
import { generateSkillsFileContent } from './skills-generator';

const spec: CreateTestContextSpecOptions['spec'] = {
  paths: {
    '/': {
      get: {
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'ok' } },
      },
    },
    '/health': { get: { responses: { '200': { description: 'ok' } } } },
  },
};

const context = createTestContextSpec({
  spec,
  output: { target: '/project/src/handlers.ts' },
});

const generateAllZodSchemas = {
  zod: {
    generate: {
      param: true,
      query: true,
      header: true,
      body: true,
      response: true,
    },
  },
};

const verbOptions = {
  listPets: createTestGeneratorVerbOptions({
    operationName: 'listPets',
    typeName: 'listPets',
    override: generateAllZodSchemas,
    queryParams: {
      schema: { name: 'ListPetsParams', model: '', imports: [] },
      deps: [],
      isOptional: false,
    },
    props: [
      {
        name: 'params',
        definition: 'params: ListPetsParams',
        implementation: 'params: ListPetsParams',
        default: false,
        required: true,
        type: GetterPropType.QUERY_PARAM,
      },
    ],
  }),
  healthCheck: createTestGeneratorVerbOptions({
    operationName: 'healthCheck',
    typeName: 'healthCheck',
    override: generateAllZodSchemas,
    route: '/health',
    pathRoute: '/health',
  }),
};

/** The files `generateServer` returns, keyed by file name. */
const generateServerFiles = (serverContext: typeof context) =>
  Object.fromEntries(
    generateServer(verbOptions, serverContext.output, serverContext).map(
      (file) => [path.basename(file.path), file.content],
    ),
  );

describe('MCP SDK v2 output', () => {
  it('registers tools against @modelcontextprotocol/server', () => {
    const content = generateServerFiles(context)['mcp-server.ts'];

    expect(content).toContain(
      "import { McpServer, type RegisteredTool } from '@modelcontextprotocol/server';",
    );
    expect(content).toContain('inputSchema: ListPetsInput,');
    expect(content).toContain('ctx.mcpReq.signal');
    expect(content).toContain('(ctx) => healthCheckHandler(');
    expect(content).not.toContain('ListPetsQueryParams');
  });

  it('wraps tool inputs as a single schema in tool-schemas.zod.ts', async () => {
    const files = await generateExtraFiles(
      verbOptions,
      context.output,
      context,
    );
    const zodFile = files.find((file) =>
      file.path.endsWith('tool-schemas.zod.ts'),
    );

    expect(zodFile?.content).toContain(
      'export const ListPetsInput = zod.object({\n  queryParams: ListPetsQueryParams,\n});',
    );
    expect(zodFile?.content).not.toContain('HealthCheckInput');

    const content = zodFile?.content ?? '';
    expect(content.indexOf('ListPetsQueryParams')).toBeLessThan(
      content.indexOf('ListPetsInput'),
    );
    expect(content.indexOf('ListPetsInput')).toBeLessThan(
      content.indexOf('ListPetsResponse'),
    );
  });

  it('declares NonReadonly in http-client.ts when a body uses it', async () => {
    const petContext = createTestContextSpec({
      spec: {
        paths: {
          '/pets': {
            post: { responses: { '201': { description: 'created' } } },
          },
        },
      },
      output: { target: '/project/src/handlers.ts' },
    });
    const createPet = createTestGeneratorVerbOptions({
      verb: 'post',
      operationName: 'createPet',
      typeName: 'createPet',
      route: '/pets',
      pathRoute: '/pets',
      body: {
        definition: 'NonReadonly<Pet>',
        implementation: 'pet',
        imports: [{ name: 'Pet' }],
        isOptional: false,
      },
      props: [
        {
          name: 'pet',
          definition: 'pet: NonReadonly<Pet>',
          implementation: 'pet: NonReadonly<Pet>',
          default: undefined,
          required: true,
          type: GetterPropType.BODY,
        },
      ],
    });
    const files = await generateExtraFiles(
      { createPet },
      petContext.output,
      petContext,
    );
    const httpClient = files.find((file) =>
      file.path.endsWith('http-client.ts'),
    );

    expect(httpClient?.content).toContain('pet: NonReadonly<Pet>');
    expect(httpClient?.content).toContain('type NonReadonly<T> =');
  });

  it('types the custom handler context as ServerContext', () => {
    const handlerContext = createTestContextSpec({
      spec,
      output: { target: '/project/src/handlers.ts' },
      override: {
        mcp: {
          handler: { path: '/project/custom-handler.ts', default: false },
        },
      },
    });
    const header = getMcpHeader({
      title: '',
      isRequestOptions: false,
      isMutator: false,
      isGlobalMutator: false,
      provideIn: false,
      hasAwaitedType: false,
      output: handlerContext.output,
      verbOptions,
      clientImplementation: '',
    });

    expect(header).toContain(
      "import type { ServerContext } from '@modelcontextprotocol/server';",
    );
    expect(header).not.toContain('@modelcontextprotocol/sdk');
  });

  it('imports every schema type used by path params and the body', () => {
    const schemasContext = createTestContextSpec({
      spec,
      output: {
        target: '/project/src/handlers.ts',
        schemas: '/project/src/http-schemas',
      },
    });
    const header = getMcpHeader({
      title: '',
      isRequestOptions: false,
      isMutator: false,
      isGlobalMutator: false,
      provideIn: false,
      hasAwaitedType: false,
      output: schemasContext.output,
      verbOptions: {
        addPet: createTestGeneratorVerbOptions({
          operationName: 'addPet',
          typeName: 'addPet',
          params: [
            {
              name: 'kind',
              definition: 'kind: PetKind',
              implementation: 'kind: PetKind',
              default: undefined,
              required: true,
              imports: [{ name: 'PetKind' }],
            },
          ],
          body: {
            definition: 'Cat | Dog',
            implementation: 'addPetBody',
            imports: [{ name: 'Cat' }, { name: 'Dog' }],
            isOptional: false,
          },
        }),
      },
      clientImplementation: '',
    });

    expect(header).toContain(
      "import type {\n  PetKind,\n  Cat,\n  Dog\n} from './http-schemas';",
    );
  });
});

describe('server definition and start', () => {
  const generate = (
    mcp: {
      server?: { path: string; name?: string; default: boolean };
      generateServer?: boolean;
    } = {},
    output: { target?: string; fileExtension?: string } = {},
  ) =>
    generateServerFiles(
      createTestContextSpec({
        spec,
        output: {
          target: '/project/src/handlers.ts',
          ...output,
          override: { mcp },
        },
      }),
    );
  const server = {
    path: '/project/custom-server.ts',
    name: 'customServer',
    default: false,
  };

  it('starts the imported definition from server.ts', () => {
    const files = generate();

    expect(Object.keys(files)).toEqual(['mcp-server.ts', 'server.ts']);
    expect(files['server.ts'].trim()).toBe(
      `import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createMcpServer } from './mcp-server';

serveStdio(() => createMcpServer().server);`,
    );
    expect(files['mcp-server.ts']).not.toContain('serveStdio');
  });

  it('hands the definition to the custom server', () => {
    expect(generate({ server })['server.ts'].trim()).toBe(
      `import { customServer } from '../custom-server';
import { createMcpServer } from './mcp-server';

customServer(createMcpServer);`,
    );
  });

  it('omits only server.ts with generateServer: false', () => {
    const { 'server.ts': _, ...rest } = generate();

    expect(generate({ generateServer: false })).toEqual(rest);
  });

  it('writes the same definition for every way to start it', () => {
    expect(generate({ server })['mcp-server.ts']).toBe(
      generate()['mcp-server.ts'],
    );
  });

  it('keeps the custom part of the file extension in the imports', () => {
    const files = generate(
      {},
      { target: '/project/src/handlers.gen.ts', fileExtension: '.gen.ts' },
    );

    expect(Object.keys(files)).toEqual(['mcp-server.gen.ts', 'server.gen.ts']);
    expect(files['server.gen.ts']).toContain("from './mcp-server.gen';");
    expect(files['mcp-server.gen.ts']).toContain("from './handlers.gen';");
    expect(files['mcp-server.gen.ts']).toContain(
      "from './tool-schemas.zod.gen';",
    );
  });

  it('fails when the target is the file of the definition', () => {
    expect(() =>
      generate({}, { target: '/project/src/mcp-server.ts' }),
    ).toThrow(/ target: .*mcp-server\.ts is where/);
  });

  it.each(['/project/src/mcp-server.ts', '/project/src/mcp-server'])(
    'fails when the custom server is the file of the definition: %s',
    (file) => {
      expect(() => generate({ server: { ...server, path: file } })).toThrow(
        /override\.mcp\.server: .*mcp-server\.ts is where/,
      );
    },
  );
});

describe('McpServer instructions', () => {
  const generate = (info?: OpenApiInfoObject) => {
    const instructionsContext = createTestContextSpec({
      spec: { ...spec, ...(info && { info }) },
      output: { target: '/project/src/handlers.ts' },
    });
    return generateServerFiles(instructionsContext)['mcp-server.ts'];
  };

  it('emits the spec description as the server instructions', () => {
    const content = generate({
      title: 'Pets',
      version: '2.0.0',
      description: "Pets API.\nSee https://example.com/docs ('v2')\n",
    });

    expect(content).toContain(
      "new McpServer(\n    {\n      name: 'petsServer',\n      version: '2.0.0',\n    },\n    {\n      instructions: 'Pets API.\\nSee https://example.com/docs (\\'v2\\')',\n      ...serverOptions,\n    },\n  );",
    );
  });

  it('omits the instructions without a spec description', () => {
    const content = generate();

    expect(content).toContain(
      "new McpServer(\n    {\n      name: 'testServer',\n      version: '1.0.0',\n    },\n    {\n      ...serverOptions,\n    },\n  );",
    );
    expect(content).not.toContain('instructions');
  });
});

describe('McpServer cacheHints', () => {
  const generate = (cacheHints: object, info?: OpenApiInfoObject) => {
    const cacheHintsContext = createTestContextSpec({
      spec: { ...spec, ...(info && { info }) },
      output: {
        target: '/project/src/handlers.ts',
        override: { mcp: { cacheHints } },
      },
    });
    return generateServerFiles(cacheHintsContext)['mcp-server.ts'];
  };

  it('passes the hints through next to the instructions', () => {
    const content = generate(
      {
        'tools/list': { ttlMs: 3_600_000, cacheScope: 'public' },
        'server/discover': { ttlMs: 60_000 },
      },
      { title: 'Pets', version: '2.0.0', description: 'Pets API.' },
    );

    expect(content).toContain(
      "    {\n      instructions: 'Pets API.',\n      cacheHints: { 'tools/list': { ttlMs: 3600000, cacheScope: 'public' }, 'server/discover': { ttlMs: 60000 } },\n      ...serverOptions,\n    },\n  );",
    );
  });

  it('emits only the hints without a spec description', () => {
    const content = generate({ 'tools/list': { cacheScope: 'private' } });

    expect(content).toContain(
      "    {\n      cacheHints: { 'tools/list': { cacheScope: 'private' } },\n      ...serverOptions,\n    },\n  );",
    );
    expect(content).not.toContain('instructions');
  });

  it('omits the hints by default', () => {
    expect(generate({})).not.toContain('cacheHints');
  });
});

describe('McpServer options of the caller', () => {
  it('applies them after the generated options', () => {
    const content = generateServerFiles(
      createTestContextSpec({
        spec: {
          ...spec,
          info: { title: 'Pets', version: '2.0.0', description: 'Pets API.' },
        },
        output: { target: '/project/src/handlers.ts' },
      }),
    )['mcp-server.ts'];

    expect(content).toContain(
      'export const createMcpServer = (options?: RequestInit, serverOptions?: ConstructorParameters<typeof McpServer>[1]):',
    );
    expect(content).toContain(
      "    {\n      instructions: 'Pets API.',\n      ...serverOptions,\n    },\n  );",
    );
  });
});

describe('header parameters', () => {
  const headerContext = createTestContextSpec({
    spec: {
      paths: {
        '/items/{id}': {
          patch: {
            parameters: [
              {
                name: 'id',
                in: 'path',
                required: true,
                schema: { type: 'string' },
              },
              { name: 'If-Match', in: 'header', schema: { type: 'string' } },
            ],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                  },
                },
              },
            },
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    },
    output: { target: '/project/src/handlers.ts', headers: true },
  });

  const updateItem = createTestGeneratorVerbOptions({
    verb: 'patch',
    operationName: 'updateItem',
    typeName: 'updateItem',
    override: {
      ...generateAllZodSchemas,
      fetch: { includeHttpResponseReturnType: true },
    },
    route: '/items/${id}',
    pathRoute: '/items/{id}',
    params: [
      {
        name: 'id',
        definition: 'id: string',
        implementation: 'id: string',
        default: undefined,
        required: true,
        imports: [],
      },
    ],
    body: {
      definition: 'UpdateItemBody',
      implementation: 'updateItemBody',
      isOptional: true,
    },
    headers: {
      schema: { name: 'UpdateItemHeaders', model: '', imports: [] },
      deps: [],
      isOptional: true,
    },
    props: [
      {
        name: 'id',
        definition: 'id: string',
        implementation: 'id: string',
        default: undefined,
        required: true,
        type: GetterPropType.PARAM,
      },
      {
        name: 'updateItemBody',
        definition: 'updateItemBody?: UpdateItemBody',
        implementation: 'updateItemBody?: UpdateItemBody',
        default: undefined,
        required: false,
        type: GetterPropType.BODY,
      },
      {
        name: 'headers',
        definition: 'headers?: UpdateItemHeaders',
        implementation: 'headers?: UpdateItemHeaders',
        default: undefined,
        required: false,
        type: GetterPropType.HEADER,
      },
    ],
  });

  it('passes the headers to the client before the request options', async () => {
    const { implementation } = await generateMcp(
      updateItem,
      {
        route: updateItem.route,
        pathRoute: updateItem.pathRoute,
        override: headerContext.output.override,
        context: headerContext,
        output: headerContext.output.target,
      },
      'mcp',
    );

    expect(implementation).toContain('  headerParams?: UpdateItemHeaders;');
    expect(implementation).toContain(
      'await updateItem(args.pathParams.id, args.bodyParams, args.headerParams, options);',
    );
  });

  it('adds the header schema to the tool input', async () => {
    const files = await generateExtraFiles(
      { updateItem },
      headerContext.output,
      headerContext,
    );
    const zodFile = files.find((file) =>
      file.path.endsWith('tool-schemas.zod.ts'),
    );

    expect(zodFile?.content).toContain('export const UpdateItemHeader = ');
    expect(zodFile?.content).toContain(
      'export const UpdateItemInput = zod.object({\n  pathParams: UpdateItemParams,\n  headerParams: UpdateItemHeader.optional(),\n  bodyParams: UpdateItemBody.optional(),\n});',
    );
  });

  it('keeps the header input required when the client requires it', async () => {
    const requiredContext = createTestContextSpec({
      spec: headerContext.spec,
      output: {
        target: '/project/src/handlers.ts',
        headers: true,
        optionsParamRequired: true,
      },
    });

    const { implementation } = await generateMcp(
      updateItem,
      {
        route: updateItem.route,
        pathRoute: updateItem.pathRoute,
        override: requiredContext.output.override,
        context: requiredContext,
        output: requiredContext.output.target,
      },
      'mcp',
    );
    const files = await generateExtraFiles(
      { updateItem },
      requiredContext.output,
      requiredContext,
    );
    const zodFile = files.find((file) =>
      file.path.endsWith('tool-schemas.zod.ts'),
    );

    expect(implementation).toContain('  headerParams: UpdateItemHeaders;');
    expect(zodFile?.content).toContain('  headerParams: UpdateItemHeader,\n');
  });

  it('passes a defaulted path param after a required header', async () => {
    const versionParam = {
      name: 'version',
      definition: 'version?: number',
      implementation: 'version: number = 1',
      default: 1,
      required: true,
      imports: [],
    };
    const getItem = createTestGeneratorVerbOptions({
      verb: 'get',
      operationName: 'getItem',
      typeName: 'getItem',
      override: { fetch: { includeHttpResponseReturnType: true } },
      route: '/items/${version}',
      pathRoute: '/items/{version}',
      params: [versionParam],
      headers: {
        schema: { name: 'GetItemHeaders', model: '', imports: [] },
        deps: [],
        isOptional: false,
      },
      props: [
        {
          name: 'headers',
          definition: 'headers: GetItemHeaders',
          implementation: 'headers: GetItemHeaders',
          default: undefined,
          required: true,
          type: GetterPropType.HEADER,
        },
        { ...versionParam, type: GetterPropType.PARAM },
      ],
    });

    const { implementation } = await generateMcp(
      getItem,
      {
        route: getItem.route,
        pathRoute: getItem.pathRoute,
        override: headerContext.output.override,
        context: headerContext,
        output: headerContext.output.target,
      },
      'mcp',
    );

    expect(implementation).toContain(
      'await getItem(args.headerParams, args.pathParams.version, options);',
    );
    expect(implementation).toContain(
      '  pathParams: {\n    version: number\n  };',
    );
    expect(implementation).not.toContain('version: number = 1');
  });

  it('passes the path params as one object with useNamedParameters', async () => {
    const params = [
      { name: 'ownerId', definition: 'ownerId: number' },
      { name: 'petId', definition: 'petId: string' },
    ].map((param) => ({
      ...param,
      implementation: param.definition,
      default: undefined,
      required: true,
      imports: [],
    }));
    const getPet = createTestGeneratorVerbOptions({
      verb: 'get',
      operationName: 'getPet',
      typeName: 'getPet',
      override: { fetch: { includeHttpResponseReturnType: true } },
      route: '/owners/${ownerId}/pets/${petId}',
      pathRoute: '/owners/{owner-id}/pets/{petId}',
      params,
      props: [
        {
          type: GetterPropType.NAMED_PATH_PARAMS,
          name: 'pathParams',
          definition: 'pathParams: GetPetPathParameters',
          implementation: '{ ownerId, petId }: GetPetPathParameters',
          default: undefined,
          destructured: '{ ownerId, petId }',
          required: true,
          schema: { name: 'GetPetPathParameters', model: '', imports: [] },
        },
      ],
    });

    const { implementation } = await generateMcp(
      getPet,
      {
        route: getPet.route,
        pathRoute: getPet.pathRoute,
        override: headerContext.output.override,
        context: headerContext,
        output: headerContext.output.target,
      },
      'mcp',
    );

    expect(implementation).toContain(
      "await getPet({ ownerId: args.pathParams['owner-id'], petId: args.pathParams.petId }, options);",
    );
  });

  it('keeps the full path param type when it contains colons or no space', async () => {
    const filterParam = {
      name: 'filter',
      definition: 'filter?: { a: string; b: number }',
      implementation: 'filter: { a: string; b: number } = {"a":"x","b":1}',
      default: { a: 'x', b: 1 },
      required: true,
      imports: [],
    };
    const idParam = {
      name: 'id',
      definition: 'id:string',
      implementation: 'id:string',
      default: undefined,
      required: true,
      imports: [],
    };
    const getItem = createTestGeneratorVerbOptions({
      verb: 'get',
      operationName: 'getItem',
      typeName: 'getItem',
      override: { fetch: { includeHttpResponseReturnType: true } },
      route: '/items/${filter}/${id}',
      pathRoute: '/items/{filter}/{id}',
      params: [filterParam, idParam],
      props: [
        { ...filterParam, type: GetterPropType.PARAM },
        { ...idParam, type: GetterPropType.PARAM },
      ],
    });

    const { implementation } = await generateMcp(
      getItem,
      {
        route: getItem.route,
        pathRoute: getItem.pathRoute,
        override: headerContext.output.override,
        context: headerContext,
        output: headerContext.output.target,
      },
      'mcp',
    );

    expect(implementation).toContain(
      '  pathParams: {\n    filter: { a: string; b: number },\n    id: string\n  };',
    );
  });
});

describe('formatType', () => {
  it('imports the decode function into tool-schemas.zod.ts', async () => {
    const formatTypeContext = createTestContextSpec({
      spec: {
        paths: {
          '/': {
            get: {
              parameters: [
                {
                  name: 'from',
                  in: 'query',
                  schema: { type: 'string', format: 'date-time' },
                },
              ],
              responses: { '200': { description: 'ok' } },
            },
          },
        },
      },
      output: {
        target: '/project/src/handlers.ts',
        override: {
          formatType: {
            'date-time': {
              type: 'Dayjs',
              decode: 'dayjs',
              decodeImport: {
                name: 'dayjs',
                importPath: 'dayjs',
                default: true,
              },
            },
          },
        },
      },
    });
    const files = await generateExtraFiles(
      { listPets: verbOptions.listPets },
      formatTypeContext.output,
      formatTypeContext,
    );
    const content =
      files.find((file) => file.path.endsWith('tool-schemas.zod.ts'))
        ?.content ?? '';

    expect(content).toContain('.transform((value) => dayjs(value))');
    expect(content).toContain(
      "import * as zod from 'zod';\nimport dayjs from 'dayjs';\n\n",
    );
  });
});

describe('request parts without a Zod schema', () => {
  const generateUpload = async (
    contentType: string,
    definition: string,
    isOptional: boolean,
    variant: 'classic' | 'mini',
  ) => {
    const uploadContext = createTestContextSpec({
      spec: {
        paths: {
          '/files': {
            put: {
              requestBody: {
                required: !isOptional,
                content: { [contentType]: { schema: { type: 'string' } } },
              },
              responses: { '204': { description: 'ok' } },
            },
          },
        },
      },
      output: {
        target: '/project/src/handlers.ts',
        override: { zod: { variant } },
      },
    });
    const upload = createTestGeneratorVerbOptions({
      verb: 'put',
      operationName: 'upload',
      typeName: 'upload',
      override: generateAllZodSchemas,
      route: '/files',
      pathRoute: '/files',
      body: { definition, implementation: 'uploadBody', isOptional },
    });
    const files = await generateExtraFiles(
      { upload },
      uploadContext.output,
      uploadContext,
    );
    return files.find((file) => file.path.endsWith('tool-schemas.zod.ts'))
      ?.content;
  };

  it.each<[string, string, boolean, 'classic' | 'mini', string]>([
    ['application/octet-stream', 'Blob', false, 'classic', 'zod.any()'],
    ['image/png', 'Blob', true, 'classic', 'zod.any().optional()'],
    ['image/png', 'Blob', true, 'mini', 'zod.optional(zod.any())'],
    ['text/plain', 'string', false, 'classic', 'zod.string()'],
    ['text/plain', 'string', true, 'mini', 'zod.optional(zod.string())'],
    ['application/xml', 'Report', false, 'classic', 'zod.any()'],
    ['application/json', 'Report', true, 'classic', 'UploadBody.optional()'],
    ['application/json', 'Report', true, 'mini', 'zod.optional(UploadBody)'],
  ])(
    'describes a %s body (%s, optional: %s, zod %s) as %s',
    async (contentType, definition, isOptional, variant, expected) => {
      const schemas = await generateUpload(
        contentType,
        definition,
        isOptional,
        variant,
      );

      expect(schemas).toContain(`bodyParams: ${expected},`);
      expect(schemas?.includes('export const UploadBody')).toBe(
        expected.includes('UploadBody'),
      );
    },
  );
});

const skillsRoots: string[] = [];

/** Writes `files` (keyed by `/`-separated paths) into a fresh skills folder. */
const createSkillsRoot = (files: Record<string, string | Uint8Array>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-mcp-skills-'));
  skillsRoots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const filePath = path.join(root, ...file.split('/'));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  return root;
};

afterEach(() => {
  for (const root of skillsRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const skillMd = (name: string) =>
  `---\nname: ${name}\ndescription: Use the ${name} tools\n---\n# ${name}\n`;

describe('skills', () => {
  const generate = (
    skills: { path: string; prefix?: string; cacheHint?: object },
    server?: { path: string; name?: string; default: boolean },
  ) => {
    const skillsContext = createTestContextSpec({
      spec,
      output: {
        target: '/project/src/handlers.ts',
        override: { mcp: { skills, ...(server && { server }) } },
      },
    });
    return generateServerFiles(skillsContext);
  };

  it('leaves the server untouched without skills', () => {
    const files = generateServerFiles(context);

    expect(Object.keys(files)).toEqual(['mcp-server.ts', 'server.ts']);
    expect(files['mcp-server.ts']).not.toContain('ext/skills');
    expect(files['mcp-server.ts']).not.toContain('await');
    expect(files['mcp-server.ts']).not.toContain('extensions:');
  });

  it('loads the catalog at the top level and passes it to every server', () => {
    const root = createSkillsRoot({ 'pets/SKILL.md': skillMd('pets') });
    const files = generate({ path: root });
    const content = files['mcp-server.ts'];

    expect(content).toContain(
      "import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';\nimport { skillFiles } from './skills';\n",
    );
    expect(content).toContain(
      `
const skills = await SkillsExtension.load(memorySkillFiles(skillFiles), {
  strict: true,
});

export const createMcpServer = (options?: RequestInit, serverOptions?:`,
    );
    // The extensions of the caller must not replace the skills.
    expect(content).toContain(
      '    {\n      ...serverOptions,\n      extensions: [skills, ...(serverOptions?.extensions ?? [])],\n    },\n  );',
    );
    expect(files['server.ts']).toBe(generateServerFiles(context)['server.ts']);
  });

  it('combines the skills with the other server options', () => {
    const root = createSkillsRoot({ 'pets/SKILL.md': skillMd('pets') });
    const skillsContext = createTestContextSpec({
      spec: {
        ...spec,
        info: { title: 'Pets', version: '2.0.0', description: 'Pets API.' },
      },
      output: {
        target: '/project/src/handlers.ts',
        override: {
          mcp: {
            skills: { path: root },
            cacheHints: { 'tools/list': { ttlMs: 60_000 } },
          },
        },
      },
    });
    const content = generateServerFiles(skillsContext)['mcp-server.ts'];

    expect(content).toContain(
      "    {\n      instructions: 'Pets API.',\n      cacheHints: { 'tools/list': { ttlMs: 60000 } },\n      ...serverOptions,\n      extensions: [skills, ...(serverOptions?.extensions ?? [])],\n    },\n  );",
    );
  });

  it('hands the custom server the same factory as without skills', () => {
    const root = createSkillsRoot({ 'pets/SKILL.md': skillMd('pets') });
    const files = generate(
      { path: root },
      {
        path: '/project/custom-server.ts',
        name: 'customServer',
        default: false,
      },
    );

    expect(files['server.ts']).toContain('\ncustomServer(createMcpServer);\n');
  });

  it('passes prefix and cacheHint to the catalog and always loads it strictly', () => {
    const root = createSkillsRoot({ 'pets/SKILL.md': skillMd('pets') });
    const content = generate({
      path: root,
      prefix: "pet's",
      cacheHint: { ttlMs: 60_000, cacheScope: 'public' },
    })['mcp-server.ts'];

    expect(content).toContain(
      "{\n  prefix: 'pet\\'s',\n  cacheHint: { ttlMs: 60000, cacheScope: 'public' },\n  strict: true,\n});",
    );
  });

  it('writes skills.ts next to mcp-server.ts', async () => {
    const root = createSkillsRoot({ 'pets/SKILL.md': skillMd('pets') });
    const skillsContext = createTestContextSpec({
      spec,
      output: {
        target: '/project/src/handlers.ts',
        override: { mcp: { skills: { path: root } } },
      },
    });
    const files = await generateExtraFiles(
      verbOptions,
      skillsContext.output,
      skillsContext,
    );
    const skillsFile = files.find((file) => file.path.endsWith('skills.ts'));

    expect(skillsFile?.path).toBe(path.join('/project/src', 'skills.ts'));
    expect(skillsFile?.content).toContain(
      "export const skillFiles: Record<string, string | Uint8Array> = {\n  'pets/SKILL.md': ",
    );
  });
});

describe('singleModule', () => {
  const singleContext = createTestContextSpec({
    spec,
    output: {
      target: '/project/api/petstore.yaml.ts',
      override: {
        mcp: {
          singleModule: true,
          handler: {
            path: '/project/src/handler.ts',
            name: 'handle',
            default: false,
          },
        },
      },
    },
  });

  it('writes no other file', async () => {
    expect(
      await generateExtraFiles(
        verbOptions,
        singleContext.output,
        singleContext,
      ),
    ).toEqual([]);
  });

  it('puts the client, the schemas and the handler in the operation', async () => {
    const { implementation, imports } = await generateMcp(
      verbOptions.listPets,
      {
        route: '/',
        pathRoute: '/',
        override: singleContext.output.override,
        context: singleContext,
        output: singleContext.output.target,
      },
      'mcp',
    );

    expect(implementation).toContain('export const listPets = async (');
    expect(implementation).toContain(
      'export const ListPetsInput = zod.object(',
    );
    expect(implementation).toContain('export const listPetsHandler = async (');
    expect(implementation).not.toContain('import ');
    expect(imports).toContainEqual({
      name: 'handle',
      default: false,
      values: true,
      importPath: '../src/handler',
    });
  });

  it('defines the server as `mcp-server.ts` does', () => {
    const { implementation, imports } = generateMcpServerDefinition(
      verbOptions,
      context.output,
      context,
    );

    expect(generateServerFiles(context)['mcp-server.ts']).toContain(
      implementation,
    );
    expect(imports.map(({ name }) => name)).toEqual([
      'McpServer',
      'RegisteredTool',
    ]);
  });
});

describe('generateSkillsFileContent', () => {
  it('embeds text files as strings, sorted by path, nested folders included', () => {
    const root = createSkillsRoot({
      'group/pets/SKILL.md': skillMd('pets'),
      'group/pets/references/flows.md': "it's a \\ path\nnext line",
      'adopt/SKILL.md': skillMd('adopt'),
    });

    expect(generateSkillsFileContent(root)).toBe(
      `export const skillFiles: Record<string, string | Uint8Array> = {
  'adopt/SKILL.md': '---\\nname: adopt\\ndescription: Use the adopt tools\\n---\\n# adopt\\n',
  'group/pets/SKILL.md': '---\\nname: pets\\ndescription: Use the pets tools\\n---\\n# pets\\n',
  'group/pets/references/flows.md': 'it\\'s a \\\\ path\\nnext line',
};
`,
    );
  });

  it('embeds binary files as base64 and emits the decoder only then', () => {
    const root = createSkillsRoot({
      'pets/SKILL.md': skillMd('pets'),
      'pets/assets/logo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff]),
    });
    const content = generateSkillsFileContent(root);

    expect(content).toContain(
      'const fromBase64 = (value: string): Uint8Array =>\n  Uint8Array.from(atob(value), (character) => character.charCodeAt(0));\n\n',
    );
    expect(content).toContain(
      `  'pets/assets/logo.png': fromBase64('${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff]).toString('base64')}'),`,
    );
  });

  it('fails when the path is missing or not a directory', () => {
    const root = createSkillsRoot({ 'file.md': 'x' });

    expect(() => generateSkillsFileContent(path.join(root, 'missing'))).toThrow(
      'is not a directory',
    );
    expect(() => generateSkillsFileContent(path.join(root, 'file.md'))).toThrow(
      'is not a directory',
    );
  });

  it('fails when no SKILL.md is found, since the SDK would serve an empty catalog', () => {
    const root = createSkillsRoot({ 'pets/README.md': 'x' });

    expect(() => generateSkillsFileContent(root)).toThrow('holds no SKILL.md');
  });

  it('fails on a symlink instead of embedding what it points to', () => {
    const root = createSkillsRoot({
      'pets/SKILL.md': skillMd('pets'),
      'outside/secret.md': 'secret',
    });
    // A junction, as Windows needs a privilege for true symbolic links. Node
    // reports both as a symlink. The type is ignored on POSIX.
    fs.symlinkSync(
      path.join(root, 'outside'),
      path.join(root, 'pets', 'link'),
      'junction',
    );

    expect(() => generateSkillsFileContent(root)).toThrow(
      'is not a regular file',
    );
  });
});

describe('fetch override compatibility and event streams', () => {
  const customHandler = {
    path: '/project/custom-handler.ts',
    name: 'customHandler',
    default: false,
  };
  const mutator = {
    name: 'customFetch',
    path: '/project/custom-fetch.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
  };
  const defaultFetch = { includeHttpResponseReturnType: true };
  const generateHandlerFor = (
    verb: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
    output: CreateTestContextSpecOptions['output'] = {},
  ) => {
    const handlerContext = createTestContextSpec({
      spec,
      output: { target: '/project/src/handlers.ts', ...output },
    });
    const operation = createTestGeneratorVerbOptions({
      operationName: 'listPets',
      typeName: 'listPets',
      ...verb,
      override: {
        ...verb.override,
        fetch: { ...defaultFetch, ...verb.override?.fetch },
      },
    });
    return generateMcp(
      operation,
      {
        route: operation.route,
        pathRoute: operation.pathRoute,
        override: handlerContext.output.override,
        context: handlerContext,
        output: handlerContext.output.target,
      },
      'mcp',
    );
  };

  it('rejects includeHttpResponseReturnType: false without a custom handler', () => {
    expect(() =>
      generateHandlerFor({
        override: { fetch: { includeHttpResponseReturnType: false } },
      }),
    ).toThrow(
      /override\.fetch\.includeHttpResponseReturnType: false.*listPets/,
    );
    expect(() =>
      generateHandlerFor({
        mutator,
        override: { fetch: { includeHttpResponseReturnType: false } },
      }),
    ).toThrow(/includeHttpResponseReturnType: false/);
  });

  it('allows includeHttpResponseReturnType: false with an inferred mutator, custom handler, or operation override', () => {
    expect(() =>
      generateHandlerFor({
        mutator: { ...mutator, inferred: true },
        override: { fetch: { includeHttpResponseReturnType: false } },
      }),
    ).not.toThrow();

    expect(() =>
      generateHandlerFor(
        { override: { fetch: { includeHttpResponseReturnType: false } } },
        { override: { mcp: { handler: customHandler } } },
      ),
    ).not.toThrow();

    // Global false overridden to true on the operation compiles today.
    expect(() =>
      generateHandlerFor(
        { override: { fetch: { includeHttpResponseReturnType: true } } },
        { override: { fetch: { includeHttpResponseReturnType: false } } },
      ),
    ).not.toThrow();
  });

  it('rejects requestOptions: false even with a custom handler or mutator', () => {
    expect(() =>
      generateHandlerFor({ override: { requestOptions: false } }),
    ).toThrow(/override\.requestOptions: false.*listPets/);

    expect(() =>
      generateHandlerFor(
        { override: { requestOptions: false } },
        { override: { mcp: { handler: customHandler } } },
      ),
    ).toThrow(/override\.requestOptions: false.*listPets/);

    expect(() =>
      generateHandlerFor({ mutator, override: { requestOptions: false } }),
    ).toThrow(/override\.requestOptions: false.*listPets/);
  });

  it('allows static requestOptions objects and operation-level true over global false', () => {
    expect(() =>
      generateHandlerFor({
        override: { requestOptions: { credentials: 'include' } },
      }),
    ).not.toThrow();

    expect(() =>
      generateHandlerFor(
        { override: { requestOptions: true } },
        { override: { requestOptions: false } },
      ),
    ).not.toThrow();
  });

  it('catches forceSuccessResponse errors only when the client throws them', async () => {
    const withForce = await generateHandlerFor({
      override: { fetch: { forceSuccessResponse: true } },
    });
    expect(withForce.implementation).toContain('try {');
    expect(withForce.implementation).toContain(
      'error instanceof globalThis.Error',
    );
    expect(withForce.implementation).toContain(
      "typeof error.status === 'number'",
    );
    expect(withForce.implementation).toContain(
      'JSON.stringify(error.info ?? null)',
    );
    expect(withForce.implementation).toContain('throw error;');

    const withDefault = await generateHandlerFor();
    expect(withDefault.implementation).not.toContain('catch (error)');

    const withMutator = await generateHandlerFor({
      mutator,
      override: { fetch: { forceSuccessResponse: true } },
    });
    expect(withMutator.implementation).not.toContain('catch (error)');

    const withSseMutator = await generateHandlerFor({
      mutator,
      override: { fetch: { forceSuccessResponse: true } },
      response: {
        types: {
          success: [{ key: '200', contentType: 'text/event-stream' }],
        },
      },
    });
    expect(withSseMutator.implementation).toContain('catch (error)');

    const withKy = await generateHandlerFor(
      { override: { fetch: { forceSuccessResponse: true } } },
      { httpClient: OutputHttpClient.KY },
    );
    expect(withKy.implementation).not.toContain('catch (error)');

    const withCustomHandler = await generateHandlerFor(
      { override: { fetch: { forceSuccessResponse: true } } },
      { override: { mcp: { handler: customHandler } } },
    );
    expect(withCustomHandler.implementation).not.toContain('catch (error)');
  });

  it('passes reconnect: false before ...options in custom handlers for event streams only', async () => {
    const sse = await generateHandlerFor(
      {
        operationName: 'streamEvents',
        typeName: 'streamEvents',
        response: {
          types: {
            success: [{ key: '200', contentType: 'text/event-stream' }],
          },
        },
      },
      { override: { mcp: { handler: customHandler } } },
    );
    expect(sse.implementation).toContain('reconnect: false,');
    expect(sse.implementation.indexOf('reconnect: false,')).toBeLessThan(
      sse.implementation.indexOf('...options,'),
    );

    const sseWithMutator = await generateHandlerFor(
      {
        mutator,
        response: {
          types: {
            success: [{ key: '200', contentType: 'text/event-stream' }],
          },
        },
      },
      { override: { mcp: { handler: customHandler } } },
    );
    expect(sseWithMutator.implementation).toMatch(
      /\.\.\.\(\{ reconnect: false \} as object\),\s+\.\.\.options,/,
    );

    const json = await generateHandlerFor(
      {
        response: {
          types: {
            success: [{ key: '200', contentType: 'application/json' }],
          },
        },
      },
      { override: { mcp: { handler: customHandler } } },
    );
    expect(json.implementation).not.toContain('reconnect');
  });
});

describe('Accept header', () => {
  const item = { type: 'object' as const };
  const generateClient = async (
    contentTypes: string[],
    {
      override = {},
      ...output
    }: NonNullable<CreateTestContextSpecOptions['output']> = {},
  ) => {
    const acceptContext = createTestContextSpec({
      spec: {
        paths: {
          '/items': {
            get: {
              responses: {
                '200': {
                  description: 'ok',
                  content: Object.fromEntries(
                    contentTypes.map((contentType) => [
                      contentType,
                      {
                        schema: contentType.startsWith('text/')
                          ? { type: 'string' as const }
                          : item,
                      },
                    ]),
                  ),
                },
              },
            },
          },
        },
      },
      output: { target: '/project/src/handlers.ts', ...output, override },
    });
    const getItem = createTestGeneratorVerbOptions({
      operationName: 'getItem',
      typeName: 'getItem',
      route: '/items',
      pathRoute: '/items',
      override: { ...generateAllZodSchemas, ...override },
      response: {
        types: {
          success: contentTypes.map((contentType) => ({
            key: '200',
            contentType,
          })),
        },
      },
    });
    const files = await generateExtraFiles(
      { getItem },
      acceptContext.output,
      acceptContext,
    );
    const contentOf = (name: string) =>
      files.find((file) => file.path.endsWith(name))?.content ?? '';
    return {
      client: contentOf('http-client.ts'),
      server: contentOf('mcp-server.ts'),
    };
  };

  it.each([
    [['text/plain', 'application/json'], 'application/json'],
    [['application/json', 'application/xml'], 'application/json'],
    [['text/plain', 'application/vnd.api+json'], 'application/vnd.api+json'],
    [['text/plain', 'application/a`${b}+json'], 'application/a\\`\\${b}+json'],
  ])(
    'names the media type of the output schema for %j',
    async (types, sent) => {
      const { client, server } = await generateClient(types);
      expect(server).toContain('outputSchema: ');
      expect(client).toContain(`{ 'Accept': \`${sent}\` }`);
    },
  );

  it('is not sent for a single media type', async () => {
    const { client, server } = await generateClient(['application/json']);
    expect(server).toContain('outputSchema: ');
    expect(client).not.toMatch(/accept/i);
  });

  it('is not sent without an output schema', async () => {
    const { client, server } = await generateClient([
      'application/json',
      'application/x-ndjson',
    ]);
    expect(server).not.toContain('outputSchema: ');
    expect(client).not.toMatch(/accept/i);
  });

  it('is not sent for a custom handler when the success can stream', async () => {
    const { client, server } = await generateClient(
      ['application/x-ndjson', 'application/json'],
      {
        override: {
          mcp: { handler: { path: '/project/handler.ts', default: false } },
        },
      },
    );
    expect(server).toContain('outputSchema: ');
    expect(client).not.toMatch(/accept/i);
  });
});
