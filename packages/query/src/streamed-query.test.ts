import {
  type GeneratorVerbOptions,
  OutputClient,
  OutputHttpClient,
  type ResReqTypesValue,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { isQueryV5WithStreamedQuery } from './dependencies';
import { generateQuery } from './index';

const makeOptions = (
  version: string,
  httpClient: OutputHttpClient = OutputHttpClient.FETCH,
  client: OutputClient = OutputClient.REACT_QUERY,
) =>
  createTestGeneratorOptions({
    route: '/events',
    pathRoute: '/events',
    context: {
      output: {
        client,
        httpClient,
        packageJson: { dependencies: { [`@tanstack/${client}`]: version } },
      },
    },
  });

const makeVerbOptions = (
  contentType: string,
  {
    verb = 'get',
    query,
    operationName = 'watch',
  }: {
    verb?: GeneratorVerbOptions['verb'];
    query?: GeneratorVerbOptions['override']['query'];
    operationName?: string;
  } = {},
) => {
  const success: ResReqTypesValue = {
    key: '200',
    value: 'Entry',
    contentType,
    hasReadonlyProps: false,
    imports: [],
    isEnum: false,
    isRef: true,
    schemas: [],
    type: 'object',
    dependencies: [],
  };
  return createTestGeneratorVerbOptions({
    verb,
    route: '/events',
    pathRoute: '/events',
    override: { query: { useQuery: true, ...query } },
    operationId: 'watch',
    operationName,
    typeName: 'watch',
    response: {
      definition: { success: 'Entry', errors: '' },
      contentTypes: [contentType],
      types: { success: [success] },
    },
  });
};

describe('isQueryV5WithStreamedQuery', () => {
  it.each([
    ['react-query', '5.85.9', false],
    ['react-query', '5.86.0', true],
    ['react-query', '^5.90.0', true],
    ['vue-query', '5.92.7', true],
    ['solid-query', '5.86.0', true],
    ['svelte-query', '6.1.0', true],
    ['angular-query', '5.108.0', false],
    ['swr', '5.90.0', false],
  ] as const)('%s %s -> %s', (client, version, expected) => {
    expect(
      isQueryV5WithStreamedQuery(
        { dependencies: { [`@tanstack/${client}`]: version } },
        client,
      ),
    ).toBe(expected);
  });

  it('is false when the version is not detected', () => {
    expect(isQueryV5WithStreamedQuery(undefined, 'react-query')).toBe(false);
  });
});

describe('generateQuery — streamed queries', () => {
  it.each(['application/x-ndjson', 'application/ndjson', 'text/event-stream'])(
    'collects the chunks of a %s GET',
    async (contentType) => {
      const { implementation } = await generateQuery(
        makeVerbOptions(contentType, {
          query: {
            signal: true,
            useQuery: true,
            useSuspenseQuery: true,
            useInfinite: true,
            usePrefetch: true,
          },
        }),
        makeOptions('5.102.0'),
        'react-query',
      );

      expect(implementation).toContain(
        'async ($context) => (await experimental_streamedQuery({ streamFn: ({ signal }) => $toQueryStream(watch(',
      );
      expect(implementation).toContain('export function useWatch<');
      expect(implementation).toContain('export function useWatchSuspense<');
      expect(implementation).toContain('$StreamedQueryData<typeof watch>');
      expect(implementation).not.toContain('Awaited<ReturnType<typeof watch>>');
      expect(implementation).not.toContain('useWatchInfinite');
      expect(implementation).not.toContain('prefetchWatch');
    },
  );

  it.each([
    ['text/event-stream', undefined, 1],
    ['text/event-stream', { staleTime: 5000 }, 0],
    ['application/x-ndjson', undefined, 0],
  ])('keeps an open %s query with %o static', async (type, options, count) => {
    const { implementation } = await generateQuery(
      makeVerbOptions(type, { query: options ? { options } : {} }),
      makeOptions('5.86.0'),
      'react-query',
    );

    expect(implementation).toContain('useWatch<');
    expect(implementation.split("'static' as const")).toHaveLength(count + 1);
  });

  // Before 5.102.0 a suspense hook waits for the stream to end.
  it.each([
    ['text/event-stream', '5.101.4', false],
    ['text/event-stream', '5.102.0', true],
    ['application/x-ndjson', '5.86.0', true],
  ])('suspense hook for %s on %s: %s', async (type, version, expected) => {
    const { implementation } = await generateQuery(
      makeVerbOptions(type, {
        query: { useQuery: true, useSuspenseQuery: true },
      }),
      makeOptions(version),
      'react-query',
    );

    expect(implementation).toContain('export function useWatch<');
    expect(implementation.includes('useWatchSuspense')).toBe(expected);
  });

  it('does not shadow an operation named like the query context', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions('application/x-ndjson', { operationName: '$context' }),
      makeOptions('5.86.0'),
      'react-query',
    );

    expect(implementation).toContain('async ($queryContext) => (await');
    expect(implementation).toContain('$toQueryStream($context(');
    expect(implementation).toContain(')($queryContext)) ?? []');
  });

  it.each(['append', 'reset', 'replace'] as const)(
    'passes refetchMode %s to the streamed query',
    async (refetchMode) => {
      const { implementation } = await generateQuery(
        makeVerbOptions('text/event-stream', {
          query: { streamedQuery: { refetchMode } },
        }),
        makeOptions('5.86.0'),
        'react-query',
      );

      expect(implementation).toContain(
        `, refetchMode: '${refetchMode}', ...options?.streamedQuery })($context)) ?? []`,
      );
    },
  );

  it('leaves refetchMode to TanStack Query by default', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions('text/event-stream'),
      makeOptions('5.86.0'),
      'react-query',
    );

    expect(implementation).toContain('experimental_streamedQuery(');
    expect(implementation).not.toContain('refetchMode');
  });

  it.each([
    ['react-query', '5.86.0'],
    ['vue-query', '5.92.7'],
    ['solid-query', '5.86.0'],
    ['svelte-query', '6.1.0'],
  ] as const)(
    'lets the caller of a %s hook override the configured streamed query options',
    async (client, version) => {
      const { implementation } = await generateQuery(
        makeVerbOptions('text/event-stream', {
          query: { streamedQuery: { refetchMode: 'append' } },
        }),
        makeOptions(version, OutputHttpClient.FETCH, client),
        client,
      );

      expect(implementation).toContain(
        'streamedQuery?: $StreamedQueryOptions<typeof watch>',
      );
      expect(implementation).toContain(
        `, refetchMode: 'append', ...options?.streamedQuery })($context)) ?? []`,
      );
    },
  );

  it('takes no streamed query options without request options', async () => {
    const verbOptions = makeVerbOptions('text/event-stream');
    const { implementation } = await generateQuery(
      {
        ...verbOptions,
        override: { ...verbOptions.override, requestOptions: false },
      },
      makeOptions('5.86.0'),
      'react-query',
    );

    expect(implementation).toContain('experimental_streamedQuery(');
    expect(implementation).not.toContain('streamedQuery?');
    expect(implementation).not.toContain('options?.streamedQuery');
  });

  it('leaves the options of other queries alone', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions('application/json'),
      makeOptions('5.86.0'),
      'react-query',
    );

    expect(implementation).toContain('useWatch<');
    expect(implementation).not.toContain('streamedQuery');
  });

  it('collects the chunks of an ndjson GET sent with ky', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions('application/x-ndjson', {
        query: { signal: true, useQuery: true },
      }),
      makeOptions('5.86.0', OutputHttpClient.KY),
      'react-query',
    );

    expect(implementation).toContain('const stream = await ky(');
    expect(implementation).toContain(
      '(await experimental_streamedQuery({ streamFn: ({ signal }) => $toQueryStream(watch(',
    );
    expect(implementation).toContain('{ signal, ...kyOptions }');
  });

  it.each([
    ['an older TanStack Query', makeOptions('5.85.9')],
    ['axios', makeOptions('5.86.0', OutputHttpClient.AXIOS)],
  ])('emits no hook with %s', async (_name, options) => {
    const { implementation } = await generateQuery(
      makeVerbOptions('application/x-ndjson'),
      options,
      'react-query',
    );

    expect(implementation).not.toContain('useWatch');
  });

  it.each([
    ['a POST with useQuery', { verb: 'post' as const }],
    ['useQuery: false', { query: { useQuery: false } }],
    ['version: 4', { query: { version: 4 as const } }],
  ])('emits no hook for %s', async (_name, overrides) => {
    const { implementation } = await generateQuery(
      makeVerbOptions('application/x-ndjson', overrides),
      makeOptions('5.86.0'),
      'react-query',
    );

    expect(implementation).not.toContain('useWatch');
  });
});
