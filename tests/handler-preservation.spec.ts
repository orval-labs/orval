import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { generate } from 'orval';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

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
