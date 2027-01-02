import {
  type ClientDependenciesBuilder,
  compareVersions,
  type GeneratorDependency,
  getPackageVersion,
  hasPackageVersionAtLeast,
  isString,
  type NormalizedOverrideOutput,
  type OutputClient,
  type OutputClientFunc,
  OutputHttpClient,
  type PackageJson,
} from '@orval/core';
import { KY_DEPENDENCIES } from '@orval/fetch';

import { ANGULAR_HTTP_DEPENDENCIES, AXIOS_DEPENDENCIES } from './client';

/** What the request functions import, unless a mutator issues every request. */
const getHttpClientDependencies = (
  hasGlobalMutator: boolean,
  httpClient: OutputHttpClient | undefined,
): readonly GeneratorDependency[] => {
  if (hasGlobalMutator) return [];
  if (httpClient === OutputHttpClient.AXIOS) return AXIOS_DEPENDENCIES;
  return httpClient === OutputHttpClient.KY ? KY_DEPENDENCIES : [];
};

const REACT_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      {
        name: 'useCallback',
        values: true,
      },
    ],
    dependency: 'react',
  },
];

const PARAMS_SERIALIZER_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      {
        name: 'qs',
        default: true,
        values: true,
        syntheticDefaultImport: true,
      },
    ],
    dependency: 'qs',
  },
];

const SVELTE_QUERY_DEPENDENCIES_V3: GeneratorDependency[] = [
  {
    exports: [
      { name: 'useQuery', values: true },
      { name: 'useInfiniteQuery', values: true },
      { name: 'useMutation', values: true },
      { name: 'useQueryClient', values: true },
      { name: 'UseQueryOptions' },
      {
        name: 'UseInfiniteQueryOptions',
      },
      { name: 'UseMutationOptions' },
      { name: 'QueryFunction' },
      { name: 'MutationFunction' },
      { name: 'UseQueryStoreResult' },
      { name: 'UseInfiniteQueryStoreResult' },
      { name: 'QueryKey' },
      { name: 'CreateMutationResult' },
      { name: 'InvalidateOptions' },
    ],
    dependency: '@sveltestack/svelte-query',
  },
];
const SVELTE_QUERY_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      { name: 'createQuery', values: true },
      { name: 'createInfiniteQuery', values: true },
      { name: 'createMutation', values: true },
      { name: 'experimental_streamedQuery', values: true },
      { name: 'useQueryClient', values: true },
      { name: 'CreateQueryOptions' },
      {
        name: 'CreateInfiniteQueryOptions',
      },
      { name: 'MutationFunctionContext' },
      { name: 'CreateMutationOptions' },
      { name: 'QueryFunction' },
      { name: 'MutationFunction' },
      { name: 'CreateQueryResult' },
      { name: 'CreateInfiniteQueryResult' },
      { name: 'QueryKey' },
      { name: 'InfiniteData' },
      { name: 'CreateMutationResult' },
      { name: 'DataTag' },
      { name: 'QueryClient' },
      { name: 'InvalidateOptions' },
      { name: 'matchQuery', values: true },
    ],
    dependency: '@tanstack/svelte-query',
  },
];

export const isSvelteQueryV3 = (packageJson: PackageJson | undefined) => {
  const hasSvelteQuery =
    packageJson?.dependencies?.['@sveltestack/svelte-query'] ??
    packageJson?.devDependencies?.['@sveltestack/svelte-query'] ??
    packageJson?.peerDependencies?.['@sveltestack/svelte-query'];
  const hasSvelteQueryV4 =
    packageJson?.dependencies?.['@tanstack/svelte-query'] ??
    packageJson?.devDependencies?.['@tanstack/svelte-query'] ??
    packageJson?.peerDependencies?.['@tanstack/svelte-query'];

  return !!hasSvelteQuery && !hasSvelteQueryV4;
};

export const isSvelteQueryV6 = (packageJson: PackageJson | undefined) => {
  return isQueryV6(packageJson, 'svelte-query');
};

export const getSvelteQueryDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator,
  hasParamsSerializerOptions,
  packageJson,
  httpClient?: OutputHttpClient,
) => {
  const hasSvelteQueryV3 = isSvelteQueryV3(packageJson);

  return [
    ...getHttpClientDependencies(hasGlobalMutator, httpClient),
    ...(hasParamsSerializerOptions ? PARAMS_SERIALIZER_DEPENDENCIES : []),
    ...(hasSvelteQueryV3
      ? SVELTE_QUERY_DEPENDENCIES_V3
      : SVELTE_QUERY_DEPENDENCIES),
  ];
};

const REACT_QUERY_DEPENDENCIES_V3: GeneratorDependency[] = [
  {
    exports: [
      { name: 'useQuery', values: true },
      { name: 'useInfiniteQuery', values: true },
      { name: 'useMutation', values: true },
      { name: 'useQueryClient', values: true },
      { name: 'UseQueryOptions' },
      { name: 'UseInfiniteQueryOptions' },
      { name: 'UseMutationOptions' },
      { name: 'QueryFunction' },
      { name: 'MutationFunction' },
      { name: 'UseQueryResult' },
      { name: 'UseInfiniteQueryResult' },
      { name: 'QueryKey' },
      { name: 'QueryClient' },
      { name: 'UseMutationResult' },
      { name: 'InvalidateOptions' },
    ],
    dependency: 'react-query',
  },
];
const REACT_QUERY_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      { name: 'useQuery', values: true },
      { name: 'skipToken', values: true },
      { name: 'experimental_streamedQuery', values: true },
      { name: 'useSuspenseQuery', values: true },
      { name: 'useInfiniteQuery', values: true },
      { name: 'useSuspenseInfiniteQuery', values: true },
      // Aliased so the generated options functions can keep their local
      // `const { query: queryOptions } = options ?? {}` destructure without
      // shadowing the builder. See #1788.
      { name: 'queryOptions', alias: 'queryOptionsBuilder', values: true },

      { name: 'useMutation', values: true },
      { name: 'useQueryClient', values: true },
      { name: 'UseQueryOptions' },
      { name: 'DefinedInitialDataOptions' },
      { name: 'UndefinedInitialDataOptions' },
      { name: 'UseSuspenseQueryOptions' },
      { name: 'UseInfiniteQueryOptions' },
      { name: 'UseSuspenseInfiniteQueryOptions' },
      { name: 'UseMutationOptions' },
      { name: 'QueryFunction' },
      { name: 'MutationFunction' },
      { name: 'MutationFunctionContext' },
      { name: 'UseQueryResult' },
      { name: 'DefinedUseQueryResult' },
      { name: 'UseSuspenseQueryResult' },
      { name: 'UseInfiniteQueryResult' },
      { name: 'DefinedUseInfiniteQueryResult' },
      { name: 'UseSuspenseInfiniteQueryResult' },
      { name: 'QueryKey' },
      { name: 'QueryClient' },
      { name: 'InfiniteData' },
      { name: 'UseMutationResult' },
      { name: 'DataTag' },
      { name: 'InvalidateOptions' },
      { name: 'matchQuery', values: true },
    ],
    dependency: '@tanstack/react-query',
  },
];

export const getReactQueryDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator,
  hasParamsSerializerOptions,
  packageJson,
  httpClient,
  hasTagsMutator,
  override,
) => {
  const hasReactQuery =
    packageJson?.dependencies?.['react-query'] ??
    packageJson?.devDependencies?.['react-query'] ??
    packageJson?.peerDependencies?.['react-query'];
  const hasReactQueryV4 =
    packageJson?.dependencies?.['@tanstack/react-query'] ??
    packageJson?.devDependencies?.['@tanstack/react-query'] ??
    packageJson?.peerDependencies?.['@tanstack/react-query'];

  const queryVersion = override?.query.version;
  const useReactQueryV3 =
    queryVersion === undefined
      ? hasReactQuery && !hasReactQueryV4
      : queryVersion <= 3;

  return [
    ...(hasGlobalMutator || hasTagsMutator || override?.mutatorForOperation
      ? REACT_DEPENDENCIES
      : []),
    ...getHttpClientDependencies(hasGlobalMutator, httpClient),
    ...(hasParamsSerializerOptions ? PARAMS_SERIALIZER_DEPENDENCIES : []),
    ...(useReactQueryV3
      ? REACT_QUERY_DEPENDENCIES_V3
      : REACT_QUERY_DEPENDENCIES),
  ];
};

const VUE_QUERY_DEPENDENCIES_V3: GeneratorDependency[] = [
  {
    exports: [
      { name: 'useQuery', values: true },
      { name: 'useInfiniteQuery', values: true },
      { name: 'useMutation', values: true },
    ],
    dependency: 'vue-query',
  },
  {
    exports: [
      { name: 'UseQueryOptions' },
      { name: 'UseInfiniteQueryOptions' },
      { name: 'UseMutationOptions' },
      { name: 'QueryFunction' },
      { name: 'MutationFunction' },
      { name: 'UseQueryResult' },
      { name: 'UseInfiniteQueryResult' },
      { name: 'QueryKey' },
      { name: 'UseMutationReturnType' },
      { name: 'InvalidateOptions' },
    ],
    dependency: 'vue-query/types',
  },
  {
    exports: [
      { name: 'unref', values: true },
      { name: 'computed', values: true },
    ],
    dependency: 'vue',
  },
  {
    exports: [{ name: 'UseQueryReturnType' }],
    dependency: 'vue-query/lib/vue/useBaseQuery',
  },
];

const VUE_QUERY_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      { name: 'useQuery', values: true },
      { name: 'useInfiniteQuery', values: true },
      { name: 'useMutation', values: true },
      { name: 'useQueryClient', values: true },
      { name: 'UseQueryOptions' },
      { name: 'UseInfiniteQueryOptions' },
      { name: 'UseMutationOptions' },
      { name: 'QueryFunction' },
      { name: 'MutationFunction' },
      { name: 'MutationFunctionContext' },
      { name: 'QueryKey' },
      { name: 'UseQueryReturnType' },
      { name: 'UseInfiniteQueryReturnType' },
      { name: 'InfiniteData' },
      { name: 'UseMutationReturnType' },
      { name: 'experimental_streamedQuery', values: true },
      { name: 'DataTag' },
      { name: 'QueryClient' },
      { name: 'InvalidateOptions' },
      { name: 'matchQuery', values: true },
    ],
    dependency: '@tanstack/vue-query',
  },
  {
    exports: [
      { name: 'computed', values: true },
      { name: 'unref', values: true },
      { name: 'toValue', values: true },
      { name: 'MaybeRef' },
      { name: 'MaybeRefOrGetter' },
    ],
    dependency: 'vue',
  },
];

const getSolidQueryImports = (
  prefix: 'use' | 'create',
  hasRenamedOptionsTypes: boolean,
  hasSolid2: boolean,
): GeneratorDependency[] => {
  const capitalized = prefix === 'use' ? 'Use' : 'Create';
  // Solid Query renamed the plain options interfaces in v5.100.6, dropping the
  // `Solid` prefix: `SolidQueryOptions` → `QueryOptions`, `SolidInfiniteQueryOptions` →
  // `InfiniteQueryOptions`, `SolidMutationOptions` → `MutationOptions`.
  //
  // `addDependency` only emits an import when the export name appears in the
  // generated file, so listing every candidate here costs nothing for outputs
  // that do not use them.
  const queryOptionsTypeName = hasRenamedOptionsTypes
    ? 'QueryOptions'
    : 'SolidQueryOptions';
  const infiniteQueryOptionsTypeName = hasRenamedOptionsTypes
    ? 'InfiniteQueryOptions'
    : 'SolidInfiniteQueryOptions';
  const mutationOptionsTypeName = hasRenamedOptionsTypes
    ? 'MutationOptions'
    : 'SolidMutationOptions';
  return [
    {
      exports: [
        { name: `${prefix}Query`, values: true },
        { name: `${prefix}InfiniteQuery`, values: true },
        { name: `${prefix}Mutation`, values: true },
        { name: 'experimental_streamedQuery', values: true },
        { name: `${capitalized}QueryOptions` },
        { name: `${capitalized}InfiniteQueryOptions` },
        { name: queryOptionsTypeName },
        { name: infiniteQueryOptionsTypeName },
        { name: mutationOptionsTypeName },
        { name: 'QueryFunction' },
        { name: 'MutationFunction' },
        { name: `${capitalized}QueryResult` },
        { name: `${capitalized}InfiniteQueryResult` },
        { name: `Defined${capitalized}QueryResult` },
        { name: `Defined${capitalized}InfiniteQueryResult` },
        { name: 'DefinedInitialDataOptions' },
        { name: 'UndefinedInitialDataOptions' },
        { name: 'DefinedInitialDataInfiniteOptions' },
        { name: 'UndefinedInitialDataInfiniteOptions' },
        { name: 'QueryKey' },
        { name: 'InfiniteData' },
        { name: `${capitalized}MutationResult` },
        { name: 'DataTag' },
        { name: 'QueryClient' },
        { name: 'InvalidateOptions' },
      ],
      dependency: '@tanstack/solid-query',
    },
    {
      // `mergeProps` lets the query hook attach `queryKey` to the result
      // without mutating the read-only Solid Store (see #3347). `addDependency`
      // only emits an import when the export name appears in the generated
      // file, so mutation-only outputs never receive an unused `mergeProps`
      // import.
      exports: [
        hasSolid2
          ? { name: 'merge', alias: 'mergeProps', values: true }
          : { name: 'mergeProps', values: true },
      ],
      dependency: 'solid-js',
    },
  ];
};

const ANGULAR_QUERY_PACKAGE = '@tanstack/angular-query';
const ANGULAR_QUERY_EXPERIMENTAL_PACKAGE =
  '@tanstack/angular-query-experimental';

type AngularQueryPackageName =
  | typeof ANGULAR_QUERY_PACKAGE
  | typeof ANGULAR_QUERY_EXPERIMENTAL_PACKAGE;

/**
 * The package the `angular-query` client imports from. TanStack Query moved
 * the Angular adapter out of experimental as `@tanstack/angular-query`
 * (5.108.0) and deprecated `@tanstack/angular-query-experimental`; the APIs
 * the generated code uses are the same in both. The stable package is used
 * when the project depends on it, and the experimental one otherwise, so a
 * project that has not migrated keeps the imports it resolves. A declaration
 * counts whatever its range, including `""`, which npm reads as `*`.
 */
export const getAngularQueryPackageName = (
  packageJson: PackageJson | undefined,
): AngularQueryPackageName =>
  getPackageVersion(packageJson, ANGULAR_QUERY_PACKAGE) === undefined
    ? ANGULAR_QUERY_EXPERIMENTAL_PACKAGE
    : ANGULAR_QUERY_PACKAGE;

/**
 * Angular Query imports.
 *
 * `QueryClient` is the one export whose kind depends on the output. Angular
 * DI resolves it by class token, so `const queryClient = inject(QueryClient)`
 * needs it at runtime — but that line is emitted only for mutation
 * invalidation. Everywhere else it is named in annotations alone
 * (`queryClient: QueryClient`, `Promise<QueryClient>` in the prefetch
 * helpers), where a value import makes the generated file trip
 * `consistent-type-imports` in the consumer's linter.
 *
 * The question is per file, not per config. With `tags-split` one tag can
 * invalidate while its sibling emits no mutation at all, and an override can
 * name an operation the spec does not have, so reading `mutationInvalidates`
 * answers a different question than the one asked. The emitted implementation
 * answers this one exactly, which is also what decides every other import in
 * the file.
 *
 * @param injectsQueryClient - Whether this file emits `inject(QueryClient)`.
 * @param packageName - See {@link getAngularQueryPackageName}.
 */
const getAngularQueryImports = (
  injectsQueryClient: boolean,
  packageName: AngularQueryPackageName,
): GeneratorDependency[] => [
  {
    exports: [
      { name: 'injectQuery', values: true },
      { name: 'injectInfiniteQuery', values: true },
      { name: 'injectMutation', values: true },
      { name: 'skipToken', values: true },
      { name: 'CreateQueryOptions' },
      { name: 'CreateInfiniteQueryOptions' },
      { name: 'CreateMutationOptions' },
      { name: 'MutationFunctionContext' },
      { name: 'QueryFunction' },
      { name: 'MutationFunction' },
      { name: 'QueryKey' },
      { name: 'CreateQueryResult' },
      { name: 'CreateInfiniteQueryResult' },
      { name: 'InfiniteData' },
      { name: 'CreateMutationResult' },
      { name: 'DataTag' },
      { name: 'QueryClient', values: injectsQueryClient },
      { name: 'InvalidateOptions' },
      { name: 'matchQuery', values: true },
    ],
    dependency: packageName,
  },
  {
    exports: [
      { name: 'inject', values: true },
      { name: 'Signal' },
      { name: 'computed', values: true },
    ],
    dependency: '@angular/core',
  },
];

export const isVueQueryV3 = (packageJson: PackageJson | undefined) => {
  const hasVueQuery =
    packageJson?.dependencies?.['vue-query'] ??
    packageJson?.devDependencies?.['vue-query'] ??
    packageJson?.peerDependencies?.['vue-query'];
  const hasVueQueryV4 =
    packageJson?.dependencies?.['@tanstack/vue-query'] ??
    packageJson?.devDependencies?.['@tanstack/vue-query'] ??
    packageJson?.peerDependencies?.['@tanstack/vue-query'];

  return !!hasVueQuery && !hasVueQueryV4;
};

export const getVueQueryDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator,
  hasParamsSerializerOptions,
  packageJson,
  httpClient,
) => {
  const hasVueQueryV3 = isVueQueryV3(packageJson);

  return [
    ...getHttpClientDependencies(hasGlobalMutator, httpClient),
    ...(hasParamsSerializerOptions ? PARAMS_SERIALIZER_DEPENDENCIES : []),
    ...(hasVueQueryV3 ? VUE_QUERY_DEPENDENCIES_V3 : VUE_QUERY_DEPENDENCIES),
  ];
};

export const getSolidQueryDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator: boolean,
  hasParamsSerializerOptions: boolean,
  packageJson,
  httpClient?: OutputHttpClient,
) => {
  return [
    ...getHttpClientDependencies(hasGlobalMutator, httpClient),
    ...(hasParamsSerializerOptions ? PARAMS_SERIALIZER_DEPENDENCIES : []),
    ...getSolidQueryImports(
      isSolidQueryWithUsePrefix(packageJson) ? 'use' : 'create',
      isSolidQueryWithRenamedOptionsTypes(packageJson),
      isSolid2(packageJson),
    ),
  ];
};

/** The one line that needs Angular's `QueryClient` at runtime. */
const QUERY_CLIENT_INJECTION = 'inject(QueryClient)';

export const getAngularQueryDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator: boolean,
  hasParamsSerializerOptions: boolean,
  packageJson,
  httpClient?: OutputHttpClient,
  hasTagsMutator?: boolean,
  override?: NormalizedOverrideOutput,
  implementation?: string,
) => {
  // Always use Angular HTTP dependencies for Angular httpClient
  // Previously skipped for mutators, but we now inject http everywhere
  const useAngularHttp = httpClient === OutputHttpClient.ANGULAR;
  const useAxios = !hasGlobalMutator && httpClient === OutputHttpClient.AXIOS;

  return [
    ...(useAngularHttp ? ANGULAR_HTTP_DEPENDENCIES : []),
    ...(useAxios ? AXIOS_DEPENDENCIES : []),
    ...(hasParamsSerializerOptions ? PARAMS_SERIALIZER_DEPENDENCIES : []),
    ...getAngularQueryImports(
      implementation?.includes(QUERY_CLIENT_INJECTION) ?? false,
      getAngularQueryPackageName(packageJson),
    ),
  ];
};

export const isQueryV5 = (
  packageJson: PackageJson | undefined,
  queryClient:
    | 'react-query'
    | 'vue-query'
    | 'svelte-query'
    | 'angular-query'
    | 'solid-query',
) => {
  // Angular Query is v5 only
  if (queryClient === 'angular-query') {
    return true;
  }

  return isQueryVersionAtLeast(packageJson, queryClient, '5.0.0');
};

const isQueryV6 = (
  packageJson: PackageJson | undefined,
  queryClient: 'react-query' | 'vue-query' | 'svelte-query' | 'solid-query',
) => {
  return isQueryVersionAtLeast(packageJson, queryClient, '6.0.0');
};

export const isQueryV5WithDataTagError = (
  packageJson: PackageJson | undefined,
  queryClient:
    | 'react-query'
    | 'vue-query'
    | 'svelte-query'
    | 'angular-query'
    | 'solid-query',
) => {
  // Angular Query is v5 only and supports DataTag
  if (queryClient === 'angular-query') {
    return true;
  }

  return isQueryVersionAtLeast(packageJson, queryClient, '5.62.0');
};

export const isQueryV5WithRequiredContextOnSuccess = (
  packageJson: PackageJson | undefined,
  queryClient:
    | 'react-query'
    | 'vue-query'
    | 'svelte-query'
    | 'angular-query'
    | 'solid-query',
) => {
  return isQueryVersionAtLeast(packageJson, queryClient, '5.14.1');
};

/**
 * 5.89.0 renamed the `onSuccess` mutation context parameter to `onMutateResult`
 * and, unlike the `context: TContext` it replaced, declared it
 * `TOnMutateResult | undefined`. 5.90.2 narrowed it back to `TOnMutateResult`,
 * so only 5.89.0 and 5.90.1 want the widened parameter — generating it for
 * 5.90.2+ makes the handler unable to forward `onMutateResult` to the caller's
 * own `onSuccess`, and generating the narrow one for 5.89.0 makes the handler
 * unassignable to `onSuccess` at all (TS2322). See #4180.
 *
 * `compareVersions` answers `true` for a version it cannot resolve (`latest`,
 * `catalog:`, `*`), so both bounds agreeing on `true` lands on the current,
 * narrow shape rather than on the two-release window.
 */
export const isQueryV5WithOptionalOnMutateResult = (
  packageJson: PackageJson | undefined,
  queryClient:
    | 'react-query'
    | 'vue-query'
    | 'svelte-query'
    | 'angular-query'
    | 'solid-query',
) => {
  return (
    isQueryVersionAtLeast(packageJson, queryClient, '5.89.0') &&
    !isQueryVersionAtLeast(packageJson, queryClient, '5.90.2')
  );
};

export const isQueryV5WithMutationContextOnSuccess = (
  packageJson: PackageJson | undefined,
  queryClient:
    | 'react-query'
    | 'vue-query'
    | 'svelte-query'
    | 'angular-query'
    | 'solid-query',
) => {
  return isQueryVersionAtLeast(packageJson, queryClient, '5.89.0');
};

export const isQueryV5WithInfiniteQueryOptionsError = (
  packageJson: PackageJson | undefined,
  queryClient:
    | 'react-query'
    | 'vue-query'
    | 'svelte-query'
    | 'angular-query'
    | 'solid-query',
) => {
  // Angular Query is v5 only and supports infinite query options
  if (queryClient === 'angular-query') {
    return true;
  }

  return isQueryVersionAtLeast(packageJson, queryClient, '5.80.0');
};

/**
 * Query Core 5.102.0 added `queryClient.query()` / `queryClient.infiniteQuery()`
 * and deprecated `prefetchQuery` / `prefetchInfiniteQuery` in their favor.
 * Svelte Query is versioned separately and first ships that core in 6.1.39.
 */
export const isQueryV5WithQueryMethod = (
  packageJson: PackageJson | undefined,
  queryClient:
    | 'react-query'
    | 'vue-query'
    | 'svelte-query'
    | 'angular-query'
    | 'solid-query',
) => {
  return isQueryVersionAtLeast(
    packageJson,
    queryClient,
    queryClient === 'svelte-query' ? '6.1.39' : '5.102.0',
  );
};

/**
 * Query Core 5.86.0 gave `experimental_streamedQuery` its `streamFn` option;
 * earlier releases export the same helper with an incompatible signature.
 * `false` for Angular Query, whose requests always go through `HttpClient`, and
 * for a client without a TanStack Query adapter.
 */
export const isQueryV5WithStreamedQuery = (
  packageJson: PackageJson | undefined,
  outputClient: OutputClient | OutputClientFunc,
) =>
  isString(outputClient) &&
  Object.hasOwn(QUERY_PACKAGES, outputClient) &&
  isQueryVersionAtLeast(packageJson, outputClient as QueryClient, '5.86.0');

/**
 * Whether a suspense hook of a streamed query shows entries while the stream is
 * open. Before Query Core 5.102.0, `fetchOptimistic` resolved only once the
 * stream ended. Only React Query has suspense hooks; the other clients generate
 * a plain query for them.
 */
export const isQueryV5WithStreamedSuspense = (
  packageJson: PackageJson | undefined,
  outputClient: OutputClient | OutputClientFunc,
) =>
  outputClient !== 'react-query' ||
  isQueryVersionAtLeast(packageJson, 'react-query', '5.102.0');

export const isSolidQueryWithUsePrefix = (
  packageJson: PackageJson | undefined,
) => {
  // https://github.com/TanStack/query/blob/v5.71.5/packages/solid-query/src/index.ts
  return isQueryVersionAtLeast(packageJson, 'solid-query', '5.71.5');
};

/**
 * `@tanstack/angular-query-experimental` added `skipToken` in 5.28.0;
 * `@tanstack/angular-query` has exported it since its first release (5.108.0).
 */
export const isAngularQueryWithSkipToken = (
  packageJson: PackageJson | undefined,
) => isQueryVersionAtLeast(packageJson, 'angular-query', '5.28.0');

/**
 * Solid Query renamed its plain options interfaces in v5.100.6, dropping the
 * `Solid` prefix:
 *   - `SolidQueryOptions` → `QueryOptions`
 *   - `SolidInfiniteQueryOptions` → `InfiniteQueryOptions`
 *   - `SolidMutationOptions` → `MutationOptions`
 *
 * The Accessor wrappers `UseQueryOptions` / `UseInfiniteQueryOptions` /
 * `UseMutationOptions` keep the same names but reference the renamed
 * interfaces internally.
 *
 * https://github.com/TanStack/query/commit/<rename-commit>
 */
export const isSolidQueryWithRenamedOptionsTypes = (
  packageJson: PackageJson | undefined,
) => {
  return isQueryVersionAtLeast(packageJson, 'solid-query', '5.100.6');
};

// Solid 2 renamed `mergeProps` to `merge`; its prereleases already use `merge`.
const isSolid2 = (packageJson: PackageJson | undefined) =>
  hasPackageVersionAtLeast(packageJson, 'solid-js', '2.0.0-0') === true;

const QUERY_PACKAGES = {
  'react-query': '@tanstack/react-query',
  'vue-query': '@tanstack/vue-query',
  'svelte-query': '@tanstack/svelte-query',
  'solid-query': '@tanstack/solid-query',
} as const;

type QueryClient = keyof typeof QUERY_PACKAGES | 'angular-query';

export const getPackageByQueryClient = (
  packageJson: PackageJson | undefined,
  queryClient: QueryClient,
) =>
  getPackageVersion(
    packageJson,
    queryClient === 'angular-query'
      ? getAngularQueryPackageName(packageJson)
      : QUERY_PACKAGES[queryClient],
  );

// Whether the declared or installed version of the query client, without its
// prerelease suffix, is at least `minimum`; `false` when it names none.
const isQueryVersionAtLeast = (
  packageJson: PackageJson | undefined,
  queryClient: QueryClient,
  minimum: string,
) => {
  const raw = getPackageByQueryClient(packageJson, queryClient);
  if (!raw) return false;
  const unwrapped = raw.match(/^npm:(?:@[^/]+\/)?[^@]+@(.+)$/)?.[1] ?? raw;
  const version = unwrapped.split('-')[0];
  return !!version && compareVersions(version, minimum);
};
