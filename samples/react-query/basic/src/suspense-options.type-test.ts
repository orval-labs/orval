import { QueryClient, useSuspenseQueries, useSuspenseQuery } from '@tanstack/react-query';
import type { DataTag, InfiniteData, QueryKey } from '@tanstack/react-query';
import {
  getListPetsInfiniteQueryKey,
  getListPetsInfiniteQueryOptions,
  getListPetsQueryKey,
  getListPetsQueryOptions,
  getListPetsSuspenseQueryOptions,
  type listPets,
  useListPets,
  useListPetsSuspense,
} from './api/endpoints/petstoreFromFileSpecWithTransformer';

class CustomError extends Error {
  readonly code = 'custom';
}

type Pets = Awaited<ReturnType<typeof listPets>>;

export function useQueryCacheKeyTypeRegression() {
  const client = new QueryClient();
  const select = (pets: Pets) => pets.length;
  const options = getListPetsQueryOptions(undefined, 1, { query: { select } });
  const hook = useListPets(undefined, 1, { query: { select } });
  const selected: number | undefined = hook.data;
  const cached: Pets | undefined = client.getQueryData(options.queryKey);
  const hookCached: Pets | undefined = client.getQueryData(hook.queryKey);
  // @ts-expect-error The cached value is the query response, not its selected length.
  client.setQueryData(options.queryKey, 7);
  const infinite = getListPetsInfiniteQueryOptions(undefined, 1, {
    query: { select: (data) => data.pages.length },
  });
  const pages: InfiniteData<Pets> | undefined = client.getQueryData(infinite.queryKey);
  // @ts-expect-error Infinite query keys store the original pages, not the selected length.
  client.setQueryData(infinite.queryKey, 7);
  return { selected, cached, hookCached, pages };
}

// #4678: key factories carry the same cached-data brand as the options.
export function queryKeyFactoryTypeRegression() {
  const client = new QueryClient();
  const key = getListPetsQueryKey(undefined, 1);
  const cached: Pets | undefined = client.getQueryData(key);
  const pages: InfiniteData<Pets> | undefined = client.getQueryData(getListPetsInfiniteQueryKey());
  // @ts-expect-error Key factories brand the cached response, not a selected value.
  client.setQueryData(key, 7);
  // The literal tuple shape survives under the brand.
  const path: `/v${number}/pets` = key[0];
  return { cached, pages, path };
}

// Compile-only regression coverage for #1788 and the public suspense contract.
export function useSuspenseOptionsTypeRegression() {
  const options = getListPetsSuspenseQueryOptions<string[], CustomError>(undefined, 1, {
    query: { select: (pets) => pets.map((pet) => pet.name) },
  });
  const key: DataTag<QueryKey, Pets, CustomError> = options.queryKey;
  new QueryClient().setQueryData(key, []);
  const single = useSuspenseQuery(options);
  const [multiple] = useSuspenseQueries({ queries: [options] });
  useSuspenseQueries({ queries: [getListPetsSuspenseQueryOptions()] });
  const hook = useListPetsSuspense<string[], CustomError>();
  const hookKey: typeof hook.queryKey = options.queryKey;
  const data: string[] = multiple.data;
  const singleData: string[] = single.data;
  const error: CustomError | null = multiple.error;
  type Equal<A, B> =
    (<T>() => T extends A ? 1 : 2) extends
    (<T>() => T extends B ? 1 : 2) ? true : false;
  const exactError: Equal<typeof multiple.error, CustomError | null> = true;
  const exactData: Equal<typeof multiple.data, string[]> = true;
  // @ts-expect-error Suspense options must not expose enabled.
  options.enabled satisfies unknown;
  // @ts-expect-error The inference-only member cannot configure throwOnError.
  void (options.throwOnError = () => true);
  // @ts-expect-error The inference-only member cannot be called.
  void options.throwOnError?.(new CustomError());
  // @ts-expect-error Suspense options must not expose placeholderData.
  options.placeholderData satisfies unknown;
  return { data, singleData, error, hookKey, exactError, exactData };
}
