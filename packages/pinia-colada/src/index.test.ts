import { runInNewContext } from 'node:vm';

import {
  GetterPropType,
  type GetterQueryParam,
  OutputClient,
  OutputHttpClient,
} from '@orval/core';
import { expect, it, vi } from 'vite-plus/test';

import {
  type CreateTestGeneratorVerbOptions,
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { toScript } from '../../core/src/test-utils/typescript';
import { builder } from './index';

const petId = {
  name: 'petId',
  definition: 'petId: number',
  implementation: 'petId: number',
  default: undefined,
  required: true,
  imports: [],
};

const params = {
  name: 'params',
  definition: 'params?: ListPetsParams',
  implementation: 'params?: ListPetsParams',
  default: undefined,
  required: false,
  type: GetterPropType.QUERY_PARAM,
};

const queryParams: GetterQueryParam = {
  schema: { name: 'ListPetsParams', model: '', imports: [] },
  deps: [],
  isOptional: true,
  paramNames: ['limit', 'cursor'],
};

const getPet: CreateTestGeneratorVerbOptions = {
  operationName: 'getPet',
  route: '/pets/${petId}',
  pathRoute: '/pets/{petId}',
  params: [petId],
};

const deletePet: CreateTestGeneratorVerbOptions = {
  ...getPet,
  operationName: 'deletePet',
  verb: 'delete',
};

const listPets: CreateTestGeneratorVerbOptions = {
  operationName: 'listPets',
  route: '/pets',
  pathRoute: '/pets',
  queryParams,
  props: [params],
  override: { query: { useInfinite: true, useInfiniteQueryParam: 'cursor' } },
};

const generate = (
  operation: CreateTestGeneratorVerbOptions,
  httpClient: OutputHttpClient = OutputHttpClient.AXIOS,
) => {
  const verb = createTestGeneratorVerbOptions({
    ...operation,
    response: {
      definition: { success: 'Pet', errors: 'Problem' },
      contentTypes: ['application/json'],
      types: { success: [{ value: 'Pet', type: 'object' }] },
    },
  });
  const { output } = createTestContextSpec({ output: { httpClient } });
  return builder({ output })().client(
    verb,
    createTestGeneratorOptions({
      route: verb.route,
      pathRoute: verb.pathRoute,
      override: operation.override,
      context: { output: { httpClient } },
    }),
    OutputClient.PINIA_COLADA,
    output,
  );
};

interface ColadaOptions {
  key: unknown[];
  query: (context: { signal: AbortSignal; pageParam?: string }) => unknown;
  mutation: (variables: Record<string, unknown>, context: object) => unknown;
  [option: string]: unknown;
}

const response = { data: { id: 1 } };

const ref = <T>(value: T) => ({ value });

/** Runs the generated client. The composables return what they pass to Colada. */
const run = async (
  operation: CreateTestGeneratorVerbOptions,
  name: string,
  httpClient?: OutputHttpClient,
) => {
  const { implementation } = await generate(operation, httpClient);
  const request = vi.fn().mockResolvedValue(response);
  const passThrough = (options: unknown) => options;
  const generated = runInNewContext(`${toScript(implementation)};${name}`, {
    axios: { get: request, delete: request },
    fetch: request,
    useColadaQuery: passThrough,
    useColadaMutation: passThrough,
    toColadaValue: (source?: { value: unknown }) => source?.value,
  }) as (...args: unknown[]) => ColadaOptions;
  return { generated, request };
};

const { signal } = new AbortController();

it('passes the signal of Colada and the request options to the request', async () => {
  const { generated, request } = await run(getPet, 'getGetPetQueryOptions');

  const { key, query } = generated(1, { request: { timeout: 5 } });

  expect(await query({ signal })).toBe(response);
  expect(key).toEqual(['get', '/pets/${petId}', 1]);
  expect(request).toHaveBeenCalledWith('/pets/1', { timeout: 5, signal });
});

it('lets the caller replace the key and add query options', async () => {
  const { generated } = await run(getPet, 'getGetPetQueryOptions');

  expect(
    generated(1, { query: { key: ['pet', 1], staleTime: 1000 } }),
  ).toMatchObject({ key: ['pet', 1], staleTime: 1000 });
});

it('gives useQuery a getter that reads the current arguments', async () => {
  const { generated, request } = await run(getPet, 'useGetPet');
  const id = ref(1);
  const options = ref({ query: { enabled: true } });

  const getOptions = generated(id, options) as unknown as () => ColadaOptions;
  expect(getOptions()).toMatchObject({ enabled: true });

  id.value = 2;
  options.value = { query: { enabled: false } };
  const { key, enabled, query } = getOptions();

  expect(await query({ signal })).toBe(response);
  expect(key.at(-1)).toBe(2);
  expect(enabled).toBe(false);
  expect(request).toHaveBeenCalledWith('/pets/2', { signal });
});

it('sends the mutation variables and keeps the mutation callbacks', async () => {
  const { generated, request } = await run(deletePet, 'useDeletePet');
  const onSuccess = () => undefined;

  const options = generated({
    mutation: { onSuccess },
    request: { timeout: 5 },
  });

  expect(await options.mutation({ petId: 1 }, {})).toBe(response);
  expect(options.onSuccess).toBe(onSuccess);
  expect(request).toHaveBeenCalledWith('/pets/1', { timeout: 5 });
});

it('rejects on an HTTP error, so that Colada sets the error state', async () => {
  const operation = {
    ...getPet,
    override: { fetch: { includeHttpResponseReturnType: true } },
  };
  const { generated, request } = await run(
    operation,
    'getGetPetQueryOptions',
    OutputHttpClient.FETCH,
  );
  request.mockResolvedValue({
    ok: false,
    status: 404,
    text: () => Promise.resolve('{"code":"missing"}'),
  });

  await expect(generated(1).query({ signal })).rejects.toMatchObject({
    status: 404,
    info: { code: 'missing' },
  });
});

it('sends the page param of an infinite query over the query params', async () => {
  const { generated, request } = await run(
    listPets,
    'getListPetsInfiniteQueryOptions',
  );
  const { query } = generated(
    { limit: 10, cursor: 'start' },
    { query: { initialPageParam: undefined, getNextPageParam: () => null } },
  );

  expect(await query({ signal, pageParam: 'next' })).toBe(response);
  expect(request).toHaveBeenLastCalledWith('/pets', {
    signal,
    params: { limit: 10, cursor: 'next' },
  });

  await query({ signal, pageParam: undefined });
  expect(request).toHaveBeenLastCalledWith('/pets', {
    signal,
    params: { limit: 10, cursor: 'start' },
  });
});

it('generates no infinite query when the page param is in the body', async () => {
  const { implementation } = await generate({
    ...listPets,
    override: {
      query: {
        ...listPets.override?.query,
        useInfiniteQueryParamLocation: 'body',
      },
    },
  });

  expect(implementation).toContain('useListPets');
  expect(implementation).not.toContain('Infinite');
});

it('rejects the Angular HTTP client', async () => {
  await expect(generate(getPet, OutputHttpClient.ANGULAR)).rejects.toThrow(
    'pinia-colada supports the fetch, ky and axios HTTP clients.',
  );
});
