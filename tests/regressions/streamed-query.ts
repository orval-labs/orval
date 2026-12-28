import { useListLogs as useSolidListLogs } from '../generated/solid-query/streamed-query/endpoints';
import type { LogEntry } from '../generated/solid-query/streamed-query/model';
import { useListLogs as useVueListLogs } from '../generated/vue-query/streamed-query/endpoints';

// The hook's `streamedQuery` option (#4960). `select` still infers `TData`.
export const useLatestLog = () => {
  const query = useSolidListLogs('api', undefined, {
    query: { select: (entries) => entries.at(-1) },
    streamedQuery: {
      refetchMode: 'append',
      reducer: (_previous, entry) => [entry],
      initialValue: [],
    },
  });
  const latest: LogEntry | undefined = query.data;
  return latest;
};

export const useVueLogs = () => {
  useVueListLogs('api', undefined, {
    streamedQuery: {
      reducer: (all, entry) => [...all, entry],
      initialValue: [],
    },
  });

  useVueListLogs('api', undefined, {
    // @ts-expect-error TanStack Query requires `initialValue` with a `reducer`
    streamedQuery: { reducer: (_previous, entry) => [entry] },
  });

  useVueListLogs('api', undefined, {
    // @ts-expect-error the cached data stays an array of entries
    streamedQuery: { reducer: () => 'latest', initialValue: '' },
  });
};
