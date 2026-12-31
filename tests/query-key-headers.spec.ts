import { MutationObserver, QueryClient } from '@tanstack/react-query';
import {
  QueryClient as VueQueryClient,
  VueQueryPlugin,
} from '@tanstack/vue-query';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createSSRApp, effectScope, nextTick, ref, type Ref } from 'vue';

import {
  getCreateProjectMutationOptions,
  getListProjectsQueryKey,
  getListProjectsQueryOptions,
  getListRegionsQueryKey,
  getMatchProjectsQueryKey,
  getSearchProjectsQueryKey,
  invalidateListProjects,
  invalidateMatchProjects,
  invalidateSearchProjects,
} from './generated/react-query/query-key-headers/endpoints';
import {
  getListProjectsQueryData as getVueQueryData,
  getListProjectsQueryKey as getVueQueryKey,
  getMatchProjectsQueryKey as getVueMatchQueryKey,
  invalidateListProjects as invalidateVueListProjects,
  useListProjects as useVueListProjects,
} from './generated/vue-query/query-key-headers/endpoints';
import type { ListProjectsParams } from './generated/vue-query/query-key-headers/model';

// Runtime tests for `queryKeyHeaders`, see https://github.com/orval-labs/orval/issues/4928

const acme = {
  Authorization: 'Bearer secret',
  'X-Request-ID': '1',
  'X-Tenant': 'acme',
};

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockImplementation((_url: string, init: RequestInit) =>
    Promise.resolve(
      Response.json([new Headers(init.headers).get('x-tenant') ?? 'none']),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

test('only an allowlisted header changes the cache entry', async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const load = (headers: typeof acme) =>
    queryClient.fetchQuery(getListProjectsQueryOptions(headers));

  await load(acme);
  await load({ ...acme, 'X-Request-ID': '2', Authorization: 'Bearer other' });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await load({ ...acme, 'X-Tenant': 'globex' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(2);
});

test('the other headers never reach the key', () => {
  const { queryKey } = getListProjectsQueryOptions(acme, { page: 2 });

  expect(JSON.parse(JSON.stringify(queryKey))).toStrictEqual([
    '/projects',
    { page: 2 },
    { headers: { 'X-Tenant': 'acme' } },
  ]);
});

test('the key keeps its shape without params or allowlisted headers', () => {
  const key = ['/projects', {}, { headers: {} }];

  expect(
    getListProjectsQueryKey(undefined, { 'X-Tenant': undefined }),
  ).toStrictEqual(key);
  expect(getListProjectsQueryKey()).toStrictEqual(key);
});

test.each([
  {
    given: 'tenant',
    key: getListProjectsQueryKey(undefined, { 'X-Tenant': 'acme' }),
    matches: [0, 1],
  },
  {
    given: 'params',
    key: getListProjectsQueryKey({ page: 2 }),
    matches: [1, 2],
  },
  { given: 'nothing', key: getListProjectsQueryKey(), matches: [0, 1, 2] },
])(
  'a key with $given matches every entry of it',
  ({ key: queryKey, matches }) => {
    const queryClient = new QueryClient();
    const keys = [
      getListProjectsQueryKey(undefined, { 'X-Tenant': 'acme' }),
      getListProjectsQueryKey(
        { page: 2 },
        { 'X-Tenant': 'acme', 'Accept-Language': 'tr' },
      ),
      getListProjectsQueryKey({ page: 2 }, { 'X-Tenant': 'globex' }),
    ];
    for (const key of keys) {
      queryClient.getQueryCache().build(queryClient, { queryKey: key });
    }

    const queries = queryClient.getQueryCache().findAll({ queryKey });

    expect(queries.map((query) => query.queryKey)).toEqual(
      matches.map((index) => keys[index]),
    );
  },
);

test('invalidate targets one tenant without the other headers', async () => {
  const queryClient = new QueryClient();
  const acmeKey = getListProjectsQueryOptions(acme).queryKey;
  const globexKey = getListProjectsQueryKey(undefined, {
    'X-Tenant': 'globex',
  });
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  queryClient.setQueryData(acmeKey, cached);
  queryClient.setQueryData(globexKey, cached);

  await invalidateListProjects(queryClient, { 'X-Tenant': 'acme' });

  expect(queryClient.getQueryState(acmeKey)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(globexKey)?.isInvalidated).toBe(false);
});

test('invalidate covers every body and required header of one tenant', async () => {
  const queryClient = new QueryClient();
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  const body = { term: 'a' };
  const acmeKeys = [
    getSearchProjectsQueryKey(undefined, {
      'X-Tenant': 'acme',
      'Accept-Language': 'tr',
    }),
    getSearchProjectsQueryKey(body, {
      'X-Tenant': 'acme',
      'Accept-Language': 'en',
    }),
  ];
  const globexKey = getSearchProjectsQueryKey(body, { 'X-Tenant': 'globex' });
  for (const key of [...acmeKeys, globexKey]) {
    queryClient.setQueryData(key, cached);
  }

  await invalidateSearchProjects(queryClient, { 'X-Tenant': 'acme' });

  expect(
    acmeKeys.map((key) => queryClient.getQueryState(key)?.isInvalidated),
  ).toEqual([true, true]);
  expect(queryClient.getQueryState(globexKey)?.isInvalidated).toBe(false);
});

test('invalidate covers primitive, null and absent bodies of one tenant', async () => {
  const queryClient = new QueryClient();
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  const keysOf = (tenant: string) =>
    ['a', '', null, undefined].map((body) =>
      getMatchProjectsQueryKey(body, { 'X-Tenant': tenant }),
    );
  for (const key of [...keysOf('acme'), ...keysOf('globex')]) {
    queryClient.setQueryData(key, cached);
  }
  expect(queryClient.getQueryCache().getAll()).toHaveLength(8);

  await invalidateMatchProjects(queryClient, { 'X-Tenant': 'acme' });

  const isInvalidated = (key: readonly unknown[]) =>
    queryClient.getQueryState(key)?.isInvalidated;
  expect(keysOf('acme').every(isInvalidated)).toBe(true);
  expect(keysOf('globex').some(isInvalidated)).toBe(false);
});

test('an absent body and an empty object have their own entries', () => {
  const queryClient = new QueryClient();
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  queryClient.setQueryData(getSearchProjectsQueryKey(), cached);

  expect(
    queryClient.getQueryData(getSearchProjectsQueryKey({})),
  ).toBeUndefined();
});

test('a mutation rule with params still targets those params', async () => {
  const queryClient = new QueryClient();
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  const tenant = { 'X-Tenant': 'acme' };
  const [first, second] = [1, 2].map((page) =>
    getListProjectsQueryKey({ page }, tenant),
  );
  queryClient.setQueryData(first, cached);
  queryClient.setQueryData(second, cached);

  const observer = new MutationObserver(
    queryClient,
    getCreateProjectMutationOptions(queryClient),
  );
  await observer.mutate({ params: { page: 1 } });

  expect(queryClient.getQueryState(first)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(second)?.isInvalidated).toBe(false);
});

test('a vue key is the same for an omitted body and an empty ref', () => {
  const queryClient = new VueQueryClient();
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  queryClient.setQueryData(getVueMatchQueryKey('a'), cached);

  const emptyRef = ref() as Ref<string | null>;

  for (const key of [getVueMatchQueryKey(), getVueMatchQueryKey(emptyRef)]) {
    expect(queryClient.getQueriesData({ queryKey: key })).toHaveLength(1);
  }
  expect(queryClient.getQueryData(getVueMatchQueryKey(ref('a')))).toBe(cached);
});

test('a vue key without params matches an entry with an empty params ref', async () => {
  const queryClient = new VueQueryClient();
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  const tenant = { 'X-Tenant': 'acme' };
  const emptyRef = ref() as Ref<ListProjectsParams>;
  const key = getVueQueryKey(emptyRef, tenant);
  queryClient.setQueryData(key, cached);

  await invalidateVueListProjects(queryClient, tenant);

  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
});

test('an empty list turns the headers off for one operation', () => {
  expect(getListRegionsQueryKey()).toStrictEqual(['/regions']);
});

test('a vue key is the same for omitted and undefined allowlisted headers', () => {
  const queryClient = new VueQueryClient();
  const cached = { data: [], status: 200 as const, headers: new Headers() };
  queryClient.setQueryData(getVueQueryKey(), cached);

  expect(queryClient.getQueryData(getVueQueryKey(undefined, {}))).toBe(cached);
  expect(queryClient.getQueryData(getVueQueryKey(undefined, ref({})))).toBe(
    cached,
  );
});

test('a vue query follows an allowlisted header in a ref', async () => {
  const queryClient = new VueQueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const app = createSSRApp({});
  app.use(VueQueryPlugin, { queryClient });
  const headers = ref(acme);
  const scope = effectScope();
  const query = app.runWithContext(() =>
    scope.run(() => useVueListProjects(headers)),
  );

  await vi.waitFor(() => expect(query?.data.value?.data).toEqual(['acme']));

  headers.value = { ...acme, 'X-Request-ID': '2' };
  await nextTick();
  expect(fetchMock).toHaveBeenCalledTimes(1);

  headers.value = { ...acme, 'X-Tenant': 'globex' };
  await vi.waitFor(() => expect(query?.data.value?.data).toEqual(['globex']));
  expect(getVueQueryData(queryClient, { 'X-Tenant': 'acme' })?.data).toEqual([
    'acme',
  ]);

  await invalidateVueListProjects(queryClient, { 'X-Tenant': 'globex' });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

  scope.stop();
  app.unmount();
});
