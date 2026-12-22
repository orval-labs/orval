import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { OverrideOutput } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { getGeneratorClient } from './client';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

describe('pinia-colada generation', () => {
  it('reuses the same builder instance across operations of the same project', async () => {
    const workspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-generator-cache-'),
    );
    try {
      const options = await normalizeOptions(
        {
          input: path.resolve(
            import.meta.dirname,
            '../../../samples/pinia-colada/openapi.json',
          ),
          output: { target: './client.ts', client: 'axios' },
        },
        workspace,
      );

      const first = await getGeneratorClient(
        options.output.client,
        options.output,
      );
      const second = await getGeneratorClient(
        options.output.client,
        options.output,
      );

      expect(second).toBe(first);
    } finally {
      await rmdir(workspace);
    }
  });

  it('does not reuse output-specific generators across consecutive outputs', async () => {
    const fetchWorkspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-colada-fetch-'),
    );
    const axiosWorkspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-colada-axios-'),
    );
    const resourceWorkspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-angular-resource-'),
    );
    const clientWorkspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-angular-client-'),
    );

    try {
      const input = path.resolve(
        import.meta.dirname,
        '../../../samples/pinia-colada/openapi.json',
      );
      const fetchOptions = await normalizeOptions(
        {
          input,
          output: {
            target: './client.ts',
            client: 'pinia-colada',
            httpClient: 'fetch',
          },
        },
        fetchWorkspace,
      );
      const axiosOptions = await normalizeOptions(
        {
          input,
          output: {
            target: './client.ts',
            client: 'pinia-colada',
            httpClient: 'axios',
          },
        },
        axiosWorkspace,
      );

      await generateSpec(fetchWorkspace, fetchOptions);
      await generateSpec(axiosWorkspace, axiosOptions);

      const axiosSource = await readFile(
        path.join(axiosWorkspace, 'client.ts'),
        'utf8',
      );
      expect(axiosSource).toContain("import axios from 'axios'");
      expect(axiosSource).not.toContain('!res.ok');

      const resourceOptions = await normalizeOptions(
        {
          input,
          output: {
            target: './client.ts',
            client: 'angular',
            override: { angular: { client: 'httpResource' } },
          },
        },
        resourceWorkspace,
      );
      const clientOptions = await normalizeOptions(
        {
          input,
          output: { target: './client.ts', client: 'angular' },
        },
        clientWorkspace,
      );

      await generateSpec(resourceWorkspace, resourceOptions);
      await generateSpec(clientWorkspace, clientOptions);

      const clientSource = await readFile(
        path.join(clientWorkspace, 'client.ts'),
        'utf8',
      );
      expect(clientSource).toContain('HttpClient');
      expect(clientSource).not.toContain('httpResource');
    } finally {
      await Promise.all(
        [
          fetchWorkspace,
          axiosWorkspace,
          resourceWorkspace,
          clientWorkspace,
        ].map(async (workspace) => {
          await rm(path.join(workspace, 'client.ts'), { force: true });
          await rmdir(workspace);
        }),
      );
    }
  });

  it('does not restrict the HTTP client of other generators', async () => {
    const workspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-angular-'),
    );
    try {
      const options = await normalizeOptions(
        {
          input: path.resolve(
            import.meta.dirname,
            '../../../samples/pinia-colada/openapi.json',
          ),
          output: { target: './client.ts', client: 'angular' },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const source = await readFile(path.join(workspace, 'client.ts'), 'utf8');
      expect(source).toContain('HttpClient');
      expect(source).not.toContain('useColadaQuery');
    } finally {
      await rm(path.join(workspace, 'client.ts'), { force: true });
      await rmdir(workspace);
    }
  });

  it.each(['fetch', 'axios'] as const)(
    'generates queries and mutations with %s',
    async (httpClient) => {
      const workspace = await mkdtemp(
        path.join(import.meta.dirname, '.orval-colada-'),
      );
      try {
        const options = await normalizeOptions(
          {
            input: path.resolve(
              import.meta.dirname,
              '../../../samples/pinia-colada/openapi.json',
            ),
            output: {
              target: './client.ts',
              client: 'pinia-colada',
              httpClient,
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const source = await readFile(
          path.join(workspace, 'client.ts'),
          'utf8',
        );
        expect(source).toContain('getListPetsQueryKey');
        expect(source).toContain('toColadaValue(params)');
        expect(source).toContain('getCreatePetMutationOptions');
        expect(source).toContain('getDeletePetMutationOptions');
        expect(source).toContain('PingMutationVariables = void');
        expect(source).toContain('coladaVariables.petId');
        expect(source).toContain('signal: coladaSignal');
        expect(source).toContain('coladaOptions_');
        expect(source).not.toContain('staleTime: 60_000');
        if (httpClient === 'fetch') expect(source).toContain('!res.ok');
      } finally {
        await rm(path.join(workspace, 'client.ts'), { force: true });
        await rmdir(workspace);
      }
    },
  );

  it.each(['fetch', 'axios'] as const)(
    'declares a path param with a default optional after optional params with %s',
    async (httpClient) => {
      const workspace = await mkdtemp(
        path.join(import.meta.dirname, '.orval-colada-default-'),
      );
      try {
        await writeFile(
          path.join(workspace, 'openapi.json'),
          JSON.stringify({
            openapi: '3.1.0',
            info: { title: 'Pets', version: '1.0.0' },
            paths: {
              '/v{version}/pets': {
                get: {
                  operationId: 'listPets',
                  parameters: [
                    {
                      name: 'version',
                      in: 'path',
                      required: true,
                      schema: { type: 'integer', default: 1 },
                    },
                    {
                      name: 'limit',
                      in: 'query',
                      schema: { type: 'integer' },
                    },
                  ],
                  responses: { '204': { description: 'No content' } },
                },
              },
            },
          }),
        );
        const options = await normalizeOptions(
          {
            input: path.join(workspace, 'openapi.json'),
            output: {
              target: './client.ts',
              client: 'pinia-colada',
              httpClient,
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const source = await readFile(
          path.join(workspace, 'client.ts'),
          'utf8',
        );
        expect(source).toContain(
          'getListPetsQueryKey = (params?: Parameters<typeof listPets>[0], version?: Parameters<typeof listPets>[1])',
        );
        expect(source).toContain(
          'version?: MaybeRefOrGetter<Parameters<typeof listPets>[1]>',
        );
      } finally {
        await rm(path.join(workspace, 'client.ts'), { force: true });
        await rm(path.join(workspace, 'openapi.json'), { force: true });
        await rmdir(workspace);
      }
    },
  );

  const generateWithHookMutator = async (
    httpClient: 'fetch' | 'axios',
    runtimeImplementationStyle: 'inline' | 'shared' = 'inline',
  ) => {
    const workspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-colada-hook-'),
    );
    try {
      await writeFile(
        path.join(workspace, 'use-api-fetch.ts'),
        `export type ErrorType<E> = Error & { data?: E };
export const useApiFetch = () => <T>(url: string, options: RequestInit): Promise<T> =>
  fetch(url, options).then((res) => res.json());
`,
      );
      const problem = {
        description: 'Problem',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Problem' },
          },
        },
      };
      await writeFile(
        path.join(workspace, 'openapi.json'),
        JSON.stringify({
          openapi: '3.1.0',
          info: { title: 'Pets', version: '1.0.0' },
          paths: {
            '/pets/{petId}': {
              parameters: [
                {
                  name: 'petId',
                  in: 'path',
                  required: true,
                  schema: { type: 'integer' },
                },
              ],
              get: {
                operationId: 'getPet',
                responses: { '204': { description: 'OK' }, '404': problem },
              },
              delete: {
                operationId: 'deletePet',
                responses: { '204': { description: 'OK' }, '404': problem },
              },
            },
          },
          components: {
            schemas: {
              Problem: {
                type: 'object',
                properties: { code: { type: 'string' } },
              },
            },
          },
        }),
      );
      const options = await normalizeOptions(
        {
          input: path.join(workspace, 'openapi.json'),
          output: {
            target: './client.ts',
            client: 'pinia-colada',
            httpClient,
            override: {
              mutator: { path: './use-api-fetch.ts', name: 'useApiFetch' },
              fetch: {
                includeHttpResponseReturnType: false,
                runtimeImplementationStyle,
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      return await readFile(path.join(workspace, 'client.ts'), 'utf8');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  it('calls a hook mutator in setup, outside the reactive options getter', async () => {
    const source = await generateWithHookMutator('fetch');

    expect(source).toMatch(
      /export function useGetPetQueryOptions\(\) \{\s+const coladaRequest = useGetPetHook\(\);\s+return </,
    );
    expect(source).toMatch(
      /const coladaQueryOptions = useGetPetQueryOptions\(\);\s+return useColadaQuery\(\(\) => coladaQueryOptions\(toColadaValue\(petId\)/,
    );
    expect(source).toMatch(
      /export function useDeletePetMutationOptions<[^{]+\{[\s\S]+?const coladaRequest = useDeletePetHook\(\);/,
    );
    expect(source).toContain(
      'useColadaMutation(useDeletePetMutationOptions(coladaOptions))',
    );
    expect(source).toContain('ReturnType<typeof useGetPetHook>');
    expect(source).not.toMatch(/typeof (getPet|deletePet)\b/);
    expect(source).toContain('TError = ErrorType<Problem>');
    expect(source).toMatch(/import type \{ ErrorType \}/);
  });

  it('rejects a hook mutator with axios', async () => {
    await expect(generateWithHookMutator('axios')).rejects.toThrow(
      'pinia-colada supports hook mutators only with the fetch HTTP client.',
    );
  });

  it('rejects a hook mutator with the shared fetch runtime', async () => {
    await expect(generateWithHookMutator('fetch', 'shared')).rejects.toThrow(
      "pinia-colada does not support hook mutators with `runtimeImplementationStyle: 'shared'`.",
    );
  });

  it('validates responses with an operation-level runtimeValidation', async () => {
    const workspace = await mkdtemp(
      path.join(import.meta.dirname, '.orval-colada-validation-'),
    );
    try {
      const options = await normalizeOptions(
        {
          input: path.resolve(
            import.meta.dirname,
            '../../../samples/pinia-colada/openapi.json',
          ),
          output: {
            target: './client.ts',
            schemas: { path: './model', type: 'zod' },
            client: 'pinia-colada',
            override: {
              operations: { getPet: { fetch: { runtimeValidation: true } } },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const source = await readFile(path.join(workspace, 'client.ts'), 'utf8');
      expect(source.match(/\bPet\.parse\(/g)).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  describe('shouldSplitQueryKey', () => {
    const generateKeys = async (override: OverrideOutput) => {
      const workspace = await mkdtemp(
        path.join(import.meta.dirname, '.orval-colada-split-'),
      );
      const petId = {
        name: 'petId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
      };
      const limit = { name: 'limit', in: 'query', schema: { type: 'integer' } };
      const trace = {
        name: 'x-trace',
        in: 'header',
        schema: { type: 'string' },
      };
      const version = {
        name: 'version',
        in: 'path',
        required: true,
        schema: { type: 'integer', default: 1 },
      };
      const operation = (operationId: string, ...parameters: object[]) => ({
        operationId,
        parameters,
        responses: { '204': { description: 'No content' } },
      });
      try {
        await writeFile(
          path.join(workspace, 'openapi.json'),
          JSON.stringify({
            openapi: '3.1.0',
            info: { title: 'Pets', version: '1.0.0' },
            paths: {
              '/pets': {
                get: operation('listPets', limit),
                head: operation('headPets', limit),
              },
              '/pets/{petId}': { get: operation('getPet', petId) },
              '/pets/{petId}/toys': { get: operation('listPetToys', petId) },
              '/v{version}/owners': { get: operation('listOwners', version) },
              '/v/{version}/owners': {
                get: operation('listOwnersByVersion', version),
              },
              '/traced': { get: operation('listTraced', limit, trace) },
            },
          }),
        );
        const options = await normalizeOptions(
          {
            input: path.join(workspace, 'openapi.json'),
            output: {
              target: './client.ts',
              client: 'pinia-colada',
              headers: true,
              override,
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const source = await readFile(
          path.join(workspace, 'client.ts'),
          'utf8',
        );
        return Object.fromEntries(
          [
            ...source.matchAll(
              /export const get(\w+)QueryKey = .*? => (\[.*\]) as const;/g,
            ),
          ].map(([, name, key]) => [name, key]),
        );
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    };

    it('builds keys from the path segments', async () => {
      expect(
        await generateKeys({ query: { shouldSplitQueryKey: true } }),
      ).toEqual({
        ListPets: "['pets', ...(params == null ? [] : [params])]",
        // An object, as GET /head/pets would also start with 'head'.
        HeadPets: `[{ method: 'head' }, 'pets', ...(params == null ? [] : [params])]`,
        GetPet: "['pets', petId ?? null]",
        ListPetToys: "['pets', petId ?? null, 'toys']",
        // The request falls back to the schema default, so the key does too.
        // Only for `undefined`: an explicit `null` is sent as it is.
        ListOwners: "[`v${version === undefined ? 1 : version}`, 'owners']",
        ListOwnersByVersion:
          "['v', version === undefined ? 1 : version, 'owners']",
        // A lone `headers` must not produce the key of a lone `params`.
        ListTraced:
          "['traced', ...(headers == null ? (params == null ? [] : [params]) : [params ?? null, headers])]",
      });
    });

    it('reads named path parameters', async () => {
      const keys = await generateKeys({
        useNamedParameters: true,
        query: { shouldSplitQueryKey: true },
      });
      expect(keys.ListPetToys).toBe(
        "['pets', pathParams?.petId ?? null, 'toys']",
      );
      expect(keys.ListOwnersByVersion).toBe(
        "['v', pathParams?.version === undefined ? 1 : pathParams?.version, 'owners']",
      );
    });

    it('can be set per operation and leaves other keys unchanged', async () => {
      const keys = await generateKeys({
        operations: { getPet: { query: { shouldSplitQueryKey: true } } },
      });
      expect(keys.GetPet).toBe("['pets', petId ?? null]");
      expect(keys.ListPets).toBe('["get", "/pets", params ?? null]');
    });
  });
});
