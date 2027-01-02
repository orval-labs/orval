import type {
  ContextSpec,
  GeneratorMutator,
  GeneratorOptions,
  GeneratorVerbOptions,
  GetterResponse,
  GetterParams,
  GetterProp,
  GetterProps,
  InfiniteQueryParamLocation,
  InvalidateTargetParam,
  OutputClient,
  OutputHttpClient,
} from '@orval/core';

import type { ResponseAccept } from './accept';
import type { QueryType } from './query-options';

// --- Context types for adapter methods ---

export interface QueryReturnTypeContext {
  type: (typeof QueryType)[keyof typeof QueryType];
  isMutatorHook?: boolean;
  operationName: string;
  queryKeyDataType: string;
  hasQueryV5: boolean;
  hasQueryV5WithDataTagError: boolean;
  isInitialDataDefined?: boolean;
}

export interface MutationReturnTypeContext {
  dataType: string;
  variableType: string;
}

export interface QueryReturnStatementContext {
  hasQueryV5: boolean;
  hasQueryV5WithDataTagError: boolean;
  queryKeyDataType: string;
  queryResultVarName: string;
  queryOptionsVarName: string;
}

export interface QueryInitContext {
  props: GetterProps;
  queryOptionsFnName: string;
  queryOptionsVarName: string;
  queryProperties: string;
  isRequestOptions: boolean;
  mutator?: GeneratorMutator;
}

export interface QueryInvocationContext {
  props: GetterProps;
  queryOptionsFnName: string;
  queryProperties: string;
  isRequestOptions: boolean;
  mutator?: GeneratorMutator;
  operationPrefix: string;
  type: (typeof QueryType)[keyof typeof QueryType];
  queryOptionsVarName: string;
  queryOptionsType: string;
  optionalQueryClientArgument: string;
}

interface InvalidateTarget {
  query: string;
  params?: InvalidateTargetParam[] | Record<string, InvalidateTargetParam>;
  invalidateMode: 'invalidate' | 'reset';
}

export interface MutationOnSuccessContext {
  operationName: string;
  definitions: string;
  /** Named alias for the mutation variables, when the generator emitted one. */
  mutationVariablesType?: string;
  isRequestOptions: boolean;
  /** Folds every target into one `queryClient` call per method. */
  generateInvalidateCalls: (targets: InvalidateTarget[]) => string;
  uniqueInvalidates: InvalidateTarget[];
  /** See `getGlobalTypeNames`. */
  promiseTypeName: string;
}

export interface MutationHookBodyContext {
  operationPrefix: string;
  mutationOptionsFnName: string;
  mutationImplementation: string;
  mutationOptionsVarName: string;
  isRequestOptions: boolean;
  mutator?: GeneratorMutator;
  hasInvalidation: boolean;
  optionalQueryClientArgument: string;
}

export interface RequestOptionsContext {
  isRequestOptions: boolean;
  httpClient: OutputHttpClient;
  mutator?: GeneratorMutator;
  useRuntimeFetcher?: boolean;
  /** The names of the operation's parameters, which share the hook's scope. */
  propNames?: readonly string[];
}

export interface QueryHookOptionsContext extends RequestOptionsContext {
  hasSignal: boolean;
}

export interface QueryRequestArgumentsContext extends RequestOptionsContext {
  isExactOptionalPropertyTypes: boolean;
  hasSignal: boolean;
  /** Whether the API has a param named `signal`. */
  hasSignalParam?: boolean;
  /** The shared runtime takes the fetcher as `options.fetch`. */
  fetcherInOptions?: boolean;
  /** The media type for an operation that can pick one of several. */
  acceptExpression?: string;
}

export interface MutationOptionsStatementContext extends RequestOptionsContext {
  mutationKeyFnName: string;
}

export interface MutationRequestArgumentsContext extends RequestOptionsContext {
  fetcherInOptions?: boolean;
  /** Whether the hook takes an `accept` option. */
  hasAccept: boolean;
}

/**
 * FrameworkAdapter encapsulates all framework-specific behavior for the query generator.
 * Each framework (React, Vue, Angular, Svelte, Solid) implements this interface.
 * The shared generators call adapter methods instead of using if/else branches.
 */
export interface FrameworkAdapter {
  // --- Identity ---
  readonly outputClient: OutputClient;
  /** 'use' | 'inject' | 'create' */
  readonly hookPrefix: string;
  /** Whether the Angular HttpClient is used (Angular adapter only) */
  readonly isAngularHttp: boolean;

  // --- Feature Flags (resolved from packageJson + config) ---
  readonly hasQueryV5: boolean;
  readonly hasQueryV5WithDataTagError: boolean;
  readonly hasQueryV5WithInfiniteQueryOptionsError: boolean;
  readonly hasQueryV5WithMutationContextOnSuccess: boolean;
  readonly hasQueryV5WithOptionalOnMutateResult: boolean;
  readonly hasQueryV5WithRequiredContextOnSuccess: boolean;
  readonly hasQueryV5WithQueryMethod: boolean;

  // --- Props Transformation ---
  /** Vue: wraps with MaybeRef. Others: identity. */
  transformProps(props: GetterProps): GetterProps;

  /**
   * Get prop definitions for the hook function signature.
   * Angular: getter types (T | (() => T)). Svelte v6: accessor () => types.
   * Solid: `MaybeAccessor<T>`. Others: standard.
   *
   * `field` picks which prop string to render: the hook implementation uses
   * `implementation` (keeps default values), the overload signatures use
   * `definition` (overloads cannot declare defaults).
   */
  getHookPropsDefinitions(
    props: GetterProps,
    field?: 'definition' | 'implementation',
  ): string;

  /**
   * Wraps the type of the hook's trailing query `options` parameter (hook and
   * overload signatures only, never the options factory or prefetch helpers).
   * Solid: `MaybeAccessor<…>` so the options can be a signal. Others: unset.
   */
  wrapHookQueryOptionsType?(optionsType: string): string;

  // --- Named Path Params ---
  /** Whether named path params should be destructured (true for all except Vue) */
  shouldDestructureNamedPathParams(): boolean;

  // --- HTTP Function Props ---
  /** Transform query properties for the HTTP function call (Vue: unref, Angular: prefix http) */
  getHttpFunctionQueryProps(
    queryProperties: string,
    httpClient: OutputHttpClient,
    hasMutator: boolean,
  ): string;

  /** Build HTTP function props for infinite queries with pageParam substitution */
  getInfiniteQueryHttpProps(
    props: GetterProps,
    queryParam: string,
    httpClient: OutputHttpClient,
    hasMutator: boolean,
    /** Which prop receives `pageParam`: `params` (query) or the body. */
    location: InfiniteQueryParamLocation,
    /** Guard the merge so it never sets the key to `undefined` (#4223). */
    isExactOptionalPropertyTypes?: boolean,
  ): string;

  /** Angular: 'http: HttpClient, ' when isAngularHttp && (!mutator || mutator.hasSecondArg). Others: '' */
  getHttpFirstParam(mutator?: GeneratorMutator): string;

  /** Angular: 'http, ' when isAngularHttp && !mutator. Others: '' */
  getMutationHttpPrefix(mutator?: GeneratorMutator): string;

  /**
   * How the operation picks one of several success media types, for an adapter
   * whose hooks take an `accept` option. Angular only.
   */
  getResponseAccept?(
    verbOptions: GeneratorVerbOptions,
    context: ContextSpec,
  ): ResponseAccept | undefined;

  /**
   * The responses that get a date deserializer. Default: the whole response.
   * Angular: one for each JSON schema when there are several media types.
   */
  getDateResponses(
    verbOptions: GeneratorVerbOptions,
    context: ContextSpec,
  ): GetterResponse[];

  // --- Request Options ---
  /** Whether the `options` of a hook hold a required request option. */
  requiresRequestOptions(context: RequestOptionsContext): boolean;

  /** The statement at the top of a query options factory that splits `options`. */
  getHookOptions(context: QueryHookOptionsContext): string;

  /** The last arguments with which `queryFn` calls the request function. */
  getQueryRequestArguments(context: QueryRequestArgumentsContext): string;

  /** The statement at the top of a mutation options factory that splits `options`. */
  getMutationOptionsStatement(context: MutationOptionsStatementContext): string;

  /** The last arguments with which `mutationFn` calls the request function. */
  getMutationRequestArguments(context: MutationRequestArgumentsContext): string;

  // --- Return Types ---
  getQueryReturnType(context: QueryReturnTypeContext): string;
  getMutationReturnType(context: MutationReturnTypeContext): string;
  getQueryReturnStatement(context: QueryReturnStatementContext): string;

  // --- Query Key ---
  /** Vue: uses getRouteAsArray for reactivity. Others: template literal string. */
  getQueryKeyRouteString(route: string, shouldSplitQueryKey: boolean): string;

  /** Vue/Angular: skip DataTag annotation on queryKey. Others: include it. */
  shouldAnnotateQueryKey(): boolean;

  /** Vue: unref all params at the top of the HTTP request fn. Others: empty string. */
  getRequestUnrefStatements(props: GetterProps): string;

  /**
   * Vue: unref named path params inside queryOptionsFn (other params stay
   * reactive for the query key). Others: empty string.
   */
  getQueryOptionsUnrefStatements(props: GetterProps): string;

  // --- Query Hook Generation ---
  /** Angular: inject(HttpClient). Svelte v6: empty. Others: queryOptions = fn(...). */
  generateQueryInit(context: QueryInitContext): string;

  /**
   * Generate the arguments passed to the query hook invocation.
   * Angular: () => { resolve getters; return options(http, ...); }
   * Svelte v6: () => optionsFn(prop1(), prop2(), options?.())
   * Others: queryOptions, queryClient
   */
  generateQueryInvocationArgs(context: QueryInvocationContext): string;

  /**
   * Suffix appended after the hook invocation for svelte v6.
   * Svelte v6: `, queryClient`. Others: empty string.
   */
  getQueryInvocationSuffix(): string;

  /** React v5 only: true to emit overload type declarations. */
  shouldGenerateOverrideTypes(): boolean;

  /** Whether to cast the query result with 'as returnType'. Solid Query needs this to be false for proper type inference. */
  shouldCastQueryResult?(): boolean;

  /** Whether to cast the query options return type. Solid Query needs this to be false for proper initialData discrimination. */
  shouldCastQueryOptions?(): boolean;

  /** Query types whose standalone options function should return through the TanStack Query `queryOptions()` builder before preserving the suspense return contract, so the value is structurally checked and `useSuspenseQueries` accepts it. Only honoured on v5+, where the builder exists. See #1788. */
  getQueryOptionsHelperTypes?(): readonly (typeof QueryType)[keyof typeof QueryType][];

  /**
   * Declares which `options.query` keys the caller must supply (`require`) and
   * which are dropped from the accepted type (`exclude`). A `require` key also
   * makes the `options` parameter itself mandatory.
   *
   * Return undefined to keep the default parameter. Returning only `exclude`
   * reshapes the type without requiring anything.
   *
   * Only honoured together with `getOptionsReturnTypeName`, which names the
   * interface these keys are read off.
   *
   * See packages/query/DEVELOPMENT.md, "Solid Query option types".
   */
  getUserQueryOptionsConstraint?(
    type: (typeof QueryType)[keyof typeof QueryType],
  ): { require?: readonly string[]; exclude?: readonly string[] } | undefined;

  /**
   * Names the type that `initialData` is picked off for the overload signatures.
   * Defaults to `DefinedInitialDataOptions` or `UndefinedInitialDataOptions`,
   * which are plain object types in most target libraries.
   *
   * Solid Query overrides this. Its aliases are `Accessor` function types, so
   * picking a property off one yields `{}`, and its infinite queries need
   * `DefinedInitialDataInfiniteOptions` or
   * `UndefinedInitialDataInfiniteOptions`, whose `initialData` is an
   * `InfiniteData` rather than a single page.
   */
  getInitialDataOptionsType?(context: {
    initialData: 'defined' | 'undefined';
    isInfinite: boolean;
    funcReturnType: string;
    infiniteTypeArgs: string;
  }): string;

  /** queryClient?: QueryClient vs queryClient?: () => QueryClient vs '' */
  getOptionalQueryClientArgument(hasInvalidation?: boolean): string;

  // --- Query Options ---
  /** 'Use' or 'Create' prefix for options definition types */
  getQueryOptionsDefinitionPrefix(): string;

  /**
   * Get the plain (non-Accessor) options interface name for this framework.
   *
   * Used as:
   *   - the helper function's return type for queries, infinite queries, and
   *     mutations (`isReturnType: true`), AND
   *   - the user-facing `options.mutation` parameter type
   *     (`isReturnType: false`, mutation only — issue #3365).
   *
   * Queries intentionally keep the prefix-based `Use*Options` / `Create*Options`
   * for the user-facing param: in Solid Query that aliases an `Accessor<…>`,
   * which is the shape `useQuery`'s `Undefined/DefinedInitialDataOptions`
   * overloads accept, preserving the `initialData?` discrimination at the call
   * site.
   *
   * Solid Query overrides this with `SolidQueryOptions` / `SolidMutationOptions`
   * (pre-v5.100.6) or `QueryOptions` / `MutationOptions` (v5.100.6+).
   *
   * Other adapters can leave this undefined and fall back to the prefix-based
   * default (`UseMutationOptions`, `CreateMutationOptions`, …), which IS the
   * plain options shape in their target libraries.
   */
  getOptionsReturnTypeName?(
    type: 'query' | 'infiniteQuery' | 'mutation',
  ): string | undefined;

  /** Vue: computed() for enabled. Others: direct boolean. */
  generateEnabledOption(
    params: GetterParams,
    options?: object | boolean,
  ): string;

  /** Vue: prepend `queryOptions?.queryKey ??`. Others: '' (for v4+ only). */
  getQueryKeyPrefix(): string;

  /**
   * Generate the query arguments string (options parameter).
   * Angular: options | (() => options). Svelte v6: () => options. Others: plain options.
   */
  generateQueryArguments(args: {
    operationName: string;
    definitions: string;
    /** Named alias for the mutation variables, when the generator emitted one. */
    mutationVariablesType?: string;
    mutator?: GeneratorMutator;
    isRequestOptions: boolean;
    type?: (typeof QueryType)[keyof typeof QueryType];
    /** `TPageParam` of an infinite query; see `getQueryOptionsDefinition`. */
    pageParamType?: string;
    initialData?: 'defined' | 'undefined';
    httpClient: OutputHttpClient;
    forQueryOptions?: boolean;
    hasInvalidation?: boolean;
    useRuntimeFetcher?: boolean;
    /** `override.lockedRequestOptions`: keys omitted from the caller-facing request type. */
    lockedRequestOptions?: Record<string, unknown>;
    /** See `ContextSpec.reservedSchemaNames`. */
    reservedSchemaNames?: ReadonlySet<string>;
    /** The type of the `accept` option, when the operation takes one. */
    acceptType?: string;
    /** The type of the `streamedQuery` option, for a streamed query. */
    streamedQueryType?: string;
    /** `override.query.options` — the keys already written into the literal. */
    options?: object | boolean;
    /** See `getGlobalTypeNames`. */
    partialTypeName?: string;
  }): string;

  // --- Mutation Hook Generation ---
  /** Generate the mutationOptionsFnName(...) call string for mutation hook body */
  generateMutationImplementation(context: {
    mutationOptionsFnName: string;
    hasInvalidation: boolean;
    isRequestOptions: boolean;
  }): string;

  /** Whether this framework supports mutation invalidation */
  supportsMutationInvalidation(): boolean;

  /** Framework-specific onSuccess callback signature for mutation invalidation */
  generateMutationOnSuccess(context: MutationOnSuccessContext): string;

  /**
   * Generate the mutation hook body.
   * Angular: inject(HttpClient) + inject(QueryClient) + injectMutation(() => ...)
   * Others: useQueryClient() + useMutation(...)
   */
  generateMutationHookBody(context: MutationHookBodyContext): string;

  // --- Query Type Mapping ---
  /** Angular/Svelte: map suspense types to non-suspense. React/Vue/Solid: identity. */
  getQueryType(type: (typeof QueryType)[keyof typeof QueryType]): string;

  // --- HTTP Request Function ---
  /** Generate the HTTP request function for this framework */
  generateRequestFunction(
    verbOptions: GeneratorVerbOptions,
    options: GeneratorOptions,
  ): string;

  /**
   * Wrap a hook-mutator request callback for the HTTP request function.
   * React/Solid/Svelte: memoize with `useCallback`. Vue: return the callback unchanged.
   */
  wrapHookMutatorCallback(callback: string, operationName: string): string;

  /** Map a prop to its representation in query properties (e.g., destructured for named path params or name) */
  getQueryPropertyForProp(
    prop: GetterProp,
    body: { implementation: string },
  ): string;

  /** Render the query key element holding the query params, for keys with allowlisted headers. */
  getQueryKeyParamsElement(paramsName: string): string;

  /** Render the query key element holding the body, for keys with allowlisted headers. */
  getQueryKeyBodyElement(bodyName: string): string;

  /** Render the query key element holding the allowlisted headers. */
  getQueryKeyHeadersElement(headerNames: readonly string[]): string;

  // --- Prefetch Generation ---
  /**
   * Generate the prefetch function for a query.
   * Implementations receive a PrefetchContext and return source for an
   * exported helper. The helper should accept the framework's QueryClient
   * (and HttpClient when the framework requires it) as parameters rather
   * than resolving them internally via DI/hooks.
   * React: useQueryClient + useCallback (hook mutator) or plain async (non-hook).
   * Angular: plain async function accepting QueryClient and HttpClient when needed.
   * Default: React-style (backward compatible).
   */
  generatePrefetch?(context: PrefetchContext): string;
}

export interface PrefetchContext {
  operationName: string;
  mutator?: GeneratorMutator;
  type: (typeof QueryType)[keyof typeof QueryType];
  usePrefetch?: boolean;
  useQuery?: boolean;
  useInfinite?: boolean;
  doc?: string;
  queryProps: string;
  dataType: string;
  errorType: string;
  queryArguments: string;
  queryOptionsVarName: string;
  queryOptionsFnName: string;
  queryProperties: string;
  isRequestOptions: boolean;
  hasQueryV5WithQueryMethod: boolean;
  /** See `getGlobalTypeNames`. */
  promiseTypeName: string;
}

/** Fields that have factory defaults in withDefaults(), so adapters only override what differs. */
type DefaultableFields =
  | 'isAngularHttp'
  | 'requiresRequestOptions'
  | 'getHttpFirstParam'
  | 'getMutationHttpPrefix'
  | 'getDateResponses'
  | 'getHookOptions'
  | 'getQueryRequestArguments'
  | 'getMutationOptionsStatement'
  | 'getMutationRequestArguments'
  | 'getRequestUnrefStatements'
  | 'getQueryOptionsUnrefStatements'
  | 'wrapHookMutatorCallback'
  | 'generateRequestFunction'
  | 'getQueryInvocationSuffix'
  | 'transformProps'
  | 'shouldDestructureNamedPathParams'
  | 'shouldAnnotateQueryKey'
  | 'shouldGenerateOverrideTypes'
  | 'shouldCastQueryResult'
  | 'shouldCastQueryOptions'
  | 'getHttpFunctionQueryProps'
  | 'getQueryType'
  | 'getQueryKeyPrefix'
  | 'getQueryOptionsDefinitionPrefix'
  | 'getHookPropsDefinitions'
  | 'getQueryKeyRouteString'
  | 'generateEnabledOption'
  | 'getQueryPropertyForProp'
  | 'getQueryKeyParamsElement'
  | 'getQueryKeyBodyElement'
  | 'getQueryKeyHeadersElement'
  | 'getInfiniteQueryHttpProps'
  | 'generateQueryInit'
  | 'generateQueryInvocationArgs'
  | 'getOptionalQueryClientArgument'
  | 'generateQueryArguments'
  | 'generateMutationOnSuccess';

/**
 * Adapter config type — adapters implement this. The factory fills in
 * defaults for DefaultableFields, so adapters only override what they need.
 */
export type FrameworkAdapterConfig = Omit<FrameworkAdapter, DefaultableFields> &
  Partial<Pick<FrameworkAdapter, DefaultableFields>>;
