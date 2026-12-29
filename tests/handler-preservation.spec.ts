import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { generate } from 'orval';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../packages/core/src/test-utils/typescript';

const spec = {
  openapi: '3.1.0',
  info: { title: 'Test', version: '1.0.0' },
  paths: {
    '/pets': {
      post: {
        operationId: 'createPet',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
                required: ['name'],
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { id: { type: 'number' } },
                  required: ['id'],
                },
              },
            },
          },
        },
      },
    },
  },
};

// No `clean` — handler files must survive regeneration.
const config = {
  input: { target: spec },
  output: {
    target: 'src/endpoints.ts',
    mode: 'split',
    client: 'hono',
    override: { hono: { handlers: 'src/handlers' } },
  },
} as unknown as Parameters<typeof generate>[0];

describe('hono handler preservation (end-to-end, clean disabled)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'orval-hono-preserve-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('preserves custom imports, middleware, helpers, and bodies across regeneration', async () => {
    // 1. first generation → fresh handler stub
    await generate(config, dir);
    const handlerPath = path.join(dir, 'src/handlers/createPet.ts');
    const fresh = await readFile(handlerPath, 'utf8');
    expect(fresh).toContain('createPetHandlers');
    expect(fresh).toContain("zValidator('json'");
    expect(fresh).toContain("zValidator('response'");

    // 2. the user fills it in: custom imports, middleware, body, top-level helper
    const edited =
      fresh
        .replace(
          "import { createFactory } from 'hono/factory';",
          "import { db } from '../db';\nimport { authenticate } from '../mw';\nimport { createFactory } from 'hono/factory';",
        )
        .replace(
          'export const createPetHandlers = factory.createHandlers(',
          'export const createPetHandlers = factory.createHandlers(\n  authenticate(),',
        )
        // Inject a body into the handler arrow. Match the first `=> {` with a
        // regex tolerant of arrow/brace spacing so this stays correct if the
        // generated formatting shifts.
        .replace(
          /=>\s*\{/,
          '=> {\n    return c.json(await save()); // USER_BODY',
        ) + '\nasync function save() {\n  return db.insert();\n}\n';
    await writeFile(handlerPath, edited, 'utf8');

    // 3. regenerate with the default `smart` strategy and no clean
    await generate(config, dir);
    const result = await readFile(handlerPath, 'utf8');

    // user-authored code survives
    expect(result).toContain("import { db } from '../db';");
    expect(result).toContain("import { authenticate } from '../mw';");
    expect(result).toContain('authenticate(),');
    expect(result).toContain('async function save() {');
    expect(result).toContain('USER_BODY');
    // orval-owned validators remain in sync
    expect(result).toContain("zValidator('json'");
    expect(result).toContain("zValidator('response'");
  });

  it('supports per-operation handlerGenerationStrategy in handlers mode (one file per operation)', async () => {
    const multiSpec = {
      openapi: '3.1.0',
      info: { title: 'Test', version: '1.0.0' },
      paths: {
        '/pets': {
          get: {
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          post: {
            operationId: 'createPet',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                    required: ['name'],
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { id: { type: 'number' } },
                      required: ['id'],
                    },
                  },
                },
              },
            },
          },
        },
        '/pets/reset': {
          post: {
            operationId: 'resetPets',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { ok: { type: 'boolean' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    const multiConfig = {
      input: { target: multiSpec },
      output: {
        target: 'src/endpoints.ts',
        mode: 'split',
        client: 'hono',
        override: {
          hono: {
            handlers: 'src/handlers',
            handlerGenerationStrategy: 'smart',
          },
          operations: {
            createPet: {
              hono: { handlerGenerationStrategy: 'skip' },
            },
            resetPets: {
              hono: { handlerGenerationStrategy: 'full' },
            },
          },
        },
      },
    } as unknown as Parameters<typeof generate>[0];

    await generate(multiConfig, dir);

    const listPath = path.join(dir, 'src/handlers/listPets.ts');
    const createPath = path.join(dir, 'src/handlers/createPet.ts');
    const resetPath = path.join(dir, 'src/handlers/resetPets.ts');

    const editedList = (await readFile(listPath, 'utf8'))
      .replace(/zValidator\('response'[^\n]*\n/, '')
      .replace(
        'export const listPetsHandlers = factory.createHandlers(',
        'export const listPetsHandlers = factory.createHandlers(\n  authenticate(),',
      )
      .replace(/=>\s*\{/, '=> {\n    return c.json([]); // LIST_BODY');
    await writeFile(listPath, editedList, 'utf8');

    const editedCreate = (await readFile(createPath, 'utf8'))
      .replace(/zValidator\('response'[^\n]*\n/, '')
      .replace(/,?\s*CreatePetResponse\s*,?/, '\n')
      .replace(/=>\s*\{/, '=> {\n    return c.json({ id: 1 }); // CREATE_BODY');
    await writeFile(createPath, editedCreate, 'utf8');

    const editedReset = (await readFile(resetPath, 'utf8'))
      .replace(
        'export const resetPetsHandlers = factory.createHandlers(',
        'export const resetPetsHandlers = factory.createHandlers(\n  authenticate(),',
      )
      .replace(
        /=>\s*\{/,
        '=> {\n    return c.json({ ok: true }); // RESET_BODY',
      );
    await writeFile(resetPath, editedReset, 'utf8');

    await generate(multiConfig, dir);

    const listAfter = await readFile(listPath, 'utf8');
    const createAfter = await readFile(createPath, 'utf8');
    const resetAfter = await readFile(resetPath, 'utf8');

    expect(listAfter).toContain("zValidator('response', ListPetsResponse)");
    expect(listAfter).toContain('authenticate(),');
    expect(listAfter).toContain('LIST_BODY');

    expect(createAfter).toBe(editedCreate);

    expect(resetAfter).not.toContain('authenticate(),');
    expect(resetAfter).toContain("zValidator('response', ResetPetsResponse)");
    expect(resetAfter).toContain('RESET_BODY');
  });

  it('supports per-operation and per-tag handlerGenerationStrategy in a shared multi-handler file', async () => {
    const taggedSpec = {
      openapi: '3.1.0',
      info: { title: 'Test', version: '1.0.0' },
      paths: {
        '/pets': {
          get: {
            operationId: 'listPets',
            tags: ['pets'],
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          post: {
            operationId: 'createPet',
            tags: ['pets'],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                    required: ['name'],
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { id: { type: 'number' } },
                      required: ['id'],
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    const tagConfig = {
      input: { target: taggedSpec },
      output: {
        target: 'src/endpoints.ts',
        mode: 'tags-split',
        client: 'hono',
        override: {
          hono: {
            handlerGenerationStrategy: 'smart',
          },
          tags: {
            pets: {
              hono: { handlerGenerationStrategy: 'skip' },
            },
          },
          operations: {
            listPets: {
              hono: { handlerGenerationStrategy: 'smart' },
            },
          },
        },
      },
    } as unknown as Parameters<typeof generate>[0];

    await generate(tagConfig, dir);

    const sharedHandlerPath = path.join(dir, 'src/pets/pets.handlers.ts');
    const fresh = await readFile(sharedHandlerPath, 'utf8');
    const edited = fresh
      .replace(/zValidator\('response', ListPetsResponse\),?\n/, '')
      .replace(/zValidator\('response', CreatePetResponse\),?\n/, '')
      .replace(/CreatePetResponse,?\n?/, '')
      .replace(
        'export const listPetsHandlers = factory.createHandlers(',
        'export const listPetsHandlers = factory.createHandlers(\n  authenticate(),',
      )
      .replace(
        'export const createPetHandlers = factory.createHandlers(',
        'export const createPetHandlers = factory.createHandlers(\n  rateLimit(),',
      );
    await writeFile(sharedHandlerPath, edited, 'utf8');

    await generate(tagConfig, dir);

    const after = await readFile(sharedHandlerPath, 'utf8');
    expect(after).toContain("zValidator('response', ListPetsResponse)");
    expect(after).toContain('authenticate(),');
    expect(after).toContain('rateLimit(),');
    expect(after).toContain(
      "zValidator('json', CreatePetBody, { optional: true })",
    );
    expect(after).toContain('CreatePetBody');
    expect(after).not.toContain("zValidator('response', CreatePetResponse)");
    expect(after).not.toContain('CreatePetResponse');
  });
});

describe('hono handler whose request body loses its Zod schema', () => {
  let dir: string;

  // Inside this package, so that the generated files resolve its dependencies.
  beforeEach(async () => {
    dir = await mkdtemp(path.join(import.meta.dirname, '.tmp-model-checks-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const operation = (operationId: string, contentType: string) => ({
    operationId,
    requestBody: {
      required: true,
      content: {
        [contentType]: {
          schema: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        },
      },
    },
    responses: { '204': { description: 'ok' } },
  });

  const generateUpload = (
    contentType: string,
    strategy: 'smart' | 'full',
    withRename: boolean,
  ) =>
    generate(
      {
        input: {
          target: {
            openapi: '3.1.0',
            info: { title: 'Test', version: '1.0.0' },
            paths: {
              '/files': {
                post: operation('upload', contentType),
                ...(withRename && {
                  put: operation('rename', 'application/json'),
                }),
              },
            },
          },
        },
        output: {
          target: 'src/endpoints.ts',
          mode: 'split',
          client: 'hono',
          override: { hono: { handlerGenerationStrategy: strategy } },
        },
      } as unknown as Parameters<typeof generate>[0],
      dir,
    );

  const regenerate = async (
    edit: (source: string) => string,
    { strategy = 'smart' as 'smart' | 'full', withRename = false } = {},
  ) => {
    const file = path.join(dir, 'src/endpoints.handlers.ts');
    await generateUpload('application/json', strategy, withRename);
    const first = await readFile(file, 'utf8');
    expect(first).toContain("zValidator('json', UploadBody)");
    await writeFile(file, edit(first), 'utf8');

    await generateUpload('application/octet-stream', strategy, withRename);
    const errors = typeCheck(
      { 'src/endpoints.handlers.ts': undefined },
      {
        cwd: dir,
        compilerOptions: {
          module: 'preserve',
          moduleResolution: 'bundler',
          target: 'es2022',
          lib: ['es2022', 'dom'],
          types: [],
          strict: true,
          skipLibCheck: true,
        },
      },
    );
    return { result: await readFile(file, 'utf8'), errors };
  };

  it.each(['smart', 'full'] as const)(
    'drops the validator and the import (%s)',
    async (strategy) => {
      const { result, errors } = await regenerate((source) => source, {
        strategy,
      });

      expect(errors).toEqual([]);
      expect(result).not.toContain('zValidator');
      expect(result).not.toContain('UploadBody');
      expect(result).not.toContain('endpoints.zod');
    },
  );

  it('keeps the imports of the other handlers in the file', async () => {
    const { result, errors } = await regenerate((source) => source, {
      withRename: true,
    });

    expect(errors).toEqual([]);
    expect(result).not.toContain('UploadBody');
    expect(result).toContain("zValidator('json', RenameBody)");
  });

  it.each([
    ['beside a name of the user', 'UploadBody, RenameBody as Rename', ''],
    ['under an alias', 'UploadBody as Body, RenameBody as Rename', 'Body'],
    ['under a $ alias', 'UploadBody as $Body, RenameBody as Rename', '$Body'],
  ])('drops an import %s', async (_, specifiers, alias) => {
    const { result, errors } = await regenerate(
      (source) =>
        source
          .replace(
            /import \{[^}]*\} from '\.\/endpoints\.zod'/,
            () => `import { ${specifiers} } from './endpoints.zod'`,
          )
          .replace("('json', UploadBody)", `('json', ${alias || 'UploadBody'})`)
          .replace("('json', RenameBody)", "('json', Rename)"),
      { withRename: true },
    );

    expect(errors).toEqual([]);
    expect(result).not.toContain('UploadBody');
    expect(result).toContain('RenameBody as Rename');
    expect(result).toContain("zValidator('json', Rename)");
  });

  it.each([
    ['spreads', 'export const shape = { ...Shared.shape };'],
    [
      'reads in a switch that declares the same name',
      `export function read() {
  switch (Shared.parse({}).name) {
    case 'x':
      const Shared = 1;
      return Shared;
  }
  return undefined;
}`,
    ],
  ])('keeps an import that the user %s', async (_, code) => {
    const { result, errors } = await regenerate(
      (source) =>
        source
          .replace(
            /import \{[^}]*\} from '\.\/endpoints\.zod'/,
            () =>
              "import { RenameBody, RenameBody as Shared } from './endpoints.zod'",
          )
          .replace("('json', UploadBody)", "('json', Shared)") + `\n${code}\n`,
      { withRename: true },
    );

    expect(errors).toEqual([]);
    expect(result).toContain('RenameBody as Shared');
    expect(result).toContain(code);
  });
});
