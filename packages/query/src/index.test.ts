import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { GeneratorVerbOptions, ResReqTypesValue } from '@orval/core';
import { GetterPropType, OutputClient, OutputHttpClient } from '@orval/core';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { builder, generateQuery, generateQueryHeader } from './index';

const successType = (
  overrides: Partial<ResReqTypesValue> & Pick<ResReqTypesValue, 'value'>,
): ResReqTypesValue => ({
  key: '200',
  contentType: 'application/json',
  hasReadonlyProps: false,
  imports: [],
  isEnum: false,
  isRef: true,
  schemas: [],
  type: 'object',
  dependencies: [],
  ...overrides,
});

describe('throws when trying to use named parameters with vue-query client', () => {
  it('vue-query builder type', () => {
    expect(() =>
      builder({ type: 'vue-query' })().client(
        createTestGeneratorVerbOptions(),
        createTestGeneratorOptions({
          override: { useNamedParameters: true },
        }),
        'axios',
      ),
    ).toThrowErrorMatchingInlineSnapshot(
      '[Error: vue-query client does not support named parameters, and had broken reactivity previously, please set useNamedParameters to false; See for context: https://github.com/orval-labs/orval/pull/931#issuecomment-1752355686]',
    );
  });
  it('vue-query output client', () => {
    expect(() =>
      builder()().client(
        createTestGeneratorVerbOptions(),
        createTestGeneratorOptions({
          override: { useNamedParameters: true },
        }),
        'vue-query',
      ),
    ).toThrowErrorMatchingInlineSnapshot(
      '[Error: vue-query client does not support named parameters, and had broken reactivity previously, please set useNamedParameters to false; See for context: https://github.com/orval-labs/orval/pull/931#issuecomment-1752355686]',
    );
  });
});

describe('generateQuery — includeSchemaInArguments with a custom mutator', () => {
  const makeVerbOptions = (
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      verb: 'get',
      route: '/pets',
      pathRoute: '/pets',
      operationId: 'listPets',
      operationName: 'listPets',
      typeName: 'listPets',
      response: {
        definition: { success: 'Pets', errors: 'Error' },
        imports: [{ name: 'Pets' }, { name: 'Error' }],
        types: {
          success: [
            successType({
              value: 'Pets',
              imports: [{ name: 'Pets' }],
            }),
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
      },
      mutator: {
        name: 'customFetch',
        path: './mutator.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      },
      override: {
        requestOptions: true,
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
        query: {
          useQuery: true,
          shouldExportKeys: true,
          shouldExportHttpClient: true,
          shouldExportMutatorHooks: true,
        },
      },
      ...overrides,
    });

  const makeOptions = (includeSchemaInArguments: boolean) =>
    createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      override: { includeSchemaInArguments },
      context: {
        output: {
          client: OutputClient.REACT_QUERY,
          httpClient: OutputHttpClient.FETCH,
          schemas: { path: './model', type: 'zod', splitByTags: false },
        },
      },
    });

  it('imports the response schema as a value when it is passed to the mutator', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions(),
      makeOptions(true),
      'react-query',
    );

    expect(implementation).toContain('schema: Pets');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'Pets', values: true }),
    );
  });

  it('imports the element schema and zod for an inline array response', async () => {
    const response = makeVerbOptions().response;
    const { implementation, imports } = await generateQuery(
      makeVerbOptions({
        response: {
          ...response,
          definition: { success: 'Pet[]', errors: 'Error' },
          imports: [{ name: 'Pet' }, { name: 'Error' }],
          types: {
            ...response.types,
            success: [
              {
                ...response.types.success[0],
                value: 'Pet[]',
                imports: [{ name: 'Pet' }],
                isRef: false,
                type: 'array',
              },
            ],
          },
        },
      }),
      makeOptions(true),
      'react-query',
    );

    expect(implementation).toContain('schema: zod.array(Pet)');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'Pet', values: true }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'zod', namespaceImport: true }),
    );
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'PetOutput' }),
    );
  });

  it('keeps the schema import type-only when the option is off', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions(),
      makeOptions(false),
      'react-query',
    );

    expect(implementation).not.toContain('schema: Pets');
    expect(imports).toContainEqual({ name: 'Pets' });
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'Pets', values: true }),
    );
  });
});

describe('generateQuery — angular-query runtimeValidation of an inline array response', () => {
  const makeVerbOptions = (runtimeValidation: boolean): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      verb: 'get',
      route: '/items',
      pathRoute: '/items',
      operationId: 'listItems',
      operationName: 'listItems',
      typeName: 'listItems',
      response: {
        definition: { success: 'Item[]', errors: '' },
        imports: [{ name: 'Item' }],
        types: {
          success: [
            successType({
              value: 'Item[]',
              imports: [{ name: 'Item' }],
              isRef: false,
              type: 'array',
            }),
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
      },
      override: {
        requestOptions: true,
        query: {
          useQuery: true,
          shouldExportKeys: true,
          shouldExportHttpClient: true,
          shouldExportMutatorHooks: true,
          runtimeValidation: { enabled: runtimeValidation, strategy: 'throw' },
        },
      },
    });

  const options = createTestGeneratorOptions({
    route: '/items',
    pathRoute: '/items',
    context: {
      output: {
        client: OutputClient.ANGULAR_QUERY,
        httpClient: OutputHttpClient.ANGULAR,
        schemas: { path: './model', type: 'zod', splitByTags: false },
      },
    },
  });

  it('parses the response through zod.array and imports what that needs', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions(true),
      options,
      'angular-query',
    );

    expect(implementation).toContain('zod.array(Item).parse(data)');
    expect(implementation).toContain('): Promise<ItemOutput[]> =>');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'Item', values: true }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'ItemOutput' }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'zod', namespaceImport: true }),
    );
  });

  // #4921: `HttpClient` returns the raw body, so there is nothing to parse.
  it.each(['Item[]', 'Item'])(
    'keeps the imports of a %s text response type-only',
    async (success) => {
      const verbOptions = makeVerbOptions(true);
      verbOptions.response.definition.success = success;
      verbOptions.response.types.success = [
        successType({
          contentType: 'text/event-stream',
          value: success,
          imports: [{ name: 'Item' }],
        }),
      ];

      const { implementation, imports } = await generateQuery(
        verbOptions,
        options,
        'angular-query',
      );

      expect(implementation).toContain('): Promise<string> =>');
      expect(imports).not.toContainEqual(
        expect.objectContaining({ values: true }),
      );
      expect(imports).not.toContainEqual(
        expect.objectContaining({ name: 'ItemOutput' }),
      );
    },
  );

  it('leaves the response unvalidated when runtimeValidation is off', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions(false),
      options,
      'angular-query',
    );

    expect(implementation).not.toContain('zod.array(');
    expect(implementation).toContain('): Promise<Item[]> =>');
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'zod' }),
    );
  });
});

describe('generateQuery — fetch runtimeValidation outside Angular (#4136, #4137)', () => {
  const makeVerbOptions = ({
    definition,
    imports,
    type,
    runtimeValidation = true,
  }: {
    definition: string;
    imports: { name: string }[];
    type: ResReqTypesValue['type'];
    runtimeValidation?: boolean;
  }): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      verb: 'get',
      route: '/items',
      pathRoute: '/items',
      operationId: 'listItems',
      operationName: 'listItems',
      typeName: 'listItems',
      response: {
        definition: { success: definition, errors: '' },
        imports,
        types: {
          success: [
            successType({
              value: definition,
              imports,
              isRef: type !== 'array',
              type,
            }),
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
      },
      override: {
        requestOptions: true,
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: false,
          runtimeValidation: {
            enabled: runtimeValidation,
            strategy: 'throw',
          },
        },
        query: {
          useQuery: true,
          shouldExportKeys: true,
          shouldExportHttpClient: true,
          shouldExportMutatorHooks: true,
        },
      },
    });

  const options = createTestGeneratorOptions({
    route: '/items',
    pathRoute: '/items',
    context: {
      output: {
        client: OutputClient.REACT_QUERY,
        httpClient: OutputHttpClient.FETCH,
        schemas: { path: './model', type: 'zod', splitByTags: false },
      },
    },
  });

  it('imports the schema as a value and the Output alias it declares', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions({
        definition: 'Item',
        imports: [{ name: 'Item' }],
        type: 'object',
      }),
      options,
      'react-query',
    );

    expect(implementation).toContain('Item.parse(parsedBody)');
    expect(implementation).toContain('): Promise<ItemOutput> =>');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'Item', values: true }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'ItemOutput' }),
    );
  });

  it('imports the element schema and zod for an inline array response', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions({
        definition: 'Item[]',
        imports: [{ name: 'Item' }],
        type: 'array',
      }),
      options,
      'react-query',
    );

    expect(implementation).toContain('zod.array(Item).parse(parsedBody)');
    expect(implementation).toContain('): Promise<ItemOutput[]> =>');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'Item', values: true }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'ItemOutput' }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'zod', namespaceImport: true }),
    );
  });

  it('keeps the schema import type-only when runtimeValidation is off', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions({
        definition: 'Item',
        imports: [{ name: 'Item' }],
        type: 'object',
        runtimeValidation: false,
      }),
      options,
      'react-query',
    );

    expect(implementation).not.toContain('Item.parse(');
    expect(imports).toContainEqual({ name: 'Item' });
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'ItemOutput' }),
    );
  });
});

describe('generateQuery — suspense queryOptions() literal (#4163)', () => {
  const makeVerbOptions = (
    queryOverride: Record<string, unknown> = {},
  ): GeneratorVerbOptions =>
    ({
      verb: 'get',
      route: '/pets',
      pathRoute: '/pets',
      operationId: 'listPets',
      operationName: 'listPets',
      typeName: 'listPets',
      doc: '',
      tags: [],
      response: {
        definition: { success: 'Pets', errors: 'Error' },
        imports: [{ name: 'Pets' }, { name: 'Error' }],
        types: {
          success: [
            {
              key: '200',
              value: 'Pets',
              contentType: 'application/json',
              hasReadonlyProps: false,
              imports: [{ name: 'Pets' }],
              isEnum: false,
              isRef: true,
              schemas: [],
              type: 'object',
              dependencies: [],
            },
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
        schemas: [],
        isBlob: false,
      },
      body: {
        definition: '',
        implementation: '',
        imports: [],
        schemas: [],
        formData: undefined,
        formUrlEncoded: undefined,
        contentType: '',
        isOptional: true,
        originalSchema: {},
        isBlob: false,
      },
      params: [],
      props: [],
      override: {
        formData: { disabled: false, arrayHandling: 'serialize' },
        formUrlEncoded: false,
        requestOptions: true,
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: false, strategy: 'throw' },
        },
        query: {
          useQuery: false,
          useMutation: false,
          useInfinite: false,
          useSuspenseQuery: true,
          useSuspenseInfiniteQuery: false,
          usePrefetch: false,
          useInvalidate: false,
          shouldExportKeys: true,
          shouldExportHttpClient: true,
          shouldExportMutatorHooks: true,
          signal: false,
          version: 5,
          ...queryOverride,
        },
      },
      originalOperation: {},
    }) as unknown as GeneratorVerbOptions;

  const options = createTestGeneratorOptions({
    route: '/pets',
    pathRoute: '/pets',
    context: {
      output: {
        client: OutputClient.REACT_QUERY,
        httpClient: OutputHttpClient.FETCH,
      },
    },
  });

  // `Partial<UseSuspenseQueryOptions<…>>` declares `queryFn` as
  // `QueryFunction<…> | undefined`, so spreading it over a concrete `queryFn`
  // widens the property and `queryOptions()` rejects the literal under
  // `exactOptionalPropertyTypes`. The property has to be re-asserted after the
  // spread, with the caller's value still winning.
  it('re-asserts queryFn after the caller spread', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions(),
      options,
      'react-query',
    );

    expect(implementation).toContain(
      'queryOptionsBuilder({ queryKey, ...queryOptions, queryFn: queryOptions?.queryFn ?? queryFn})',
    );
    expect(implementation).not.toContain(
      'queryOptionsBuilder({ queryKey, queryFn,',
    );
  });

  it('keeps queryFn required in the returned type', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions(),
      options,
      'react-query',
    );

    expect(implementation).toContain('& { queryFn: typeof queryFn; ');
  });

  it('keeps the plain queryFn when override.query.options is false', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions({ options: false }),
      options,
      'react-query',
    );

    expect(implementation).toContain('queryOptionsBuilder({ queryKey, queryFn');
    expect(implementation).not.toContain('queryOptions?.queryFn ??');
  });
});

describe('generateQuery — prefetch through queryClient.query() (#4030)', () => {
  const verbOptions = createTestGeneratorVerbOptions({
    verb: 'get',
    route: '/pets',
    pathRoute: '/pets',
    operationId: 'listPets',
    operationName: 'listPets',
    typeName: 'listPets',
    override: {
      query: { useQuery: true, useInfinite: true, usePrefetch: true },
    },
  });

  const generate = (
    client: typeof OutputClient.REACT_QUERY | typeof OutputClient.ANGULAR_QUERY,
    version: string,
  ) => {
    const pkgName =
      client === OutputClient.ANGULAR_QUERY
        ? '@tanstack/angular-query-experimental'
        : '@tanstack/react-query';

    return generateQuery(
      verbOptions,
      createTestGeneratorOptions({
        route: '/pets',
        pathRoute: '/pets',
        context: {
          output: {
            client,
            httpClient:
              client === OutputClient.ANGULAR_QUERY
                ? OutputHttpClient.ANGULAR
                : OutputHttpClient.FETCH,
            packageJson: { resolvedVersions: { [pkgName]: version } },
          },
        },
      }),
      client,
    );
  };

  it.each([OutputClient.REACT_QUERY, OutputClient.ANGULAR_QUERY] as const)(
    '%s: swallows errors from query() / infiniteQuery() on 5.102.0+',
    async (client) => {
      const { implementation } = await generate(client, '5.102.0');

      expect(implementation).toContain(
        'await queryClient.query(queryOptions).catch(() => {});',
      );
      expect(implementation).toContain(
        'await queryClient.infiniteQuery(queryOptions).catch(() => {});',
      );
      expect(implementation).not.toContain('queryClient.prefetch');
    },
  );

  it.each([OutputClient.REACT_QUERY, OutputClient.ANGULAR_QUERY] as const)(
    '%s: keeps prefetchQuery / prefetchInfiniteQuery before 5.102.0',
    async (client) => {
      const { implementation } = await generate(client, '5.101.4');

      expect(implementation).toContain(
        'await queryClient.prefetchQuery(queryOptions);',
      );
      expect(implementation).toContain(
        'await queryClient.prefetchInfiniteQuery(queryOptions);',
      );
      expect(implementation).not.toContain('queryClient.query(');
    },
  );
});

describe('generateQueryHeader SecondParameter helper (#4388)', () => {
  const clientImplementation =
    'export const listItems = (options?: SecondParameter<typeof customFetch>) => {};';
  const params = {
    title: 'Api',
    isMutator: true,
    isGlobalMutator: true,
    provideIn: false as const,
    hasAwaitedType: true,
    output: { httpClient: OutputHttpClient.AXIOS },
    verbOptions: {},
  };

  it('declares the helper when an operation override references it', () => {
    const header = generateQueryHeader({
      ...params,
      isRequestOptions: false,
      clientImplementation,
    } as never);
    const implementation =
      typeof header === 'string' ? header : header.implementation;

    expect(implementation).toContain('type SecondParameter<');
  });

  it('omits the helper when nothing references it', () => {
    const header = generateQueryHeader({
      ...params,
      isRequestOptions: false,
      clientImplementation: '',
    } as never);
    const implementation =
      typeof header === 'string' ? header : header.implementation;

    expect(implementation).not.toContain('type SecondParameter<');
  });
});

describe('generateQuery — operation docs on hooks (#4399)', () => {
  const makeVerbOptions = ({
    verb = 'get',
    route = false,
    useQuery = true,
    useMutation = false,
  }: {
    verb?: 'get' | 'post';
    route?: boolean;
    useQuery?: boolean;
    useMutation?: boolean;
  } = {}): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      verb,
      route: '/facilities/operator',
      pathRoute: '/facilities/operator',
      operationId: 'getOperatorFacility',
      operationName: 'getOperatorFacility',
      typeName: 'getOperatorFacility',
      summary: 'Get operator facility',
      description: 'Retrieves the unique operator facility.',
      response: {
        definition: { success: 'Facility', errors: '' },
        imports: [{ name: 'Facility' }],
        types: {
          success: [
            successType({ value: 'Facility', imports: [{ name: 'Facility' }] }),
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
      },
      override: {
        requestOptions: true,
        query: {
          useQuery,
          useMutation,
          ...(route ? { docs: { route: true } } : {}),
        },
      },
    });

  const options = createTestGeneratorOptions({
    route: '/facilities/operator',
    pathRoute: '/facilities/operator',
    context: {
      output: {
        client: OutputClient.REACT_QUERY,
        httpClient: OutputHttpClient.FETCH,
      },
    },
  });

  const expectedDoc = `/**
 * Retrieves the unique operator facility.
 * @summary Get operator facility
 */
`;

  const countOccurrences = (haystack: string, needle: string) =>
    haystack.split(needle).length - 1;

  it('documents every overload of the query hook with description and summary', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions(),
      options,
      'react-query',
    );

    const hookSignature = 'export function useGetOperatorFacility<';
    // three overloads plus the implementation signature
    expect(countOccurrences(implementation, hookSignature)).toBe(4);
    expect(
      countOccurrences(implementation, `${expectedDoc}${hookSignature}`),
    ).toBe(4);
  });

  it('omits the route line by default', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions(),
      options,
      'react-query',
    );

    expect(implementation).not.toContain('@route');
  });

  it('adds the method and path when docs.route is enabled', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions({ route: true }),
      options,
      'react-query',
    );

    expect(implementation).toContain(`/**
 * Retrieves the unique operator facility.
 * @summary Get operator facility
 * @route GET /facilities/operator
 */
export function useGetOperatorFacility<`);
  });

  it('documents mutation hooks with description, summary and route', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions({
        verb: 'post',
        route: true,
        useQuery: false,
        useMutation: true,
      }),
      options,
      'react-query',
    );

    expect(implementation).toContain(`/**
 * Retrieves the unique operator facility.
 * @summary Get operator facility
 * @route POST /facilities/operator
 */
export const useGetOperatorFacility = <`);
  });
});

describe('generateQuery — shared runtime', () => {
  const makeVerbOptions = (
    fetch: Partial<GeneratorVerbOptions['override']['fetch']> = {},
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      verb: 'get',
      route: '/pets',
      pathRoute: '/pets',
      operationId: 'listPets',
      operationName: 'listPets',
      typeName: 'listPets',
      response: {
        definition: { success: 'Pets', errors: '' },
        imports: [{ name: 'Pets' }],
        types: { success: [successType({ value: 'Pets' })], errors: [] },
        contentTypes: ['application/json'],
      },
      override: {
        requestOptions: true,
        fetch: {
          includeHttpResponseReturnType: true,
          forceSuccessResponse: false,
          ...fetch,
        },
        query: { useQuery: true, useMutation: true, signal: true },
      },
      ...overrides,
    });

  const makeOptions = () => {
    const options = createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      context: {
        output: {
          client: OutputClient.REACT_QUERY,
          httpClient: OutputHttpClient.FETCH,
        },
      },
    });
    options.context.output.target = '/proj/src/endpoints.ts';
    Object.assign(options.context.output.override.fetch, {
      runtimeImplementationStyle: 'shared',
      runtimeOutputPath: '/proj/src/runtime.ts',
    });
    return options;
  };

  it('builds the hooks on the shared request function', async () => {
    const { implementation, imports } = await generateQuery(
      makeVerbOptions(),
      makeOptions(),
      'react-query',
    );

    expect(implementation).toContain('execute<listPetsResponse>');
    expect(implementation).toContain('export const useListPets');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'execute', values: true }),
    );
  });

  it('passes the hook fetcher as options.fetch', async () => {
    const { implementation } = await generateQuery(
      makeVerbOptions({ useRuntimeFetcher: true }),
      makeOptions(),
      'react-query',
    );

    expect(implementation).toContain('fetcher?: typeof globalThis.fetch');
    expect(implementation).toContain(
      '...(fetcherFn ? { fetch: fetcherFn } : {})',
    );
    expect(implementation).not.toContain(', fetcherFn)');
  });

  it('ignores a hook mutator, as the fetch client does', async () => {
    const options = makeOptions();
    options.context.output.override.mutator = {
      path: '/proj/src/use-custom-fetch.ts',
      name: 'useCustomFetch',
      default: false,
    };
    const { implementation } = await generateQuery(
      makeVerbOptions(
        {},
        {
          mutator: {
            name: 'useCustomFetch',
            path: './use-custom-fetch',
            default: false,
            hasErrorType: false,
            errorTypeName: '',
            hasSecondArg: true,
            hasThirdArg: false,
            isHook: true,
          },
        },
      ),
      options,
      'react-query',
    );

    expect(implementation).toContain('execute<listPetsResponse>');
    expect(implementation).not.toContain('useListPetsHook');
    expect(implementation).not.toContain('useCustomFetch');
  });

  it('emits the shared runtime file', async () => {
    const options = makeOptions();
    const files = await builder()().extraFiles(
      { listPets: makeVerbOptions() },
      options.context.output,
      options.context,
    );

    expect(files.map(({ path }) => path)).toEqual(['/proj/src/runtime.ts']);
  });
});

describe('generateQuery — useOperationIdAsQueryKey', () => {
  const generate = (props: GeneratorVerbOptions['props']) =>
    generateQuery(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/pets',
        pathRoute: '/pets',
        operationName: 'listPets',
        props,
        override: {
          query: {
            useQuery: true,
            shouldExportKeys: true,
            useOperationIdAsQueryKey: true,
          },
        },
      }),
      createTestGeneratorOptions({
        route: '/pets',
        pathRoute: '/pets',
        context: {
          output: {
            client: OutputClient.REACT_QUERY,
            httpClient: OutputHttpClient.FETCH,
          },
        },
      }),
      'react-query',
    );

  it('leaves header params out of the key, as they are not in its signature', async () => {
    const { implementation } = await generate([
      {
        name: 'params',
        definition: 'params?: ListPetsParams',
        implementation: 'params?: ListPetsParams',
        default: undefined,
        required: false,
        type: GetterPropType.QUERY_PARAM,
      },
      {
        name: 'headers',
        definition: 'headers: ListPetsHeaders',
        implementation: 'headers: ListPetsHeaders',
        default: undefined,
        required: true,
        type: GetterPropType.HEADER,
      },
    ]);

    expect(implementation).toContain(
      'export const getListPetsQueryKey = (params?: ListPetsParams,) => {',
    );
    expect(implementation).toContain(
      `"listPets", ...(params ? [params] : [])\n    ] as const;`,
    );
    expect(implementation).not.toContain('...(headers ? [headers] : [])');
  });

  it('keys named path parameters by the fields it destructures', async () => {
    const { implementation } = await generate([
      {
        name: 'pathParams',
        definition: 'pathParams: ListPetsPathParameters',
        implementation: '{ petId }: ListPetsPathParameters',
        default: undefined,
        required: true,
        type: GetterPropType.NAMED_PATH_PARAMS,
        destructured: '{ petId }',
        schema: { name: 'ListPetsPathParameters', model: '', imports: [] },
      },
    ]);

    expect(implementation).toContain(
      'export const getListPetsQueryKey = ({ petId }: ListPetsPathParameters,) => {',
    );
    expect(implementation).toContain(`"listPets", { petId }\n    ] as const;`);
    expect(implementation).not.toContain('pathParams ?');
  });

  it('keys a query with a request body by its params, then the body once', async () => {
    const { implementation } = await generateQuery(
      createTestGeneratorVerbOptions({
        verb: 'post',
        route: '/items/${id}/search',
        pathRoute: '/items/{id}/search',
        operationName: 'searchItem',
        props: [
          {
            name: 'id',
            definition: 'id: string',
            implementation: 'id: string',
            default: undefined,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'item',
            definition: 'item: Item',
            implementation: 'item: Item',
            default: undefined,
            required: true,
            type: GetterPropType.BODY,
          },
          {
            name: 'params',
            definition: 'params?: SearchItemParams',
            implementation: 'params?: SearchItemParams',
            default: undefined,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
        body: {
          definition: 'Item',
          implementation: 'item',
          contentType: 'application/json',
          isOptional: false,
        },
        override: {
          query: {
            useQuery: true,
            shouldExportKeys: true,
            useOperationIdAsQueryKey: true,
          },
        },
      }),
      createTestGeneratorOptions({
        route: '/items/${id}/search',
        pathRoute: '/items/{id}/search',
        context: {
          output: {
            client: OutputClient.REACT_QUERY,
            httpClient: OutputHttpClient.FETCH,
          },
        },
      }),
      'react-query',
    );

    expect(implementation).toContain(
      `"searchItem", ...(id ? [id] : []), ...(params ? [params] : []), item\n    ] as const;`,
    );
    expect(implementation).not.toContain('...(item ? [item] : [])');
  });
});

describe('generateQuery — streaming responses', () => {
  const options = createTestGeneratorOptions({
    route: '/events',
    pathRoute: '/events',
    context: {
      output: {
        client: OutputClient.REACT_QUERY,
        httpClient: OutputHttpClient.FETCH,
      },
    },
  });

  const makeStreamingVerbOptions = (
    verb: GeneratorVerbOptions['verb'],
    query?: GeneratorVerbOptions['override']['query'],
  ): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      verb,
      route: '/events',
      pathRoute: '/events',
      override: query ? { query } : undefined,
      operationId: 'streamEvents',
      operationName: 'streamEvents',
      typeName: 'streamEvents',
      response: {
        definition: { success: 'string', errors: '' },
        contentTypes: ['text/event-stream'],
        types: {
          success: [
            successType({
              value: 'string',
              isRef: false,
              type: 'string',
              contentType: 'text/event-stream',
            }),
          ],
        },
      },
    });

  it.each(['get', 'post'] as const)(
    'emits no hook for a %s stream',
    async (verb) => {
      const { implementation } = await generateQuery(
        makeStreamingVerbOptions(verb),
        options,
        'react-query',
      );

      expect(implementation).toContain('/events');
      expect(implementation).not.toContain('useStreamEvents');
    },
  );

  it.each([
    ['useSuspenseQuery', { useSuspenseQuery: true }],
    ['useInfinite', { useInfinite: true }],
    ['useSuspenseInfiniteQuery', { useSuspenseInfiniteQuery: true }],
  ] as const)(
    'emits no hook for a GET stream with %s enabled',
    async (_name, query) => {
      const { implementation } = await generateQuery(
        makeStreamingVerbOptions('get', query),
        options,
        'react-query',
      );

      expect(implementation).toContain('/events');
      expect(implementation).not.toContain('useStreamEvents');
    },
  );

  it('emits hooks when only an error response is a stream', async () => {
    const { implementation } = await generateQuery(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/events',
        pathRoute: '/events',
        operationId: 'streamEvents',
        operationName: 'streamEvents',
        typeName: 'streamEvents',
        override: { query: { useQuery: true } },
        response: {
          definition: { success: 'string', errors: 'string' },
          contentTypes: ['application/json', 'text/event-stream'],
          types: {
            success: [
              successType({ value: 'string', isRef: false, type: 'string' }),
            ],
            errors: [
              successType({
                key: 'default',
                value: 'string',
                isRef: false,
                type: 'string',
                contentType: 'text/event-stream',
              }),
            ],
          },
        },
      }),
      options,
      'react-query',
    );

    expect(implementation).toContain('useStreamEvents');
  });

  it('emits no hook when a success media type is an additional representation', async () => {
    const { implementation } = await generateQuery(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/events',
        pathRoute: '/events',
        operationId: 'streamEvents',
        operationName: 'streamEvents',
        typeName: 'streamEvents',
        response: {
          definition: { success: 'string', errors: '' },
          contentTypes: ['application/json', 'text/event-stream'],
          types: {
            success: [
              successType({
                value: 'string',
                isRef: false,
                type: 'string',
                additionalRepresentations: [
                  { contentType: 'text/event-stream' },
                ],
              }),
            ],
          },
        },
      }),
      options,
      'react-query',
    );

    expect(implementation).not.toContain('useStreamEvents');
  });

  it('emits no hook when a schema-less success response is a stream', async () => {
    const { implementation } = await generateQuery(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/events',
        pathRoute: '/events',
        operationId: 'streamEvents',
        operationName: 'streamEvents',
        typeName: 'streamEvents',
        response: {
          definition: { success: 'string', errors: '' },
          contentTypes: ['text/event-stream'],
          types: { success: [] },
          originalSchema: {
            200: {
              description: 'events',
              content: { 'text/event-stream': {} },
            },
          },
        },
      }),
      options,
      'react-query',
    );

    expect(implementation).not.toContain('useStreamEvents');
  });
});

describe('generateQuery — mutation request options without query.signal', () => {
  const generate = (
    client: 'angular-query' | 'react-query',
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ) =>
    generateQuery(
      createTestGeneratorVerbOptions({
        ...overrides,
        verb: 'post',
        override: {
          requestOptions: true,
          query: { signal: false, useMutation: true },
        },
      }),
      createTestGeneratorOptions({
        context: {
          output: { client, httpClient: OutputHttpClient.ANGULAR },
        },
      }),
      client,
    );

  it('passes none to the angular-query request function', async () => {
    const { implementation } = await generate('angular-query');

    expect(implementation).toMatch(/return\s+testOperation\(http,\s*\)/);
    expect(implementation).not.toContain('fetchOptions');
  });

  it('still passes `accept` to the angular-query request function', async () => {
    const { response } = createTestGeneratorVerbOptions();
    const success = ['application/json', 'text/plain'].map((contentType) =>
      successType({
        value: 'string',
        contentType,
        originalSchema: { type: 'string' },
      }),
    );

    const { implementation } = await generate('angular-query', {
      response: { ...response, types: { ...response.types, success } },
    });

    expect(implementation).toContain('accept: options?.accept');
    expect(implementation).toContain('fetch: fetchOptions');
  });

  it('still passes them for react-query with the Angular HttpClient', async () => {
    const { implementation } = await generate('react-query');

    expect(implementation).toMatch(/return\s+testOperation\(fetchOptions\)/);
  });
});

// A `queryKey` mutator, and a `queryOptions` mutator with a second argument,
// receive the headers, so the cache helpers have to declare them (#4976).
describe('generateQuery — headers in the get/set query data helpers', () => {
  let dir: string;
  let mutators: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'orval-cache-helper-headers-'));
    mutators = path.join(dir, 'mutators.ts');
    writeFileSync(
      mutators,
      `export const key = (props: unknown) => [props];
export const oneArg = <T>(options: T) => options;
export const twoArgs = <T>(options: T, props: unknown) => options;
`,
    );
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const generate = async (
    client: 'react-query' | 'solid-query',
    mutator: { queryKey?: string; queryOptions?: string },
    { optionalHeaders = false } = {},
  ) => {
    const toMutator = (name: string) => ({
      path: mutators,
      name,
      default: false,
    });
    const signature = `headers${optionalHeaders ? '?' : ''}: ListPetsHeaders`;
    const headers = {
      name: 'headers',
      definition: signature,
      implementation: signature,
      default: undefined,
      required: !optionalHeaders,
      type: GetterPropType.HEADER,
    } as const;
    const options = createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      context: {
        output: { client, httpClient: OutputHttpClient.FETCH },
      },
    });
    options.output = path.join(dir, 'endpoints.ts');

    const { implementation } = await generateQuery(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/pets',
        pathRoute: '/pets',
        operationName: 'listPets',
        props: [headers],
        override: {
          query: {
            useQuery: true,
            useGetQueryData: true,
            useSetQueryData: true,
            ...(mutator.queryKey && {
              queryKey: toMutator(mutator.queryKey),
            }),
            ...(mutator.queryOptions && {
              queryOptions: toMutator(mutator.queryOptions),
            }),
          },
        },
      }),
      options,
      client,
    );
    return implementation;
  };

  it.each([{ queryKey: 'key' }, { queryOptions: 'twoArgs' }])(
    'declares headers for %o',
    async (mutator) => {
      const react = await generate('react-query', mutator);
      expect(react).toContain('return (headers: ListPetsHeaders,) =>');
      expect(react).toContain('return (headers: ListPetsHeaders,updater: ');

      const solid = await generate('solid-query', mutator);
      expect(solid).toContain(
        'getListPetsQueryData = (queryClient: QueryClient, headers: ListPetsHeaders,) =>',
      );
      expect(solid).toContain(
        'setListPetsQueryData = (queryClient: QueryClient, headers: ListPetsHeaders,updater: ',
      );
    },
  );

  it('passes the declared headers to a queryKey mutator', async () => {
    const react = await generate('react-query', { queryKey: 'key' });
    expect(react).toContain('return (headers: ListPetsHeaders,) =>');
    expect(react).toContain(
      'queryClient.getQueryData<Awaited<ReturnType<typeof listPets>>>(key({ headers }));',
    );
  });

  it('lets a setter caller pass undefined for optional headers', async () => {
    const react = await generate(
      'react-query',
      { queryOptions: 'twoArgs' },
      { optionalHeaders: true },
    );
    expect(react).toContain('return (headers?: ListPetsHeaders,) =>');
    expect(react).toContain(
      'return (headers: ListPetsHeaders | undefined,updater: ',
    );
  });

  it.each([{}, { queryOptions: 'oneArg' }])(
    'leaves headers out for %o',
    async (mutator) => {
      const react = await generate('react-query', mutator);
      expect(react).toContain('return () =>');
      expect(react).toContain('return (updater: ');

      const solid = await generate('solid-query', mutator);
      expect(solid).toContain(
        'getListPetsQueryData = (queryClient: QueryClient, ) =>',
      );
      expect(solid).toContain(
        'setListPetsQueryData = (queryClient: QueryClient, updater: ',
      );
    },
  );
});

describe('builder — queryKeyHeaders', () => {
  it.each([
    { level: undefined, expected: ['X-Tenant'] },
    { level: ['X-Locale'], expected: ['X-Locale'] },
    { level: [], expected: [] },
  ])(
    'keys by $expected when a more specific list is $level',
    async ({ level, expected }) => {
      const { implementation } = await builder({
        type: 'react-query',
        options: { queryKeyHeaders: ['X-Tenant'] },
      })().client(
        createTestGeneratorVerbOptions({
          verb: 'get',
          route: '/pets',
          pathRoute: '/pets',
          operationName: 'listPets',
          headers: {
            schema: { name: 'ListPetsHeaders', model: '', imports: [] },
            deps: [],
            isOptional: true,
            paramNames: ['X-Tenant', 'X-Locale'],
          },
          props: [
            {
              name: 'headers',
              definition: 'headers?: ListPetsHeaders',
              implementation: 'headers?: ListPetsHeaders',
              default: undefined,
              required: false,
              type: GetterPropType.HEADER,
            },
          ],
          override: {
            query: {
              useQuery: true,
              shouldExportKeys: true,
              ...(level ? { queryKeyHeaders: level } : {}),
            },
          },
        }),
        createTestGeneratorOptions({
          route: '/pets',
          pathRoute: '/pets',
          context: {
            output: {
              client: OutputClient.REACT_QUERY,
              httpClient: OutputHttpClient.FETCH,
            },
          },
        }),
        'react-query',
      );

      const keyed = [
        ...implementation.matchAll(/\{ \['([^']+)'\]: headers/g),
      ].map(([, name]) => name);
      expect(keyed).toEqual(expected);
    },
  );
});

describe('query client mutator resolver workspace normalization (#5154)', () => {
  it('resolves relative builder queryOptions against context.workspace rather than process.cwd()', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'orval-query-ws-'));
    try {
      writeFileSync(
        path.join(workspace, 'key.ts'),
        'export const customKey = (params: unknown) => [params];',
      );
      const outputPath = path.join(workspace, 'endpoints.ts');
      const queryBuilder = builder({
        type: 'react-query',
        options: {
          queryKey: { path: './key.ts', name: 'customKey' },
        },
      })();
      const verbOption = createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/pets',
        pathRoute: '/pets',
        operationId: 'listPets',
        operationName: 'listPets',
        override: {
          requestOptions: true,
          query: {
            useQuery: true,
            shouldExportKeys: true,
          },
        },
      });
      const options = createTestGeneratorOptions({
        route: '/pets',
        pathRoute: '/pets',
        context: {
          workspace,
          output: {
            target: outputPath,
            client: OutputClient.REACT_QUERY,
            httpClient: OutputHttpClient.FETCH,
          },
        },
      });

      await queryBuilder.resolveVerbOptions(
        [verbOption],
        options.context.output,
        options.context,
      );
      const generated = await queryBuilder.client(
        verbOption,
        options,
        OutputClient.REACT_QUERY,
      );

      expect(generated.mutators).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'customKey',
            path: './key',
          }),
        ]),
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe('angular-query useSkipToken (#4934)', () => {
  const generateAngularPet = async ({
    useSkipToken,
    hasPathParam = true,
    packageJson = {
      dependencies: { '@tanstack/angular-query': '5.108.0' },
    },
  }: {
    useSkipToken: boolean;
    hasPathParam?: boolean;
    packageJson?: { dependencies: Record<string, string> };
  }) => {
    const queryBuilder = builder({
      type: 'angular-query',
      options: {
        useQuery: true,
        usePrefetch: true,
        shouldExportKeys: true,
        useSkipToken,
      },
    })();
    const params = hasPathParam
      ? [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: undefined,
            required: true,
            imports: [],
          },
        ]
      : [];
    const props = hasPathParam
      ? [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: undefined,
            required: true,
            type: GetterPropType.PARAM,
          },
        ]
      : [];
    return queryBuilder.client(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: hasPathParam ? '/pets/${petId}' : '/pets',
        pathRoute: hasPathParam ? '/pets/{petId}' : '/pets',
        operationId: hasPathParam ? 'showPetById' : 'listPets',
        operationName: hasPathParam ? 'showPetById' : 'listPets',
        params,
        props,
        override: {
          requestOptions: true,
          query: {
            useQuery: true,
            usePrefetch: true,
            shouldExportKeys: true,
            useSkipToken,
          },
        },
      }),
      createTestGeneratorOptions({
        route: hasPathParam ? '/pets/${petId}' : '/pets',
        pathRoute: hasPathParam ? '/pets/{petId}' : '/pets',
        context: {
          output: {
            client: OutputClient.ANGULAR_QUERY,
            httpClient: OutputHttpClient.ANGULAR,
            packageJson,
          },
        },
      }),
      OutputClient.ANGULAR_QUERY,
    );
  };

  it('widens path params, inlines queryFn with skipToken, and guards prefetch', async () => {
    const { implementation } = await generateAngularPet({ useSkipToken: true });

    // HTTP request function keeps required petId: string
    expect(implementation).toContain(
      'const showPetById = (\n    http: HttpClient,\n    petId: string\n  ): Promise<unknown> => {',
    );
    // Query key, query options, hook (and its getter), and prefetch accept undefined
    expect(implementation).toContain(
      'export const getShowPetByIdQueryKey = (petId: string | undefined,)',
    );
    expect(implementation).toContain(
      'export const getShowPetByIdQueryOptions = <TData = Awaited<ReturnType<typeof showPetById>>, TError = unknown>(http: HttpClient, petId: string | undefined,',
    );
    expect(implementation).toContain(
      'petId: string | undefined | (() => string | undefined)',
    );
    // Inlined queryFn ternary (no hoisted const queryFn) and no enabled guard
    expect(implementation).not.toContain('const queryFn: QueryFunction');
    expect(implementation).not.toContain('enabled: petId !== null');
    expect(implementation).toContain(
      'queryFn: petId === null || petId === undefined ? skipToken : (',
    );
    // Prefetch skips on skipToken as well as enabled === false
    expect(implementation).toContain(
      'if (queryOptions.enabled === false || queryOptions.queryFn === skipToken)',
    );
  });

  it('leaves output unchanged when useSkipToken is false', async () => {
    const { implementation } = await generateAngularPet({
      useSkipToken: false,
    });

    expect(implementation).toContain('const queryFn: QueryFunction');
    expect(implementation).toContain(
      'enabled: petId !== null && petId !== undefined',
    );
    expect(implementation).not.toContain('skipToken');
  });

  it('does not emit skipToken when the operation has no path params', async () => {
    const { implementation } = await generateAngularPet({
      useSkipToken: true,
      hasPathParam: false,
    });

    expect(implementation).not.toContain('skipToken');
    expect(implementation).toContain('const queryFn: QueryFunction');
  });

  it('falls back to enabled guard on @tanstack/angular-query-experimental < 5.28.0', async () => {
    const { implementation } = await generateAngularPet({
      useSkipToken: true,
      packageJson: {
        dependencies: { '@tanstack/angular-query-experimental': '5.27.0' },
      },
    });

    expect(implementation).not.toContain('skipToken');
    expect(implementation).toContain(
      'enabled: petId !== null && petId !== undefined',
    );
  });

  it('widens named path-parameter members while keeping HTTP params strict', async () => {
    const queryBuilder = builder({
      type: 'angular-query',
      options: {
        useQuery: true,
        usePrefetch: true,
        shouldExportKeys: true,
        useSkipToken: true,
      },
    })();
    const { implementation } = await queryBuilder.client(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        operationId: 'showPetById',
        operationName: 'showPetById',
        params: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: undefined,
            required: true,
            imports: [],
          },
        ],
        props: [
          {
            name: 'pathParams',
            definition: 'pathParams: ShowPetByIdPathParameters',
            implementation: '{ petId }: ShowPetByIdPathParameters',
            default: undefined,
            destructured: '{ petId }',
            required: true,
            type: GetterPropType.NAMED_PATH_PARAMS,
            schema: {
              name: 'ShowPetByIdPathParameters',
              model:
                'export type ShowPetByIdPathParameters = { petId: string };',
              imports: [],
            },
          },
        ],
        override: {
          useNamedParameters: true,
          requestOptions: true,
          query: {
            useQuery: true,
            usePrefetch: true,
            shouldExportKeys: true,
            useSkipToken: true,
          },
        },
      }),
      createTestGeneratorOptions({
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        context: {
          output: {
            client: OutputClient.ANGULAR_QUERY,
            httpClient: OutputHttpClient.ANGULAR,
            packageJson: {
              dependencies: { '@tanstack/angular-query': '5.108.0' },
            },
          },
        },
      }),
      OutputClient.ANGULAR_QUERY,
    );

    const widenedType =
      '{ [K in keyof ShowPetByIdPathParameters]: ShowPetByIdPathParameters[K] | undefined }';
    expect(implementation).toContain(
      'const showPetById = (\n    http: HttpClient,\n    { petId }: ShowPetByIdPathParameters',
    );
    expect(implementation).toContain(
      `export const getShowPetByIdQueryKey = ({ petId }: ${widenedType},)`,
    );
    expect(implementation).toContain(
      `getShowPetByIdQueryOptions = <TData = Awaited<ReturnType<typeof showPetById>>, TError = unknown>(http: HttpClient, { petId }: ${widenedType},`,
    );
    expect(implementation).toContain(
      `pathParams: ${widenedType} | (() => ${widenedType})`,
    );
    expect(implementation).toContain(
      `prefetchShowPetByIdQuery = async <TData = Awaited<ReturnType<typeof showPetById>>, TError = unknown>(\n queryClient: QueryClient, http: HttpClient, { petId }: ${widenedType},`,
    );
    expect(implementation).toContain(
      'queryFn: petId === null || petId === undefined ? skipToken : (() => showPetById(http, { petId })) satisfies QueryFunction<',
    );
  });

  it('gives inline queryFn an explicit QueryFunction context with signal and queryOptions mutator', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'orval-ng-skip-'));
    try {
      writeFileSync(
        path.join(workspace, 'append-tenant.ts'),
        'export const appendTenant = <T extends { queryKey: readonly unknown[] }>(options: T) => ({ ...options, queryKey: [...options.queryKey, "tenant-a"] });',
      );
      const queryBuilder = builder({
        type: 'angular-query',
        options: {
          useQuery: true,
          usePrefetch: true,
          shouldExportKeys: true,
          useSkipToken: true,
          signal: true,
          queryOptions: {
            path: './append-tenant.ts',
            name: 'appendTenant',
          },
        },
      })();
      const verbOption = createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        operationId: 'showPetById',
        operationName: 'showPetById',
        params: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: undefined,
            required: true,
            imports: [],
          },
        ],
        props: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: undefined,
            required: true,
            type: GetterPropType.PARAM,
          },
        ],
        override: {
          requestOptions: true,
          query: {
            useQuery: true,
            usePrefetch: true,
            shouldExportKeys: true,
            useSkipToken: true,
            signal: true,
          },
        },
      });
      const options = createTestGeneratorOptions({
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        context: {
          workspace,
          output: {
            target: path.join(workspace, 'endpoints.ts'),
            client: OutputClient.ANGULAR_QUERY,
            httpClient: OutputHttpClient.ANGULAR,
            packageJson: {
              dependencies: { '@tanstack/angular-query': '5.108.0' },
            },
          },
        },
      });

      await queryBuilder.resolveVerbOptions(
        [verbOption],
        options.context.output,
        options.context,
      );
      const { implementation } = await queryBuilder.client(
        verbOption,
        options,
        OutputClient.ANGULAR_QUERY,
      );

      expect(implementation).toContain(
        'queryFn: petId === null || petId === undefined ? skipToken : (({ signal }) => showPetById(http, petId, { signal, ...fetchOptions })) satisfies QueryFunction<',
      );
      expect(implementation).toContain('appendTenant({ queryKey, queryFn:');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('widens non-ASCII path params while keeping HTTP params strict', async () => {
    const queryBuilder = builder({
      type: 'angular-query',
      options: {
        useQuery: true,
        usePrefetch: true,
        shouldExportKeys: true,
        useSkipToken: true,
      },
    })();
    const { implementation } = await queryBuilder.client(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/pets/${编号}',
        pathRoute: '/pets/{编号}',
        operationId: 'showPetById',
        operationName: 'showPetById',
        params: [
          {
            name: '编号',
            definition: '编号: string',
            implementation: '编号: string',
            default: undefined,
            required: true,
            imports: [],
          },
        ],
        props: [
          {
            name: '编号',
            definition: '编号: string',
            implementation: '编号: string',
            default: undefined,
            required: true,
            type: GetterPropType.PARAM,
          },
        ],
        override: {
          requestOptions: true,
          query: {
            useQuery: true,
            usePrefetch: true,
            shouldExportKeys: true,
            useSkipToken: true,
          },
        },
      }),
      createTestGeneratorOptions({
        route: '/pets/${编号}',
        pathRoute: '/pets/{编号}',
        context: {
          output: {
            client: OutputClient.ANGULAR_QUERY,
            httpClient: OutputHttpClient.ANGULAR,
            packageJson: {
              dependencies: { '@tanstack/angular-query': '5.108.0' },
            },
          },
        },
      }),
      OutputClient.ANGULAR_QUERY,
    );

    expect(implementation).toContain(
      'const showPetById = (\n    http: HttpClient,\n    编号: string\n  ): Promise<unknown> => {',
    );
    expect(implementation).toContain(
      'export const getShowPetByIdQueryKey = (编号: string | undefined,)',
    );
    expect(implementation).toContain(
      'getShowPetByIdQueryOptions = <TData = Awaited<ReturnType<typeof showPetById>>, TError = unknown>(http: HttpClient, 编号: string | undefined,',
    );
    expect(implementation).toContain(
      '编号: string | undefined | (() => string | undefined)',
    );
    expect(implementation).toContain(
      'prefetchShowPetByIdQuery = async <TData = Awaited<ReturnType<typeof showPetById>>, TError = unknown>(\n queryClient: QueryClient, http: HttpClient, 编号: string | undefined,',
    );
    expect(implementation).toContain(
      'queryFn: 编号 === null || 编号 === undefined ? skipToken : (() => showPetById(http, 编号)) satisfies QueryFunction<',
    );
  });
});
