import { OutputClient, pascal } from '@orval/core';

import type {
  FrameworkAdapterConfig,
  MutationHookBodyContext,
  MutationReturnTypeContext,
  QueryReturnStatementContext,
  QueryReturnTypeContext,
} from '../framework-adapter';
import { isSuspenseQuery, QueryType } from '../query-options';

export const createReactAdapter = ({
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
}): FrameworkAdapterConfig => ({
  outputClient: OutputClient.REACT_QUERY,
  hookPrefix: 'use',
  hasQueryV5,
  hasQueryV5WithDataTagError,
  hasQueryV5WithInfiniteQueryOptionsError,
  hasQueryV5WithMutationContextOnSuccess,
  hasQueryV5WithOptionalOnMutateResult,
  hasQueryV5WithRequiredContextOnSuccess,
  hasQueryV5WithQueryMethod,

  getQueryReturnType({
    type,
    isInitialDataDefined,
    queryKeyDataType,
  }: QueryReturnTypeContext): string {
    return ` ${
      isInitialDataDefined && !isSuspenseQuery(type) ? 'Defined' : ''
    }Use${pascal(type)}Result<TData, TError> & { queryKey: ${hasQueryV5 ? `DataTag<QueryKey, ${queryKeyDataType}${hasQueryV5WithDataTagError ? ', TError' : ''}>` : 'QueryKey'} }`;
  },

  getMutationReturnType({
    dataType,
    variableType,
  }: MutationReturnTypeContext): string {
    return `: UseMutationResult<
        Awaited<ReturnType<${dataType}>>,
        TError,
        ${variableType},
        TContext
      >`;
  },

  getQueryReturnStatement({
    queryResultVarName,
    queryOptionsVarName,
  }: QueryReturnStatementContext): string {
    // Spreading the tracked query result reads every field, subscribing the
    // consumer to all of them and defeating React Query v5's per-property
    // render optimization (it also trips @tanstack/query/no-rest-destructuring).
    // withQueryKey re-exposes the fields as lazy getters so tracking is
    // preserved, without mutating the hook result (react-compiler safe). The
    // helper is emitted once per file by generateQueryHeader. See #3573.
    return `return withQueryKey(${queryResultVarName}, ${queryOptionsVarName}.queryKey);`;
  },

  shouldGenerateOverrideTypes(): boolean {
    return hasQueryV5;
  },

  getQueryOptionsHelperTypes(): readonly (typeof QueryType)[keyof typeof QueryType][] {
    // Suspense infinite stays on the cast: the user `Partial<…>` override
    // spread makes `getNextPageParam` optional, which `infiniteQueryOptions()`
    // rejects (it requires the callback). See #1788.
    return [QueryType.SUSPENSE_QUERY];
  },

  generateMutationImplementation({
    mutationOptionsFnName,
    hasInvalidation,
    isRequestOptions,
  }): string {
    return `${mutationOptionsFnName}(${hasInvalidation ? `queryClient ?? backupQueryClient, ` : ''}${
      isRequestOptions ? 'options' : 'mutationOptions'
    })`;
  },

  supportsMutationInvalidation(): boolean {
    return true;
  },

  generateMutationHookBody({
    operationPrefix,
    mutationImplementation,
    hasInvalidation,
    optionalQueryClientArgument,
  }: MutationHookBodyContext): string {
    return `      ${hasInvalidation ? `const backupQueryClient = useQueryClient();\n      ` : ''}return ${operationPrefix}Mutation(${mutationImplementation}${optionalQueryClientArgument ? `, queryClient` : ''});`;
  },
});
