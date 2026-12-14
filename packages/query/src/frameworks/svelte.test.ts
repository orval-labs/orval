import { type GetterProps, GetterPropType } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createFrameworkAdapter } from '.';

const svelteQueryV6Adapter = () =>
  createFrameworkAdapter({
    outputClient: 'svelte-query',
    packageJson: {
      resolvedVersions: { '@tanstack/svelte-query': '6.1.39' },
    },
  });

describe('svelte-query v6 query invocation', () => {
  // A path parameter with a schema default is declared optional by core,
  // whatever the default is, so the getter has to be called as `version?.()`.
  // `0`, `false` and `''` are defaults like any other (#3889).
  it.each([
    ['number', 1, '1'],
    ['number', 0, '0'],
    ['boolean', false, 'false'],
    ['string', '', "''"],
  ] as const)(
    'calls a %s path param with default %j optionally',
    (type, defaultValue, literal) => {
      const props: GetterProps = [
        {
          name: 'petId',
          definition: 'petId: string',
          implementation: 'petId: string',
          default: undefined,
          required: true,
          type: GetterPropType.PARAM,
        },
        {
          name: 'version',
          definition: `version?: ${type}`,
          implementation: `version: ${type} = ${literal}`,
          default: defaultValue,
          required: true,
          type: GetterPropType.PARAM,
        },
      ];
      const adapter = svelteQueryV6Adapter();

      expect(adapter.getHookPropsDefinitions(props)).toMatch(
        new RegExp(`version\\?: \\(\\) =>\\s+${type}`),
      );

      const invocation = adapter.generateQueryInvocationArgs({
        props,
        queryOptionsFnName: 'getShowPetByIdQueryOptions',
        queryProperties: 'petId,version',
        isRequestOptions: true,
        operationPrefix: 'use',
        type: 'query',
        queryOptionsVarName: 'queryOptions',
        queryOptionsType: 'CreateQueryOptions',
        optionalQueryClientArgument: ', queryClient?: () => QueryClient',
      });

      expect(invocation).toContain('petId()');
      expect(invocation).toContain('version?.()');
      expect(invocation).not.toMatch(/version\(\)/);
    },
  );
});
