# TanStack Query / Pinia Colada / SWR Clients

## React, Vue, Svelte, and Solid Query

`react-query`, `vue-query`, `svelte-query`, and `solid-query` share `override.query` and accept `httpClient: 'fetch'` (default), `'axios'` or `'ky'`:

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'react-query', // or 'vue-query' | 'svelte-query' | 'solid-query'
      httpClient: 'fetch',
      target: './src/api/petstore.ts',
      schemas: './src/api/model',
      override: {
        query: {
          useQuery: true,
          useMutation: true,
          useInfinite: true,
          useInfiniteQueryParam: 'cursor',
          useInfiniteQueryParamLocation: 'query', // 'query' | 'body'
          useSuspenseQuery: true,
          useSuspenseInfiniteQuery: true,
          usePrefetch: true,
          useInvalidate: true,
          useSetQueryData: true,
          useGetQueryData: true,
          useSkipToken: true,
          signal: true,
          shouldExportKeys: true,
          shouldSplitQueryKey: false,
          useOperationIdAsQueryKey: false,
          options: { staleTime: 10000 },
        },
      },
    },
  },
});
```

Use `isQuery` to override which HTTP methods generate queries vs mutations.

Generated hook shape (`react-query`):

```ts
export const useShowPetById = <TData = Pet, TError = Error>(
  petId: string,
  options?: { query?: UseQueryOptions<Pet, TError, TData> },
) => {
  const queryKey = getShowPetByIdQueryKey(petId);
  const queryFn = () => showPetById(petId);
  return useQuery({ queryKey, queryFn, enabled: !!petId, ...options?.query });
};

export const getShowPetByIdQueryKey = (petId: string) => [`/pets/${petId}`];
```

## Pinia Colada (Vue 3)

Generate `@pinia/colada` query and mutation composables for Vue 3 (`httpClient: 'fetch' | 'axios' | 'ky'`):

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'pinia-colada',
      httpClient: 'fetch',
      mode: 'tags-split',
      target: './src/api/endpoints',
      schemas: './src/api/model',
    },
  },
});
```

`override.query.useInfinite` with `useInfiniteQueryParam: 'cursor'` also generates `use<Operation>Infinite` for GET operations that declare that query parameter and have a non-streaming response. `query.initialPageParam` and `query.getNextPageParam` are required when calling it. `initialPageParam` is not part of the key: to start at a given cursor, pass it in the params (`{ cursor }`) with `initialPageParam: undefined`.

Mutation variables name the body after its type (`mutate({ createPetBody })`). Set `override.query.mutationBodyAsData: true` to take it as `data` in every operation, as the TanStack Query clients do.

## SWR

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'swr',
      httpClient: 'fetch',
      target: './src/api/petstore.ts',
      override: {
        swr: {
          useInfinite: true,
          useSuspense: true,
          useSWRMutationForGet: false,
          generateErrorTypes: false,
          swrOptions: { dedupingInterval: 10000 },
          swrMutationOptions: { revalidate: true },
          swrInfiniteOptions: { initialSize: 10 },
        },
      },
    },
  },
});
```

## Query Invalidation Patterns

Configure automatic mutation-to-query invalidation (supports string targets, parameterized targets, `{ literal }`, cross-file targets, `invalidateMode: 'invalidate' | 'reset'`, and function form):

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'react-query',
      target: './src/api/petstore.ts',
      override: {
        query: {
          useInvalidate: true,
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['listPets'],
            },
            {
              onMutations: ['deletePet', 'updatePet'],
              invalidates: [
                'listPets',
                {
                  query: 'showPetById',
                  params: ['petId'],
                  invalidateMode: 'reset',
                },
                { query: 'adminPets', file: './admin' },
              ],
            },
          ],
        },
      },
    },
  },
});
```

Skip automatic invalidation per call site:

```ts
const deletePet = useDeletePet({
  mutation: {
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: getListPetsQueryKey() });
    },
  },
  skipInvalidation: true,
});
```
