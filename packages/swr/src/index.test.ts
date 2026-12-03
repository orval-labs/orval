import {
  type GeneratorVerbOptions,
  isFunction,
  OutputClient,
  OutputHttpClient,
  type ResReqTypesValue,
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
