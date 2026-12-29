import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import {
  type DesiredHandler,
  type DesiredImports,
  extractHandlerBodies,
  reconcileHandlerFile,
} from './handler-merge';

const factoryImport = { names: ['createFactory'], module: 'hono/factory' };

// Regenerates `createPet` once its body has no Zod schema anymore.
const dropCreatePetBody = (source: string) =>
  reconcileHandlerFile(source, {
    imports: {
      factory: factoryImport,
      context: { names: ['CreatePetContext'], module: './endpoints.context' },
      zod: { names: [], module: './endpoints.zod' },
    },
    handlers: [{ handlerName: 'createPetHandlers', validators: [], stub: '' }],
  });

describe('reconcileHandlerFile', () => {
  it.each([
    { middleware: '', terminal: 'handlePets' },
    { middleware: 'async (c, next) => next(), ', terminal: 'pets.list' },
  ])(
    'inserts tuple validators before $terminal',
    async ({ middleware, terminal }) => {
      const source = `export const listPetsHandlers = [${middleware}${terminal}] as const;\n`;
      const desired = {
        imports: {
          factory: factoryImport,
          validator: {
            names: ['zValidator'],
            module: '../endpoints.validator',
          },
          context: {
            names: ['ListPetsContext'],
            module: '../endpoints.context',
          },
          zod: { names: ['ListPetsQuery'], module: '../endpoints.zod' },
        },
        handlers: [
          {
            handlerName: 'listPetsHandlers',
            validators: [{ target: 'query', schema: 'ListPetsQuery' }],
            stub: '',
          },
        ] satisfies DesiredHandler[],
        useHandlerTuple: true,
      };

      const updated = await reconcileHandlerFile(source, desired);

      expect(updated).toContain(
        `[${middleware}  zValidator('query', ListPetsQuery),\n${terminal}] as const`,
      );
      expect(await reconcileHandlerFile(updated, desired)).toBe(updated);
    },
  );

  it('renames the zod import and validator schema while preserving all user code', async () => {
    const source = `/* eslint-disable */
import { getDBClient } from '@altissia/database';
import { authenticate, getDecodedToken } from '@altissia/workers/middlewares/auth';
import { rateLimit } from '@altissia/workers/middlewares/ratelimit';
import { createFactory } from 'hono/factory';
import { zValidator } from '../users/users.validator';
import { VerifyAccountContext } from '../users/users.context';
import { verifyAccountResponse } from '../users/users.zod';

const logger = getLogger();
const factory = createFactory();

export const verifyAccountHandlers = factory.createHandlers(
  authenticate(),
  rateLimit(),
  zValidator('response', verifyAccountResponse),
  async (c: VerifyAccountContext) => {
    const token = getDecodedToken(c);
    return c.json({ ok: !!token });
  },
);

async function helper() {
  return getDBClient();
}
`;

    const imports: DesiredImports = {
      factory: factoryImport,
      validator: { names: ['zValidator'], module: '../users/users.validator' },
      context: {
        names: ['VerifyAccountContext'],
        module: '../users/users.context',
      },
      zod: { names: ['VerifyAccountResponse'], module: '../users/users.zod' },
    };
    const handlers: DesiredHandler[] = [
      {
        handlerName: 'verifyAccountHandlers',
        validators: [{ target: 'response', schema: 'VerifyAccountResponse' }],
        stub: '/* unused */',
      },
    ];

    const result = await reconcileHandlerFile(source, { imports, handlers });

    // orval-owned bits reconciled
    expect(result).toContain(
      "import { VerifyAccountResponse } from '../users/users.zod';",
    );
    expect(result).toContain("zValidator('response', VerifyAccountResponse)");
    expect(result).not.toContain('verifyAccountResponse');

    // user-owned code untouched
    expect(result).toContain(
      "import { getDBClient } from '@altissia/database';",
    );
    expect(result).toContain('authenticate(),');
    expect(result).toContain('rateLimit(),');
    expect(result).toContain('const logger = getLogger();');
    expect(result).toContain('const token = getDecodedToken(c);');
    expect(result).toContain('async function helper() {');
  });

  it('detects a bare reference whose name contains a regex metachar ($) and adds the missing import', async () => {
    // The handler references `Get$FooContext` but its context import is missing.
    // `referencedBare` must escape `$` before building its RegExp — otherwise `$`
    // acts as an end-of-input anchor, the reference goes undetected, and the
    // import is never re-added (a TS "cannot find name" error).
    const source = `import { createFactory } from 'hono/factory';

const factory = createFactory();

export const getFooHandlers = factory.createHandlers(
  async (c: Get$FooContext) => {
    return c.json(null);
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['Get$FooContext'],
          module: '../endpoints.context',
        },
      },
      handlers: [{ handlerName: 'getFooHandlers', validators: [], stub: '' }],
    });

    expect(result).toContain(
      "import type { Get$FooContext } from '../endpoints.context';",
    );
    // user body untouched
    expect(result).toContain('async (c: Get$FooContext) =>');
  });

  it('fixes a moved module specifier, matching the import by name', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../old/users.validator';
import { ListPetsContext } from '../old/users.context';
import {
  ListPetsResponse
} from '../old/users.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', ListPetsResponse),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: {
          names: ['zValidator'],
          module: '../new/endpoints.validator',
        },
        context: {
          names: ['ListPetsContext'],
          module: '../new/endpoints.context',
        },
        zod: { names: ['ListPetsResponse'], module: '../new/endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain("from '../new/endpoints.zod'");
    expect(result).toContain("from '../new/endpoints.context'");
    expect(result).toContain("from '../new/endpoints.validator'");
    expect(result).not.toContain('../old/');
  });

  it('inserts a newly-required validator before the handler, keeping middleware', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { authenticate } from './mw';
import { ListPetsContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: './endpoints.validator' },
        context: { names: ['ListPetsContext'], module: './endpoints.context' },
        zod: { names: ['ListPetsQueryParams'], module: './endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'query', schema: 'ListPetsQueryParams' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain("zValidator('query', ListPetsQueryParams),");
    expect(result).toContain('authenticate(),');
    expect(result).toContain(
      "import { zValidator } from './endpoints.validator';",
    );
    expect(result).toContain('ListPetsQueryParams');
    // validator sits after the middleware and before the handler
    const authIdx = result.indexOf('authenticate(),');
    const valIdx = result.indexOf("zValidator('query'");
    const handlerIdx = result.indexOf('async (c: ListPetsContext)');
    expect(authIdx).toBeLessThan(valIdx);
    expect(valIdx).toBeLessThan(handlerIdx);
  });

  it('removes a stale validator that the spec no longer requires', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
import { CreatePetContext } from './endpoints.context';
import { CreatePetBody } from './endpoints.zod';

const factory = createFactory();

export const createPetHandlers = factory.createHandlers(
  zValidator('json', CreatePetBody),
  async (c: CreatePetContext) => {
    return c.json({});
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: { names: ['CreatePetContext'], module: './endpoints.context' },
        zod: { names: [], module: './endpoints.zod' },
      },
      handlers: [
        { handlerName: 'createPetHandlers', validators: [], stub: '' },
      ],
    });

    expect(result).not.toContain("zValidator('json'");
    expect(result).toContain('async (c: CreatePetContext)');
    // the now-unused imports are removed
    expect(result).not.toContain('import { zValidator }');
    expect(result).not.toContain('CreatePetBody');
  });

  it.each([
    ['a string', "'CreatePetBody'"],
    ['a property name', '{ CreatePetBody: 1 }'],
    ['a member of a namespace', 'null as unknown as Schemas.CreatePetBody'],
  ])('ignores the name of a dropped schema in %s', async (_, value) => {
    const source = `import { createFactory } from 'hono/factory';
import type * as Schemas from './schemas';
import { zValidator } from './endpoints.validator';
import { CreatePetBody } from './endpoints.zod';

const factory = createFactory();

export const createPetHandlers = factory.createHandlers(
  zValidator('json', CreatePetBody),
  async (c) => c.json(${value}),
);
`;

    expect(await dropCreatePetBody(source)).not.toContain('./endpoints.zod');
  });

  it.each([
    ['defaults, { CreatePetBody }', 'defaults'],
    ['defaults, { CreatePetBody, Shared }', 'defaults, { Shared }'],
  ])('drops a schema from `import %s`', async (specifiers, expected) => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
import ${specifiers} from './endpoints.zod';

const factory = createFactory();

export const createPetHandlers = factory.createHandlers(
  zValidator('json', CreatePetBody),
  async (c) => c.json(defaults),
);
`;

    expect(await dropCreatePetBody(source)).toContain(
      `import ${expected} from './endpoints.zod';`,
    );
  });

  it.each([
    ["export { Pet as CreatePetBody } from './other';", false],
    ["export { CreatePetBody } from './other';", false],
    ["export * as CreatePetBody from './other';", false],
    ['const pet = 1;\nexport { pet as CreatePetBody };', false],
    ['export { CreatePetBody };', true],
    ['export { CreatePetBody as PetBody };', true],
  ])(
    'with `%s`, keeps the import of a dropped schema: %s',
    async (code, kept) => {
      const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
import { CreatePetBody } from './endpoints.zod';

const factory = createFactory();
${code}

export const createPetHandlers = factory.createHandlers(
  zValidator('json', CreatePetBody),
  async (c) => c.json({}),
);
`;

      const result = await dropCreatePetBody(source);

      expect(result.includes("from './endpoints.zod'")).toBe(kept);
      expect(result).toContain(code);
    },
  );

  it.each([
    ['type T = Other.createPetBody;', 'type T = Other.createPetBody;'],
    [
      'type T = typeof createPetBody.shape;',
      'type T = typeof CreatePetBody.shape;',
    ],
    [
      "export { createPetBody } from './other';",
      "export { createPetBody } from './other';",
    ],
    [
      "export { createPetBody as body, pet as createPetBody } from './other';",
      "export { createPetBody as body, pet as createPetBody } from './other';",
    ],
    [
      "export * as createPetBody from './other';",
      "export * as createPetBody from './other';",
    ],
    ['export { createPetBody };', 'export { CreatePetBody as createPetBody };'],
    ['export { createPetBody as body };', 'export { CreatePetBody as body };'],
    [
      'export { factory as createPetBody };',
      'export { factory as createPetBody };',
    ],
  ])(
    'renames only references to the schema in `%s`',
    async (code, expected) => {
      const source = `import { createFactory } from 'hono/factory';
import type * as Other from './other';
import { zValidator } from './endpoints.validator';
import { createPetBody } from './endpoints.zod';

const factory = createFactory();
${code}

export const createPetHandlers = factory.createHandlers(
  zValidator('json', createPetBody),
  async (c) => c.json({}),
);
`;

      const result = await reconcileHandlerFile(source, {
        imports: {
          factory: factoryImport,
          validator: { names: ['zValidator'], module: './endpoints.validator' },
          context: {
            names: ['CreatePetContext'],
            module: './endpoints.context',
          },
          zod: { names: ['CreatePetBody'], module: './endpoints.zod' },
        },
        handlers: [
          {
            handlerName: 'createPetHandlers',
            validators: [{ target: 'json', schema: 'CreatePetBody' }],
            stub: '',
          },
        ],
      });

      expect(result).toContain("zValidator('json', CreatePetBody)");
      expect(result).toContain(`createFactory();\n${expected}\n`);
    },
  );

  it.each([
    {
      name: 'removes the one with only a dropped schema',
      imports: ['{ UploadBody }', '{ RenameBody }'],
      validators: ['UploadBody', 'RenameBody'],
      expected: ['{ RenameBody }'],
    },
    {
      name: 'removes a dropped schema from the second one',
      imports: ['{ RenameBody }', '{ UploadBody }'],
      validators: ['UploadBody', 'RenameBody'],
      expected: ['{ RenameBody }'],
    },
    {
      name: 'adds a missing schema to the first one',
      imports: ['{ UploadBody }', '{ RenameBody }'],
      validators: ['UploadBody', 'RenameBody'],
      active: ['RenameBody', 'RenameQueryParams'],
      expected: ['{ RenameQueryParams }', '{ RenameBody }'],
    },
    {
      name: 'renames a schema in the second one',
      imports: ['{ UploadBody }', '{ renameBody }'],
      validators: ['UploadBody', 'renameBody'],
      expected: ['{ RenameBody }'],
    },
    {
      name: 'leaves the names of the user in the second one',
      imports: ['{ UploadBody }', '{ RenameBody, Mine as Own }'],
      validators: ['UploadBody', 'RenameBody'],
      expected: ['{ RenameBody, Mine as Own }'],
    },
    {
      name: 'leaves imports that are all needed',
      imports: ['{ UploadBody }', '{ RenameBody }'],
      validators: ['UploadBody', 'RenameBody'],
      active: ['UploadBody', 'RenameBody'],
      expected: ['{ UploadBody }', '{ RenameBody }'],
    },
  ])(
    'with two imports from the zod module, $name',
    async ({ imports, validators, active = ['RenameBody'], expected }) => {
      const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
${imports.map((names) => `import ${names} from './endpoints.zod';`).join('\n')}

const factory = createFactory();

export const uploadHandlers = factory.createHandlers(
  zValidator('json', ${validators[0]}),
  async (c) => c.json({}),
);
export const renameHandlers = factory.createHandlers(
  zValidator('json', ${validators[1]}),
  async (c) => c.json({}),
);
`;
      const validatorsOf = (operation: string): DesiredHandler['validators'] =>
        active
          .filter((schema) => schema.startsWith(operation))
          .map((schema) => ({
            target: schema.endsWith('Body') ? 'json' : 'query',
            schema,
          }));
      const desired = {
        imports: {
          factory: factoryImport,
          validator: { names: ['zValidator'], module: './endpoints.validator' },
          context: { names: ['UploadContext'], module: './endpoints.context' },
          zod: { names: active, module: './endpoints.zod' },
        },
        handlers: ['Upload', 'Rename'].map((operation) => ({
          handlerName: `${operation.toLowerCase()}Handlers`,
          validators: validatorsOf(operation),
          stub: '',
        })),
      };

      const result = await reconcileHandlerFile(source, desired);

      expect(
        [...result.matchAll(/import (.*) from '\.\/endpoints\.zod'/g)].map(
          ([, names]) => names,
        ),
      ).toEqual(expected);
      expect(result).toContain("zValidator('json', RenameBody)");
      expect(await reconcileHandlerFile(result, desired)).toBe(result);
    },
  );

  it.each([
    {
      imports: ['{ UploadBody, RenameBody }', '{ type RenameQueryParams }'],
      expected: ['{ UploadBody, RenameBody, RenameQueryParams }'],
    },
    {
      imports: [
        '{ UploadBody, RenameBody }',
        'type { RenameQueryParams, Mine }',
      ],
      expected: [
        '{ UploadBody, RenameBody, RenameQueryParams }',
        'type { Mine }',
      ],
    },
    {
      imports: [
        'type { RenameQueryParams, Mine }',
        '{ UploadBody, RenameBody }',
      ],
      expected: [
        'type { Mine }',
        '{ UploadBody, RenameBody }',
        '{ RenameQueryParams }',
      ],
    },
    {
      imports: ['{ UploadBody, RenameBody, type RenameQueryParams }'],
      expected: ['{ UploadBody, RenameBody, RenameQueryParams }'],
    },
    {
      imports: ['{ UploadBody, RenameBody }', 'type { RenameQueryParams }'],
      expected: ['{ UploadBody, RenameBody, RenameQueryParams }'],
    },
    {
      imports: ['{ UploadBody, RenameBody }', 'type { renameQueryParams }'],
      expected: ['{ UploadBody, RenameBody }', '{ RenameQueryParams }'],
    },
  ])(
    'imports the schema of a new validator as a value: $imports',
    async ({ imports, expected }) => {
      const mine = imports.join().includes('Mine') ? 'Mine' : 'string';
      const [query] = /renameQueryParams/i.exec(imports.join()) ?? [];
      const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
${imports.map((names) => `import ${names} from './endpoints.zod';`).join('\n')}

export type Query = typeof ${query};
export type Other = ${mine};
const factory = createFactory();

export const uploadHandlers = factory.createHandlers(
  zValidator('json', UploadBody),
  async (c) => c.json({}),
);
export const renameHandlers = factory.createHandlers(
  zValidator('json', RenameBody),
  async (c) => c.json({}),
);
`;
      const desired: Parameters<typeof reconcileHandlerFile>[1] = {
        imports: {
          factory: factoryImport,
          validator: { names: ['zValidator'], module: './endpoints.validator' },
          context: { names: ['UploadContext'], module: './endpoints.context' },
          zod: {
            names: ['UploadBody', 'RenameBody', 'RenameQueryParams'],
            module: './endpoints.zod',
          },
        },
        handlers: [
          {
            handlerName: 'uploadHandlers',
            validators: [{ target: 'json', schema: 'UploadBody' }],
            stub: '',
          },
          {
            handlerName: 'renameHandlers',
            validators: [
              { target: 'query', schema: 'RenameQueryParams' },
              { target: 'json', schema: 'RenameBody' },
            ],
            stub: '',
          },
        ],
      };

      const result = await reconcileHandlerFile(source, desired);

      expect(
        typeCheck(
          {
            'handlers.ts': result,
            'endpoints.zod.ts': `
export const UploadBody = {};
export const RenameBody = {};
export const RenameQueryParams = {};
export type Mine = string;
`,
            'endpoints.validator.ts': `
import type { MiddlewareHandler } from 'hono';
export declare const zValidator: (target: string, schema: object) => MiddlewareHandler;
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
      expect(
        [...result.matchAll(/import ([^;]*) from '\.\/endpoints\.zod'/g)].map(
          ([, names]) => names.replaceAll(/\s+/g, ' ').replace(', }', ' }'),
        ),
      ).toEqual(expected);
      expect(await reconcileHandlerFile(result, desired)).toBe(result);
    },
  );

  it.each([
    'import type { RenameBody } from "./endpoints.zod"',
    'import { type RenameBody } from "./endpoints.zod"',
  ])('leaves a second import that only types use: %s', async (typeImport) => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
import { UploadBody } from './endpoints.zod';
${typeImport}

export type Rename = typeof RenameBody;
const factory = createFactory();

export const uploadHandlers = factory.createHandlers(
  zValidator('json', UploadBody),
  async (c) => c.json({}),
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: './endpoints.validator' },
        context: { names: ['UploadContext'], module: './endpoints.context' },
        zod: { names: ['UploadBody', 'RenameBody'], module: './endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'uploadHandlers',
          validators: [{ target: 'json', schema: 'UploadBody' }],
          stub: '',
        },
      ],
    });

    expect(result).toBe(source);
  });

  // Scopes are ignored: TypeScript reports the import that stays.
  it('keeps the import of a dropped schema when a local type has its name', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
import { CreatePetBody } from './endpoints.zod';

const factory = createFactory();

export const createPetHandlers = factory.createHandlers(
  zValidator('json', CreatePetBody),
  async (c) => {
    type CreatePetBody = string;
    return c.json({});
  },
);
`;

    expect(await dropCreatePetBody(source)).toContain(
      "import { CreatePetBody } from './endpoints.zod';",
    );
  });

  it('keeps the import of a dropped schema that other code still uses', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from './endpoints.validator';
import { CreatePetBody } from './endpoints.zod';

const factory = createFactory();
const parse = (value: unknown) => CreatePetBody.parse(value);

export const createPetHandlers = factory.createHandlers(
  zValidator('json', CreatePetBody),
  async (c) => c.json(parse({})),
);
`;

    const result = await dropCreatePetBody(source);

    expect(result).not.toContain("zValidator('json'");
    expect(result).toContain(
      "import { CreatePetBody } from './endpoints.zod';",
    );
  });

  it('appends a stub for an operation missing from the file', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { ListPetsContext } from './endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;

    const stub = `\nexport const createPetsHandlers = factory.createHandlers(\nasync (c: CreatePetsContext) => {\n\n  },\n);`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: './endpoints.context',
        },
      },
      handlers: [
        { handlerName: 'listPetsHandlers', validators: [], stub: '' },
        { handlerName: 'createPetsHandlers', validators: [], stub },
      ],
    });

    expect(result).toContain('export const createPetsHandlers');
    expect(result.match(/listPetsHandlers/g)?.length).toBe(1);
    // context import grows to include the new operation
    expect(result).toContain('CreatePetsContext');
  });

  it('returns the source unchanged when it cannot be parsed', async () => {
    const broken = 'export const x = factory.createHandlers(  // unterminated';
    const result = await reconcileHandlerFile(broken, {
      imports: { factory: factoryImport, context: { names: [], module: 'x' } },
      handlers: [],
    });
    expect(result).toBe(broken);
  });
});

describe('extractHandlerBodies', () => {
  it('returns the inner body of each handler keyed by name', async () => {
    const source = `import { createFactory } from 'hono/factory';
const factory = createFactory();
export const listPetsHandlers = factory.createHandlers(
  zValidator('query', ListPetsQueryParams),
  async (c: ListPetsContext) => {
    return c.json(pets.slice(0, 10));
  },
);
export const createPetsHandlers = factory.createHandlers(
  async (c: CreatePetsContext) => {},
);
`;

    const bodies = await extractHandlerBodies(source);
    expect([...(bodies?.keys() ?? [])]).toEqual([
      'listPetsHandlers',
      'createPetsHandlers',
    ]);
    expect(bodies?.get('listPetsHandlers')).toContain(
      'return c.json(pets.slice(0, 10));',
    );
    expect(bodies?.get('createPetsHandlers')).toBe('');
  });

  it('returns undefined on parse failure (so full mode can preserve the file)', async () => {
    const bodies = await extractHandlerBodies('const x = (');
    expect(bodies).toBeUndefined();
  });
});

describe('reconcileHandlerFile — preserves non-standard and user imports', () => {
  it('does NOT delete a user import whose name ends in "Context" (regression)', async () => {
    const source = `import { getCommunityFilterContext } from '../services/community-filters';
import { createFactory } from 'hono/factory';

const factory = createFactory();

export const getCommunityHandlers = factory.createHandlers(
  async (c) => {
    return c.json(getCommunityFilterContext());
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['GetCommunityContext'],
          module: '../endpoints.context',
        },
      },
      handlers: [
        { handlerName: 'getCommunityHandlers', validators: [], stub: '' },
      ],
    });

    expect(result).toContain(
      "import { getCommunityFilterContext } from '../services/community-filters';",
    );
    // untyped handler → no context import is added
    expect(result).not.toContain('GetCommunityContext');
  });

  it('leaves a namespace import untouched', async () => {
    const source = `import * as Ctx from '../endpoints.context';
import { createFactory } from 'hono/factory';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: Ctx.ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
      },
      handlers: [{ handlerName: 'listPetsHandlers', validators: [], stub: '' }],
    });

    expect(result).toContain("import * as Ctx from '../endpoints.context';");
    expect(result).not.toContain('import { ListPetsContext }');
  });

  it('leaves a default import untouched', async () => {
    const source = `import createFactory from 'hono/factory';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: { names: ['createFactory'], module: 'hono/factory' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
      },
      handlers: [{ handlerName: 'listPetsHandlers', validators: [], stub: '' }],
    });

    expect(result).toContain("import createFactory from 'hono/factory';");
    expect(result).not.toContain('import { createFactory }');
  });

  it('does not duplicate an aliased zValidator import', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator as zv } from '@hono/zod-validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsQueryParams } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zv('query', ListPetsQueryParams),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '@hono/zod-validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsQueryParams'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'query', schema: 'ListPetsQueryParams' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain('import { zValidator as zv }');
    expect(result.match(/from '@hono\/zod-validator'/g)?.length).toBe(1);
  });

  it('does not duplicate or rename an aliased zod schema import', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsResponse as Resp } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', Resp),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain('import { ListPetsResponse as Resp }');
    expect(result).toContain("zValidator('response', Resp)");
    expect(result).not.toContain(
      "import { ListPetsResponse } from '../endpoints.zod';",
    );
  });

  it('preserves user names sharing an orval module import', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { ListPetsContext, somethingCustom } from '../endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json(somethingCustom);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
      },
      handlers: [{ handlerName: 'listPetsHandlers', validators: [], stub: '' }],
    });

    expect(result).toContain('somethingCustom');
    expect(result).toContain('ListPetsContext');
  });

  it('does NOT clobber a user import whose name only case-folds to a zod schema', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { listPetsResponse } from '../helpers';
import { ListPetsContext } from '../endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json(listPetsResponse());
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          stub: '',
        },
      ],
    });

    // user's lowercase import is untouched; orval's PascalCase import is added
    expect(result).toContain("import { listPetsResponse } from '../helpers';");
    expect(result).toContain(
      "import { ListPetsResponse } from '../endpoints.zod';",
    );
  });

  it('only renames a validator schema on a pure case migration', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { ListPetsContext } from '../endpoints.context';
import { MyCustomSchema } from '../schemas';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', MyCustomSchema),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          stub: '',
        },
      ],
    });

    // a user-chosen, non-case-equal schema identifier is left alone
    expect(result).toContain("zValidator('response', MyCustomSchema)");
    expect(result).not.toContain('ListPetsResponse)');
  });

  it('consumes CRLF line endings when removing a validator', async () => {
    const source =
      "import { createFactory } from 'hono/factory';\r\n" +
      "import { zValidator } from '../endpoints.validator';\r\n" +
      "import { ListPetsContext } from '../endpoints.context';\r\n" +
      "import { ListPetsQueryParams } from '../endpoints.zod';\r\n" +
      '\r\n' +
      'const factory = createFactory();\r\n' +
      '\r\n' +
      'export const listPetsHandlers = factory.createHandlers(\r\n' +
      "  zValidator('query', ListPetsQueryParams),\r\n" +
      '  async (c: ListPetsContext) => {\r\n' +
      '    return c.json([]);\r\n' +
      '  },\r\n' +
      ');\r\n';

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
      },
      handlers: [{ handlerName: 'listPetsHandlers', validators: [], stub: '' }],
    });

    expect(result).not.toContain("zValidator('query'");
    // no dangling carriage return left where the validator line was
    expect(result).not.toContain('\r\n\r\n  async');
  });

  it('reconciles multiple handlers in one file independently', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { ListPetsContext, CreatePetsContext } from '../endpoints.context';
import { listPetsResponse, createPetsBody } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', listPetsResponse),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);

export const createPetsHandlers = factory.createHandlers(
  zValidator('json', createPetsBody),
  async (c: CreatePetsContext) => {
    return c.json({});
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
        zod: {
          names: ['ListPetsResponse', 'CreatePetsBody'],
          module: '../endpoints.zod',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          validators: [{ target: 'json', schema: 'CreatePetsBody' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain("zValidator('response', ListPetsResponse)");
    expect(result).toContain("zValidator('json', CreatePetsBody)");
    expect(result).not.toContain('listPetsResponse');
    expect(result).not.toContain('createPetsBody');
  });

  it('detects an aliased zValidator and inserts new validators under the alias', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator as zv } from '@hono/zod-validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsQueryParams } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zv('query', ListPetsQueryParams),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '@hono/zod-validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: {
          names: ['ListPetsQueryParams', 'ListPetsResponse'],
          module: '../endpoints.zod',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [
            { target: 'query', schema: 'ListPetsQueryParams' },
            { target: 'response', schema: 'ListPetsResponse' },
          ],
          stub: '',
        },
      ],
    });

    // existing aliased validator detected → not duplicated under the bare name
    expect(result.match(/zv\('query'/g)?.length).toBe(1);
    expect(result).not.toContain("zValidator('query'");
    // new validator inserted under the SAME alias, never an unimported name
    expect(result).toContain("zv('response', ListPetsResponse)");
    expect(result).not.toContain("zValidator('response'");
    // alias import preserved, no duplicate
    expect(result).toContain('import { zValidator as zv }');
    expect(result.match(/from '@hono\/zod-validator'/g)?.length).toBe(1);
  });

  it('augments a mixed import with a new operation context, preserving user names', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { ListPetsContext, somethingCustom } from '../endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json(somethingCustom);
  },
);
`;
    const stub = `\nexport const createPetsHandlers = factory.createHandlers(\nasync (c: CreatePetsContext) => {\n\n  },\n);`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
      },
      handlers: [
        { handlerName: 'listPetsHandlers', validators: [], stub: '' },
        { handlerName: 'createPetsHandlers', validators: [], stub },
      ],
    });

    expect(result).toContain('somethingCustom'); // user name preserved
    expect(result).toContain('export const createPetsHandlers'); // new op appended
    expect(result).toContain(
      "import type { CreatePetsContext } from '../endpoints.context';",
    ); // new op's context added via a separate import
  });

  it('augments a mixed zod import with a newly-required schema', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsResponse, myZodHelper } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', ListPetsResponse),
  async (c: ListPetsContext) => {
    return c.json(myZodHelper());
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: {
          names: ['ListPetsResponse', 'ListPetsQueryParams'],
          module: '../endpoints.zod',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [
            { target: 'response', schema: 'ListPetsResponse' },
            { target: 'query', schema: 'ListPetsQueryParams' },
          ],
          stub: '',
        },
      ],
    });

    expect(result).toContain('myZodHelper'); // user name preserved
    expect(result).toContain("zValidator('query', ListPetsQueryParams)"); // new validator
    expect(result).toContain(
      "import { ListPetsQueryParams } from '../endpoints.zod';",
    ); // new schema added via a separate import
  });

  it('inserts a validator after inline middleware, before the handler', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsQueryParams } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  (c, next) => next(),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsQueryParams'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'query', schema: 'ListPetsQueryParams' }],
          stub: '',
        },
      ],
    });

    const mwIdx = result.indexOf('(c, next) => next()');
    const valIdx = result.indexOf("zValidator('query'");
    const handlerIdx = result.indexOf('async (c: ListPetsContext)');
    // the inline middleware arrow is NOT mistaken for the handler
    expect(mwIdx).toBeLessThan(valIdx);
    expect(valIdx).toBeLessThan(handlerIdx);
  });

  it('extractHandlerBodies returns the handler body, not an inline middleware body', async () => {
    const source = `import { createFactory } from 'hono/factory';
const factory = createFactory();
export const listPetsHandlers = factory.createHandlers(
  (c, next) => {
    /* MIDDLEWARE_BODY */ return next();
  },
  async (c: ListPetsContext) => {
    return c.json([]); /* HANDLER_BODY */
  },
);
`;
    const bodies = await extractHandlerBodies(source);
    const body = bodies?.get('listPetsHandlers');
    expect(body).toContain('HANDLER_BODY');
    expect(body).not.toContain('MIDDLEWARE_BODY');
  });

  it('imports a new operation context even when the existing import is a namespace', async () => {
    const source = `import * as Ctx from '../endpoints.context';
import { createFactory } from 'hono/factory';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: Ctx.ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const stub = `\nexport const createPetsHandlers = factory.createHandlers(\nasync (c: CreatePetsContext) => {\n\n  },\n);`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
      },
      handlers: [
        { handlerName: 'listPetsHandlers', validators: [], stub: '' },
        { handlerName: 'createPetsHandlers', validators: [], stub },
      ],
    });

    expect(result).toContain("import * as Ctx from '../endpoints.context';"); // namespace kept
    expect(result).toContain('export const createPetsHandlers'); // new op appended
    expect(result).toContain(
      "import type { CreatePetsContext } from '../endpoints.context';",
    ); // new op's bare context imported
    // the namespace-qualified existing context is not duplicated bare
    expect(result).not.toContain('import { ListPetsContext }');
  });

  it('imports a newly-required schema even when the existing zod import is aliased', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsResponse as Resp } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', Resp),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: {
          names: ['ListPetsResponse', 'ListPetsQueryParams'],
          module: '../endpoints.zod',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [
            { target: 'response', schema: 'ListPetsResponse' },
            { target: 'query', schema: 'ListPetsQueryParams' },
          ],
          stub: '',
        },
      ],
    });

    expect(result).toContain('import { ListPetsResponse as Resp }'); // alias kept
    expect(result).toContain("zValidator('response', Resp)"); // existing kept on alias
    expect(result).toContain("zValidator('query', ListPetsQueryParams)"); // new validator
    expect(result).toContain(
      "import { ListPetsQueryParams } from '../endpoints.zod';",
    ); // its schema imported
  });

  it('routes new validators through the desired validator module, ignoring an unrelated zValidator alias', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator as zv } from '@hono/zod-validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsQueryParams } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsQueryParams'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'query', schema: 'ListPetsQueryParams' }],
          stub: '',
        },
      ],
    });

    // the unrelated alias (from @hono/zod-validator) is NOT used for new validators
    expect(result).toContain("zValidator('query', ListPetsQueryParams)");
    expect(result).not.toContain("zv('query'");
    // orval's validator comes from the DESIRED module
    expect(result).toContain(
      "import { zValidator } from '../endpoints.validator';",
    );
  });

  it('migrates ALL references to a renamed schema, including z.infer in the body', async () => {
    // Regression: a schema migration must update the import binding, the
    // validator arg, AND any other reference (e.g. `z.infer<typeof schema>` in
    // the handler body) — otherwise the body keeps a dangling old identifier.
    const source = `import { z } from 'zod';
import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { GetStatsContext } from '../endpoints.context';
import { getStatsResponse } from '../endpoints.zod';

const factory = createFactory();

export const getStatsHandlers = factory.createHandlers(
  zValidator('response', getStatsResponse),
  async (c: GetStatsContext) => {
    const stats: z.infer<typeof getStatsResponse> = await load();
    return c.json(stats);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['GetStatsContext'], module: '../endpoints.context' },
        zod: { names: ['GetStatsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'getStatsHandlers',
          validators: [{ target: 'response', schema: 'GetStatsResponse' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain(
      "import { GetStatsResponse } from '../endpoints.zod';",
    );
    expect(result).toContain("zValidator('response', GetStatsResponse)");
    expect(result).toContain('z.infer<typeof GetStatsResponse>'); // body migrated
    expect(result).not.toContain('getStatsResponse'); // no dangling old name
  });

  it('inserts a validator into a single-line createHandlers without breaking it', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { ListPetsContext } from '../endpoints.context';
import { ListPetsQueryParams } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(async (c: ListPetsContext) => c.json([]));
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsQueryParams'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          validators: [{ target: 'query', schema: 'ListPetsQueryParams' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain("zValidator('query', ListPetsQueryParams)");
    // the validator is inserted INSIDE the call, not prepended before the export
    expect(result.indexOf('export const listPetsHandlers')).toBeLessThan(
      result.indexOf("zValidator('query'"),
    );
  });

  it('does not insert a duplicate binding when the name is already imported elsewhere', async () => {
    const source = `import GetStatsResponse from '../legacy';
import { createFactory } from 'hono/factory';
import { GetStatsContext } from '../endpoints.context';

const factory = createFactory();

export const getStatsHandlers = factory.createHandlers(
  async (c: GetStatsContext) => {
    return c.json(GetStatsResponse);
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['GetStatsContext'], module: '../endpoints.context' },
        zod: { names: ['GetStatsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'getStatsHandlers',
          validators: [{ target: 'response', schema: 'GetStatsResponse' }],
          stub: '',
        },
      ],
    });

    // the existing default import is kept; no duplicate named import is added
    expect(result).toContain("import GetStatsResponse from '../legacy';");
    expect(result).not.toContain(
      "import { GetStatsResponse } from '../endpoints.zod';",
    );
  });
});

describe('reconcileHandlerFile — source positions and syntax forms', () => {
  const statsImports: DesiredImports = {
    factory: factoryImport,
    validator: { names: ['zValidator'], module: '../endpoints.validator' },
    context: { names: ['GetStatsContext'], module: '../endpoints.context' },
    zod: {
      names: ['GetStatsQueryParams', 'GetStatsResponse'],
      module: '../endpoints.zod',
    },
  };
  const statsHandlers: DesiredHandler[] = [
    {
      handlerName: 'getStatsHandlers',
      validators: [
        { target: 'query', schema: 'GetStatsQueryParams' },
        { target: 'response', schema: 'GetStatsResponse' },
      ],
      stub: '',
    },
  ];

  it('edits at the right positions after multi-byte characters', async () => {
    const source = `// 統計を返す 📊
import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { GetStatsContext } from '../endpoints.context';
import { GetStatsResponse } from '../endpoints.zod';

const factory = createFactory();
const label = '件数 🧮';

export const getStatsHandlers = factory.createHandlers(
  zValidator('response', GetStatsResponse),
  async (c: GetStatsContext) => {
    return c.json({ label, count: '🔢' });
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: statsImports,
      handlers: statsHandlers,
    });

    expect(result).toContain(`  zValidator('response', GetStatsResponse),
  zValidator('query', GetStatsQueryParams),
  async (c: GetStatsContext) => {`);
    expect(result).toContain(`import {
  GetStatsQueryParams,
  GetStatsResponse
} from '../endpoints.zod';`);
    expect(result).toContain("const label = '件数 🧮';");

    const bodies = await extractHandlerBodies(source);
    expect(bodies?.get('getStatsHandlers')).toBe(
      "\n    return c.json({ label, count: '🔢' });\n  ",
    );
  });

  it('renames references to the schema only, keeping keys, member names, and shadowed bindings', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { GetStatsContext } from '../endpoints.context';
import { getStatsResponse } from '../endpoints.zod';

const factory = createFactory();

export const getStatsHandlers = factory.createHandlers(
  zValidator('response', getStatsResponse),
  async (c: GetStatsContext) => {
    const schemas = { getStatsResponse };
    const keyed = { getStatsResponse: 1 };
    const member = schemas.getStatsResponse;
    const helpers = {
      getStatsResponse() {
        return 1;
      },
      get getStatsResponseValue() {
        return getStatsResponse;
      },
    };
    return c.json({ schemas, keyed, member, helpers });
  },
);

class Stats {
  getStatsResponse() {
    return getStatsResponse;
  }
}

function local(getStatsResponse: unknown) {
  return getStatsResponse;
}

function blockScoped() {
  {
    const getStatsResponse = 1;
    use(getStatsResponse);
  }
  return getStatsResponse;
}

function hoisted() {
  use(getStatsResponse);
  if (Math.random()) {
    var getStatsResponse = 1;
  }
}

function typed(value: z.infer<typeof getStatsResponse>) {
  return value;
}
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        ...statsImports,
        zod: { names: ['GetStatsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'getStatsHandlers',
          validators: [{ target: 'response', schema: 'GetStatsResponse' }],
          stub: '',
        },
      ],
    });

    // The key stays, so `schemas.getStatsResponse` still finds the schema.
    expect(result).toContain(
      'const schemas = { getStatsResponse: GetStatsResponse };',
    );
    expect(result).toContain('const keyed = { getStatsResponse: 1 };');
    expect(result).toContain('const member = schemas.getStatsResponse;');
    // Method, accessor, and class member names are keys, not references.
    expect(result).toContain('    getStatsResponse() {\n        return 1;');
    expect(result).toContain(
      '    get getStatsResponseValue() {\n        return GetStatsResponse;',
    );
    expect(result).toContain(
      '  getStatsResponse() {\n    return GetStatsResponse;',
    );
    // A local binding of the same name shadows the import.
    expect(result).toContain(
      'function local(getStatsResponse: unknown) {\n  return getStatsResponse;',
    );
    expect(result).toContain(
      '    const getStatsResponse = 1;\n    use(getStatsResponse);\n  }\n  return GetStatsResponse;',
    );
    expect(result).toContain('function hoisted() {\n  use(getStatsResponse);');
    expect(result).toContain(
      'function typed(value: z.infer<typeof GetStatsResponse>) {',
    );
  });

  it('keeps a side-effect import of an orval module and adds the named import', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { GetStatsContext } from '../endpoints.context';
import '../endpoints.zod';

const factory = createFactory();

export const getStatsHandlers = factory.createHandlers(
  zValidator('response', GetStatsResponse),
  async (c: GetStatsContext) => c.json({}),
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        ...statsImports,
        zod: { names: ['GetStatsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'getStatsHandlers',
          validators: [{ target: 'response', schema: 'GetStatsResponse' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain("import '../endpoints.zod';");
    expect(result).toContain(
      "import { GetStatsResponse } from '../endpoints.zod';",
    );
  });

  it('keeps a side-effect import whose comment contains a brace', async () => {
    // With no typed handler, no context name is needed; were this import read
    // as an empty named import, it would count as orval's and be removed.
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import /* { initialization } */ '../endpoints.context';
import { GetStatsResponse } from '../endpoints.zod';

const factory = createFactory();

export const getStatsHandlers = factory.createHandlers(
  zValidator('response', GetStatsResponse),
  async (c) => c.json({}),
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        ...statsImports,
        zod: { names: ['GetStatsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'getStatsHandlers',
          validators: [{ target: 'response', schema: 'GetStatsResponse' }],
          stub: '',
        },
      ],
    });

    expect(result).toBe(source);
  });

  it('recognizes a validator target written as a template literal', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { GetStatsContext } from '../endpoints.context';
import { GetStatsQueryParams, GetStatsResponse } from '../endpoints.zod';

const factory = createFactory();

export const getStatsHandlers = factory.createHandlers(
  zValidator(\`query\`, GetStatsQueryParams),
  zValidator('response', GetStatsResponse),
  async (c: GetStatsContext) => c.json({}),
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: statsImports,
      handlers: statsHandlers,
    });

    expect(
      result.match(/zValidator\(.query., GetStatsQueryParams\)/g),
    ).toHaveLength(1);
  });

  it('finds handlers created through an optional call', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import { GetStatsContext } from '../endpoints.context';
import { GetStatsResponse } from '../endpoints.zod';

const factory = createFactory();

export const getStatsHandlers = factory?.createHandlers(
  zValidator('response', GetStatsResponse),
  async (c: GetStatsContext) => {
    return c.json({});
  },
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: statsImports,
      handlers: statsHandlers,
    });

    expect(result).toContain("zValidator('query', GetStatsQueryParams),");
    expect(result.match(/getStatsHandlers =/g)).toHaveLength(1);
    expect((await extractHandlerBodies(source))?.get('getStatsHandlers')).toBe(
      '\n    return c.json({});\n  ',
    );
  });

  it('inserts a missing optional JSON validator with { optional: true }', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { SyncContext } from '../endpoints.context';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  async (c: SyncContext) => c.json({}),
);
`;
    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['SyncContext'], module: '../endpoints.context' },
        zod: { names: ['SyncBody'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });

    expect(result).toContain(
      "zValidator('json', SyncBody, { optional: true }),",
    );
  });

  it('reconciles { optional: true } on an existing json validator while preserving user hooks', async () => {
    const baseImports: DesiredImports = {
      factory: factoryImport,
      validator: { names: ['zValidator'], module: '../endpoints.validator' },
      context: { names: ['SyncContext'], module: '../endpoints.context' },
      zod: { names: ['SyncBody'], module: '../endpoints.zod' },
    };

    const requiredSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody),
  async (c: SyncContext) => c.json({}),
);
`;
    const becameOptional = await reconcileHandlerFile(requiredSource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });
    expect(becameOptional).toContain(
      "zValidator('json', SyncBody, { optional: true }),",
    );

    const idempotent = await reconcileHandlerFile(becameOptional, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });
    expect(idempotent).toBe(becameOptional);

    const backToRequired = await reconcileHandlerFile(becameOptional, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(backToRequired).toBe(requiredSource);

    const withHook = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, myHook),
  async (c: SyncContext) => c.json({}),
);
`;
    const withHookOptional = await reconcileHandlerFile(withHook, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });
    expect(withHookOptional).toContain(
      "zValidator('json', SyncBody, myHook, { optional: true }),",
    );

    const withHookRequired = await reconcileHandlerFile(withHookOptional, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(withHookRequired).toBe(withHook);

    const withUndefinedPlaceholder = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, undefined, { optional: true }),
  async (c: SyncContext) => c.json({}),
);
`;
    const cleanedPlaceholder = await reconcileHandlerFile(
      withUndefinedPlaceholder,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [{ target: 'json', schema: 'SyncBody' }],
            stub: '',
          },
        ],
      },
    );
    expect(cleanedPlaceholder).toContain("zValidator('json', SyncBody),");
  });

  it('handles parenthesized/as-const options, spreads, comments, and concurrent schema renames cleanly', async () => {
    const baseImports: DesiredImports = {
      factory: factoryImport,
      validator: { names: ['zValidator'], module: '../endpoints.validator' },
      context: { names: ['SyncContext'], module: '../endpoints.context' },
      zod: { names: ['SyncBody'], module: '../endpoints.zod' },
    };

    const wrappedSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, ({ optional: false } as const)),
  async (c: SyncContext) => c.json({}),
);
`;
    const wrappedOptional = await reconcileHandlerFile(wrappedSource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });
    expect(wrappedOptional).toContain(
      "zValidator('json', SyncBody, ({ optional: true } as const)),",
    );

    const wrappedRequired = await reconcileHandlerFile(wrappedOptional, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(wrappedRequired).toContain("zValidator('json', SyncBody),");

    const spreadSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, { optional: false, ...defaults }),
  async (c: SyncContext) => c.json({}),
);
`;
    const spreadOptional = await reconcileHandlerFile(spreadSource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });
    expect(spreadOptional).toContain(
      "zValidator('json', SyncBody, { ...defaults, optional: true }),",
    );

    const spreadRequired = await reconcileHandlerFile(spreadOptional, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(spreadRequired).toContain(
      "zValidator('json', SyncBody, { ...defaults, optional: false }),",
    );

    const trailingCommentSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, { custom: 1, /* keep */ optional: true }),
  async (c: SyncContext) => c.json({}),
);
`;
    const trailingCommentRequired = await reconcileHandlerFile(
      trailingCommentSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [{ target: 'json', schema: 'SyncBody' }],
            stub: '',
          },
        ],
      },
    );
    expect(trailingCommentRequired).toContain(
      "zValidator('json', SyncBody, { custom: 1 /* keep */  }),",
    );

    const commentSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, { optional: true, /* keep */ custom: 1 }),
  async (c: SyncContext) => c.json({}),
);
`;
    const commentRequired = await reconcileHandlerFile(commentSource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(commentRequired).toContain(
      "zValidator('json', SyncBody, { /* keep */ custom: 1 }),",
    );

    const renameConflictSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { syncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', syncBody, { optional: isOptional({ syncBody }) }),
  async (c: SyncContext) => c.json({}),
);
`;
    const renamedOptional = await reconcileHandlerFile(renameConflictSource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });
    expect(renamedOptional).toContain(
      "zValidator('json', SyncBody, { optional: true }),",
    );

    const renamedRequired = await reconcileHandlerFile(renameConflictSource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(renamedRequired).toContain("zValidator('json', SyncBody),");

    const spreadOnlySource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, { ...defaults }),
  async (c: SyncContext) => c.json({}),
);
`;
    const spreadOnlyRequired = await reconcileHandlerFile(spreadOnlySource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(spreadOnlyRequired).toContain(
      "zValidator('json', SyncBody, { ...defaults, optional: false }),",
    );

    const namedFourArgSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, myHook, opts),
  async (c: SyncContext) => c.json({}),
);
`;
    const namedFourArgOptional = await reconcileHandlerFile(
      namedFourArgSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [
              { target: 'json', schema: 'SyncBody', optional: true },
            ],
            stub: '',
          },
        ],
      },
    );
    expect(namedFourArgOptional).toContain(
      "zValidator('json', SyncBody, myHook, { ...opts, optional: true }),",
    );

    const namedThreeArgOptionsSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const options = { optional: false };
const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, options),
  async (c: SyncContext) => c.json({}),
);
`;
    const namedThreeArgOptional = await reconcileHandlerFile(
      namedThreeArgOptionsSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [
              { target: 'json', schema: 'SyncBody', optional: true },
            ],
            stub: '',
          },
        ],
      },
    );
    expect(namedThreeArgOptional).toContain(
      "zValidator('json', SyncBody, { ...options, optional: true }),",
    );

    const commentBeforeArgSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, /* keep body note */ { optional: true }),
  async (c: SyncContext) => c.json({}),
);
`;
    const commentBeforeArgRequired = await reconcileHandlerFile(
      commentBeforeArgSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [{ target: 'json', schema: 'SyncBody' }],
            stub: '',
          },
        ],
      },
    );
    expect(commentBeforeArgRequired).toContain(
      "zValidator('json', SyncBody /* keep body note */ ),",
    );

    const commentedEmptyObjSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, { /* keep body note */ }),
  async (c: SyncContext) => c.json({}),
);
`;
    const commentedEmptyObjOptional = await reconcileHandlerFile(
      commentedEmptyObjSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [
              { target: 'json', schema: 'SyncBody', optional: true },
            ],
            stub: '',
          },
        ],
      },
    );
    expect(commentedEmptyObjOptional).toContain(
      "zValidator('json', SyncBody, { /* keep body note */ optional: true }),",
    );

    const computedOptionalSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, { ['optional']: true }),
  async (c: SyncContext) => c.json({}),
);
`;
    const computedOptionalRequired = await reconcileHandlerFile(
      computedOptionalSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [{ target: 'json', schema: 'SyncBody' }],
            stub: '',
          },
        ],
      },
    );
    expect(computedOptionalRequired).toContain("zValidator('json', SyncBody),");

    const dynamicKeySource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { SyncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', SyncBody, { optional: true, [key]: value }),
  async (c: SyncContext) => c.json({}),
);
`;
    const dynamicKeyOptional = await reconcileHandlerFile(dynamicKeySource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody', optional: true }],
          stub: '',
        },
      ],
    });
    expect(dynamicKeyOptional).toContain(
      "zValidator('json', SyncBody, { [key]: value, optional: true }),",
    );

    const dynamicKeyRequired = await reconcileHandlerFile(dynamicKeySource, {
      imports: baseImports,
      handlers: [
        {
          handlerName: 'syncHandlers',
          validators: [{ target: 'json', schema: 'SyncBody' }],
          stub: '',
        },
      ],
    });
    expect(dynamicKeyRequired).toContain(
      "zValidator('json', SyncBody, { [key]: value, optional: false }),",
    );

    const nonLiteralRenameSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { syncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', syncBody, hook, makeOptions(syncBody)),
  async (c: SyncContext) => c.json({}),
);
`;
    const nonLiteralRenameResult = await reconcileHandlerFile(
      nonLiteralRenameSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [
              { target: 'json', schema: 'SyncBody', optional: true },
            ],
            stub: '',
          },
        ],
      },
    );
    expect(nonLiteralRenameResult).toContain(
      "zValidator('json', SyncBody, hook, { ...makeOptions(SyncBody), optional: true }),",
    );

    const startBoundRenameSource = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { SyncContext } from '../endpoints.context';
import { syncBody } from '../endpoints.zod';

const factory = createFactory();

export const syncHandlers = factory.createHandlers(
  zValidator('json', syncBody, hook, syncBody.options),
  async (c: SyncContext) => c.json({}),
);
`;
    const startBoundRenameResult = await reconcileHandlerFile(
      startBoundRenameSource,
      {
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [
              { target: 'json', schema: 'SyncBody', optional: true },
            ],
            stub: '',
          },
        ],
      },
    );
    expect(startBoundRenameResult).toContain(
      "zValidator('json', SyncBody, hook, { ...SyncBody.options, optional: true }),",
    );

    const honoValidatorSkipped = await reconcileHandlerFile(
      namedFourArgSource,
      {
        supportsOptionalJsonValidator: false,
        imports: baseImports,
        handlers: [
          {
            handlerName: 'syncHandlers',
            validators: [{ target: 'json', schema: 'SyncBody' }],
            stub: '',
          },
        ],
      },
    );
    expect(honoValidatorSkipped).toBe(namedFourArgSource);
  });
});

describe('reconcileHandlerFile — per-handler strategies in multi-handler files', () => {
  it('reconciles smart siblings while leaving a skip handler and its imports untouched', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { ListPetsContext, CreatePetsContext } from '../endpoints.context';
import { listPetsResponse, createPetsBody } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', listPetsResponse),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);

export const createPetsHandlers = factory.createHandlers(
  zValidator('json', createPetsBody),
  async (c: CreatePetsContext) => {
    return c.json({ ok: true });
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
        zod: {
          names: ['ListPetsQueryParams', 'ListPetsResponse'],
          module: '../endpoints.zod',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [
            { target: 'query', schema: 'ListPetsQueryParams' },
            { target: 'response', schema: 'ListPetsResponse' },
          ],
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          strategy: 'skip',
          validators: [
            { target: 'json', schema: 'CreatePetsBody' },
            { target: 'response', schema: 'CreatePetsResponse' },
          ],
          stub: '',
        },
      ],
    });

    expect(result).toContain("zValidator('query', ListPetsQueryParams),");
    expect(result).toContain("zValidator('response', ListPetsResponse)");
    expect(result).not.toContain('listPetsResponse');
    expect(result).toContain("zValidator('json', createPetsBody)");
    expect(result).not.toContain('CreatePetsResponse');
    expect(result).toContain('ListPetsQueryParams');
    expect(result).toContain('ListPetsResponse');
    expect(result).toContain('createPetsBody');
  });

  it('keeps zValidator and skipped handler zod imports when active siblings have no validators', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { HealthContext, CreatePetsContext } from '../endpoints.context';
import { CreatePetsBody } from '../endpoints.zod';

const factory = createFactory();

export const healthHandlers = factory.createHandlers(
  async (c: HealthContext) => {
    return c.json({ ok: true });
  },
);

export const createPetsHandlers = factory.createHandlers(
  zValidator('json', CreatePetsBody),
  async (c: CreatePetsContext) => {
    return c.json({ id: 1 });
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['HealthContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
      },
      handlers: [
        {
          handlerName: 'healthHandlers',
          strategy: 'smart',
          validators: [],
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          strategy: 'skip',
          validators: [{ target: 'json', schema: 'CreatePetsBody' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain(
      "import { zValidator } from '../endpoints.validator';",
    );
    expect(result).toContain(
      "import { CreatePetsBody } from '../endpoints.zod';",
    );
    expect(result).toContain("zValidator('json', CreatePetsBody)");
  });

  it('appends a missing skip handler with its imports while leaving an existing skip handler untouched', async () => {
    const source = `import { createFactory } from 'hono/factory';
import type { ListPetsContext } from '../endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: [], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetsContext', 'DeletePetContext'],
          module: '../endpoints.context',
        },
        zod: { names: [], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [],
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          strategy: 'skip',
          validators: [{ target: 'json', schema: 'CreatePetsBody' }],
          stub: `\nexport const createPetsHandlers = factory.createHandlers(\nzValidator('json', CreatePetsBody),\nasync (c: CreatePetsContext) => {\n\n  },\n);`,
        },
        {
          handlerName: 'deletePetHandlers',
          strategy: 'smart',
          validators: [],
          stub: `\nexport const deletePetHandlers = factory.createHandlers(\nasync (c: DeletePetContext) => {\n\n  },\n);`,
        },
      ],
    });

    expect(result).toContain('export const createPetsHandlers');
    expect(result).toContain('CreatePetsContext');
    expect(result).toContain('CreatePetsBody');
    expect(result).toContain(
      "import { zValidator } from '../endpoints.validator';",
    );
    expect(result).toContain('export const deletePetHandlers');
    expect(result).toContain('DeletePetContext');
  });

  it('removes stale aliased zValidator calls on smart handlers even when only a skip sibling retains validators', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator as zv } from '../endpoints.validator';
import type { ListPetsContext, CreatePetsContext } from '../endpoints.context';
import { ListPetsQueryParams, CreatePetsBody } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zv('query', ListPetsQueryParams),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);

export const createPetsHandlers = factory.createHandlers(
  zv('json', CreatePetsBody),
  async (c: CreatePetsContext) => {
    return c.json({ id: 1 });
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: [], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
        zod: { names: [], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [],
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          strategy: 'skip',
          validators: [{ target: 'json', schema: 'CreatePetsBody' }],
          stub: '',
        },
      ],
    });

    expect(result).not.toContain("zv('query', ListPetsQueryParams)");
    expect(result).toContain("zv('json', CreatePetsBody)");
    expect(result).toContain(
      "import { zValidator as zv } from '../endpoints.validator';",
    );
  });

  it('rebuilds a full handler in place while preserving receiver, expression body, migrated schema refs, skip siblings, and shared helpers', async () => {
    const source = `import { db } from './db';
import { createFactory } from 'hono/factory';
import { zValidator as zv } from '../endpoints.validator';
import type { CreatePetsContext } from '../endpoints.context';
import { listPetsResponse, CreatePetsBody } from '../endpoints.zod';

const apiFactory = createFactory();

export const listPetsHandlers = apiFactory.createHandlers(
  authenticate(),
  async (ctx) => ctx.json(await loadPets() as z.infer<typeof listPetsResponse>),
);

export const createPetsHandlers = apiFactory.createHandlers(
  rateLimit(),
  zv('json', CreatePetsBody),
  async (c: CreatePetsContext) => {
    return c.json({ id: 1 }); // SKIP_BODY
  },
);

async function loadPets() {
  return db.list();
}
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
        zod: {
          names: ['ListPetsResponse'],
          module: '../endpoints.zod',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'full',
          contextTypeName: 'ListPetsContext',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          renderFullCall: ({
            body,
            paramName,
            functionName,
            rawHandler,
            zValidatorName,
            callee,
          }) =>
            rawHandler
              ? `${callee}(\n${zValidatorName}('response', ListPetsResponse),\n${rawHandler},\n)`
              : functionName
                ? `${callee}(\n${zValidatorName}('response', ListPetsResponse),\nasync function ${functionName}(${paramName}: ListPetsContext) {${body}},\n)`
                : `${callee}(\n${zValidatorName}('response', ListPetsResponse),\nasync (${paramName}: ListPetsContext) => {${body}},\n)`,
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          strategy: 'skip',
          validators: [
            { target: 'json', schema: 'CreatePetsBody' },
            { target: 'response', schema: 'CreatePetsResponse' },
          ],
          stub: '',
        },
      ],
    });

    expect(result).not.toContain('authenticate(),');
    expect(result).toContain(
      'export const listPetsHandlers = apiFactory.createHandlers(',
    );
    expect(result).toContain("zv('response', ListPetsResponse),");
    expect(result).toContain('async (ctx: ListPetsContext) => {');
    expect(result).toContain(
      'return ctx.json(await loadPets() as z.infer<typeof ListPetsResponse>);',
    );
    expect(result).not.toContain('listPetsResponse');
    expect(result).toContain('ListPetsContext');
    expect(result).toContain('ListPetsResponse');

    expect(result).toContain('rateLimit(),');
    expect(result).toContain("zv('json', CreatePetsBody),");
    expect(result).toContain('SKIP_BODY');
    expect(result).not.toContain('CreatePetsResponse');
    expect(result).toContain("import { db } from './db';");
    expect(result).toContain('async function loadPets()');
  });

  it('does not duplicate a skip handler exported without createHandlers and uses local factory/zValidator bindings for appended stubs', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator as zv } from '../endpoints.validator';
import type { ListPetsContext } from '../endpoints.context';
import { CreatePetsBody } from '../endpoints.zod';

const apiFactory = createFactory();

export const listPetsHandlers = apiFactory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);

export const createPetsHandlers = makeCustomHandlers(CreatePetsBody);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: [], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetsContext', 'DeletePetContext'],
          module: '../endpoints.context',
        },
        zod: { names: [], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [],
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          strategy: 'skip',
          validators: [{ target: 'json', schema: 'CreatePetsBody' }],
          stub: `\nexport const createPetsHandlers = factory.createHandlers(\nasync (c: CreatePetsContext) => {\n\n  },\n);`,
        },
        {
          handlerName: 'deletePetHandlers',
          strategy: 'skip',
          validators: [{ target: 'param', schema: 'DeletePetParams' }],
          renderStub: (zValidatorName, callee) =>
            `\nexport const deletePetHandlers = ${callee}(\n${zValidatorName}('param', DeletePetParams),\nasync (c: DeletePetContext) => {\n\n  },\n);`,
          stub: '',
        },
      ],
    });

    expect(result.match(/export const createPetsHandlers\b/g)).toHaveLength(1);
    expect(result).toContain(
      'export const createPetsHandlers = makeCustomHandlers(CreatePetsBody);',
    );
    expect(result).toContain(
      'export const deletePetHandlers = apiFactory.createHandlers(',
    );
    expect(result).toContain("zv('param', DeletePetParams),");
    expect(result).toContain('DeletePetParams');
    expect(result).toContain('CreatePetsBody');
  });

  it('preserves named callbacks and destructured parameters under mixed full without mistaking inline middleware for the endpoint', async () => {
    const source = `import { createFactory } from 'hono/factory';
import type { ListPetsContext, CreatePetsContext } from '../endpoints.context';

const factory = createFactory();

const handlePets = async (c: ListPetsContext) => c.json([]);

export const listPetsHandlers = factory.createHandlers(
  async (ctx, next) => {
    await next();
  },
  handlePets,
);

export const createPetsHandlers = factory.createHandlers(
  authenticate(),
  async ({ req }: CreatePetsContext) => {
    return new Response(req.url);
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
        zod: {
          names: ['ListPetsResponse', 'CreatePetsBody'],
          module: '../endpoints.zod',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'full',
          contextTypeName: 'ListPetsContext',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          renderFullCall: ({
            body,
            paramName,
            functionName,
            rawHandler,
            zValidatorName,
            callee,
          }) =>
            rawHandler
              ? `${callee}(\n${zValidatorName}('response', ListPetsResponse),\n${rawHandler},\n)`
              : functionName
                ? `${callee}(\n${zValidatorName}('response', ListPetsResponse),\nasync function ${functionName}(${paramName}: ListPetsContext) {${body}},\n)`
                : `${callee}(\n${zValidatorName}('response', ListPetsResponse),\nasync (${paramName}: ListPetsContext) => {${body}},\n)`,
          stub: '',
        },
        {
          handlerName: 'createPetsHandlers',
          strategy: 'full',
          contextTypeName: 'CreatePetsContext',
          validators: [{ target: 'json', schema: 'CreatePetsBody' }],
          renderFullCall: ({
            body,
            paramName,
            rawHandler,
            zValidatorName,
            callee,
          }) =>
            rawHandler
              ? `${callee}(\n${zValidatorName}('json', CreatePetsBody),\n${rawHandler},\n)`
              : `${callee}(\n${zValidatorName}('json', CreatePetsBody),\nasync (${paramName}: CreatePetsContext) => {${body}},\n)`,
          stub: '',
        },
      ],
    });

    expect(result).not.toContain('await next();');
    expect(result).toContain(
      "zValidator('response', ListPetsResponse),\nhandlePets,",
    );
    expect(result).not.toContain('authenticate(),');
    expect(result).toContain(
      "zValidator('json', CreatePetsBody),\nasync ({ req }: CreatePetsContext) => {",
    );
    expect(result).toContain('return new Response(req.url);');
  });

  it('initializes a local factory when appending into a re-export-only file and prefers the active receiver when multiple factories exist', async () => {
    const reexportSource = `export { createPetsHandlers } from './custom';\n`;
    const reexportResult = await reconcileHandlerFile(reexportSource, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['ListPetsContext', 'CreatePetsContext'],
          module: '../endpoints.context',
        },
      },
      handlers: [
        {
          handlerName: 'createPetsHandlers',
          strategy: 'skip',
          validators: [],
          stub: '',
        },
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [],
          renderStub: (_zValidatorName, callee) =>
            `\nexport const listPetsHandlers = ${callee}(\nasync (c: ListPetsContext) => {\n\n  },\n);`,
          stub: '',
        },
      ],
    });

    expect(reexportResult).toContain(
      "import { createFactory } from 'hono/factory';",
    );
    expect(reexportResult).toContain('const factory = createFactory();');
    expect(reexportResult).toContain(
      'export const listPetsHandlers = factory.createHandlers(',
    );

    const multiFactorySource = `import { createFactory } from 'hono/factory';
import type { ListPetsContext } from '../endpoints.context';

const unusedFactory = createFactory();
const apiFactory = createFactory();

export const listPetsHandlers = apiFactory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);
`;
    const multiFactoryResult = await reconcileHandlerFile(multiFactorySource, {
      imports: {
        factory: factoryImport,
        context: {
          names: ['ListPetsContext', 'DeletePetContext'],
          module: '../endpoints.context',
        },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [],
          stub: '',
        },
        {
          handlerName: 'deletePetHandlers',
          strategy: 'smart',
          validators: [],
          renderStub: (_zValidatorName, callee) =>
            `\nexport const deletePetHandlers = ${callee}(\nasync (c: DeletePetContext) => {\n\n  },\n);`,
          stub: '',
        },
      ],
    });

    expect(multiFactoryResult).toContain(
      'export const deletePetHandlers = apiFactory.createHandlers(',
    );
    expect(multiFactoryResult).not.toContain('unusedFactory.createHandlers');
  });

  it('migrates a smart sibling schema even when a skipped sibling leaves an unused schema in the shared zod import', async () => {
    const source = `import { createFactory } from 'hono/factory';
import { zValidator } from '../endpoints.validator';
import type { ListPetsContext, CreatePetContext } from '../endpoints.context';
import { listPetsResponse, CreatePetResponse } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  zValidator('response', listPetsResponse),
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);

export const createPetHandlers = factory.createHandlers(
  async (c: CreatePetContext) => {
    return c.json({ id: 1 });
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetContext'],
          module: '../endpoints.context',
        },
        zod: { names: ['ListPetsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          stub: '',
        },
        {
          handlerName: 'createPetHandlers',
          strategy: 'skip',
          validators: [{ target: 'response', schema: 'CreatePetResponse' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain("zValidator('response', ListPetsResponse)");
    expect(result).not.toContain('listPetsResponse');
    expect(result).toContain('ListPetsResponse');
    expect(result).toContain('CreatePetResponse');
  });

  it('augments a namespace validator import with a named zValidator import when needed', async () => {
    const source = `import { createFactory } from 'hono/factory';
import * as validators from '../endpoints.validator';
import type { ListPetsContext, CreatePetContext } from '../endpoints.context';
import { CreatePetBody } from '../endpoints.zod';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  async (c: ListPetsContext) => {
    return c.json([]);
  },
);

export const createPetHandlers = factory.createHandlers(
  validators.zValidator('json', CreatePetBody),
  async (c: CreatePetContext) => {
    return c.json({ id: 1 });
  },
);
`;

    const result = await reconcileHandlerFile(source, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: {
          names: ['ListPetsContext', 'CreatePetContext'],
          module: '../endpoints.context',
        },
        zod: { names: ['ListPetsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'smart',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          stub: '',
        },
        {
          handlerName: 'createPetHandlers',
          strategy: 'skip',
          validators: [{ target: 'json', schema: 'CreatePetBody' }],
          stub: '',
        },
      ],
    });

    expect(result).toContain(
      "import * as validators from '../endpoints.validator';",
    );
    expect(result).toContain(
      "import { zValidator } from '../endpoints.validator';",
    );
    expect(result).toContain("zValidator('response', ListPetsResponse),");
  });

  it('preserves named FunctionExpression handlers under full and avoids imported factory bindings when allocating a new factory', async () => {
    const namedFnSource = `import { createFactory } from 'hono/factory';
import type { ListPetsContext } from '../endpoints.context';

const factory = createFactory();

export const listPetsHandlers = factory.createHandlers(
  authenticate(),
  async function endpoint(c: ListPetsContext) {
    return c.json({ name: endpoint.name });
  },
);
`;

    const namedFnResult = await reconcileHandlerFile(namedFnSource, {
      imports: {
        factory: factoryImport,
        validator: { names: ['zValidator'], module: '../endpoints.validator' },
        context: { names: ['ListPetsContext'], module: '../endpoints.context' },
        zod: { names: ['ListPetsResponse'], module: '../endpoints.zod' },
      },
      handlers: [
        {
          handlerName: 'listPetsHandlers',
          strategy: 'full',
          contextTypeName: 'ListPetsContext',
          validators: [{ target: 'response', schema: 'ListPetsResponse' }],
          renderFullCall: ({
            body,
            paramName,
            functionName,
            rawHandler,
            zValidatorName,
            callee,
          }) =>
            rawHandler
              ? `${callee}(\n${zValidatorName}('response', ListPetsResponse),\n${rawHandler},\n)`
              : functionName
                ? `${callee}(\n${zValidatorName}('response', ListPetsResponse),\nasync function ${functionName}(${paramName}: ListPetsContext) {${body}},\n)`
                : `${callee}(\n${zValidatorName}('response', ListPetsResponse),\nasync (${paramName}: ListPetsContext) => {${body}},\n)`,
          stub: '',
        },
      ],
    });

    expect(namedFnResult).not.toContain('authenticate(),');
    expect(namedFnResult).toContain(
      'async function endpoint(c: ListPetsContext) {',
    );
    expect(namedFnResult).toContain('endpoint.name');

    const importedFactorySource = `import { factory, buildHandlers } from './custom';

export const createPetsHandlers = buildHandlers(factory);
`;
    const importedFactoryResult = await reconcileHandlerFile(
      importedFactorySource,
      {
        imports: {
          factory: factoryImport,
          context: {
            names: ['ListPetsContext', 'CreatePetsContext'],
            module: '../endpoints.context',
          },
        },
        handlers: [
          {
            handlerName: 'createPetsHandlers',
            strategy: 'skip',
            validators: [],
            stub: '',
          },
          {
            handlerName: 'listPetsHandlers',
            strategy: 'smart',
            validators: [],
            renderStub: (_zValidatorName, callee) =>
              `\nexport const listPetsHandlers = ${callee}(\nasync (c: ListPetsContext) => {\n\n  },\n);`,
            stub: '',
          },
        ],
      },
    );

    expect(importedFactoryResult).toContain(
      'const orvalFactory = createFactory();',
    );
    expect(importedFactoryResult).toContain(
      'export const listPetsHandlers = orvalFactory.createHandlers(',
    );
  });
});
