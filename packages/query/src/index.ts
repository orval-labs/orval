import {
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientHeaderBuilder,
  generateVerbImports,
  getArrayResponseSchema,
  getSchemaLibrary,
  getSchemaNamespaceImport,
  hasSchemaImport,
  isBodylessResponse,
  isFetchBasedHttpClient,
  isPrimitiveResponseType,
  omitSuccessImports,
  mergeDeep,
  type NormalizedOutputOptions,
  OutputHttpClient,
  qualifyTemplate,
  type QueryOptions,
  resolveErrorSchemaAlias,
  rewriteImportsForResponseValidation,
  STREAMED_QUERY_HELPER_NAME,
  stripComments,
  uniqueBy,
} from '@orval/core';
import {
  generateFetchExtraFiles,
  generateSharedClient,
  getFetchResponseValidationImports,
  isSharedRuntimeStyle,
  normalizeSharedRuntimeVerbOptions,
} from '@orval/fetch';

import { getQueryHeader, getRawResponseType } from './client';
import {
  getAngularQueryDependencies,
  getReactQueryDependencies,
  getSolidQueryDependencies,
  getSvelteQueryDependencies,
  getVueQueryDependencies,
} from './dependencies';
export { resolveQueryHookKinds } from './query-generator';
export {
  allowsStreamedSuspense,
  isStreamedQueryOperation,
} from './streamed-query';
import { createFrameworkAdapter } from './frameworks';
import {
  SOLID_MAYBE_ACCESSOR,
  SOLID_RESOLVE_ACCESSOR,
} from './frameworks/solid';
import {
  generateQueryHook,
  DATE_STRUCTURAL_SHARING_HELPER,
  DATE_STRUCTURAL_SHARING_HELPER_NAME,
} from './query-generator';
import {
  createQueryClientMutatorResolver,
  type ResolvedQueryMutators,
} from './query-mutators';
import {
  STREAMED_QUERY_HELPER,
  STREAMED_QUERY_OPTIONS_HELPER,
  STREAMED_QUERY_OPTIONS_TYPE_NAME,
} from './streamed-query';
import { normalizeQueryOptions } from './utils';

export {
  getAngularQueryDependencies,
  getReactQueryDependencies,
  getSolidQueryDependencies,
  getSvelteQueryDependencies,
  getVueQueryDependencies,
} from './dependencies';

// Lazy-getter merge helper emitted once per file for the react-query client.
// It attaches `queryKey` to the hook result without spreading it (which would
// read every tracked field and over-subscribe the consumer) or mutating it
// (which react-compiler forbids). Each field is re-exposed as an own getter so
// React Query v5's per-property tracking still fires only for fields the
// consumer actually reads. See #3573.
const WITH_QUERY_KEY_HELPER = `const withQueryKey = <T extends object, K>(query: T, queryKey: K): T & { queryKey: K } => {
  const result = { queryKey } as T & { queryKey: K };
  for (const key of Object.keys(query)) {
    // The explicit queryKey always wins, matching the previous
    // \`{ ...query, queryKey }\` spread where it was set last.
    if (key === 'queryKey') continue;
    Object.defineProperty(result, key, {
      enumerable: true,
      configurable: true,
      get: () => (query as Record<string, unknown>)[key],
    });
  }
  return result;
};`;

// Emitted once per file for the solid-query client, whose hooks accept either a
// value or an accessor for each parameter and resolve it inside the tracked
// options thunk (#3195). Spelled out rather than imported: `solid-js` ships
// `Accessor` but no `MaybeAccessor`.
const SOLID_ACCESSOR_HELPER = `type ${SOLID_MAYBE_ACCESSOR}<T> = T | (() => T);

const ${SOLID_RESOLVE_ACCESSOR} = <T,>(value: ${SOLID_MAYBE_ACCESSOR}<T>): T =>
  typeof value === 'function' ? (value as () => T)() : value;`;

export const generateQueryHeader: ClientHeaderBuilder = (params) => {
  // Descriptions in generated JSDoc can mention helper names without calling them.
  const code = stripComments(params.clientImplementation);
  const needsWithQueryKey = code.includes('withQueryKey(');
  const needsSolidAccessor = code.includes(`${SOLID_RESOLVE_ACCESSOR}(`);
  const needsDateStructuralSharing = code.includes(
    `structuralSharing: ${DATE_STRUCTURAL_SHARING_HELPER_NAME},`,
  );
  const needsStreamedQuery = code.includes(`${STREAMED_QUERY_HELPER_NAME}(`);
  const needsStreamedQueryOptions = code.includes(
    `${STREAMED_QUERY_OPTIONS_TYPE_NAME}<`,
  );
  // An operation-level `requestOptions` override can reference the helper
  // even when the global default is `false` (#4388).
  const needsSecondParameter =
    (params.isRequestOptions && params.isMutator) ||
    code.includes('SecondParameter<');
  const uniqueDeclarations = uniqueBy(
    params.fileDeclarations ?? [],
    ({ name }) => name,
  );
  const fileDeclarations = uniqueDeclarations
    .map(({ exported, code }) => `${exported ? 'export ' : ''}${code}\n`)
    .join('');
  const exportedDeclarationTypes = uniqueDeclarations
    .filter(({ exported }) => exported)
    .map(({ name }) => name);

  const innerHeader = getQueryHeader(params);
  const innerImpl =
    typeof innerHeader === 'string' ? innerHeader : innerHeader.implementation;
  const innerSharedExports =
    typeof innerHeader === 'string' ? undefined : innerHeader.sharedExports;
  const sharedExports =
    exportedDeclarationTypes.length > 0
      ? {
          types: [
            ...(innerSharedExports?.types ?? []),
            ...exportedDeclarationTypes,
          ],
          values: innerSharedExports?.values ?? [],
        }
      : innerSharedExports;

  const ownImplementation = `${
    params.hasAwaitedType
      ? ''
      : `type AwaitedInput<T> = PromiseLike<T> | T;\n
      type Awaited<O> = O extends AwaitedInput<infer T> ? T : never;\n\n`
  }
${
  needsSecondParameter
    ? `type SecondParameter<T extends (...args: never) => unknown> = Parameters<T>[1];\n\n`
    : ''
}${fileDeclarations}
${innerImpl}
${needsWithQueryKey ? `${qualifyTemplate(WITH_QUERY_KEY_HELPER, params)}\n\n` : ''}${
    needsSolidAccessor ? `${SOLID_ACCESSOR_HELPER}\n\n` : ''
  }${
    needsDateStructuralSharing
      ? `${qualifyTemplate(DATE_STRUCTURAL_SHARING_HELPER, params)}\n\n`
      : ''
  }${needsStreamedQuery ? `${qualifyTemplate(STREAMED_QUERY_HELPER, params)}\n\n` : ''}${
    needsStreamedQueryOptions ? `${STREAMED_QUERY_OPTIONS_HELPER}\n\n` : ''
  }`;

  return typeof innerHeader === 'string' && !sharedExports
    ? ownImplementation
    : {
        ...(typeof innerHeader === 'string' ? {} : innerHeader),
        implementation: ownImplementation,
        ...(sharedExports ? { sharedExports } : {}),
      };
};

const generateQueryWithMutators = async (
  verbOptions: Parameters<ClientBuilder>[0],
  options: Parameters<ClientBuilder>[1],
  outputClient: Parameters<ClientBuilder>[2],
  resolvedQueryMutators?: ResolvedQueryMutators,
) => {
  const adapter = createFrameworkAdapter({
    outputClient,
    packageJson: options.context.output.packageJson,
    queryVersion: verbOptions.override.query.version,
  });

  // With the shared runtime, the fetch request function and its imports come
  // from the shared emitter; the hooks are built on top as usual.
  if (!adapter.isAngularHttp && isSharedRuntimeStyle(options.context.output)) {
    const sharedVerbOptions = normalizeSharedRuntimeVerbOptions(
      verbOptions,
      options.context.output,
    );
    const { implementation, imports } = generateSharedClient(
      sharedVerbOptions,
      options,
    );
    const {
      implementation: hookImplementation,
      imports: hookImports,
      mutators,
    } = await generateQueryHook(
      sharedVerbOptions,
      options,
      outputClient,
      adapter,
      resolvedQueryMutators,
    );
    return {
      implementation: `${implementation}\n\n${hookImplementation}`,
      imports: [...imports, ...hookImports],
      mutators,
      docComment: '',
    };
  }

  // Every non-Angular framework delegates its request function to the fetch (or
  // axios) generator, so what the response imports have to look like is that
  // generator's answer to give — `override.query.runtimeValidation` only drives
  // the Angular HttpClient pipeline built below (#4136, #4137).
  const fetchValidationImports =
    !adapter.isAngularHttp &&
    isFetchBasedHttpClient(options.context.output.httpClient)
      ? getFetchResponseValidationImports(verbOptions, options)
      : undefined;

  const isZodOutput = getSchemaLibrary(options.context.output) !== undefined;
  const responseType = verbOptions.response.definition.success;
  // A custom mutator and a text or blob body skip the generated parse, so their
  // schema imports stay type-only and need no rewrite.
  const usesAngularHttp = adapter.isAngularHttp && !verbOptions.mutator;
  const rawResponseType = usesAngularHttp
    ? getRawResponseType(
        verbOptions.response,
        adapter.getResponseAccept?.(verbOptions, options.context),
        options.context.output.override.useBrandedTypes,
      )
    : undefined;
  const validatesAngularResponse =
    usesAngularHttp &&
    !!verbOptions.override.query.runtimeValidation?.enabled &&
    !rawResponseType;
  const shouldUseRuntimeValidation =
    validatesAngularResponse &&
    isZodOutput &&
    !isPrimitiveResponseType(responseType) &&
    hasSchemaImport(verbOptions.response.imports, responseType);
  // An inline array response resolves to `Item[]`, which the exact-name check
  // above never matches: the Angular HttpClient request function validates it
  // through `zod.array(Item)`, so the element becomes the value import and
  // contributes the `Output` alias (#3718, #4106).
  const responseArraySchema =
    isZodOutput && validatesAngularResponse
      ? getArrayResponseSchema(
          verbOptions.response.imports,
          responseType,
          undefined,
          options.context.output,
        )
      : undefined;

  const validatedResponseImports = fetchValidationImports
    ? fetchValidationImports.imports
    : shouldUseRuntimeValidation
      ? rewriteImportsForResponseValidation(
          verbOptions.response.imports,
          responseType,
        )
      : responseArraySchema
        ? rewriteImportsForResponseValidation(
            verbOptions.response.imports,
            responseArraySchema.elementNames,
          )
        : undefined;

  const normalizedVerbOptions = validatedResponseImports
    ? {
        ...verbOptions,
        response: {
          ...verbOptions.response,
          imports: validatedResponseImports,
        },
      }
    : verbOptions;

  const omitsSchemaName =
    !!rawResponseType &&
    rawResponseType !== responseType &&
    verbOptions.response.types.success.some(isBodylessResponse);
  const imports = generateVerbImports(
    omitsSchemaName
      ? {
          ...normalizedVerbOptions,
          response: omitSuccessImports(normalizedVerbOptions.response),
        }
      : normalizedVerbOptions,
    resolveErrorSchemaAlias(options.context),
  );
  const functionImplementation = adapter.generateRequestFunction(
    normalizedVerbOptions,
    options,
  );
  const {
    implementation: hookImplementation,
    imports: hookImports,
    mutators,
    fileDeclarations,
  } = await generateQueryHook(
    normalizedVerbOptions,
    options,
    outputClient,
    adapter,
    resolvedQueryMutators,
  );

  const isFetchHttpClient =
    options.context.output.httpClient !== OutputHttpClient.AXIOS;

  return {
    implementation: `${functionImplementation}\n\n${hookImplementation}`,
    imports: [
      ...imports,
      ...hookImports,
      ...(responseArraySchema || fetchValidationImports?.composesZod
        ? [getSchemaNamespaceImport(options.context.output)]
        : []),
    ],
    mutators,
    fileDeclarations,
    ...(isFetchHttpClient && { docComment: '' }),
  };
};

export const generateQuery: ClientBuilder = (
  verbOptions,
  options,
  outputClient,
) => generateQueryWithMutators(verbOptions, options, outputClient);

const dependenciesBuilder: Record<
  | 'react-query'
  | 'vue-query'
  | 'svelte-query'
  | 'angular-query'
  | 'solid-query',
  ClientDependenciesBuilder
> = {
  'react-query': getReactQueryDependencies,
  'vue-query': getVueQueryDependencies,
  'svelte-query': getSvelteQueryDependencies,
  'angular-query': getAngularQueryDependencies,
  'solid-query': getSolidQueryDependencies,
};

export const builder =
  ({
    type = 'react-query',
    options: queryOptions,
    output: _output,
  }: {
    type?:
      | 'react-query'
      | 'vue-query'
      | 'svelte-query'
      | 'angular-query'
      | 'solid-query';
    options?: QueryOptions;
    output?: NormalizedOutputOptions;
  } = {}) =>
  () => {
    const queryMutatorResolver = createQueryClientMutatorResolver(queryOptions);
    const client: ClientBuilder = (verbOptions, options, outputClient) => {
      if (
        options.override.useNamedParameters &&
        (type === 'vue-query' || outputClient === 'vue-query')
      ) {
        throw new Error(
          `vue-query client does not support named parameters, and had broken reactivity previously, please set useNamedParameters to false; See for context: https://github.com/orval-labs/orval/pull/931#issuecomment-1752355686`,
        );
      }

      if (queryOptions) {
        const normalizedQueryOptions = normalizeQueryOptions(
          queryOptions,
          options.context.workspace,
        );
        // `mergeDeep` concatenates arrays, but a more specific allowlist replaces the builder's.
        const queryKeyHeaders =
          verbOptions.override.query.queryKeyHeaders ??
          normalizedQueryOptions.queryKeyHeaders;
        verbOptions.override.query = {
          ...mergeDeep(normalizedQueryOptions, verbOptions.override.query),
          queryKeyHeaders,
        };
        options.override.query = {
          ...mergeDeep(normalizedQueryOptions, verbOptions.override.query),
          queryKeyHeaders,
        };
      }
      return generateQueryWithMutators(
        verbOptions,
        options,
        outputClient,
        queryMutatorResolver.getResolvedMutators(verbOptions),
      );
    };

    return {
      client: client,
      header: generateQueryHeader,
      dependencies: dependenciesBuilder[type],
      extraFiles: generateFetchExtraFiles,
      resolveVerbOptions: queryMutatorResolver.resolveVerbOptions,
    };
  };

export default builder;
