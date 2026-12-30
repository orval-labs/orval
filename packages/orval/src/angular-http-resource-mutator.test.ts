import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  noopReporter,
  withReporter,
  type AngularOptions,
  type OpenApiDocument,
  type OutputOptions,
  type OverrideOutput,
} from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const operation = (operationId: string, tag: string) => ({
  operationId,
  tags: [tag],
  responses: {
    200: {
      description: 'OK',
      content: { 'application/json': { schema: { type: 'string' } } },
    },
  },
});

const spec = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '1.0.0' },
  paths: {
    '/pets': {
      get: operation('listPets', 'pets'),
      post: operation('createPet', 'pets'),
      put: operation('updatePet', 'pets'),
    },
    '/pets/search': { get: operation('findPets', 'pets') },
    '/health': { get: operation('checkHealth', 'health') },
  },
} as OpenApiDocument;

const readOnlySpec = {
  ...spec,
  paths: { '/health': spec.paths?.['/health'] },
} as OpenApiDocument;

const mutators = `
export const execute = (config, http) => http.request(config);
export const transform = (request: unknown) => request;
export const transformHealth = (request: unknown) => request;
export const variadic = (...args: unknown[]) => args;
export const optional = (request: unknown, http?: unknown) => request;
export default (request: unknown) => request;
`;

const mutator = (name: string, file = 'mutators') => ({
  path: `./${file}.ts`,
  name,
});

const resourceFile = (retrievalClient: 'both' | 'httpResource') =>
  retrievalClient === 'both' ? 'api.resource.ts' : 'api.ts';

const problem = (operationName: string) =>
  `${operationName}: the mutator transform from './mutators' takes one argument`;

describe('override.angular.httpResource.mutator', () => {
  let workspace: string;
  let warnings: string[];

  beforeEach(async () => {
    warnings = [];
    workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-angular-'));
    await writeFile(path.join(workspace, 'mutators.ts'), mutators);
    await writeFile(path.join(workspace, 'others.ts'), mutators);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const generate = async (
    retrievalClient: AngularOptions['retrievalClient'],
    override: OverrideOutput,
    output: Partial<OutputOptions> = {},
    target = spec,
  ) => {
    await withReporter(
      { ...noopReporter, warn: ({ message }) => warnings.push(message) },
      async () =>
        generateSpec(
          workspace,
          await normalizeOptions(
            {
              input: { target },
              output: {
                target: './api.ts',
                client: 'angular',
                ...output,
                override: {
                  ...override,
                  angular: { retrievalClient, ...override.angular },
                },
              },
            },
            workspace,
            { throwOnError: true },
          ),
        ),
    );
    return (file: string) => readFile(path.join(workspace, file), 'utf8');
  };

  const importOf = (name: string, from: string) =>
    `import { ${name} } from '${from}';`;

  it.each([
    ['single', 'api.ts', 'api.resource.ts', './'],
    ['split', 'api.service.ts', 'api.resource.ts', './'],
    ['tags', 'pets.ts', 'pets.resource.ts', './'],
    ['tags-split', 'pets/pets.service.ts', 'pets/pets.resource.ts', '.././'],
  ] as const)(
    'gives the service and the resources their own mutator in %s mode',
    async (mode, serviceFile, file, base) => {
      const read = await generate(
        'both',
        {
          mutator: mutator('execute'),
          angular: { httpResource: { mutator: mutator('transform') } },
        },
        { mode },
      );
      const service = await read(serviceFile);
      const resource = await read(file);

      expect(service).toContain(importOf('execute', `${base}mutators`));
      expect(service).toContain('return execute<TData>(');
      expect(service).not.toContain('transform');
      expect(resource).toContain(importOf('transform', `${base}mutators`));
      expect(resource).toContain('(transform(request), options)');
      expect(resource).not.toContain('execute');
    },
  );

  it('imports mutators of the same name from two files', async () => {
    const override = {
      mutator: mutator('variadic'),
      angular: { httpResource: { mutator: mutator('variadic', 'others') } },
    };

    const both = await generate('both', override);
    expect(await both('api.ts')).toContain(importOf('variadic', './mutators'));
    expect(await both('api.resource.ts')).toContain(
      importOf('variadic', './others'),
    );

    const code = await (await generate('httpResource', override))('api.ts');
    expect(code).toContain(importOf('variadic', './mutators'));
    expect(code).toContain('return variadic<TData>(');
    expect(code).toContain(importOf('variadic as variadic2', './others'));
    expect(code).toContain('(variadic2(request), options)');
  });

  it.each(['both', 'httpResource'] as const)(
    'imports a default export with %s',
    async (retrievalClient) => {
      const read = await generate(retrievalClient, {
        angular: { httpResource: { mutator: './mutators.ts' } },
      });

      expect(await read(resourceFile(retrievalClient))).toContain(
        "import listPetsMutator from './mutators';",
      );
    },
  );

  it.each([
    ['both', 'single', 'api.resource.ts', './'],
    ['both', 'tags-split', 'pets/pets.resource.ts', '.././'],
    ['httpResource', 'single', 'api.ts', './'],
    ['httpResource', 'tags-split', 'pets/pets.service.ts', '.././'],
  ] as const)(
    'calls the mutator of each operation when names clash with %s in %s mode',
    async (retrievalClient, mode, file, base) => {
      const read = await generate(
        retrievalClient,
        {
          angular: { httpResource: { mutator: mutator('transform') } },
          operations: {
            findPets: {
              angular: {
                httpResource: { mutator: mutator('transform', 'others') },
              },
            },
          },
        },
        { mode },
      );
      const code = await read(file);

      expect(code).toContain(importOf('transform', `${base}mutators`));
      expect(code).toContain(
        importOf('transform as transform2', `${base}others`),
      );
      expect(code).toMatch(
        /function listPetsResource[^]*\(transform\(request\)[^]*function findPetsResource[^]*\(transform2\(request\)/,
      );
    },
  );

  it('shares the import with a service that calls the same function', async () => {
    const read = await generate('httpResource', {
      mutator: mutator('variadic'),
      operations: {
        listPets: {
          angular: { httpResource: { mutator: mutator('variadic') } },
        },
      },
    });
    const code = await read('api.ts');

    expect(code.match(/import .*variadic.*/g)).toEqual([
      importOf('variadic', './mutators'),
    ]);
  });

  it('does not share an import that two service mutators claim', async () => {
    const read = await generate('httpResource', {
      operations: {
        createPet: { mutator: mutator('variadic') },
        updatePet: { mutator: mutator('variadic', 'others') },
        listPets: {
          angular: {
            httpResource: { mutator: mutator('variadic', 'others') },
          },
        },
      },
    });
    const code = await read('api.ts');

    expect(code).toContain(importOf('variadic as variadic2', './others'));
    expect(code).toContain('(variadic2(request), options)');
  });

  it('avoids the name of a params serializer', async () => {
    const read = await generate('both', {
      paramsSerializer: mutator('transform'),
      angular: { httpResource: { mutator: mutator('transform', 'others') } },
    });

    expect(await read('api.resource.ts')).toContain(
      '(transform2(request), options)',
    );
  });

  it.each(['both', 'httpResource'] as const)(
    'keeps the resource of an operation that only sets the mutator with %s',
    async (retrievalClient) => {
      const read = await generate(retrievalClient, {
        operations: {
          listPets: {
            angular: { httpResource: { mutator: mutator('transform') } },
          },
        },
      });
      const code = await read(resourceFile(retrievalClient));

      expect(code).toMatch(
        /function listPetsResource[^]*\(transform\(request\)[^]*function findPets/,
      );
    },
  );

  it('keeps the service method of an operation with another override', async () => {
    const read = await generate('httpResource', {
      operations: { listPets: { angular: { observeMode: 'body' } } },
    });
    const code = await read('api.ts');

    expect(code).toMatch(/^ listPets\(/m);
    expect(code).not.toContain('listPetsResource');
    expect(code).toContain('function findPetsResource');
  });

  it('replaces the whole mutator of a higher level', async () => {
    await writeFile(
      path.join(workspace, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { paths: { '@app/*': ['./*'] } } }),
    );
    const read = await generate('both', {
      angular: {
        httpResource: {
          mutator: { path: '@app/mutators', name: 'transform' },
        },
      },
      tags: {
        pets: { angular: { httpResource: { mutator: './others.ts' } } },
      },
    });
    const resource = await read('api.resource.ts');

    expect(resource).toContain(importOf('transform', '@app/mutators'));
    expect(resource).toContain("import listPetsMutator from './others';");
  });

  it('merges the global, tag and operation levels', async () => {
    const read = await generate('both', {
      angular: { httpResource: { mutator: mutator('variadic') } },
      tags: {
        health: { angular: { httpResource: { mutator: mutator('optional') } } },
        pets: { angular: { httpResource: { mutator: mutator('transform') } } },
      },
      operations: {
        checkHealth: {
          angular: {
            httpResource: { mutator: mutator('transformHealth') },
          },
        },
      },
    });
    const resource = await read('api.resource.ts');

    expect(resource).toMatch(
      /transform\(request\)[^]*transformHealth\(request\)/,
    );
    expect(resource).not.toMatch(/variadic|optional/);
  });

  it.each([
    ['Angular services', { client: 'angular' }],
    ['axios', { client: 'axios' }],
    ['fetch', { client: 'fetch' }],
    ['angular-query', { client: 'angular-query', httpClient: 'angular' }],
  ] as const)('does not read the mutator for %s', async (_, output) => {
    const missing = { angular: { httpResource: { mutator: './missing.ts' } } };

    await generate(
      output.client === 'angular' ? 'httpClient' : 'both',
      { ...missing, operations: { listPets: missing } },
      output,
    );
  });

  it('does not read the mutator of a mutation', async () => {
    await generate('both', {
      operations: {
        createPet: { angular: { httpResource: { mutator: './missing.ts' } } },
      },
    });
  });

  it('skips a two-argument mutator and does not fall back', async () => {
    const read = await generate('httpResource', {
      mutator: mutator('variadic'),
      angular: { httpResource: { mutator: mutator('execute') } },
    });
    const code = await read('api.ts');

    expect(code).not.toContain('execute');
    expect(code).not.toContain('variadic(request)');
    expect(warnings.join('\n')).toContain(
      'listPets: httpResource skipped the two-argument mutator execute;',
    );
  });

  describe('one-argument override.mutator', () => {
    it.each(['httpClient', 'both'] as const)(
      'is an error with %s',
      async (retrievalClient) => {
        const generated = generate(retrievalClient, {
          mutator: mutator('transform'),
        });

        await expect(generated).rejects.toThrow(problem('listPets'));
        await expect(generated).rejects.toThrow(
          '`override.angular.httpResource.mutator`',
        );
      },
    );

    it.each(['variadic', 'optional', 'execute'])(
      'does not include %s',
      async (name) => {
        const read = await generate('both', { mutator: mutator(name) });

        expect(await read('api.ts')).toContain(`return ${name}<TData>(`);
      },
    );

    it('still changes the requests of httpResource', async () => {
      const read = await generate(
        'httpResource',
        { mutator: mutator('transform') },
        {},
        readOnlySpec,
      );
      const code = await read('api.ts');

      expect(code).toContain(importOf('transform', './mutators'));
      expect(code).toContain('(transform(request), options)');
    });

    it('does not warn with httpResource', async () => {
      await generate('httpResource', { mutator: mutator('transform') });

      expect(warnings).toEqual([]);
    });
  });
});
