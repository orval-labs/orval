import {
  camel,
  type GeneratorMutator,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  type GetterProps,
  GetterPropType,
  type InfiniteQueryParamLocation,
  OutputClient,
  OutputHttpClient,
  toObjectString,
} from '@orval/core';

import { getJsonResponses, getResponseAccept } from '../accept';
import {
  getAngularHookOptions,
  getAngularRequestOptionsHeader,
  resolveAngularRequestOptions,
  getAngularMutationOptionsStatement,
  getAngularMutationRequestArguments,
  getAngularQueryRequestArguments,
  getAngularRequestType,
  requiresAngularRequestOptions,
} from '../angular-request-options';
import {
  generateAngularHttpRequestFunction,
  getHookOptions,
  getHooksOptionImplementation,
  getMutationRequestArgs,
  getQueryArgumentsRequestType,
  getQueryOptions,
} from '../client';
import type {
  FrameworkAdapterConfig,
  MutationHookBodyContext,
  MutationReturnTypeContext,
  PrefetchContext,
  QueryInitContext,
  QueryInvocationContext,
  QueryReturnStatementContext,
  QueryReturnTypeContext,
} from '../framework-adapter';
import { getQueryOptionsDefinition, QueryType } from '../query-options';
import {
  getInfinitePageParamMerge,
  getPrefetchCall,
  getQueryTypeForFramework,
  isInfinitePageParamProp,
} from '../utils';

// A mutator can send the requests of another `httpClient`. Its options are those
// of the shared helpers.
const usesHttpClient = ({ httpClient }: { httpClient: OutputHttpClient }) =>
  httpClient === OutputHttpClient.ANGULAR;

export const angularRequestOptions = {
  header: getAngularRequestOptionsHeader,
  resolve: resolveAngularRequestOptions,
};

export const createAngularAdapter = ({
  hasQueryV5,
  hasQueryV5WithDataTagError,
  hasQueryV5WithInfiniteQueryOptionsError,
  hasQueryV5WithMutationContextOnSuccess,
  hasQueryV5WithOptionalOnMutateResult,
  hasQueryV5WithRequiredContextOnSuccess,
  hasQueryV5WithQueryMethod,
}: {
  hasQueryV5: boolean;
  hasQueryV5WithDataTagError: boolean;
  hasQueryV5WithInfiniteQueryOptionsError: boolean;
  hasQueryV5WithMutationContextOnSuccess: boolean;
  hasQueryV5WithOptionalOnMutateResult: boolean;
  hasQueryV5WithRequiredContextOnSuccess: boolean;
  hasQueryV5WithQueryMethod: boolean;
}): FrameworkAdapterConfig => {
  const prefix = 'Create';

  return {
    outputClient: OutputClient.ANGULAR_QUERY,
    hookPrefix: 'inject',
    isAngularHttp: true,
    hasQueryV5,
    hasQueryV5WithDataTagError,
    hasQueryV5WithInfiniteQueryOptionsError,
    hasQueryV5WithMutationContextOnSuccess,
    hasQueryV5WithOptionalOnMutateResult,
    hasQueryV5WithRequiredContextOnSuccess,
    hasQueryV5WithQueryMethod,

    getHookPropsDefinitions(props: GetterProps): string {
      // Angular: allow params to be a getter function for reactive signal support
      return toObjectString(
        props.map((prop) => {
          const getterType = prop.definition.replace(
            /^(\w+)(\??): (.+)$/,
            (
              _match: string,
              name: string,
              optional: string,
              type: string,
            ): string =>
              `${name}${optional}: ${type} | (() => ${type.replace(' | undefined', '')}${optional ? ' | undefined' : ''})`,
          );
          return { ...prop, definition: getterType };
        }),
        'definition',
      );
    },

    getHttpFunctionQueryProps(
      queryProperties: string,
      _httpClient: OutputHttpClient,
      hasMutator: boolean,
    ): string {
      // Prefix with http since request functions take HttpClient as first param
      // Skip when custom mutator is used
      if (!hasMutator) {
        return queryProperties ? `http, ${queryProperties}` : 'http';
      }
      return queryProperties;
    },

    getInfiniteQueryHttpProps(
      props: GetterProps,
      queryParam: string,
      _httpClient: OutputHttpClient,
      hasMutator: boolean,
      location: InfiniteQueryParamLocation,
      isExactOptionalPropertyTypes = false,
    ): string {
      let result = props
        .map((param) => {
          if (param.type === GetterPropType.NAMED_PATH_PARAMS)
            return param.destructured;
          return isInfinitePageParamProp(param, location)
            ? getInfinitePageParamMerge(
                param.name,
                queryParam,
                isExactOptionalPropertyTypes,
              )
            : param.name;
        })
        .join(',');

      // Prefix with http for infinite queries
      // Skip when custom mutator is used
      if (!hasMutator) {
        result = result ? `http, ${result}` : 'http';
      }

      return result;
    },

    getHttpFirstParam(mutator?: GeneratorMutator): string {
      if (!mutator || mutator.hasSecondArg) {
        return 'http: HttpClient, ';
      }
      return '';
    },

    getMutationHttpPrefix(mutator?: GeneratorMutator): string {
      if (!mutator) {
        return 'http, ';
      }
      return '';
    },

    getResponseAccept,

    getDateResponses: (verbOptions, context) =>
      getJsonResponses(verbOptions, context)?.map(
        ({ response }) => response,
      ) ?? [verbOptions.response],

    requiresRequestOptions: (context) =>
      usesHttpClient(context) &&
      requiresAngularRequestOptions(context.mutator, context.isRequestOptions),

    getHookOptions: (context) =>
      usesHttpClient(context)
        ? getAngularHookOptions(context)
        : getHookOptions(context),

    getQueryRequestArguments: (context) =>
      usesHttpClient(context)
        ? getAngularQueryRequestArguments(context)
        : getQueryOptions(context),

    getMutationOptionsStatement: (context) =>
      usesHttpClient(context)
        ? getAngularMutationOptionsStatement(context)
        : getHooksOptionImplementation(
            context.isRequestOptions,
            context.httpClient,
            context.mutationKeyFnName,
            context.mutator,
          ),

    getMutationRequestArguments: (context) =>
      usesHttpClient(context)
        ? getAngularMutationRequestArguments(context)
        : getMutationRequestArgs(
            context.isRequestOptions,
            context.httpClient,
            context.mutator,
          ),

    getQueryReturnType({ type }: QueryReturnTypeContext): string {
      if (type !== QueryType.INFINITE && type !== QueryType.SUSPENSE_INFINITE) {
        return `CreateQueryResult<TData, TError>`;
      }
      return `CreateInfiniteQueryResult<TData, TError>`;
    },

    getMutationReturnType({
      dataType,
      variableType,
    }: MutationReturnTypeContext): string {
      return `: CreateMutationResult<
        Awaited<ReturnType<${dataType}>>,
        TError,
        ${variableType},
        TContext
      >`;
    },

    getQueryReturnStatement({
      queryResultVarName,
    }: QueryReturnStatementContext): string {
      return `return ${queryResultVarName};`;
    },

    shouldAnnotateQueryKey(): boolean {
      // Angular skips DataTag annotation
      return false;
    },

    generateQueryInit({ mutator }: QueryInitContext): string {
      // Angular: inject HttpClient if needed, no queryOptions assignment
      if (!mutator || mutator.hasSecondArg) {
        return `const http = inject(HttpClient);`;
      }
      return '';
    },

    generateQueryInvocationArgs({
      props,
      queryOptionsFnName,
      isRequestOptions,
      mutator,
    }: QueryInvocationContext): string {
      const args = [
        ...(!mutator || mutator.hasSecondArg ? ['http'] : []),
        ...props.map((p) => `_${p.name}`),
        '_options',
      ];
      // Angular: () => { resolve getters; return options(http, ...); }
      return `() => {${
        props.length > 0
          ? `
    // Resolve params if getter function (for signal reactivity)
    ${props.map((p) => `const _${p.name} = typeof ${p.name} === 'function' ? ${p.name}() : ${p.name};`).join('\n    ')}`
          : ''
      }
    // Resolve options if getter function (for signal reactivity)
    const _options = typeof ${isRequestOptions ? 'options' : 'queryOptions'} === 'function' ? ${isRequestOptions ? 'options' : 'queryOptions'}() : ${isRequestOptions ? 'options' : 'queryOptions'};
    return ${queryOptionsFnName}(${args.join(', ')});
  }`;
    },

    getOptionalQueryClientArgument(): string {
      // Angular never has optional queryClient argument (it injects it)
      return '';
    },

    getQueryOptionsDefinitionPrefix(): string {
      return prefix;
    },

    generateQueryArguments({
      operationName,
      definitions,
      mutationVariablesType,
      mutator,
      isRequestOptions,
      type,
      pageParamType,
      initialData,
      httpClient,
      lockedRequestOptions,
      reservedSchemaNames,
      forQueryOptions = false,
      hasInvalidation,
      useRuntimeFetcher,
      acceptType,
      partialTypeName,
    }): string {
      const definition = getQueryOptionsDefinition({
        operationName,
        mutator,
        definitions,
        mutationVariablesType,
        type,
        prefix,
        hasQueryV5,
        hasQueryV5WithInfiniteQueryOptionsError,
        pageParamType,
        isReturnType: false,
        initialData,
        partialTypeName,
      });

      // For Angular inject* functions (not the *Options factories), allow options
      // to be a getter for reactivity.
      const withGetter = (optionsType: string) =>
        forQueryOptions
          ? optionsType
          : `${optionsType} | (() => ${optionsType})`;

      if (!isRequestOptions) {
        return `${type ? 'queryOptions' : 'mutationOptions'}${
          initialData === 'defined' ? '' : '?'
        }: ${withGetter(definition)}`;
      }

      const requestType = usesHttpClient({ httpClient })
        ? getAngularRequestType(
            mutator,
            lockedRequestOptions,
            reservedSchemaNames,
          )
        : getQueryArgumentsRequestType(httpClient, mutator, useRuntimeFetcher);
      const isQueryRequired = initialData === 'defined';
      const skipInvalidationProp =
        !type && hasInvalidation ? 'skipInvalidation?: boolean, ' : '';
      const optionsType = `{ ${
        type ? 'query' : 'mutation'
      }${isQueryRequired ? '' : '?'}:${definition}, ${skipInvalidationProp}${requestType}${acceptType ? `, accept?: ${acceptType}` : ''}}`;

      const isOptionsRequired =
        isQueryRequired ||
        (usesHttpClient({ httpClient }) &&
          requiresAngularRequestOptions(mutator, isRequestOptions));
      return `options${isOptionsRequired ? '' : '?'}: ${withGetter(optionsType)}\n`;
    },

    generateMutationImplementation({
      mutationOptionsFnName,
      hasInvalidation,
      isRequestOptions,
    }): string {
      return `${mutationOptionsFnName}(${hasInvalidation ? `queryClient, ` : ''}${
        isRequestOptions ? 'options' : 'mutationOptions'
      })`;
    },

    supportsMutationInvalidation(): boolean {
      return true;
    },

    generateMutationHookBody({
      operationPrefix,
      mutationOptionsFnName,
      mutationOptionsVarName,
      isRequestOptions,
      mutator,
      hasInvalidation,
    }: MutationHookBodyContext): string {
      const injectsHttp = !mutator || mutator.hasSecondArg;
      const optionsName = isRequestOptions ? 'options' : 'mutationOptions';
      const getMutationOptions = (options: string) =>
        `${mutationOptionsFnName}(${injectsHttp ? 'http, ' : ''}${hasInvalidation ? 'queryClient, ' : ''}${options})`;

      // A getter is resolved inside the callback so that signals update the
      // options. An object is still evaluated only once.
      return `${injectsHttp ? '      const http = inject(HttpClient);\n' : ''}${hasInvalidation ? '      const queryClient = inject(QueryClient);\n' : ''}      if (typeof ${optionsName} === 'function') {
        return ${operationPrefix}Mutation(() => ${getMutationOptions(`${optionsName}()`)});
      }
      const ${mutationOptionsVarName} = ${getMutationOptions(optionsName)};

      return ${operationPrefix}Mutation(() => ${mutationOptionsVarName});`;
    },

    getQueryType(type: string): string {
      return getQueryTypeForFramework(type);
    },

    generateRequestFunction(
      verbOptions: GeneratorVerbOptions,
      options: GeneratorOptions,
    ): string {
      return generateAngularHttpRequestFunction(verbOptions, options);
    },

    generatePrefetch({
      usePrefetch,
      type,
      useQuery,
      useInfinite,
      operationName,
      mutator,
      doc,
      queryProps,
      dataType,
      errorType,
      queryArguments,
      queryOptionsVarName,
      queryOptionsFnName,
      queryProperties,
      isRequestOptions,
      hasQueryV5WithQueryMethod,
      promiseTypeName,
    }: PrefetchContext): string {
      const shouldGeneratePrefetch =
        usePrefetch &&
        (type === QueryType.QUERY ||
          type === QueryType.INFINITE ||
          (type === QueryType.SUSPENSE_QUERY && !useQuery) ||
          (type === QueryType.SUSPENSE_INFINITE && !useInfinite));

      if (!shouldGeneratePrefetch) {
        return '';
      }

      const prefetchType =
        type === QueryType.QUERY || type === QueryType.SUSPENSE_QUERY
          ? 'query'
          : 'infinite-query';
      const prefetchCall = getPrefetchCall(
        prefetchType,
        queryOptionsVarName,
        hasQueryV5WithQueryMethod,
      );
      const prefetchVarName = camel(
        `prefetch-${operationName}-${prefetchType}`,
      );

      // Angular: plain async function with http param (no React hooks like useQueryClient/useCallback)
      const httpParam =
        !mutator || mutator.hasSecondArg ? 'http: HttpClient, ' : '';
      return `${doc}export const ${prefetchVarName} = async <TData = Awaited<ReturnType<${dataType}>>, TError = ${errorType}>(\n queryClient: QueryClient, ${httpParam}${queryProps} ${queryArguments}\n  ): ${promiseTypeName}<QueryClient> => {

  const ${queryOptionsVarName} = ${queryOptionsFnName}(${!mutator || mutator.hasSecondArg ? 'http, ' : ''}${queryProperties}${
    queryProperties ? ',' : ''
  }${isRequestOptions ? 'options' : 'queryOptions'})

  if (${queryOptionsVarName}.enabled === false) {
    return queryClient;
  }

  await ${prefetchCall};

  return queryClient;
}\n`;
    },
  };
};
