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
    },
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
    async (mode, serviceFile, resourceFile, base) => {
      const read = await generate(
        'both',
        {
          mutator: mutator('execute'),
          angular: { httpResource: { mutator: mutator('transform') } },
        },
        { mode },
      );
      const service = await read(serviceFile);
      const resource = await read(resourceFile);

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
    expect(code).toContain(
      importOf('variadic as variadicForResource', './others'),
    );
    expect(code).toContain('(variadicForResource(request), options)');
  });

  it('imports a default export', async () => {
    const override = {
      angular: { httpResource: { mutator: './mutators.ts' } },
    };

    const both = await generate('both', override);
    expect(await both('api.resource.ts')).toContain(
      "import listPetsMutator from './mutators';",
    );
    const code = await (await generate('httpResource', override))('api.ts');
    expect(code).toContain(
      "import listPetsMutatorForResource from './mutators';",
    );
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
            retrievalClient: 'both',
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

  it('is ignored without httpResource functions', async () => {
    const read = await generate('httpClient', {
      angular: { httpResource: { mutator: mutator('transform') } },
    });

    expect(await read('api.ts')).not.toContain('transform');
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

    it('is a warning for the mutations of httpResource', async () => {
      await generate('httpResource', { mutator: mutator('transform') });

      const output = warnings.join('\n');
      expect(output).toContain(problem('createPet'));
      expect(output).not.toContain(problem('listPets'));
    });
  });
});
