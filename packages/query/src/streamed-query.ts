import {
  type ContextSpec,
  type GeneratorVerbOptions,
  isFetchBasedHttpClient,
  type OutputClient,
  type OutputClientFunc,
  STREAMED_QUERY_HELPER_NAME,
  Verbs,
} from '@orval/core';
import {
  isEventStreamResponse,
  isIterableStream,
  isSharedRuntimeStyle,
  normalizeSharedRuntimeVerbOptions,
} from '@orval/fetch';

import {
  isQueryV5WithStreamedQuery,
  isQueryV5WithStreamedSuspense,
} from './dependencies';

// `$` cannot appear in a schema's type name, so no type here can clash with one.
const STREAMED_QUERY_DATA_TYPE_NAME = '$StreamedQueryData';
export const STREAMED_QUERY_OPTIONS_TYPE_NAME = '$StreamedQueryOptions';

/**
 * Whether a `GET` operation's queries are built on TanStack Query's
 * `experimental_streamedQuery`: the installed version ships it, and the
 * generated request function resolves to an `AsyncIterable`. That is only the
 * fetch and ky clients': axios and Angular's `HttpClient` buffer the body. A
 * hook mutator is left out, since its request function is not a module-level
 * one.
 */
export const isStreamedQueryOperation = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
  outputClient: OutputClient | OutputClientFunc,
): boolean => {
  const { output } = context;
  const { version } = verbOptions.override.query;
  if (
    verbOptions.verb !== Verbs.GET ||
    (!isFetchBasedHttpClient(output.httpClient) &&
      !isSharedRuntimeStyle(output)) ||
    (version !== undefined && version < 5) ||
    !isQueryV5WithStreamedQuery(output.packageJson, outputClient)
  ) {
    return false;
  }

  const normalized = normalizeSharedRuntimeVerbOptions(verbOptions, output);
  return !normalized.mutator?.isHook && isIterableStream(normalized, context);
};

/**
 * Whether a streamed query gets a suspense hook. One that waits for the end of
 * an SSE stream, which may never come, would show its fallback forever.
 */
export const allowsStreamedSuspense = (
  { response, override }: GeneratorVerbOptions,
  context: ContextSpec,
  outputClient: OutputClient | OutputClientFunc,
): boolean =>
  !isEventStreamResponse(response, context, override) ||
  isQueryV5WithStreamedSuspense(context.output.packageJson, outputClient);

/**
 * `staleTime` of an SSE query. Invalidating a query refetches it and waits for
 * the result, which an open stream may never give: a mutation that invalidates
 * a key prefix would stay pending. A `static` query is not refetched, and once
 * the stream closes the query behaves like any other.
 */
export const SSE_STALE_TIME = `(query: { state: { fetchStatus: string } }) => query.state.fetchStatus === 'fetching' ? ('static' as const) : 0`;

/** Types a streamed query's cached data as the chunks received so far. */
export const withStreamedQueryDataType = (
  implementation: string,
  operationName: string,
): string =>
  implementation.replaceAll(
    `Awaited<ReturnType<typeof ${operationName}>>`,
    () => `${STREAMED_QUERY_DATA_TYPE_NAME}<typeof ${operationName}>`,
  );

/**
 * Emitted once per file (see `generateQueryHeader`) when it has a streamed
 * query. The request function may resolve to the stream itself or to an
 * envelope holding it (`includeHttpResponseReturnType`). An envelope without a
 * stream is an error response, which has to fail the query, or a bodyless
 * success, which is an empty stream.
 */
export const STREAMED_QUERY_HELPER = `type $StreamedQueryChunk<T> = T extends AsyncIterable<infer U>
  ? U
  : T extends { stream: AsyncIterable<infer U> }
    ? U
    : never;

type ${STREAMED_QUERY_DATA_TYPE_NAME}<T extends (...args: never) => unknown> = $StreamedQueryChunk<Awaited<ReturnType<T>>>[];

const ${STREAMED_QUERY_HELPER_NAME} = async <T,>(request: Promise<T>): Promise<AsyncIterable<$StreamedQueryChunk<T>>> => {
  const response: unknown = await request;
  if (typeof response === 'object' && response !== null) {
    if (Symbol.asyncIterator in response) {
      return response as AsyncIterable<$StreamedQueryChunk<T>>;
    }
    if ('stream' in response) {
      return response.stream as AsyncIterable<$StreamedQueryChunk<T>>;
    }
    const { status, data } = response as { status?: number; data?: unknown };
    if (status !== undefined && (status < 200 || status > 299)) {
      throw Object.assign(new globalThis.Error(), { status, info: data });
    }
  }
  return (async function* (): AsyncGenerator<$StreamedQueryChunk<T>> {})();
};`;

/**
 * Type of a hook's `streamedQuery` option, emitted once per file when a hook
 * takes one. The reducer keeps the cached data an array of chunks, which the
 * query key and the cache helpers are typed with. TanStack Query requires
 * `reducer` and `initialValue` together.
 */
export const STREAMED_QUERY_OPTIONS_HELPER = `type ${STREAMED_QUERY_OPTIONS_TYPE_NAME}<T extends (...args: never) => unknown> = {
  refetchMode?: 'append' | 'reset' | 'replace';
} & (
  | {
      reducer: (acc: ${STREAMED_QUERY_DATA_TYPE_NAME}<T>, chunk: ${STREAMED_QUERY_DATA_TYPE_NAME}<T>[number]) => ${STREAMED_QUERY_DATA_TYPE_NAME}<T>;
      initialValue: ${STREAMED_QUERY_DATA_TYPE_NAME}<T>;
    }
  | { reducer?: never; initialValue?: never }
);`;
