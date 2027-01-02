import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  dynamicImport,
  type FetchOptions,
  type OpenApiDocument,
  type OutputOptions,
  type OverrideOutput,
  type QueryOptions,
} from '@orval/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const pet = { $ref: '#/components/schemas/Pet' };
const petBody = { content: { 'application/json': { schema: pet } } };
const responses = {
  200: {
    description: 'A pet.',
    content: { 'application/json': { schema: pet } },
  },
};
const inPath = (name: string, schema: object = { type: 'string' }) => ({
  name,
  in: 'path',
  required: true,
  schema,
});
const inQuery = (name: string, required = false) => ({
  name,
  in: 'query',
  required,
  schema: { type: 'string' },
});
const inHeader = (name: string, required = false) => ({
  name,
  in: 'header',
  required,
  schema: { type: 'string' },
});

const spec = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '0.0.0' },
  paths: {
    '/health': { get: { operationId: 'getHealth', responses } },
    '/pets': {
      get: {
        operationId: 'listPets',
        parameters: [inQuery('limit'), inQuery('cursor')],
        responses,
      },
      post: { operationId: 'createPet', requestBody: petBody, responses },
    },
    '/search': {
      get: {
        operationId: 'searchPets',
        parameters: [inQuery('text', true)],
        responses,
      },
    },
    '/pets/{petId}': {
      get: {
        operationId: 'getPet',
        parameters: [inPath('petId'), inQuery('verbose'), inHeader('x-trace')],
        responses,
      },
      put: {
        operationId: 'updatePet',
        parameters: [inPath('petId'), inQuery('verbose')],
        requestBody: { ...petBody, required: true },
        responses,
      },
    },
    '/pages/{page}/{size}': {
      get: {
        operationId: 'getPage',
        parameters: [
          inPath('page', { type: 'integer', default: 1 }),
          inPath('size', { type: 'integer', default: 20 }),
        ],
        responses,
      },
    },
    // Named like the key of the body and like the object itself.
    '/records/{data}/{variables}': {
      get: {
        operationId: 'getRecord',
        parameters: [inPath('data'), inPath('variables')],
        responses,
      },
      put: {
        operationId: 'updateRecord',
        parameters: [inPath('data'), inPath('variables')],
        requestBody: { ...petBody, required: true },
        responses,
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' } },
      },
    },
  },
} as unknown as OpenApiDocument;

interface Options {
  queryKey: readonly unknown[];
  enabled?: boolean;
}
type Generated = (...args: unknown[]) => unknown;
type Client = Record<string, Generated>;
interface Cache {
  fetchQuery: (options: unknown) => Promise<unknown>;
  fetchInfiniteQuery: (options: unknown) => Promise<unknown>;
  getQueryData: (key: unknown) => unknown;
  setQueryData: (key: unknown, data: unknown) => unknown;
  getQueryState: (key: unknown) => { isInvalidated: boolean } | undefined;
}

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(
    path.resolve(
      import.meta.dirname,
      '../../../tests/.orval-query-single-argument-',
    ),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(workspace, { recursive: true, force: true });
});

const createCache = () => {
  const { QueryClient } = createRequire(path.join(workspace, 'client.ts'))(
    '@tanstack/react-query',
  ) as { QueryClient: new () => Cache };
  return new QueryClient();
};

/** Runs a request and returns what it passed to `fetch`. */
const capture = async (send: () => unknown) => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(Response.json({ name: 'Rex' })));
  vi.stubGlobal('fetch', fetchMock);
  await send();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  return { url, init, headers: new Headers(init?.headers) };
};

/** Typechecks a file that uses the generated client. */
const diagnose = (consumer: string, compilerOptions: object = {}) =>
  typeCheck(
    { 'consumer.ts': consumer },
    {
      cwd: workspace,
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        skipLibCheck: true,
        types: [],
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
        ...compilerOptions,
      },
    },
  );

describe.each(['inline', 'shared'] as const)(
  'react-query useSingleArgument with %s runtime',
  (runtimeImplementationStyle) => {
    const generate = async ({
      query = {},
      fetch = { useSingleArgument: true },
      override = {},
      output = {},
      target = spec,
    }: {
      query?: QueryOptions;
      fetch?: FetchOptions;
      override?: OverrideOutput;
      output?: Partial<OutputOptions>;
      target?: OpenApiDocument;
    } = {}) => {
      const options = await normalizeOptions(
        {
          input: { target },
          output: {
            target: './client.ts',
            schemas: './model',
            client: 'react-query',
            httpClient: 'fetch',
            headers: true,
            ...output,
            override: {
              header: false,
              ...override,
              query,
              fetch: { runtimeImplementationStyle, ...fetch },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
    };

    const load = (file = './client.ts') =>
      dynamicImport<Client>(file, workspace, false);
    const read = () => readFile(path.join(workspace, 'client.ts'), 'utf8');
    /** Lets the cache helpers run outside of a component. */
    const loadWithCache = async (cache: Cache) => {
      const file = path.join(workspace, 'client.ts');
      await writeFile(
        file,
        (await read()).replaceAll(
          '= useQueryClient()',
          '= (globalThis as any).testCache',
        ),
      );
      vi.stubGlobal('testCache', cache);
      return load();
    };

    it('takes the object in the request function, the key and the options', async () => {
      await generate();
      const { getPet, getGetPetQueryKey, getGetPetQueryOptions } = await load();
      const variables = {
        petId: '1',
        params: { verbose: 'yes' },
        headers: { 'x-trace': '2' },
      };

      expect((await capture(() => getPet(variables))).url).toBe(
        '/pets/1?verbose=yes',
      );
      expect(getGetPetQueryKey(variables)).toEqual([
        '/pets/1',
        { verbose: 'yes' },
      ]);

      const options = getGetPetQueryOptions(variables, {
        fetch: { headers: { 'x-extra': '3' } },
      }) as Options;
      expect(options).toMatchObject({
        queryKey: ['/pets/1', { verbose: 'yes' }],
        enabled: true,
      });
      const { url, headers } = await capture(() =>
        createCache().fetchQuery(options),
      );
      expect(url).toBe('/pets/1?verbose=yes');
      expect(headers.get('x-trace')).toBe('2');
      expect(headers.get('x-extra')).toBe('3');
    });

    it('keeps the request of built options when the object changes', async () => {
      await generate({
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'cursor',
          options: { initialPageParam: 'a' },
        },
      });
      const { getGetPetQueryOptions, getListPetsInfiniteQueryOptions } =
        await load();
      const variables = { petId: '1', params: { verbose: 'yes' } };
      const options = getGetPetQueryOptions(variables);
      variables.petId = '2';
      variables.params = { verbose: 'no' };
      expect((await capture(() => createCache().fetchQuery(options))).url).toBe(
        '/pets/1?verbose=yes',
      );

      const list = { params: { limit: '1' } };
      const pages = getListPetsInfiniteQueryOptions(list);
      list.params = { limit: '2' };
      expect(
        (await capture(() => createCache().fetchInfiniteQuery(pages))).url,
      ).toBe('/pets?limit=1&cursor=a');
    });

    it('keeps the named path parameters of built options', async () => {
      await generate({ override: { useNamedParameters: true } });
      const { getGetPageQueryOptions, getGetRecordQueryOptions } = await load();
      const fetchUrl = async (options: unknown) =>
        (await capture(() => createCache().fetchQuery(options))).url;
      const variables = { pathParams: { data: 'a', variables: 'b' } };
      const options = getGetRecordQueryOptions(variables);
      variables.pathParams.data = 'c';
      expect(await fetchUrl(options)).toBe('/records/a/b');
      expect(variables).toEqual({ pathParams: { data: 'c', variables: 'b' } });
      expect(await fetchUrl(getGetPageQueryOptions())).toBe('/pages/1/20');
    });

    it('reads named path parameters that are inherited getters', async () => {
      await generate({ override: { useNamedParameters: true } });
      const { getGetRecordQueryOptions } = await load();
      class RecordPath {
        get data() {
          return 'a';
        }
        get variables() {
          return 'b';
        }
      }
      const options = getGetRecordQueryOptions({
        pathParams: new RecordPath(),
      });
      expect(options).toMatchObject({
        queryKey: ['/records/a/b'],
        enabled: true,
      });
      expect((await capture(() => createCache().fetchQuery(options))).url).toBe(
        '/records/a/b',
      );
    });

    it('types the copy of named path parameters with `exactOptionalPropertyTypes`', async () => {
      const compilerOptions = { exactOptionalPropertyTypes: true };
      await generate({
        override: { useNamedParameters: true, useReadonly: true },
        output: { tsconfig: { compilerOptions } },
      });
      expect(diagnose(`import './client';`, compilerOptions)).toEqual([]);
    });

    it('disables a query without its path parameter', async () => {
      await generate();
      const { getGetPetQueryOptions } = await load();
      expect(getGetPetQueryOptions({ petId: undefined })).toMatchObject({
        enabled: false,
      });
    });

    it('keeps the query keys of separate arguments', async () => {
      const calls = {
        getListPetsQueryKey: [{ params: { limit: '1' } }],
        getGetPageQueryKey: [{ size: 5 }],
        getGetRecordQueryKey: [{ data: 'a', variables: 'b' }],
      };
      const separate = {
        getListPetsQueryKey: [{ limit: '1' }],
        getGetPageQueryKey: [undefined, 5],
        getGetRecordQueryKey: ['a', 'b'],
      };
      const paths = Object.entries(spec.paths ?? {}).map(
        ([route, item]) => [route, { get: item.get }] as const,
      );
      const target = { ...spec, paths: Object.fromEntries(paths) };
      const settings = [
        {},
        { useOperationIdAsQueryKey: true },
        { shouldSplitQueryKey: true },
      ];
      // A loaded module is cached, so each one has its own file.
      for (const [index, query] of settings.entries()) {
        const file = `./client-${index}.ts`;
        await generate({ query, target, output: { target: file } });
        const client = await load(file);
        const keys = Object.entries(calls).map(([name, args]) =>
          client[name](...args),
        );
        const plainFile = `./plain-${index}.ts`;
        await generate({
          query,
          target,
          fetch: {},
          output: { target: plainFile },
        });
        const plain = await load(plainFile);
        expect(keys).toEqual(
          Object.entries(separate).map(([name, args]) => plain[name](...args)),
        );
      }
    });

    it('can be called without the object when nothing in it is required', async () => {
      await generate();
      const {
        getListPetsQueryKey,
        getSearchPetsQueryKey,
        getGetPageQueryOptions,
        getGetHealthQueryOptions,
      } = await load();
      expect(getListPetsQueryKey()).toEqual(['/pets']);
      // A key without the query matches all of them.
      expect(getSearchPetsQueryKey()).toEqual(['/search']);
      expect(getGetPageQueryOptions()).toMatchObject({
        queryKey: ['/pages/1/20'],
      });
      expect(
        getGetHealthQueryOptions({ query: { staleTime: 5 } }),
      ).toMatchObject({ queryKey: ['/health'], staleTime: 5 });
    });

    it('adds the page parameter to the query of the object', async () => {
      await generate({
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'cursor',
        },
      });
      const { getListPetsInfiniteQueryOptions } = await load();
      const { url } = await capture(() =>
        createCache().fetchInfiniteQuery({
          ...(getListPetsInfiniteQueryOptions({
            params: { limit: '1' },
          }) as Options),
          initialPageParam: 'next',
        }),
      );
      expect(url).toBe('/pets?limit=1&cursor=next');
    });

    it('adds the page parameter to the body of the object', async () => {
      await generate({
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'name',
          useInfiniteQueryParamLocation: 'body',
        },
        override: {
          operations: { createPet: { query: { useInfinite: true } } },
        },
      });
      const { getCreatePetInfiniteQueryOptions } = await load();
      const { init } = await capture(() =>
        createCache().fetchInfiniteQuery({
          ...(getCreatePetInfiniteQueryOptions() as Options),
          initialPageParam: 'next',
        }),
      );
      expect(init?.body).toBe('{"name":"next"}');
      expect(diagnose(`import './client';`)).toEqual([]);
    });

    it('takes the object in the prefetch and cache helpers', async () => {
      await generate({
        query: {
          usePrefetch: true,
          useInvalidate: true,
          useSetQueryData: true,
          useGetQueryData: true,
        },
      });
      const cache = createCache();
      const {
        prefetchGetPetQuery,
        invalidateGetPet,
        useSetGetPetQueryData,
        useGetGetPetQueryData,
        useSetListPetsQueryData,
        useGetListPetsQueryData,
      } = await loadWithCache(cache);
      const { url } = await capture(() =>
        prefetchGetPetQuery(cache, { petId: '1' }),
      );
      expect(url).toBe('/pets/1');
      const key = ['/pets/1'];
      expect(cache.getQueryData(key)).toBeDefined();

      await invalidateGetPet(cache, { petId: '2' });
      expect(cache.getQueryState(key)?.isInvalidated).toBe(false);
      await invalidateGetPet(cache, { petId: '1' });
      expect(cache.getQueryState(key)?.isInvalidated).toBe(true);

      (useSetGetPetQueryData() as Generated)({ petId: '1' }, 'new');
      expect((useGetGetPetQueryData() as Generated)({ petId: '1' })).toBe(
        'new',
      );
      cache.setQueryData(['/pets'], 'old');
      (useSetListPetsQueryData() as Generated)(undefined, 'new');
      expect((useGetListPetsQueryData() as Generated)()).toBe('new');
    });

    it('passes the variables of a mutation to the request function', async () => {
      await generate();
      const { getUpdatePetMutationOptions, getUpdateRecordMutationOptions } =
        await load();
      const mutate = (options: unknown, variables: unknown) =>
        (options as { mutationFn: Generated }).mutationFn(variables);
      const update = await capture(() =>
        mutate(getUpdatePetMutationOptions(), {
          petId: '1',
          data: { name: 'Rex' },
          params: { verbose: 'yes' },
        }),
      );
      expect(update.url).toBe('/pets/1?verbose=yes');
      expect(update.init?.body).toBe('{"name":"Rex"}');
      const record = await capture(() =>
        mutate(getUpdateRecordMutationOptions(), {
          data_: 'a',
          variables: 'b',
          data: { name: 'Rex' },
        }),
      );
      expect(record.url).toBe('/records/a/b');
      expect(record.init?.body).toBe('{"name":"Rex"}');
    });

    it.each([
      ['an array', ['petId', { literal: 'all' }]],
      ['an object', { first: 'petId', second: { literal: 'all' } }],
    ])('calls the key of an invalidated query with %s', async (_, params) => {
      await generate({
        query: {
          mutationInvalidates: [
            {
              onMutations: ['updatePet'],
              invalidates: [{ query: 'getPet', params }, 'listPets'],
            },
          ],
        },
      });
      expect(await read()).toMatch(
        /getGetPetQueryKey\(\{ petId: variables\.petId, params: ["']all["'] \}\)/,
      );
      expect(await read()).toContain('getListPetsQueryKey()');
    });

    it('calls the key of an infinite query, unless an operation has its name', async () => {
      const paths = {
        ...structuredClone(spec.paths),
        '/infinite/{z}': {
          get: {
            operationId: 'getHealthInfinite',
            parameters: [inPath('z')],
            responses,
          },
        },
      };
      const { '/health': health, ...rest } = paths as Record<string, object>;
      await generate({
        query: {
          mutationInvalidates: [
            {
              onMutations: ['updatePet'],
              invalidates: [
                { query: 'getHealthInfinite', params: ['petId'] },
                { query: 'listPetsInfinite', params: ['params'] },
              ],
            },
          ],
        },
        override: {
          operations: {
            listPets: {
              query: { useInfinite: true, useInfiniteQueryParam: 'cursor' },
            },
          },
        },
        // The operation with the shorter name comes last.
        target: {
          ...spec,
          paths: { ...rest, '/health': health },
        } as unknown as OpenApiDocument,
      });
      const code = await read();
      expect(code).toContain(
        'getGetHealthInfiniteQueryKey({ z: variables.petId })',
      );
      expect(code).toContain(
        'getListPetsInfiniteQueryKey({ params: variables.params })',
      );
    });

    it('calls a key of separate arguments in the file of another tag', async () => {
      const paths = structuredClone(spec.paths) as Record<
        string,
        Record<string, { tags: string[] }>
      >;
      const { '/pets/{petId}': item, '/health': health } = paths;
      item.get.tags = ['read'];
      health.get.tags = ['change'];
      await generate({
        query: {
          mutationInvalidates: [
            {
              onMutations: ['reset'],
              invalidates: [
                { query: 'getPet', params: { id: { literal: '1' } } },
              ],
            },
          ],
        },
        override: {
          operations: { getPet: { fetch: { useSingleArgument: false } } },
        },
        output: { mode: 'tags-split' },
        target: {
          ...spec,
          paths: {
            '/pets/{petId}': { get: item.get },
            '/reset': { post: { ...health.get, operationId: 'reset' } },
          },
        } as unknown as OpenApiDocument,
      });
      expect(
        await readFile(path.join(workspace, 'change/change.ts'), 'utf8'),
      ).toMatch(/getGetPetQueryKey\(["']1["']\)/);
    });

    it('declares no local name that is only a property', async () => {
      await generate({
        query: {
          useSuspenseQuery: true,
          options: {
            staleTime: (q: { state: { status: string } }) =>
              q.state.status === 'success' ? 1000 : 0,
          },
        },
        target: {
          ...spec,
          paths: {
            '/search/{query}/{status}': {
              get: {
                operationId: 'search',
                parameters: [inPath('query'), inPath('status')],
                responses,
              },
            },
          },
        } as unknown as OpenApiDocument,
      });
      expect(diagnose(`import './client';`)).toEqual([]);
    });

    it('declares a local name that is not in ASCII', async () => {
      await writeFile(
        path.join(workspace, 'keys.ts'),
        'export const petKey = (names: object) => [names];',
      );
      await generate({
        query: {
          useQuery: true,
          queryKey: { path: './keys.ts', name: 'petKey' },
        },
        // The body is named after the operation.
        target: {
          ...spec,
          paths: {
            '/search': {
              post: {
                operationId: 'größe',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: { text: { type: 'string' } },
                      },
                    },
                  },
                },
                responses,
              },
            },
          },
        } as unknown as OpenApiDocument,
      });
      expect(diagnose(`import './client';`)).toEqual([]);
    });

    it('calls the keys of the files of other tags', async () => {
      const paths = structuredClone(spec.paths) as Record<
        string,
        Record<string, { tags: string[] }>
      >;
      paths['/pets/{petId}'].put.tags = ['change'];
      paths['/pets/{petId}'].get.tags = ['read'];
      paths['/records/{data}/{variables}'].get.tags = ['read'];
      await generate({
        query: {
          mutationInvalidates: [
            {
              onMutations: ['updatePet'],
              invalidates: [
                { query: 'getPet', params: { id: 'petId' } },
                { query: 'getRecord', params: { a: 'petId', b: 'petId' } },
              ],
            },
          ],
        },
        override: {
          operations: { getRecord: { fetch: { useSingleArgument: false } } },
        },
        output: { mode: 'tags-split' },
        target: { ...spec, paths } as unknown as OpenApiDocument,
      });
      const code = await readFile(
        path.join(workspace, 'change/change.ts'),
        'utf8',
      );
      expect(code).toContain('getGetPetQueryKey({ petId: variables.petId })');
      expect(code).toContain(
        'getGetRecordQueryKey(variables.petId, variables.petId)',
      );
      expect(diagnose(`import './change/change';`)).toEqual([]);
    });

    it('takes the keys for a query of another output from `params`', async () => {
      const file = './other';
      await generate({
        query: {
          mutationInvalidates: [
            {
              onMutations: ['updatePet'],
              invalidates: [
                { query: 'getToy', file, params: { toyId: 'petId' } },
                { query: 'getFood', file, params: ['petId'] },
              ],
            },
          ],
        },
      });
      const code = await read();
      expect(code).toContain('getGetToyQueryKey({ toyId: variables.petId })');
      expect(code).toContain('getGetFoodQueryKey(variables.petId)');
    });

    it('calls a key of separate arguments with separate arguments', async () => {
      await generate({
        query: {
          mutationInvalidates: [
            {
              onMutations: ['updatePet'],
              invalidates: [{ query: 'getPet', params: ['petId'] }],
            },
          ],
        },
        override: {
          operations: { getPet: { fetch: { useSingleArgument: false } } },
        },
      });
      expect(await read()).toContain('getGetPetQueryKey(variables.petId)');
      expect(diagnose(`import './client';`)).toEqual([]);
    });

    it('groups named path parameters under `pathParams`', async () => {
      await generate({ override: { useNamedParameters: true } });
      const { getGetPageQueryOptions, getGetRecordQueryOptions } = await load();
      const page = getGetPageQueryOptions({ pathParams: { page: 3 } });
      expect(page).toMatchObject({ queryKey: ['/pages/3/20'] });
      expect((await capture(() => createCache().fetchQuery(page))).url).toBe(
        '/pages/3/20',
      );
      expect(getGetPageQueryOptions()).toMatchObject({
        queryKey: ['/pages/1/20'],
      });
      expect(
        getGetRecordQueryOptions({ pathParams: { data: 'a', variables: 'b' } }),
      ).toMatchObject({ queryKey: ['/records/a/b'], enabled: true });
      expect(
        diagnose(`import { useGetPage, useGetRecord } from './client';
useGetPage();
useGetPage({ pathParams: { page: 3 } });
useGetRecord({ pathParams: { data: 'a', variables: 'b' } });
`),
      ).toEqual([]);
    });

    it.each([{}, { exactOptionalPropertyTypes: true }])(
      'types the hooks and helpers with %o',
      async (compilerOptions) => {
        await generate({
          query: {
            useSuspenseQuery: true,
            useInfinite: true,
            useSuspenseInfiniteQuery: true,
            useInfiniteQueryParam: 'cursor',
            usePrefetch: true,
            useInvalidate: true,
            useSetQueryData: true,
            useGetQueryData: true,
          },
          output: { tsconfig: { compilerOptions } },
        });
        expect(
          diagnose(
            `import { QueryClient } from '@tanstack/react-query';
import {
  getGetPetQueryKey, getGetPetQueryOptions, getListPetsQueryKey, getSearchPetsQueryKey, invalidateGetPet,
  invalidateListPets, prefetchGetPetQuery, prefetchListPetsInfiniteQuery, useCreatePet, useGetGetPetQueryData,
  useGetHealth, useGetPage, useGetPet, useGetPetSuspense, useListPets, useListPetsInfinite,
  useListPetsSuspenseInfinite, useSearchPets, useSetGetPetQueryData, useSetListPetsQueryData, useUpdatePet,
  type GetPetVariables,
} from './client';
const client = new QueryClient();
const variables: GetPetVariables = { petId: '1', params: { verbose: 'yes' }, headers: { 'x-trace': '1' } };
useGetPet(variables);
useGetPet(variables, { query: { staleTime: 1000 } });
useGetPetSuspense({ petId: '1' });
useGetHealth({ query: { staleTime: 1000 } });
useGetPage({ size: 5 });
useListPets();
useListPets(undefined, { query: { staleTime: 1000 } });
useListPets({ params: { limit: '1' } });
useSearchPets({ params: { text: 'a' } });
const pages = { initialPageParam: 'a', getNextPageParam: () => 'b' };
useListPetsInfinite({ params: { limit: '1' } }, { query: pages });
useListPetsSuspenseInfinite(undefined, { query: pages });
getGetPetQueryKey(variables);
getGetPetQueryKey({ petId: '1', params: undefined });
getGetPetQueryOptions(variables);
getListPetsQueryKey();
getSearchPetsQueryKey();
void prefetchGetPetQuery(client, variables);
void prefetchListPetsInfiniteQuery(client, {}, { query: pages });
void invalidateGetPet(client, variables);
void invalidateListPets(client);
useGetGetPetQueryData()({ petId: '1' })?.status satisfies number | undefined;
useSetGetPetQueryData()({ petId: '1' }, undefined);
useSetListPetsQueryData()(undefined, undefined, false);
useUpdatePet().mutate({ petId: '1', data: { name: 'Rex' } });
useCreatePet().mutate({});
// A defined \`initialData\` leaves out \`undefined\`.
const pet = { status: 200, data: { name: 'Rex' }, headers: new Headers() } as const;
useGetPet({ petId: '1' }, { query: { initialData: pet } }).data.status satisfies number;
useListPets(undefined, { query: { initialData: pet } }).data.status satisfies number;
// @ts-expect-error The path parameter is required.
useGetPet({});
// @ts-expect-error The object is required.
useGetPet();
// @ts-expect-error The query is required.
useSearchPets({});
// @ts-expect-error The arguments are not positional.
useGetPet('1');
// @ts-expect-error The path parameter is required.
getGetPetQueryKey({});
`,
            compilerOptions,
          ),
        ).toEqual([]);
      },
    );

    it('passes the arguments on to the mutators of the key and the options', async () => {
      await writeFile(
        path.join(workspace, 'mutators.ts'),
        `export const petKey = ({ petId, params }: { petId: string; params?: unknown }, { url }: { url: string }) =>
  ['custom', petId, params, url] as const;
export const petOptions = <T extends { queryKey: readonly unknown[] }>(options: T, { petId }: { petId: string }) =>
  ({ ...options, queryKey: [...options.queryKey, petId] });
`,
      );
      const { '/pets/{petId}': petPath } = spec.paths ?? {};
      await generate({
        query: {
          useInvalidate: true,
          useSetQueryData: true,
          useGetQueryData: true,
          usePrefetch: true,
          queryKey: { path: './mutators.ts', name: 'petKey' },
          queryOptions: { path: './mutators.ts', name: 'petOptions' },
        },
        target: {
          ...spec,
          paths: { '/pets/{petId}': petPath },
        } as unknown as OpenApiDocument,
      });
      const cache = createCache();
      const {
        getGetPetQueryKey,
        useGetPetQueryOptions,
        useSetGetPetQueryData,
        useGetGetPetQueryData,
      } = await loadWithCache(cache);
      const variables = { petId: '1', params: { verbose: 'yes' } };
      const key = ['custom', '1', { verbose: 'yes' }, '/pets/1'];
      expect(getGetPetQueryKey(variables)).toEqual(key);
      expect(useGetPetQueryOptions(variables)).toMatchObject({
        queryKey: [...key, '1'],
      });
      cache.setQueryData([...key, '1'], 'old');
      (useSetGetPetQueryData() as Generated)(variables, 'new');
      expect((useGetGetPetQueryData() as Generated)(variables)).toBe('new');
    });

    it('adds the chosen headers to the key', async () => {
      await generate({
        query: {
          queryKeyHeaders: ['x-trace'],
          useInvalidate: true,
          useSetQueryData: true,
          useGetQueryData: true,
        },
      });
      const { getGetPetQueryKey } = await load();
      expect(
        getGetPetQueryKey({ petId: '1', headers: { 'x-trace': '2' } }),
      ).toEqual(['/pets/1', {}, { headers: { 'x-trace': '2' } }]);
      expect(diagnose(`import './client';`)).toEqual([]);
    });

    it('holds a query with `skipToken`', async () => {
      await generate({ query: { useSkipToken: true } });
      const { getGetPetQueryOptions } = await load();
      const held = getGetPetQueryOptions({}) as { queryFn: unknown };
      const ready = getGetPetQueryOptions({ petId: '1' }) as {
        queryFn: unknown;
      };
      expect(typeof held.queryFn).toBe('symbol');
      expect(typeof ready.queryFn).toBe('function');
    });

    it('takes the object for a query with a body', async () => {
      await generate({
        query: { useInvalidate: true, useSetQueryData: true },
        override: {
          operations: { updateRecord: { query: { useQuery: true } } },
        },
      });
      const { getUpdateRecordQueryOptions } = await load();
      const options = getUpdateRecordQueryOptions({
        data_: 'a',
        variables: 'b',
        data: { name: 'Rex' },
      }) as Options;
      expect(options.queryKey).toEqual([
        'PUT',
        '/records/a/b',
        { name: 'Rex' },
      ]);
      const { url, init } = await capture(() =>
        createCache().fetchQuery(options),
      );
      expect(url).toBe('/records/a/b');
      expect(init?.body).toBe('{"name":"Rex"}');
      expect(diagnose(`import './client';`)).toEqual([]);
    });

    it('works without request options', async () => {
      await generate({
        override: { requestOptions: false },
        query: { usePrefetch: true },
      });
      const { getGetPetQueryOptions } = await load();
      expect(
        getGetPetQueryOptions({ petId: '1' }, { staleTime: 5 }),
      ).toMatchObject({ queryKey: ['/pets/1'], staleTime: 5 });
      expect(
        diagnose(`import { useGetPet } from './client';
useGetPet({ petId: '1' }, { staleTime: 5 });
`),
      ).toEqual([]);
    });

    it('can be turned off for one operation', async () => {
      await generate({
        override: {
          operations: { getPet: { fetch: { useSingleArgument: false } } },
        },
      });
      const { getGetPetQueryKey, getGetRecordQueryKey } = await load();
      expect(getGetPetQueryKey('1')).toEqual(['/pets/1']);
      expect(getGetRecordQueryKey({ data: 'a', variables: 'b' })).toEqual([
        '/records/a/b',
      ]);
      expect(diagnose(`import './client';`)).toEqual([]);
    });

    it('applies to a custom client built on react-query', async () => {
      await generate({
        output: { client: (builders) => builders['react-query'] },
      });
      const { getGetPetQueryKey } = await load();
      expect(getGetPetQueryKey({ petId: '1' })).toEqual(['/pets/1']);
    });

    it.each([
      { client: 'vue-query' },
      { client: 'svelte-query' },
      { client: 'solid-query' },
      ...(runtimeImplementationStyle === 'inline'
        ? [{ client: 'react-query', httpClient: 'axios' } as const]
        : []),
    ] as const)('is ignored with %o', async (output) => {
      await generate({ output });
      const code = await read();
      await generate({ output, fetch: {} });
      expect(code).toBe(await read());
    });
  },
);

it('works with ky', async () => {
  const options = await normalizeOptions(
    {
      input: { target: spec },
      output: {
        target: './client.ts',
        schemas: './model',
        client: 'react-query',
        httpClient: 'ky',
        override: { fetch: { useSingleArgument: true } },
      },
    },
    workspace,
  );
  await generateSpec(workspace, options);
  expect(
    diagnose(`import { useGetPet, useListPets } from './client';
useGetPet({ petId: '1' });
useListPets();
`),
  ).toEqual([]);
});

it('calls the function of a hook mutator with the object', async () => {
  await writeFile(
    path.join(workspace, 'hook.ts'),
    `export const useCustomFetch = () => async <T>(url: string, options?: RequestInit): Promise<T> => {
  const res = await fetch(url, options);
  return { data: await res.json(), status: res.status, headers: res.headers } as T;
};
`,
  );
  const options = await normalizeOptions(
    {
      input: { target: spec },
      output: {
        target: './client.ts',
        schemas: './model',
        client: 'react-query',
        httpClient: 'fetch',
        override: {
          mutator: { path: './hook.ts', name: 'useCustomFetch' },
          query: { usePrefetch: true },
          fetch: { useSingleArgument: true },
        },
      },
    },
    workspace,
  );
  await generateSpec(workspace, options);
  expect(
    diagnose(`import { useGetPet, useGetPetQueryOptions, usePrefetchGetPetQuery, useUpdatePet } from './client';
useGetPet({ petId: '1' });
useGetPetQueryOptions({ petId: '1' });
usePrefetchGetPetQuery({ petId: '1' });
useUpdatePet().mutate({ petId: '1', data: { name: 'Rex' } });
`),
  ).toEqual([]);
});
