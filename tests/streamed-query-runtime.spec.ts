import { QueryClient } from '@tanstack/solid-query';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { getListLogsQueryOptions } from './generated/solid-query/streamed-query/endpoints';

// The config sets `refetchMode: 'replace'` for `listLogs`; the `streamedQuery`
// option of a hook overrides it (#4960).

type Options = NonNullable<Parameters<typeof getListLogsQueryOptions>[2]>;

const entries = [{ message: 'first' }, { message: 'second' }];

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(entries.map((entry) => JSON.stringify(entry)).join('\n'), {
          headers: { 'Content-Type': 'application/x-ndjson' },
        }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const fetchTwice = async (streamedQuery?: Options['streamedQuery']) => {
  const queryClient = new QueryClient();
  const options = getListLogsQueryOptions('api', undefined, { streamedQuery });
  await queryClient.fetchQuery(options);
  return queryClient.fetchQuery(options);
};

test('uses the configured refetchMode by default', async () => {
  expect(await fetchTwice()).toEqual(entries);
});

test('overrides the configured refetchMode', async () => {
  expect(await fetchTwice({ refetchMode: 'append' })).toEqual([
    ...entries,
    ...entries,
  ]);
});

test('keeps only the latest entry with a reducer', async () => {
  expect(
    await fetchTwice({
      refetchMode: 'append',
      reducer: (_previous, entry) => [entry],
      initialValue: [],
    }),
  ).toEqual([entries[1]]);
});
