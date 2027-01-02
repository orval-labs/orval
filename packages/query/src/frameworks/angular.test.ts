import {
  type GeneratorMutator,
  GetterPropType,
  OutputClient,
  OutputHttpClient,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { QueryType } from '../query-options';
import { createFrameworkAdapter } from './index';

const adapter = createFrameworkAdapter({
  outputClient: OutputClient.ANGULAR_QUERY,
  queryVersion: 5,
});

const hookBody = (
  context: Partial<Parameters<typeof adapter.generateMutationHookBody>[0]>,
) =>
  adapter
    .generateMutationHookBody({
      operationPrefix: 'inject',
      mutationOptionsFnName: 'getCreatePetsMutationOptions',
      mutationImplementation: '',
      mutationOptionsVarName: 'createPetsMutationOptions',
      isRequestOptions: true,
      mutator: undefined,
      hasInvalidation: false,
      optionalQueryClientArgument: '',
      ...context,
    })
    .replaceAll(/\s+/g, ' ')
    .trim();

describe('angular-query hook options', () => {
  it('resolves an options getter inside the injectMutation callback', () => {
    expect(hookBody({})).toBe(
      'const http = inject(HttpClient); ' +
        "if (typeof options === 'function') { " +
        'return injectMutation(() => getCreatePetsMutationOptions(http, options())); } ' +
        'const createPetsMutationOptions = getCreatePetsMutationOptions(http, options); ' +
        'return injectMutation(() => createPetsMutationOptions);',
    );
  });

  it('injects the QueryClient for a single-argument mutator with invalidation', () => {
    expect(
      hookBody({
        isRequestOptions: false,
        mutator: { hasSecondArg: false } as GeneratorMutator,
        hasInvalidation: true,
      }),
    ).toBe(
      'const queryClient = inject(QueryClient); ' +
        "if (typeof mutationOptions === 'function') { " +
        'return injectMutation(() => getCreatePetsMutationOptions(queryClient, mutationOptions())); } ' +
        'const createPetsMutationOptions = getCreatePetsMutationOptions(queryClient, mutationOptions); ' +
        'return injectMutation(() => createPetsMutationOptions);',
    );
  });

  it.each([
    [undefined, [], 'http, _options'],
    [undefined, ['petId'], 'http, _petId, _options'],
    [{ hasSecondArg: true }, [], 'http, _options'],
    [{ hasSecondArg: false }, [], '_options'],
    [{ hasSecondArg: false }, ['petId'], '_petId, _options'],
  ])(
    'passes the arguments to the query options (mutator: %j, params: %j)',
    (mutator, params, args) => {
      expect(
        adapter.generateQueryInvocationArgs({
          props: params.map((name) => ({ name })),
          queryOptionsFnName: 'getPetsQueryOptions',
          isRequestOptions: true,
          mutator,
        } as Parameters<typeof adapter.generateQueryInvocationArgs>[0]),
      ).toContain(`return getPetsQueryOptions(${args});`);
    },
  );

  it.each([
    { hook: 'mutation', type: undefined, isRequestOptions: true },
    { hook: 'mutation', type: undefined, isRequestOptions: false },
    { hook: 'query', type: QueryType.QUERY, isRequestOptions: true },
    { hook: 'query', type: QueryType.QUERY, isRequestOptions: false },
  ])(
    'accepts a getter in the $hook hook but not in its options factory (requestOptions: $isRequestOptions)',
    ({ type, isRequestOptions }) => {
      const args = {
        operationName: 'createPets',
        definitions: 'data: Pet',
        type,
        isRequestOptions,
        httpClient: OutputHttpClient.ANGULAR,
      };

      expect(adapter.generateQueryArguments(args)).toContain('| (() => ');
      expect(
        adapter.generateQueryArguments({ ...args, forQueryOptions: true }),
      ).not.toContain('| (() => ');
    },
  );

  it('preserves | undefined inside getter return types for widened path params', () => {
    const widened = adapter.getHookPropsDefinitions([
      {
        name: 'petId',
        definition: 'petId: string | undefined',
        implementation: 'petId: string | undefined',
        default: undefined,
        required: true,
        type: GetterPropType.PARAM,
      },
    ]);
    const required = adapter.getHookPropsDefinitions([
      {
        name: 'petId',
        definition: 'petId: string',
        implementation: 'petId: string',
        default: undefined,
        required: true,
        type: GetterPropType.PARAM,
      },
    ]);

    expect(widened).toContain(
      'petId: string | undefined | (() => string | undefined)',
    );
    expect(required).toContain('petId: string | (() => string)');

    const namedWidened = adapter.getHookPropsDefinitions([
      {
        name: 'pathParams',
        definition:
          'pathParams: { [K in keyof ShowPetByIdPathParameters]: ShowPetByIdPathParameters[K] | undefined }',
        implementation:
          '{ petId }: { [K in keyof ShowPetByIdPathParameters]: ShowPetByIdPathParameters[K] | undefined }',
        default: undefined,
        required: true,
        type: GetterPropType.NAMED_PATH_PARAMS,
        destructured: '{ petId }',
        schema: { name: 'ShowPetByIdPathParameters', model: '', imports: [] },
      },
    ]);
    expect(namedWidened).toContain(
      '(() => { [K in keyof ShowPetByIdPathParameters]: ShowPetByIdPathParameters[K] | undefined })',
    );
  });

  it('declares skip-token inlining and path-param widening on the adapter', () => {
    const reactAdapter = createFrameworkAdapter({
      outputClient: OutputClient.REACT_QUERY,
      queryVersion: 5,
    });

    expect(adapter.shouldInlineSkipTokenQueryFn()).toBe(true);
    expect(adapter.shouldWidenSkipTokenPathParams()).toBe(true);
    expect(reactAdapter.shouldInlineSkipTokenQueryFn()).toBe(false);
    expect(reactAdapter.shouldWidenSkipTokenPathParams()).toBe(false);
  });

  it('skips prefetch on skipToken only when useSkipToken is enabled', () => {
    const base = {
      usePrefetch: true,
      type: QueryType.QUERY,
      useQuery: true,
      useInfinite: false,
      operationName: 'showPetById',
      mutator: undefined,
      doc: '',
      queryProps: 'petId: string | undefined,',
      dataType: 'typeof showPetById',
      errorType: 'unknown',
      queryArguments: 'options?: any',
      queryOptionsVarName: 'queryOptions',
      queryOptionsFnName: 'getShowPetByIdQueryOptions',
      queryProperties: 'petId',
      isRequestOptions: true,
      hasQueryV5WithQueryMethod: true,
      promiseTypeName: 'Promise',
    };

    expect(
      adapter.generatePrefetch?.({ ...base, useSkipToken: true }),
    ).toContain(
      'if (queryOptions.enabled === false || queryOptions.queryFn === skipToken)',
    );
    expect(
      adapter.generatePrefetch?.({ ...base, useSkipToken: false }),
    ).toContain('if (queryOptions.enabled === false) {');
    expect(
      adapter.generatePrefetch?.({ ...base, useSkipToken: false }),
    ).not.toContain('skipToken');
  });
});
