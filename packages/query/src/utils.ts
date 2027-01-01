import nodePath from 'node:path';
import { styleText } from 'node:util';

import {
  camel,
  isObject,
  isString,
  jsStringLiteralEscape,
  type GeneratorMutator,
  type GetterProp,
  type GetterProps,
  GetterPropType,
  type InfiniteQueryParamLocation,
  type Mutator,
  type NormalizedMutator,
  type NormalizedQueryOptions,
  type QueryOptions,
} from '@orval/core';

/** Escapes `value` for literal use inside a `RegExp` source. */
export const escapeRegExpMetaChars = (value: string): string =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

export const normalizeQueryOptions = (
  queryOptions: QueryOptions = {},
  outputWorkspace: string,
): NormalizedQueryOptions => {
  return {
    ...(queryOptions.usePrefetch ? { usePrefetch: true } : {}),
    ...(queryOptions.useInvalidate ? { useInvalidate: true } : {}),
    ...(queryOptions.useSetQueryData ? { useSetQueryData: true } : {}),
    ...(queryOptions.useGetQueryData ? { useGetQueryData: true } : {}),
    ...(queryOptions.isQuery ? { isQuery: queryOptions.isQuery } : {}),
    // Preserve explicit `false` so the toggles aren't silent no-ops (#2376).
    ...(queryOptions.useQuery === undefined
      ? {}
      : { useQuery: queryOptions.useQuery }),
    ...(queryOptions.useMutation === undefined
      ? {}
      : { useMutation: queryOptions.useMutation }),
    ...(queryOptions.useSuspenseQuery ? { useSuspenseQuery: true } : {}),
    ...(queryOptions.useSuspenseInfiniteQuery
      ? { useSuspenseInfiniteQuery: true }
      : {}),
    ...(queryOptions.useInfinite ? { useInfinite: true } : {}),
    ...(queryOptions.useInfiniteQueryParam
      ? { useInfiniteQueryParam: queryOptions.useInfiniteQueryParam }
      : {}),
    ...(queryOptions.useInfiniteQueryParamLocation
      ? {
          useInfiniteQueryParamLocation:
            queryOptions.useInfiniteQueryParamLocation,
        }
      : {}),
    ...(queryOptions.streamedQuery
      ? { streamedQuery: queryOptions.streamedQuery }
      : {}),
    ...(queryOptions.options ? { options: queryOptions.options } : {}),
    ...(queryOptions.queryKey
      ? {
          queryKey: normalizeMutator(outputWorkspace, queryOptions.queryKey),
        }
      : {}),
    ...(queryOptions.queryOptions
      ? {
          queryOptions: normalizeMutator(
            outputWorkspace,
            queryOptions.queryOptions,
          ),
        }
      : {}),
    ...(queryOptions.mutationOptions
      ? {
          mutationOptions: normalizeMutator(
            outputWorkspace,
            queryOptions.mutationOptions,
          ),
        }
      : {}),
    ...(queryOptions.signal ? { signal: true } : {}),
    ...(queryOptions.shouldExportMutatorHooks
      ? { shouldExportMutatorHooks: true }
      : {}),
    // `shouldExportQueryKey` is the deprecated alias of `shouldExportKeys`.
    ...((queryOptions.shouldExportKeys ?? queryOptions.shouldExportQueryKey)
      ? { shouldExportKeys: true }
      : {}),
    ...(queryOptions.shouldFilterQueryKey
      ? { shouldFilterQueryKey: true }
      : {}),
    ...(queryOptions.queryKeyFilter
      ? { queryKeyFilter: queryOptions.queryKeyFilter }
      : {}),
    ...(queryOptions.shouldExportHttpClient
      ? { shouldExportHttpClient: true }
      : {}),
    ...(queryOptions.shouldSplitQueryKey ? { shouldSplitQueryKey: true } : {}),
    ...(queryOptions.useOperationIdAsQueryKey
      ? { useOperationIdAsQueryKey: true }
      : {}),
    ...(queryOptions.queryKeyHeaders
      ? { queryKeyHeaders: queryOptions.queryKeyHeaders }
      : {}),
  };
};

// Temporary duplicate code before next major release
const normalizeMutator = (
  workspace: string,
  mutator?: Mutator,
): NormalizedMutator | undefined => {
  if (isObject(mutator)) {
    const m = mutator as Exclude<Mutator, string>;
    if (!m.path) {
      throw new Error(styleText('red', `Mutator need a path`));
    }

    return {
      path: nodePath.resolve(workspace, m.path),
      name: m.name,
      default: m.default ?? !m.name,
      alias: m.alias,
      external: m.external,
      extension: m.extension,
      useHooks: m.useHooks,
    };
  }

  if (isString(mutator)) {
    return {
      path: nodePath.resolve(workspace, mutator),
      default: true,
    };
  }

  return undefined;
};

export const shouldUseOptionsHook = ({
  optionsMutator,
  queryKeyMutator,
  mutator,
}: {
  optionsMutator?: GeneratorMutator;
  queryKeyMutator?: GeneratorMutator;
  mutator?: GeneratorMutator;
}): boolean => {
  if (optionsMutator) {
    return optionsMutator.useHooks ?? true;
  }

  return !!queryKeyMutator || !!mutator?.isHook;
};

export const getQueryTypeForFramework = (type: string): string => {
  // Angular, Svelte and Solid Query don't have suspense variants, map them to regular queries
  switch (type) {
    case 'suspenseQuery': {
      return 'query';
    }
    case 'suspenseInfiniteQuery': {
      return 'infiniteQuery';
    }
    default: {
      return type;
    }
  }
};

/**
 * The `queryClient` call awaited by a generated prefetch helper. Unlike the
 * deprecated `prefetchQuery` / `prefetchInfiniteQuery`, `query()` and
 * `infiniteQuery()` reject on failure, so the error is swallowed to keep
 * prefetching from throwing.
 */
export const getPrefetchCall = (
  prefetchType: 'query' | 'infinite-query',
  queryOptionsVarName: string,
  hasQueryV5WithQueryMethod: boolean,
) =>
  hasQueryV5WithQueryMethod
    ? `queryClient.${camel(prefetchType)}(${queryOptionsVarName}).catch(() => {})`
    : `queryClient.${camel(`prefetch-${prefetchType}`)}(${queryOptionsVarName})`;

export const getHasSignal = ({
  overrideQuerySignal = false,
}: {
  overrideQuerySignal?: boolean;
}) => overrideQuerySignal;

/**
 * Builds the `operationId`/`operationName` pair passed as the third argument
 * to a `queryOptions`/`mutationOptions` mutator.
 *
 * Both land in single-quoted literals inside an object that the generated hook
 * evaluates at call time. `operationName` is already run through `sanitize`
 * upstream, but `operationId` is the raw value from the OpenAPI document and
 * nothing sanitizes it, so a quote in the spec would otherwise close the
 * literal and inject entries — and expressions — into that object.
 */
export const getOperationMetaLiteral = (
  operationId: string,
  operationName: string,
): string =>
  `operationId: '${jsStringLiteralEscape(operationId)}', operationName: '${jsStringLiteralEscape(operationName)}'`;

/**
 * Whether `prop` is the one an infinite query injects `pageParam` into: the
 * `params` object for a query-located page param, the request body for a
 * body-located one (#4025).
 */
export const isInfinitePageParamProp = (
  prop: GetterProp,
  location: InfiniteQueryParamLocation,
): boolean =>
  location === 'body'
    ? prop.type === GetterPropType.BODY
    : prop.name === 'params';

/**
 * The object literal that merges `pageParam` into the page-param prop of an
 * infinite query's request. Under `exactOptionalPropertyTypes` the key is only
 * set when `pageParam` is non-nullish: `pageParam ?? source?.[key]` can be
 * `undefined`, which an optional property rejects (#4223). A nullish
 * `pageParam` leaves the caller's own value in place through the spread, so
 * both forms send the same request.
 */
export const getInfinitePageParamMerge = (
  source: string,
  queryParam: string,
  isExactOptionalPropertyTypes: boolean,
): string =>
  isExactOptionalPropertyTypes
    ? `{...${source}, ...(pageParam != null ? { '${queryParam}': pageParam } : {})}`
    : `{...${source}, '${queryParam}': pageParam ?? ${source}?.['${queryParam}']}`;

/**
 * The body of a generated `onSuccess`.
 *
 * TanStack Query keeps a mutation pending while the promise its `onSuccess`
 * returns is pending, so the invalidation and the caller's own `onSuccess` both
 * go into the returned promise. Otherwise `await mutateAsync()` resolves before
 * the invalidated queries refetch, and an async caller `onSuccess` is no longer
 * awaited. They run side by side, so the caller's handler is not delayed until
 * the refetch is done. See #4722.
 *
 * `invalidateCalls` holds the array elements from `createGenerateInvalidateCalls`.
 */
export const getMutationOnSuccessBody = (
  invalidateCalls: string,
  callerOnSuccess: string,
  hasSkipInvalidation: boolean,
  promiseTypeName = 'Promise',
) =>
  hasSkipInvalidation
    ? `    return ${promiseTypeName}.all([
      ...(options?.skipInvalidation ? [] : [
    ${invalidateCalls}
      ]),
      ${callerOnSuccess},
    ]);`
    : `    return ${promiseTypeName}.all([
    ${invalidateCalls}
      ${callerOnSuccess},
    ]);`;

/**
 * The statement at the top of a mutation options factory. It splits `options`
 * and adds the default mutation key. `requestOptions` are the further
 * bindings, and `withoutOptions` the members they read when `options` is
 * missing.
 */
export const renderMutationOptionsStatement = (
  mutationKeyFnName: string,
  requestOptions = '',
  withoutOptions = '',
  hasRequiredOptions = false,
) => `const mutationKey = ${mutationKeyFnName}();
const {mutation: mutationOptions${requestOptions}} = ${hasRequiredOptions ? '' : 'options ?\n      '}options.mutation && 'mutationKey' in options.mutation && options.mutation.mutationKey ?
      options
      : {...options, mutation: {...options.mutation, mutationKey}}${hasRequiredOptions ? '' : `\n      : {mutation: { mutationKey, }${withoutOptions}}`};`;

/**
 * Rewrites `name?: T` to `name: undefined | T` so a required parameter can follow
 * it (TS1016).
 *
 * Keep `undefined` first. `wrapPropsBodyWithMutatorBodyType` matches an optional
 * `undefined\s*\|\s*` prefix when it swaps in a mutator body type, and misses the
 * `T | undefined` form that `allowUndefinedParam` emits.
 */
export const widenOptionalPropsToUndefined = (
  props: GetterProps,
  field: 'definition' | 'implementation',
): GetterProps =>
  props.map((prop) => {
    const regex = new RegExp(
      String.raw`^${escapeRegExpMetaChars(prop.name)}\s*\?:`,
    );

    if (!regex.test(prop[field])) {
      return prop;
    }

    const widened = prop[field].replace(regex, `${prop.name}: undefined | `);

    return field === 'definition'
      ? { ...prop, definition: widened }
      : { ...prop, implementation: widened };
  });
