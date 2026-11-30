import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { GeneratorClient, GeneratorVerbOptions } from '@orval/core';
import { OutputClient, OutputMode } from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  generateExtraFiles,
  generateHandlerFile,
  generateHono,
  getContext,
  resolveDefaultSchemaModule,
} from './index';

const verb = (operationName: string) =>
  createTestGeneratorVerbOptions({
    operationName,
    typeName: operationName,
  });

// A handler the user has filled in: a custom import, middleware in the chain, a
// distinctive body marker, and a top-level helper — none of which orval owns.
const userHandler = `import { getPets } from './db';
import { createFactory } from 'hono/factory';
import { ListPetsContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async (c: ListPetsContext) => {
    return c.json(await loadPets()); // BODY_MARKER
  },
);

async function loadPets() {
  return getPets(); // HELPER_BODY
}
`;

describe('generateHandlerFile strategies', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orval-hono-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const args = (file: string, strategy: 'smart' | 'skip' | 'full') => ({
    verbs: [verb('listPets')],
    path: file,
    header: '/* eslint-disable */\n',
    zodModule: path.join(dir, 'endpoints.zod'),
    contextModule: path.join(dir, 'endpoints.context'),
    strategy,
  });

  const writeHandler = async (content = userHandler) => {
    const file = path.join(dir, 'listPets.ts');
    await writeFile(file, content, 'utf8');
    return file;
  };

  it('generates a fresh file when none exists (any strategy)', async () => {
    const file = path.join(dir, 'listPets.ts');
    const result = await generateHandlerFile(args(file, 'smart'));

    expect(result).toContain("import { createFactory } from 'hono/factory';");
    expect(result).toContain('const factory = createFactory();');
    expect(result).toContain(
      'export const listPetsHandlers = factory.createHandlers(',
    );
  });

  it('skip: returns an existing file byte-for-byte', async () => {
    const file = await writeHandler();
    const result = await generateHandlerFile(args(file, 'skip'));
    expect(result).toBe(userHandler);
  });

  it('smart (regenerate, no clean): preserves custom imports, middleware, helpers, and body', async () => {
    const file = await writeHandler();
    const result = await generateHandlerFile(args(file, 'smart'));

    expect(result).toContain("import { getPets } from './db';"); // custom import
    expect(result).toContain('authenticate(),'); // middleware
    expect(result).toContain('async function loadPets() {'); // top-level helper
    expect(result).toContain('HELPER_BODY');
    expect(result).toContain('BODY_MARKER'); // handler body
  });

  it('full: keeps the body but drops custom imports, middleware, and helpers', async () => {
    const file = await writeHandler();
    const result = await generateHandlerFile(args(file, 'full'));

    expect(result).toContain('BODY_MARKER'); // body spliced back
    expect(result).not.toContain("import { getPets } from './db';");
    expect(result).not.toContain('authenticate(),');
    expect(result).not.toContain('async function loadPets()');
  });

  it('full: preserves an unparseable file instead of regenerating with empty bodies', async () => {
    // Body extraction returns `undefined` (not an empty map) when the file
    // can't be parsed. Full mode must fall back to leaving the file untouched
    // rather than rebuilding the wrapper and dropping the user's logic.
    const broken = `${userHandler}\nexport const oops = factory.createHandlers(`;
    const file = await writeHandler(broken);
    const result = await generateHandlerFile(args(file, 'full'));
    expect(result).toBe(broken);
  });

  it('uses zValidator("form") for multipart/form-data bodies', async () => {
    const file = path.join(dir, 'uploadPhoto.ts');
    const formVerb = createTestGeneratorVerbOptions({
      operationName: 'uploadPhoto',
      typeName: 'uploadPhoto',
      pathRoute: '/photo',
      tags: ['default'],
      body: {
        definition: 'UploadPhotoBody',
        contentType: 'multipart/form-data',
      },
    });

    const result = await generateHandlerFile({
      verbs: [formVerb],
      path: file,
      header: '/* eslint-disable */\n',
      validatorModule: path.join(dir, 'endpoints.validator'),
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
    });

    expect(result).toContain("zValidator('form', UploadPhotoBody)");
    expect(result).not.toContain("zValidator('json'");
  });

  // Media type names are case-insensitive (RFC 9110 §8.3.1), so mixed-case
  // form bodies validate as forms and an uppercase JSON response still gets
  // its response validator (#4369).
  it('matches body and response media types regardless of case', async () => {
    const file = path.join(dir, 'uploadPhoto.ts');
    const formVerb = createTestGeneratorVerbOptions({
      operationName: 'uploadPhoto',
      typeName: 'uploadPhoto',
      pathRoute: '/photo',
      tags: ['default'],
      body: {
        definition: 'UploadPhotoBody',
        contentType: 'Multipart/Form-Data',
      },
      response: {
        originalSchema: {
          '200': {
            description: 'OK',
            content: { 'APPLICATION/JSON': { schema: { type: 'string' } } },
          },
        },
      },
    } as Parameters<typeof createTestGeneratorVerbOptions>[0]);

    const result = await generateHandlerFile({
      verbs: [formVerb],
      path: file,
      header: '/* eslint-disable */\n',
      validatorModule: path.join(dir, 'endpoints.validator'),
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
    });

    expect(result).toContain("zValidator('form', UploadPhotoBody)");
    expect(result).toContain("zValidator('response', UploadPhotoResponse)");
  });

  it('emits { optional: true } for optional JSON request bodies with Orval zValidator', async () => {
    const file = path.join(dir, 'syncMigration.ts');
    const optionalBodyVerb = createTestGeneratorVerbOptions({
      operationName: 'syncMigration',
      typeName: 'syncMigration',
      pathRoute: '/sync',
      tags: ['default'],
      body: {
        definition: 'SyncMigrationBody',
        contentType: 'application/json',
        isOptional: true,
      },
    });

    const withOrvalValidator = await generateHandlerFile({
      verbs: [optionalBodyVerb],
      path: file,
      header: '/* eslint-disable */\n',
      validatorModule: path.join(dir, 'endpoints.validator'),
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
    });

    expect(withOrvalValidator).toContain(
      "zValidator('json', SyncMigrationBody, { optional: true })",
    );

    const withHonoValidator = await generateHandlerFile({
      verbs: [optionalBodyVerb],
      path: file,
      header: '/* eslint-disable */\n',
      validatorModule: '@hono/zod-validator',
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
    });

    expect(withHonoValidator).toContain(
      "zValidator('json', SyncMigrationBody)",
    );
    expect(withHonoValidator).not.toContain('{ optional: true }');
  });

  it('does not emit { optional: true } for required JSON bodies or optional form bodies', async () => {
    const file = path.join(dir, 'createPet.ts');
    const requiredJsonVerb = createTestGeneratorVerbOptions({
      operationName: 'createPet',
      typeName: 'createPet',
      pathRoute: '/pets',
      tags: ['default'],
      body: {
        definition: 'CreatePetBody',
        contentType: 'application/json',
        isOptional: false,
      },
    });
    const optionalFormVerb = createTestGeneratorVerbOptions({
      operationName: 'uploadPhoto',
      typeName: 'uploadPhoto',
      pathRoute: '/photo',
      tags: ['default'],
      body: {
        definition: 'UploadPhotoBody',
        contentType: 'multipart/form-data',
        isOptional: true,
      },
    });

    const result = await generateHandlerFile({
      verbs: [requiredJsonVerb, optionalFormVerb],
      path: file,
      header: '/* eslint-disable */\n',
      validatorModule: path.join(dir, 'endpoints.validator'),
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
    });

    expect(result).toContain("zValidator('json', CreatePetBody),");
    expect(result).toContain("zValidator('form', UploadPhotoBody),");
    expect(result).not.toContain('{ optional: true }');
  });
});

// Regression coverage for https://github.com/orval-labs/orval/discussions/3596
//
// `generateModuleSpecifier` used to strip `.ts` unconditionally, producing
// extensionless imports that don't resolve under `module: 'NodeNext'`. It now
// threads the output tsconfig through `getImportExtension` so the runtime
// extension (`.js`) is appended when required.

describe('generateHandlerFile — NodeNext module resolution', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orval-hono-nodenext-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('appends .js to relative handler imports under module: NodeNext', async () => {
    const file = path.join(dir, 'listPets.ts');
    const result = await generateHandlerFile({
      verbs: [verb('listPets')],
      path: file,
      header: '/* eslint-disable */\n',
      zodModule: path.join(dir, 'endpoints.zod.ts'),
      contextModule: path.join(dir, 'endpoints.context.ts'),
      strategy: 'smart',
      tsconfig: { compilerOptions: { module: 'NodeNext' } },
    });

    expect(result).toContain("from './endpoints.context.js';");
  });

  it('keeps relative handler imports extensionless without tsconfig', async () => {
    const file = path.join(dir, 'listPets.ts');
    const result = await generateHandlerFile({
      verbs: [verb('listPets')],
      path: file,
      header: '/* eslint-disable */\n',
      zodModule: path.join(dir, 'endpoints.zod.ts'),
      contextModule: path.join(dir, 'endpoints.context.ts'),
      strategy: 'smart',
    });

    expect(result).toContain("from './endpoints.context';");
  });
});

describe('resolveDefaultSchemaModule', () => {
  const output = (
    overrides: NonNullable<
      Parameters<typeof createTestContextSpec>[0]
    >['output'] = {},
  ) =>
    createTestContextSpec({
      output: {
        target: '/out/client.generated.ts',
        fileExtension: '.generated.ts',
        mode: OutputMode.SPLIT,
        schemas: undefined,
        ...overrides,
      },
    }).output;

  it('does not leave `.generated` behind for a multi-part fileExtension', () => {
    // A naive last-extension strip on `/out/client.generated.ts` leaves
    // `/out/client.generated`, which then produced
    // `client.generated.schemas.generated.ts` instead of
    // `client.schemas.generated.ts`.
    expect(resolveDefaultSchemaModule(output({}))).toBe(
      '/out/client.schemas.generated.ts',
    );
  });

  it('still works for a single-part fileExtension', () => {
    expect(
      resolveDefaultSchemaModule(
        output({ target: '/out/client.ts', fileExtension: '.ts' }),
      ),
    ).toBe('/out/client.schemas.ts');
  });

  it('strips the target extension when it differs from fileExtension', () => {
    // `getFileInfo`'s `filename` only strips the extension it was handed, so a
    // target that does not carry `fileExtension` kept its own `.ts` and
    // produced `/out/client.ts.schemas.generated.ts`.
    expect(
      resolveDefaultSchemaModule(output({ target: '/out/client.ts' })),
    ).toBe('/out/client.schemas.generated.ts');
  });

  it('keeps a dot that belongs to the filename', () => {
    expect(
      resolveDefaultSchemaModule(
        output({ target: '/out/client.v1.ts', fileExtension: '.ts' }),
      ),
    ).toBe('/out/client.v1.schemas.ts');
  });

  it('returns the target path itself in single mode', () => {
    expect(
      resolveDefaultSchemaModule(output({ mode: OutputMode.SINGLE })),
    ).toBe('/out/client.generated.ts');
  });

  it('returns the configured schemas directory when set', () => {
    // Normalized `output.schemas` is a directory path; getFileInfo treats an
    // extension-less path as a directory, so dirname resolves to the
    // directory itself, not its parent.
    expect(resolveDefaultSchemaModule(output({ schemas: '/out/model' }))).toBe(
      '/out/model',
    );
    expect(
      resolveDefaultSchemaModule(
        output({ schemas: '/out/model/index.generated.ts' }),
      ),
    ).toBe('/out/model');
  });
});

describe('single-quote escaping in generated route literals', () => {
  const contextVerb = (
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      operationName: 'getItem',
      typeName: 'getItem',
      verb: 'get',
      pathRoute: "/api/v1/it's-endpoint/{id}",
      params: [
        {
          name: 'id',
          definition: 'id: string',
          required: true,
          imports: [],
          implementation: 'id: string',
          default: false,
        },
      ],
      ...overrides,
    });

  it('escapes a quote in the path of the generated context type', () => {
    const context = getContext(contextVerb());

    expect(context).toContain(
      String.raw`Context<E, '/api/v1/it\'s-endpoint/:id'`,
    );
  });

  it('escapes an injected type declaration in the path of the context type', () => {
    const context = getContext(
      contextVerb({
        pathRoute: "/api/v1/'; type Injected = any //",
        params: [],
      }),
    );

    expect(context).toContain(
      String.raw`Context<E, '/api/v1/\'; type Injected = any //'`,
    );
    expect(context).not.toContain('type Injected = any //<');
  });

  it('escapes a quote in the path of the generated route registration', () => {
    const client = generateHono(
      contextVerb(),
      createTestGeneratorOptions({
        pathRoute: "/api/v1/it's-endpoint/{id}",
        override: { hono: { compositeRoute: '' } },
      }),
      OutputClient.HONO,
    ) as GeneratorClient;

    expect(client.implementation).toContain(
      String.raw`.get('/api/v1/it\'s-endpoint/:id', ...getItemHandlers)`,
    );
  });
});

describe('formatType', () => {
  it('imports the decode function into the zod file', async () => {
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/events': {
            get: {
              operationId: 'listEvents',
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
        target: '/project/src/endpoints.ts',
        client: OutputClient.HONO,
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
      {
        listEvents: createTestGeneratorVerbOptions({
          operationName: 'listEvents',
          typeName: 'listEvents',
          route: '/events',
          pathRoute: '/events',
          override: { zod: { generate: { query: true } } },
        }),
      },
      context.output,
      context,
    );
    const content =
      files.find((file) => file.path.endsWith('endpoints.zod.ts'))?.content ??
      '';

    expect(content).toContain('.transform((value) => dayjs(value))');
    expect(content).toContain(
      "import * as zod from 'zod';\nimport dayjs from 'dayjs';\n\n",
    );
  });
});

describe('getContext and context file generation', () => {
  it('emits header and optional JSON body types in Context', () => {
    const context = getContext(
      createTestGeneratorVerbOptions({
        operationName: 'syncCustomer',
        typeName: 'syncCustomer',
        pathRoute: '/customers/{customerId}/sync',
        headers: {
          schema: { name: 'SyncCustomerHeaders', model: '', imports: [] },
          deps: [],
          isOptional: false,
        },
        body: {
          definition: 'SyncCustomerBody',
          contentType: 'application/json',
          isOptional: true,
        },
      }),
    );

    expect(context).toContain(
      'in: { header: SyncCustomerHeaders,json?: SyncCustomerBody, }',
    );
    expect(context).toContain(
      'out: { header: SyncCustomerHeaders,json: SyncCustomerBody | undefined, }',
    );

    const honoValidatorContext = getContext(
      createTestGeneratorVerbOptions({
        operationName: 'syncCustomer',
        typeName: 'syncCustomer',
        pathRoute: '/customers/{customerId}/sync',
        body: {
          definition: 'SyncCustomerBody',
          contentType: 'application/json',
          isOptional: true,
        },
      }),
      'hono',
    );

    expect(honoValidatorContext).toContain('in: { json: SyncCustomerBody, }');
    expect(honoValidatorContext).toContain('out: { json: SyncCustomerBody, }');
  });

  it('imports the header schema type in the generated context file', async () => {
    const contextSpec = createTestContextSpec({
      spec: {
        paths: {
          '/sync': {
            post: {
              operationId: 'syncCustomer',
              responses: { '200': { description: 'ok' } },
            },
          },
        },
      },
      output: {
        target: '/project/src/endpoints.ts',
        mode: OutputMode.SPLIT,
        client: OutputClient.HONO,
        headers: true,
      },
    });

    const files = await generateExtraFiles(
      {
        syncCustomer: createTestGeneratorVerbOptions({
          operationName: 'syncCustomer',
          typeName: 'syncCustomer',
          route: '/sync',
          pathRoute: '/sync',
          headers: {
            schema: { name: 'SyncCustomerHeaders', model: '', imports: [] },
            deps: [],
            isOptional: false,
          },
        }),
      },
      contextSpec.output,
      contextSpec,
    );

    const contextFile =
      files.find((file) => file.path.endsWith('endpoints.context.ts'))
        ?.content ?? '';

    expect(contextFile).toContain('SyncCustomerHeaders');
    expect(contextFile).toContain("from './endpoints.schemas'");
  });
});
