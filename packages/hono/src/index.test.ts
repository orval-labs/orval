import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  type GeneratorClient,
  type GeneratorVerbOptions,
  type OpenApiOperationObject,
  OutputClient,
  OutputMode,
  generateVerbOptions,
} from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { typeCheck } from '../../core/src/test-utils/typescript';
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

it('generates the validator without a separate TypeScript template', async () => {
  const dir = await mkdtemp(path.join(import.meta.dirname, '../.bundle-'));
  try {
    await cp(new URL('../dist', import.meta.url), dir, {
      recursive: true,
      filter: (file) => !file.endsWith('.ts'),
    });
    const entry = pathToFileURL(path.join(dir, 'index.mjs'));
    const bundled = (await import(entry.href)) as typeof import('./index');
    const context = createTestContextSpec({
      output: { target: 'api.ts', override: { hono: { validator: true } } },
    });
    const files = await bundled.generateExtraFiles({}, context.output, context);
    const validator = files.find((file) => file.path.endsWith('.validator.ts'));
    const template = new URL('./zValidator.ts', import.meta.url);
    expect(validator?.content).toContain(await readFile(template, 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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

  it.each([
    ['4.13.26', 'factory.createHandlers('],
    ['5.0.2', '['],
  ])('generates handler wrappers for Hono %s', async (version, initializer) => {
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/': {
            get: {
              operationId: 'listPets',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      },
      output: {
        client: OutputClient.HONO,
        target: path.join(dir, 'endpoints.ts'),
        packageJson: { resolvedVersions: { hono: version } },
      },
    });
    const files = await generateExtraFiles(
      { listPets: verb('listPets') },
      context.output,
      context,
    );
    const handler = files.find((file) =>
      file.path.endsWith('.handlers.ts'),
    )?.content;

    expect(handler).toContain(`export const listPetsHandlers = ${initializer}`);
    if (version.startsWith('5.')) {
      expect(handler).toContain('] as const;');
      expect(handler).not.toContain('createFactory');
      expect(handler).not.toContain('createHandlers');
    }
  });

  it('preserves a Hono 5 handler body when regenerating the tuple', async () => {
    const file =
      await writeHandler(`import type { ListPetsContext } from './endpoints.context';
export const listPetsHandlers = [
  authenticate(),
  async (c: ListPetsContext) => c.json({ marker: 'BODY_MARKER' }),
] as const;
`);
    const full = await generateHandlerFile({
      ...args(file, 'full'),
      useHandlerTuple: true,
    });
    const smart = await generateHandlerFile({
      ...args(file, 'smart'),
      verbs: [verb('listPets'), verb('createPet')],
      useHandlerTuple: true,
    });

    expect(full).toContain('export const listPetsHandlers = [');
    expect(full).toContain("return c.json({ marker: 'BODY_MARKER' });");
    expect(smart).toContain('authenticate(),');
    expect(smart).toContain('BODY_MARKER');
    expect(smart).toContain('export const createPetHandlers = [');
    expect(smart).not.toContain('createFactory');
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

  it('full: preserves an expression body and custom parameter name', async () => {
    const exprHandler = `import { createFactory } from 'hono/factory';
import type { ListPetsContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async (ctx: ListPetsContext) => ctx.json({ ok: true }),
);
`;
    const file = await writeHandler(exprHandler);
    const result = await generateHandlerFile(args(file, 'full'));

    expect(result).not.toContain('authenticate(),');
    expect(result).toContain('async (ctx: ListPetsContext) => {');
    expect(result).toContain('return ctx.json({ ok: true });');
  });

  it('full: preserves a destructured parameter binding without rewriting it to c', async () => {
    const destructuredHandler = `import { createFactory } from 'hono/factory';
import type { ListPetsContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async ({ req }: ListPetsContext) => new Response(req.url),
);
`;
    const file = await writeHandler(destructuredHandler);
    const result = await generateHandlerFile(args(file, 'full'));

    expect(result).not.toContain('authenticate(),');
    expect(result).toContain(
      'async ({ req }: ListPetsContext) => new Response(req.url),',
    );
  });

  it('full: preserves a named FunctionExpression while normalizing an aliased context type', async () => {
    const namedFnHandler = `import { createFactory } from 'hono/factory';
import type { ListPetsContext as Ctx } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async function endpoint(c: Ctx) {
    return c.json({ name: endpoint.name });
  },
);
`;
    const file = await writeHandler(namedFnHandler);
    const result = await generateHandlerFile(args(file, 'full'));

    expect(result).not.toContain('authenticate(),');
    expect(result).not.toContain('Ctx');
    expect(result).toContain('async function endpoint(c: ListPetsContext) {');
    expect(result).toContain('endpoint.name');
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

    // In Hono validator mode, smart reconciliation must not rewrite existing
    // 4-arg `@hono/zod-validator` options to add Orval's `optional` flag.
    const existingHonoFile = path.join(dir, 'syncMigrationHono.ts');
    const existingHonoSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '@hono/zod-validator';
import type { SyncMigrationContext } from './endpoints.context';
import { SyncMigrationBody } from './endpoints.zod';

const factory = createFactory();

export const syncMigrationHandlers = factory.createHandlers(
  zValidator('json', SyncMigrationBody, myHook, honoOpts),
  async (c: SyncMigrationContext) => c.json({}),
);
`;
    await writeFile(existingHonoFile, existingHonoSource, 'utf8');
    const reconciledHono = await generateHandlerFile({
      verbs: [optionalBodyVerb],
      path: existingHonoFile,
      header: '/* eslint-disable */\n',
      validatorModule: '@hono/zod-validator',
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
    });
    expect(reconciledHono).toBe(existingHonoSource);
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

  it('applies per-operation strategies in handlers mode (one file per operation)', async () => {
    const handlersDir = path.join(dir, 'handlers');
    const jsonResponse = {
      '200': {
        description: 'OK',
        content: {
          'application/json': { schema: { type: 'object' as const } },
        },
      },
    };
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/pets': {
            get: { operationId: 'listPets', responses: jsonResponse },
          },
          '/hot': {
            get: { operationId: 'getHotEndpoint', responses: jsonResponse },
          },
          '/reset': {
            post: { operationId: 'resetMe', responses: jsonResponse },
          },
        },
      },
      output: {
        target: path.join(dir, 'endpoints.ts'),
        mode: OutputMode.SPLIT,
        client: OutputClient.HONO,
        override: {
          hono: {
            handlers: handlersDir,
            handlerGenerationStrategy: 'smart',
            validator: true,
          },
        },
      },
    });

    const listPetsVerb = createTestGeneratorVerbOptions({
      operationName: 'listPets',
      typeName: 'listPets',
      route: '/pets',
      pathRoute: '/pets',
      verb: 'get',
      response: { originalSchema: jsonResponse },
      override: { hono: { handlerGenerationStrategy: 'smart' } },
    } as Parameters<typeof createTestGeneratorVerbOptions>[0]);
    const hotEndpointVerb = createTestGeneratorVerbOptions({
      operationName: 'getHotEndpoint',
      typeName: 'getHotEndpoint',
      route: '/hot',
      pathRoute: '/hot',
      verb: 'get',
      response: { originalSchema: jsonResponse },
      override: { hono: { handlerGenerationStrategy: 'skip' } },
    } as Parameters<typeof createTestGeneratorVerbOptions>[0]);
    const resetMeVerb = createTestGeneratorVerbOptions({
      operationName: 'resetMe',
      typeName: 'resetMe',
      route: '/reset',
      pathRoute: '/reset',
      verb: 'post',
      response: { originalSchema: jsonResponse },
      override: { hono: { handlerGenerationStrategy: 'full' } },
    } as Parameters<typeof createTestGeneratorVerbOptions>[0]);

    const { mkdir } = await import('node:fs/promises');
    await mkdir(handlersDir, { recursive: true });

    const existingList = `import { db } from './db';
import { createFactory } from 'hono/factory';
import type { ListPetsContext } from '../endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async (c: ListPetsContext) => {
    return c.json(db.all()); // LIST_BODY
  },
);
`;
    const existingHot = `import { createFactory } from 'hono/factory';
import type { GetHotEndpointContext } from '../endpoints.context';

const factory = createFactory();

export const getHotEndpointHandlers = factory.createHandlers(
  async (c: GetHotEndpointContext) => {
    return c.json({ fast: true }); // HOT_BODY
  },
);
`;
    const existingReset = `import { custom } from './custom';
import { createFactory } from 'hono/factory';
import type { ResetMeContext } from '../endpoints.context';

const factory = createFactory();

export const resetMeHandlers = factory.createHandlers(
  authenticate(),
  async (c: ResetMeContext) => {
    return c.json(custom()); // RESET_BODY
  },
);
`;

    await writeFile(
      path.join(handlersDir, 'listPets.ts'),
      existingList,
      'utf8',
    );
    await writeFile(
      path.join(handlersDir, 'getHotEndpoint.ts'),
      existingHot,
      'utf8',
    );
    await writeFile(
      path.join(handlersDir, 'resetMe.ts'),
      existingReset,
      'utf8',
    );

    const files = await generateExtraFiles(
      {
        listPets: listPetsVerb,
        getHotEndpoint: hotEndpointVerb,
        resetMe: resetMeVerb,
      },
      context.output,
      context,
    );

    const listOut = files.find((f) => f.path.endsWith('listPets.ts'))?.content;
    const hotOut = files.find((f) =>
      f.path.endsWith('getHotEndpoint.ts'),
    )?.content;
    const resetOut = files.find((f) => f.path.endsWith('resetMe.ts'))?.content;

    expect(listOut).toContain("import { db } from './db';");
    expect(listOut).toContain('authenticate(),');
    expect(listOut).toContain("zValidator('response', ListPetsResponse),");
    expect(listOut).toContain('LIST_BODY');

    expect(hotOut).toBe(existingHot);

    expect(resetOut).not.toContain("import { custom } from './custom';");
    expect(resetOut).not.toContain('authenticate(),');
    expect(resetOut).toContain("zValidator('response', ResetMeResponse),");
    expect(resetOut).toContain('RESET_BODY');
  });

  it('applies per-operation strategies inside a shared multi-handler file', async () => {
    const jsonResponse = {
      '200': {
        description: 'OK',
        content: {
          'application/json': { schema: { type: 'object' as const } },
        },
      },
    };
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/pets': {
            get: { operationId: 'listPets', responses: jsonResponse },
          },
          '/hot': {
            get: { operationId: 'getHotEndpoint', responses: jsonResponse },
          },
        },
      },
      output: {
        target: path.join(dir, 'endpoints.ts'),
        mode: OutputMode.SINGLE,
        client: OutputClient.HONO,
        override: {
          hono: {
            handlerGenerationStrategy: 'smart',
            validator: true,
          },
        },
      },
    });

    const listPetsVerb = createTestGeneratorVerbOptions({
      operationName: 'listPets',
      typeName: 'listPets',
      route: '/pets',
      pathRoute: '/pets',
      verb: 'get',
      response: { originalSchema: jsonResponse },
      override: { hono: { handlerGenerationStrategy: 'smart' } },
    } as Parameters<typeof createTestGeneratorVerbOptions>[0]);
    const hotEndpointVerb = createTestGeneratorVerbOptions({
      operationName: 'getHotEndpoint',
      typeName: 'getHotEndpoint',
      route: '/hot',
      pathRoute: '/hot',
      verb: 'get',
      response: { originalSchema: jsonResponse },
      override: { hono: { handlerGenerationStrategy: 'skip' } },
    } as Parameters<typeof createTestGeneratorVerbOptions>[0]);

    const existingShared = `import { createFactory } from 'hono/factory';
import type { ListPetsContext, GetHotEndpointContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json([]); // LIST_BODY
  },
);

export const getHotEndpointHandlers = factory.createHandlers(
  async (c: GetHotEndpointContext) => {
    return c.json({ fast: true }); // HOT_BODY
  },
);
`;
    const sharedPath = path.join(dir, 'endpoints.handlers.ts');
    await writeFile(sharedPath, existingShared, 'utf8');

    const files = await generateExtraFiles(
      {
        listPets: listPetsVerb,
        getHotEndpoint: hotEndpointVerb,
      },
      context.output,
      context,
    );

    const sharedOut = files.find((f) => f.path === sharedPath)?.content;
    expect(sharedOut).toContain("zValidator('response', ListPetsResponse),");
    expect(sharedOut).toContain('LIST_BODY');
    expect(sharedOut).toContain('HOT_BODY');
    expect(sharedOut).not.toContain('GetHotEndpointResponse');
  });

  it('returns a shared multi-handler file byte-for-byte when every verb resolves to skip and all exports exist', async () => {
    const file = path.join(dir, 'endpoints.handlers.ts');
    const existing = `// custom file header\nexport const listPetsHandlers = factory.createHandlers(async (c) => c.json([]));\nexport const createPetsHandlers = factory.createHandlers(async (c) => c.json({}));\n`;
    await writeFile(file, existing, 'utf8');

    const result = await generateHandlerFile({
      verbs: [verb('listPets'), verb('createPets')],
      path: file,
      header: '/* eslint-disable */\n',
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
      strategyFor: () => 'skip',
    });

    expect(result).toBe(existing);
  });

  it('appends a newly added skip operation to an existing shared file when output-level strategy is smart', async () => {
    const file = path.join(dir, 'endpoints.handlers.ts');
    const existing = `import { createFactory } from 'hono/factory';
import type { ListPetsContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => c.json([]),
);
`;
    await writeFile(file, existing, 'utf8');

    const result = await generateHandlerFile({
      verbs: [verb('listPets'), verb('createPets')],
      path: file,
      header: '/* eslint-disable */\n',
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
      strategyFor: () => 'skip',
    });

    expect(result).toContain('export const listPetsHandlers =');
    expect(result).toContain('export const createPetsHandlers =');
    expect(result).toContain('CreatePetsContext');
  });

  it('keeps shared helpers when every verb in a shared file uses a per-operation full override under smart default', async () => {
    const file = path.join(dir, 'endpoints.handlers.ts');
    const existing = `import { db } from './db';
import { createFactory } from 'hono/factory';
import type { ListPetsContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async (c: ListPetsContext) => {
    return c.json(db.list()); // BODY_MARKER
  },
);

function sharedHelper() {
  return db.list();
}
`;
    await writeFile(file, existing, 'utf8');

    const result = await generateHandlerFile({
      verbs: [verb('listPets')],
      path: file,
      header: '/* eslint-disable */\n',
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'smart',
      strategyFor: () => 'full',
    });

    expect(result).not.toContain('authenticate(),');
    expect(result).toContain('BODY_MARKER');
    expect(result).toContain("import { db } from './db';");
    expect(result).toContain('function sharedHelper()');
  });

  it('honors the output-level strategy fallback when a shared file has zero operations', async () => {
    const file = path.join(dir, 'endpoints.handlers.ts');
    const existing = `// custom preserved file\n`;
    await writeFile(file, existing, 'utf8');

    const result = await generateHandlerFile({
      verbs: [],
      path: file,
      header: '/* eslint-disable */\n',
      zodModule: path.join(dir, 'endpoints.zod'),
      contextModule: path.join(dir, 'endpoints.context'),
      strategy: 'skip',
      strategyFor: () => 'smart',
    });

    expect(result).toBe(existing);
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

describe('generated Hono context', () => {
  it.each([false, true])(
    'types validated path parameters, headers, and optional JSON with useReadonly=%s',
    async (useReadonly) => {
      const pathRoute = '/items/{scope.id}';
      const operation: OpenApiOperationObject = {
        operationId: 'updateItem',
        parameters: [
          {
            name: 'scope.id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['note'],
                properties: { note: { type: 'string' } },
              },
            },
          },
        },
        responses: { 204: { description: 'Success' } },
      };
      const context = createTestContextSpec({
        spec: { paths: { [pathRoute]: { post: operation } } },
        output: {
          target: '/project/src/endpoints.ts',
          mode: OutputMode.SPLIT,
          client: OutputClient.HONO,
          headers: true,
        },
        override: { useReadonly },
      });
      const [updateItem] = await generateVerbOptions({
        verb: 'post',
        route: '/items/${scopeId}',
        pathRoute,
        operation,
        context,
        output: context.output,
      });
      const files = await generateExtraFiles(
        { updateItem },
        context.output,
        context,
      );

      expect(
        typeCheck(
          {
            'endpoints.context.ts': files.find((file) =>
              file.path.endsWith('endpoints.context.ts'),
            )?.content,
            'endpoints.schemas.ts': [
              updateItem.headers?.schema.model,
              ...updateItem.body.schemas.map(({ model }) => model),
            ].join('\n'),
            'handler.ts': `
import { createFactory } from 'hono/factory';
import type { UpdateItemContext } from './endpoints.context';

export const updateItemHandlers = createFactory().createHandlers((c: UpdateItemContext) => {
  const params = c.req.valid('param');
  const scopeId: string = params['scope.id'];
  ${useReadonly ? '// @ts-expect-error Path parameters are readonly.' : ''}
  params['scope.id'] = 'updated';

  const headers = c.req.valid('header');
  const key: string = headers['Idempotency-Key'];
  ${useReadonly ? '// @ts-expect-error Header properties are readonly.' : ''}
  headers['Idempotency-Key'] = 'updated';

  const body = c.req.valid('json');
  // @ts-expect-error An optional request body must be narrowed first.
  void body.note;
  if (body !== undefined) {
    ${useReadonly ? '// @ts-expect-error Request body properties are readonly.' : ''}
    body.note = 'updated';
  }
  return c.json({ scopeId, key, note: body?.note });
});
`,
          },
          {
            tempParent: path.resolve(import.meta.dirname, '..'),
            compilerOptions: {
              strict: true,
              skipLibCheck: true,
              types: [],
              module: 'ESNext',
              moduleResolution: 'Bundler',
              target: 'ES2022',
            },
          },
        ),
      ).toEqual([]);
    },
  );
});

describe('generated Hono routes', () => {
  it.each(['get', 'put', 'post', 'delete', 'options', 'patch'] as const)(
    'registers %s with its own method',
    (method) => {
      const client = generateHono(
        createTestGeneratorVerbOptions({
          operationName: 'runItem',
          verb: method,
        }),
        createTestGeneratorOptions({
          pathRoute: '/items',
          override: { hono: { compositeRoute: '' } },
        }),
        OutputClient.HONO,
      ) as GeneratorClient;

      expect(client.implementation).toContain(
        `.${method}('/items', ...runItemHandlers)`,
      );
    },
  );

  it.each(['head', 'query'] as const)(
    'registers %s through on() and keeps the types of the handlers',
    (method) => {
      const client = generateHono(
        createTestGeneratorVerbOptions({
          operationName: 'runItem',
          verb: method,
        }),
        createTestGeneratorOptions({
          pathRoute: '/items/{id}',
          override: { hono: { compositeRoute: '' } },
        }),
        OutputClient.HONO,
      ) as GeneratorClient;

      expect(client.implementation).toContain(
        `.on('${method.toUpperCase()}', '/items/:id', ...runItemHandlers)`,
      );
      expect(
        typeCheck(
          {
            'route.ts': `
import { Hono } from 'hono';
import type { ExtractSchema } from 'hono/types';
import { createFactory } from 'hono/factory';
import { validator } from 'hono/validator';

const runItemHandlers = createFactory().createHandlers(
  validator('query', () => ({ limit: 1 })),
  (c) => {
    const limit: number = c.req.valid('query').limit;
    return c.json({ limit });
  },
);
const app = new Hono()${client.implementation};
type Route = ExtractSchema<typeof app>['/items/:id']['$${method}'];
export const output: Route['output'] = { limit: 1 };
// @ts-expect-error The route keeps the response type of the handler.
export const wrong: Route['output'] = { limit: 'one' };
`,
          },
          {
            tempParent: path.resolve(import.meta.dirname, '..'),
            compilerOptions: {
              strict: true,
              skipLibCheck: true,
              types: [],
              module: 'ESNext',
              moduleResolution: 'Bundler',
              target: 'ES2022',
            },
          },
        ),
      ).toEqual([]);
    },
  );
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
  });

  it.each([
    ['an enum value', "'user:read' | 'user:write'"],
    ['an inline object', '{\n  lat: number;\n  lng: number;\n}'],
  ])('keeps the colons of %s in a path parameter type', (_, type) => {
    const context = getContext(
      createTestGeneratorVerbOptions({
        operationName: 'getItem',
        typeName: 'getItem',
        pathRoute: '/items/{key}',
        params: [
          {
            name: 'key',
            definition: `key: ${type}`,
            implementation: `key: ${type}`,
            default: undefined,
            required: true,
            imports: [],
          },
        ],
      }),
    );

    expect(context).toContain(`in: { param: {\n key: ${type},\n },`);
  });

  it('keeps JSON body required in Context when override.hono.validator is hono', async () => {
    const contextSpec = createTestContextSpec({
      spec: {
        paths: {
          '/sync': {
            post: {
              operationId: 'syncCustomer',
              requestBody: {
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
              responses: { '200': { description: 'ok' } },
            },
          },
        },
      },
      output: {
        target: '/project/src/endpoints.ts',
        mode: OutputMode.SPLIT,
        client: OutputClient.HONO,
        override: {
          hono: {
            validator: 'hono',
          },
        },
      },
    });

    const files = await generateExtraFiles(
      {
        syncCustomer: createTestGeneratorVerbOptions({
          verb: 'post',
          override: { zod: { generate: { body: true } } },
          operationName: 'syncCustomer',
          typeName: 'syncCustomer',
          route: '/sync',
          pathRoute: '/sync',
          body: {
            definition: 'SyncCustomerBody',
            contentType: 'application/json',
            isOptional: true,
          },
        }),
      },
      contextSpec.output,
      contextSpec,
    );

    const contextFile =
      files.find((file) => file.path.endsWith('endpoints.context.ts'))
        ?.content ?? '';

    expect(contextFile).toContain('in: { json: SyncCustomerBody, }');
    expect(contextFile).toContain('out: { json: SyncCustomerBody, }');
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

describe('request parts without a Zod schema', () => {
  it.each([
    'application/octet-stream',
    'image/png',
    'text/plain',
    'application/xml',
  ])(
    'registers no validator and types no value for a %s body',
    async (contentType) => {
      const operation: OpenApiOperationObject = {
        operationId: 'upload',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: { [contentType]: { schema: { type: 'string' } } },
        },
        responses: { 204: { description: 'Success' } },
      };
      const context = createTestContextSpec({
        spec: { paths: { '/files/{id}': { put: operation } } },
        output: {
          target: '/project/src/endpoints.ts',
          client: OutputClient.HONO,
        },
        override: {
          hono: { validator: true },
          zod: { generate: { param: true, body: true } },
        },
      });
      const [upload] = await generateVerbOptions({
        verb: 'put',
        route: '/files/${id}',
        pathRoute: '/files/{id}',
        operation,
        context,
        output: context.output,
      });
      const files = await generateExtraFiles(
        { upload },
        context.output,
        context,
      );
      const handlers = files.find((file) =>
        file.path.endsWith('.handlers.ts'),
      )?.content;

      expect(handlers).toContain("zValidator('param', UploadParams)");
      expect(handlers).not.toContain('UploadBody');

      const contexts = files.find((file) =>
        file.path.endsWith('.context.ts'),
      )?.content;
      expect(contexts).toContain('param: {');
      expect(contexts).not.toContain('json');
    },
  );
});
