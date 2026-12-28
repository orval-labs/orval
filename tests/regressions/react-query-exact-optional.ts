import { useSuspenseQueries } from '@tanstack/react-query';

import {
  getListPetsSuspenseQueryOptions,
  getShowPetByIdSuspenseQueryOptions,
  type listPetsResponse,
  type showPetByIdResponse,
} from '../generated/react-query/prefetch-serializable-headers/endpoints';

// `useSuspenseQueries` infers each result from its `queryFn`. Typed as
// `… | undefined`, it is not matched under `exactOptionalPropertyTypes` and
// every result falls back to `unknown`.
export const useSuspenseQueriesResults = () => {
  const [pets, pet] = useSuspenseQueries({
    queries: [
      getListPetsSuspenseQueryOptions({ sort: 'name' }),
      getShowPetByIdSuspenseQueryOptions('1'),
    ],
  });

  pets.data satisfies listPetsResponse;
  pet.data satisfies showPetByIdResponse;
};
