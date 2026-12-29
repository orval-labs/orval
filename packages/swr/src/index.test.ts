import {
  type GeneratorVerbOptions,
  type GetterParam,
  type GetterProp,
  GetterPropType,
  type GetterQueryParam,
  isFunction,
  OutputClient,
  OutputHttpClient,
  type ResReqTypesValue,
  Verbs,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { builder, generateSwr, generateSwrHeader } from './index';

describe('swr builder', () => {
  it('returns a valid builder function', () => {
    const result = builder();
    expect(result).toBeDefined();
    expect(isFunction(result)).toBe(true);
  });

  it('builder returns client builder with required methods', () => {
    const result = builder()();
    expect(result).toBeDefined();
    expect(result.client).toBeDefined();
    expect(result.dependencies).toBeDefined();
    expect(result.header).toBeDefined();
    expect(isFunction(result.client)).toBe(true);
    expect(isFunction(result.dependencies)).toBe(true);
    expect(isFunction(result.header)).toBe(true);
  });
});

describe('generateSwr — fetch runtimeValidation imports (#4136, #4137)', () => {
  const makeVerbOptions = ({
    definition,
    type,
    runtimeValidation = true,
  }: {
    definition: string;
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
        imports: [{ name: 'Item' }],
        types: {
          success: [
            {
              key: '200',
              value: definition,
              contentType: 'application/json',
              hasReadonlyProps: false,
              imports: [{ name: 'Item' }],
              isEnum: false,
              isRef: type !== 'array',
              schemas: [],
              type,
              dependencies: [],
            } satisfies ResReqTypesValue,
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
      },
    });

  const options = createTestGeneratorOptions({
    route: '/items',
    pathRoute: '/items',
    context: {
      output: {
        client: OutputClient.SWR,
        httpClient: OutputHttpClient.FETCH,
        schemas: { path: './model', type: 'zod', splitByTags: false },
      },
    },
  });

  it('imports the schema as a value and the Output alias it declares', async () => {
    const { implementation, imports } = await generateSwr(
      makeVerbOptions({ definition: 'Item', type: 'object' }),
      options,
      'swr',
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
    const { implementation, imports } = await generateSwr(
      makeVerbOptions({ definition: 'Item[]', type: 'array' }),
      options,
      'swr',
    );

    expect(implementation).toContain('zod.array(Item).parse(parsedBody)');
    expect(implementation).toContain('): Promise<ItemOutput[]> =>');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'Item', values: true }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'zod', namespaceImport: true }),
    );
  });

  it('keeps the schema import type-only when runtimeValidation is off', async () => {
    const { implementation, imports } = await generateSwr(
      makeVerbOptions({
        definition: 'Item',
        type: 'object',
        runtimeValidation: false,
      }),
      options,
      'swr',
    );

    expect(implementation).not.toContain('Item.parse(');
    expect(imports).toContainEqual({ name: 'Item' });
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'ItemOutput' }),
    );
  });
});

describe('generateSwrHeader SecondParameter helper (#4388)', () => {
  it('declares the helper when an operation override references it', () => {
    const clientImplementation =
      'export const listItems = (options?: SecondParameter<typeof customFetch>) => {};';
    const header = generateSwrHeader({
      title: 'Api',
      isRequestOptions: false,
      isMutator: true,
      isGlobalMutator: true,
      provideIn: false,
      hasAwaitedType: true,
      output: { httpClient: OutputHttpClient.AXIOS },
      verbOptions: {},
      clientImplementation,
    } as never);
    const implementation =
      typeof header === 'string' ? header : header.implementation;

    expect(implementation).toContain('type SecondParameter<');
  });
});

describe('generateSwr — shared runtime', () => {
  const verbOptions = createTestGeneratorVerbOptions({
    verb: 'get',
    route: '/pets',
    pathRoute: '/pets',
    operationId: 'listPets',
    operationName: 'listPets',
    typeName: 'listPets',
    override: {
      fetch: {
        includeHttpResponseReturnType: true,
        forceSuccessResponse: false,
      },
    },
  });
  const makeOptions = () => {
    const options = createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      context: {
        output: {
          client: OutputClient.SWR,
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
    const { implementation, imports } = await generateSwr(
      verbOptions,
      makeOptions(),
      'swr',
    );

    expect(implementation).toContain('execute<listPetsResponse>');
    expect(implementation).toContain('export const useListPets');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'execute', values: true }),
    );
  });

  it('emits the shared runtime file', async () => {
    const options = makeOptions();
    const files =
      (await builder()().extraFiles?.(
        { listPets: verbOptions },
        options.context.output,
        options.context,
      )) ?? [];

    expect(files.map(({ path }) => path)).toEqual(['/proj/src/runtime.ts']);
  });
});

describe('generateSwr — streaming responses', () => {
  const options = createTestGeneratorOptions({
    route: '/events',
    pathRoute: '/events',
    context: {
      output: {
        client: OutputClient.SWR,
        httpClient: OutputHttpClient.FETCH,
      },
    },
  });

  it.each(['text/event-stream', 'application/x-ndjson'])(
    'emits no hook for %s',
    async (contentType) => {
      const { implementation } = await generateSwr(
        createTestGeneratorVerbOptions({
          verb: 'get',
          route: '/events',
          pathRoute: '/events',
          operationId: 'streamEvents',
          operationName: 'streamEvents',
          typeName: 'streamEvents',
          response: {
            definition: { success: 'string', errors: '' },
            contentTypes: [contentType],
            types: {
              success: [
                {
                  key: '200',
                  value: 'string',
                  contentType,
                  hasReadonlyProps: false,
                  imports: [],
                  isEnum: false,
                  isRef: false,
                  schemas: [],
                  type: 'string',
                  dependencies: [],
                },
              ],
            },
          },
        }),
        options,
        'swr',
      );

      expect(implementation).toContain('/events');
      expect(implementation).not.toContain('useStreamEvents');
    },
  );

  it('emits hooks when only an error response is a stream', async () => {
    const { implementation } = await generateSwr(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/events',
        pathRoute: '/events',
        operationId: 'streamEvents',
        operationName: 'streamEvents',
        typeName: 'streamEvents',
        response: {
          definition: { success: 'string', errors: 'string' },
          contentTypes: ['application/json', 'text/event-stream'],
          types: {
            success: [
              {
                key: '200',
                value: 'string',
                contentType: 'application/json',
                hasReadonlyProps: false,
                imports: [],
                isEnum: false,
                isRef: false,
                schemas: [],
                type: 'string',
                dependencies: [],
              },
            ],
          },
        },
      }),
      options,
      'swr',
    );

    expect(implementation).toContain('useStreamEvents');
  });
});

describe('generateSwr: query parameter types', () => {
  const compact = (code: string) => code.replaceAll(/\s/g, '');

  const cases: {
    name: string;
    route: string;
    pathRoute: string;
    props: GetterProp[];
    params?: GetterParam[];
    queryParams?: GetterQueryParam;
    expectedParam: string;
    expectedKeyBody: string;
    expectedInfiniteFetcher: string;
    hasQueryParams: boolean;
  }[] = [
    {
      name: 'required query params',
      route: '/pets',
      pathRoute: '/pets',
      props: [
        {
          name: 'params',
          definition: 'params: ListPetsParams',
          implementation: 'params: ListPetsParams',
          default: false,
          required: true,
          type: GetterPropType.QUERY_PARAM,
        },
      ],
      queryParams: {
        schema: {
          name: 'ListPetsParams',
          model: 'export type ListPetsParams = { limit: number };',
          imports: [],
        },
        deps: [],
        isOptional: false,
      },
      expectedParam: 'params: ListPetsParams',
      expectedKeyBody: '[`/pets`, ...(params ? [params]: [])] as const;',
      expectedInfiniteFetcher:
        'const swrFn = ([_url, pageParams]: [string, ListPetsParams & { page: number }]) => listPets(pageParams, axiosOptions)',
      hasQueryParams: true,
    },
    {
      name: 'optional query params',
      route: '/pets',
      pathRoute: '/pets',
      props: [
        {
          name: 'params',
          definition: 'params?: ListPetsParams',
          implementation: 'params?: ListPetsParams',
          default: false,
          required: false,
          type: GetterPropType.QUERY_PARAM,
        },
      ],
      queryParams: {
        schema: {
          name: 'ListPetsParams',
          model: 'export type ListPetsParams = { limit?: number };',
          imports: [],
        },
        deps: [],
        isOptional: true,
      },
      expectedParam: 'params?: ListPetsParams',
      expectedKeyBody: '[`/pets`, ...(params ? [params]: [])] as const;',
      expectedInfiniteFetcher:
        'const swrFn = ([_url, pageParams]: [string, ListPetsParams & { page: number }]) => listPets(pageParams, axiosOptions)',
      hasQueryParams: true,
    },
    {
      name: 'absent query params',
      route: '/pets/${petId}',
      pathRoute: '/pets/{petId}',
      params: [
        {
          name: 'petId',
          definition: 'petId: string',
          implementation: 'petId: string',
          default: false,
          required: true,
          imports: [],
        },
      ],
      props: [
        {
          name: 'petId',
          definition: 'petId: string',
          implementation: 'petId: string',
          default: false,
          required: true,
          type: GetterPropType.PARAM,
        },
      ],
      expectedParam: 'petId: string',
      expectedKeyBody: '[`/pets/${petId}`] as const;',
      expectedInfiniteFetcher:
        'const swrFn = ([_url]: [string]) => listPets(petId, axiosOptions)',
      hasQueryParams: false,
    },
  ];

  it.each(cases)(
    'generates request, key, hook and infinite fetcher types for $name',
    async ({
      route,
      pathRoute,
      props,
      params,
      queryParams,
      expectedParam,
      expectedKeyBody,
      expectedInfiniteFetcher,
      hasQueryParams,
    }) => {
      const verbOptions = createTestGeneratorVerbOptions({
        verb: Verbs.GET,
        route,
        pathRoute,
        operationId: 'listPets',
        operationName: 'listPets',
        typeName: 'listPets',
        response: {
          definition: { success: 'Pet[]', errors: 'Error' },
        },
        params,
        props,
        queryParams,
        override: {
          swr: { useInfinite: true },
        },
      });
      const options = createTestGeneratorOptions({
        route,
        pathRoute,
        context: {
          output: {
            client: OutputClient.SWR,
            httpClient: OutputHttpClient.AXIOS,
          },
        },
      });

      const { implementation } = await generateSwr(verbOptions, options, 'swr');
      const code = compact(implementation);

      for (const fragment of [
        `export const listPets = (${expectedParam}, options?: AxiosRequestConfig): Promise<AxiosResponse<Pet[]>> => {`,
        `export const getListPetsKey = (${expectedParam},) => ${expectedKeyBody}`,
        `export const useListPets = <TError = AxiosError<Error>>(${expectedParam}, options?: {`,
        `export const useListPetsInfinite = <TError = AxiosError<Error>>(${expectedParam}, options?: {`,
        expectedInfiniteFetcher,
      ]) {
        expect(code).toContain(compact(fragment));
      }

      if (!hasQueryParams) {
        expect(implementation).not.toContain('pageParams');
        expect(implementation).not.toContain('ListPetsParams');
      }
    },
  );
});
