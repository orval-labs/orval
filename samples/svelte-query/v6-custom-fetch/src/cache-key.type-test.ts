import type { QueryClient } from '@tanstack/svelte-query';
import {
  type createListPets,
  getListPetsQueryKey,
  getListPetsQueryOptions,
  type listPets,
} from './gen/pets/pets';

type Pets = Awaited<ReturnType<typeof listPets>>;
type SelectedHookKey = ReturnType<typeof createListPets<number>>['queryKey'];

// Compile-only coverage for #4678 / #4697: query keys brand the cached
// response, never the `select` result.
export function cacheKeyTypeRegression(client: QueryClient, hookKey: SelectedHookKey) {
  const key = getListPetsQueryKey();
  const options = getListPetsQueryOptions(undefined, {
    query: { select: (response) => response.status },
  });
  const cached: Pets | undefined = client.getQueryData(key);
  const optionsCached: Pets | undefined = client.getQueryData(options.queryKey);
  const hookCached: Pets | undefined = client.getQueryData(hookKey);
  // @ts-expect-error Key factories brand the cached response, not a selected value.
  client.setQueryData(key, 7);
  // @ts-expect-error Option keys brand the cached response, not the selected status.
  client.setQueryData(options.queryKey, 7);
  // @ts-expect-error Hook keys brand the cached response, not the selected number.
  client.setQueryData(hookKey, 7);
  return { cached, optionsCached, hookCached };
}
