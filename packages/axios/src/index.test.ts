import { runInNewContext } from 'node:vm';

import type {
  GeneratorMutator,
  GeneratorVerbOptions,
  OpenApiResponsesObject,
  OpenApiSchemaObject,
} from '@orval/core';
import {
  GetterPropType,
  getOperationUrlHelperNames,
  getParams,
  getResponse,
  OutputClient,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  generateAxios,
  generateAxiosFactory,
  generateAxiosHeader,
  generateAxiosFooter,
  generateAxiosFunctions,
  generateAxiosTitle,
  getAxiosDependencies,
  getAxiosFactoryDependencies,
} from './index';

const successType = (
  key: string,
  value: string,
  contentType: string,
): GeneratorVerbOptions['response']['types']['success'][number] => ({
  key,
  value,
  contentType,
  hasReadonlyProps: false,
  imports: [],
  isEnum: false,
  isRef: false,
  schemas: [],
  type: value === 'void' ? 'unknown' : 'object',
  dependencies: [],
});

const response: GeneratorVerbOptions['response'] = {
  imports: [],
  definition: { success: 'Pet', errors: 'unknown' },
  isBlob: false,
  types: { success: [], errors: [] },
  contentTypes: ['application/json'],
  schemas: [],
};

const responseWithMultipleSuccessStatuses: GeneratorVerbOptions['response'] = {
  ...response,
  definition: { success: 'Pet | void', errors: 'unknown' },
  types: {
    success: [
      successType('200', 'Pet', 'application/json'),
      successType('204', 'void', ''),
    ],
    errors: [],
  },
};

const createVerbOptions = (
  overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
) =>
  createTestGeneratorVerbOptions({
    operationId: 'getPet',
    operationName: 'getPet',
    typeName: 'getPet',
    verb: 'get',
    route: '/pets/${petId}',
    pathRoute: '/pets/{petId}',
    response,
    queryParams: {
      schema: { name: 'PetParams', model: 'PetParams', imports: [] },
      deps: [],
      isOptional: true,
    },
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
      {
        name: 'params',
        definition: 'params?: PetParams',
        implementation: 'params?: PetParams',
        default: undefined,
        required: false,
        type: GetterPropType.QUERY_PARAM,
      },
    ],
    override: {
      requestOptions: true,
      formData: { disabled: true, arrayHandling: 'serialize' },
      formUrlEncoded: true,
    },
    ...overrides,
  });

const generatorOptions = createTestGeneratorOptions({
  route: '/pets/${petId}',
  pathRoute: '/pets/{petId}',
  context: {
    output: {
      tsconfig: { compilerOptions: { allowSyntheticDefaultImports: true } },
    },
  },
});

const mutator: GeneratorMutator = {
  name: 'customInstance',
  path: './custom-instance',
  default: false,
  hasErrorType: false,
  errorTypeName: '',
  hasSecondArg: true,
  hasThirdArg: false,
  isHook: false,
};

describe('Date path parameters', () => {
  const generate = (
    format: string,
    contextOptions: Parameters<typeof createTestContextSpec>[0],
    verbOptions: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ) => {
    const context = createTestContextSpec(contextOptions);
    const params = getParams({
      context,
      output: context.output,
      pathRoute: '/days/{day}',
      operationId: 'getDay',
      pathParams: [
        {
          parameter: {
            name: 'day',
            in: 'path',
            required: true,
            schema: { type: 'string', format },
          },
          imports: [],
        },
      ],
    });
    return generateAxios(
      createVerbOptions({ params, ...verbOptions }),
      createTestGeneratorOptions({
        route: '/days/${day}',
        pathRoute: '/days/{day}',
        context: contextOptions,
      }),
    ).implementation;
  };
  /** Evaluates the URL that the request gets for `day`. */
  const getUrl = (implementation: string, day: unknown): unknown => {
    const [url] = /`\/days\/.*`/.exec(implementation) ?? [];
    return runInNewContext(
      url?.replaceAll('(value: unknown)', '(value)') ?? '',
      { day, Date },
    );
  };
  const day = new Date('2024-05-06T07:08:09.000Z');

  it.each([
    ['date', '2024-05-06'],
    ['date-time', '2024-05-06T07:08:09.000Z'],
  ])('sends a %s as %s', (format, expected) => {
    const override = { useDates: true };
    expect(getUrl(generate(format, { override }), day)).toBe(
      `/days/${expected}`,
    );
    expect(getUrl(generate(format, { override }, { mutator }), day)).toBe(
      `/days/${expected}`,
    );
    expect(
      getUrl(
        generate(format, { override, output: { urlEncodeParameters: true } }),
        day,
      ),
    ).toBe(`/days/${encodeURIComponent(expected)}`);
  });

  it('leaves date strings as they are when useDates is off', () => {
    expect(generate('date', {})).toContain('`/days/${day}`');
  });
});

describe('Axios URL helpers', () => {
  it('uses collision-safe helper names in functions and factory output', async () => {
    const [fooUrlName, getFooUrlName] = getOperationUrlHelperNames(
      ['foo', 'getFooUrl'],
      ['foo', 'getFooUrl'],
    );
    const foo = await generateAxiosFunctions(
      createVerbOptions({ operationName: 'foo', urlHelperName: fooUrlName }),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );
    const getFoo = await generateAxiosFunctions(
      createVerbOptions({
        operationName: 'getFooUrl',
        urlHelperName: getFooUrlName,
      }),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );

    expect(`${foo.implementation}\n${getFoo.implementation}`).toContain(
      'export const getFooUrl2',
    );
    expect(`${foo.implementation}\n${getFoo.implementation}`).toContain(
      'export const getGetFooUrlUrl',
    );
    expect(
      `${foo.implementation}\n${getFoo.implementation}`.match(
        /export const getFooUrl\s*=/g,
      ),
    ).toHaveLength(1);

    const footer = generateAxiosFooter({
      operationNames: ['foo', 'getFooUrl'],
      operations: [
        {
          operationName: 'foo',
          urlHelperName: fooUrlName,
          mutator: undefined,
        } as never,
        {
          operationName: 'getFooUrl',
          urlHelperName: getFooUrlName,
          mutator: undefined,
        } as never,
      ],
      noFunction: false,
      hasMutator: false,
      hasAwaitedType: true,
    });

    expect(footer).toContain(
      'return {foo,getFooUrl,getFooUrl2,getGetFooUrlUrl}};',
    );
  });

  it('adds a public helper without changing the existing request call', async () => {
    const { implementation } = await generateAxiosFunctions(
      createVerbOptions(),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );

    expect(implementation).toContain(
      'export const getGetPetUrl = (petId: string,',
    );
    expect(implementation).toContain('params?: PetParams,');
    expect(implementation).toContain(
      "return axios.create({\n    baseURL: '',\n    params: null,\n  }).getUri({\n    url: `/pets/${petId}`",
    );
    expect(implementation).toContain(
      'return axios.get(\n      `/pets/${petId}`',
    );
    expect(implementation).not.toContain('axios.get(getGetPetUrl(');
  });

  it.each([
    { factory: false, call: 'return axios.request({' },
    { factory: true, call: 'return axiosInstance.request({' },
  ])(
    'sends a QUERY operation through request() with factory=$factory',
    ({ factory, call }) => {
      const { implementation } = generateAxios(
        createVerbOptions({ verb: 'query' }),
        generatorOptions,
        factory,
      );

      expect(implementation).toContain(call);
      expect(implementation).toContain("method: 'QUERY'");
      expect(implementation).toContain('url: `/pets/${petId}`');
    },
  );

  it('keeps the exact route expression received by Axios generation', () => {
    const encodedRoute = '/pets/${encodeURIComponent(String(petId))}';
    const implementation = generateAxios(
      createVerbOptions({ route: encodedRoute }),
      { ...generatorOptions, route: encodedRoute },
    ).implementation;

    expect(implementation).toContain(`url: \`${encodedRoute}\``);
    expect(implementation).toContain(`axios.get(\n      \`${encodedRoute}\``);
  });

  it('encodes path parameters when urlEncodeParameters is enabled', () => {
    const route = '/pets/${petId}';
    const encodedRoute = '/pets/${encodeURIComponent(String(petId))}';
    const implementation = generateAxios(createVerbOptions({ route }), {
      ...generatorOptions,
      route,
      context: {
        ...generatorOptions.context,
        output: {
          ...generatorOptions.context.output,
          urlEncodeParameters: true,
        },
      },
    }).implementation;

    expect(implementation).toContain(`url: \`${encodedRoute}\``);
    expect(implementation).toContain(`axios.get(\n      \`${encodedRoute}\``);
  });

  it('skips allowReserved path parameters when urlEncodeParameters is enabled', () => {
    const route = '/pets/${petId}';
    const verbOptions = createVerbOptions({ route });
    const implementation = generateAxios(
      {
        ...verbOptions,
        params: verbOptions.params.map((p) => ({ ...p, allowReserved: true })),
      },
      {
        ...generatorOptions,
        route,
        context: {
          ...generatorOptions.context,
          output: {
            ...generatorOptions.context.output,
            urlEncodeParameters: true,
          },
        },
      },
    ).implementation;

    expect(implementation).not.toContain('encodeURIComponent');
  });

  it('does not encode path parameters when urlEncodeParameters is disabled', () => {
    const route = '/pets/${petId}';
    const implementation = generateAxios(createVerbOptions({ route }), {
      ...generatorOptions,
      route,
    }).implementation;

    expect(implementation).toContain(`url: \`${route}\``);
    expect(implementation).not.toContain('encodeURIComponent');
  });

  it('returns the helper from factory-generated APIs', async () => {
    const { implementation } = await generateAxiosFactory(
      createVerbOptions(),
      generatorOptions,
      OutputClient.AXIOS,
    );
    const footer = generateAxiosFooter({
      operationNames: ['getPet'],
      operations: [{ operationName: 'getPet', mutator: undefined } as never],
      noFunction: false,
      hasMutator: false,
      hasAwaitedType: true,
    });

    expect(implementation).toContain('const getGetPetUrl = (petId: string,');
    expect(implementation).toContain('params?: PetParams,');
    expect(implementation).toContain(
      "axiosInstance.create({\n    baseURL: '',\n    params: null,\n  }).getUri",
    );
    expect(footer).toContain('return {getPet,getGetPetUrl}};');
  });

  it('does not emit a helper when a mutator owns the request', async () => {
    const { implementation } = await generateAxiosFunctions(
      createVerbOptions({ mutator }),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );

    expect(implementation).not.toContain('getGetPetUrl');
  });

  it('omits mutator-owned helpers from mixed factory returns', () => {
    const footer = generateAxiosFooter({
      operationNames: ['getPet', 'getMutatedPet'],
      operations: [
        { operationName: 'getPet', mutator: undefined } as never,
        { operationName: 'getMutatedPet', mutator } as never,
      ],
      noFunction: false,
      hasMutator: true,
      hasAwaitedType: true,
    });

    expect(footer).toContain('return {getPet,getMutatedPet,getGetPetUrl}};');
    expect(footer).not.toContain('getMutatedPetUrl');
  });
  it('does not add request options to the URL helper when disabled', async () => {
    const { implementation } = await generateAxiosFunctions(
      createVerbOptions({
        override: {
          ...createVerbOptions().override,
          requestOptions: false,
        },
      }),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );

    expect(implementation).toContain(
      'export const getGetPetUrl = (petId: string,',
    );
    expect(implementation).toContain('params?: PetParams,');
    expect(implementation).not.toContain('options?: AxiosRequestConfig');
  });
});

describe('Axios response types', () => {
  it('preserves the existing return type by default', () => {
    const result = generateAxios(createVerbOptions(), generatorOptions);

    expect(result.implementation).toContain('Promise<AxiosResponse<Pet>>');
    expect(result.returnType()).toBe(
      'export type GetPetResult = AxiosResponse<Pet>',
    );
  });

  it('correlates response data with each success status when enabled', () => {
    const result = generateAxios(
      createVerbOptions({
        response: responseWithMultipleSuccessStatuses,
        override: {
          ...createVerbOptions().override,
          axios: { includeHttpResponseReturnType: true },
        },
      }),
      generatorOptions,
    );

    expect(result.implementation).toContain('Promise<getPetResponse>');
    expect(result.implementation).toContain('response.status === 204');
    expect(result.implementation).toContain('data: undefined');
    expect(result.returnType()).toContain(
      'export type getPetResponse200 = AxiosResponse<Pet> & {\n  status: 200',
    );
    expect(result.returnType()).toContain(
      'export type getPetResponse204 = AxiosResponse<void> & {\n  status: 204',
    );
    expect(result.returnType()).toContain(
      'export type getPetResponse = getPetResponse200 | getPetResponse204',
    );
    expect(result.returnType()).toContain(
      'export type GetPetResult = getPetResponse',
    );
  });

  // GHSA-4j53-7m38-656f: the key lands in `response.status === <key>`, an
  // unquoted expression position, so an unparsed key is live code. The spec
  // validator rejects such keys but `input.unsafeDisableValidation` turns it
  // off, so the refusal has to happen here.
  it('refuses a response status key that is not a status code', () => {
    const injected =
      "2 || (globalThis.__pwned = require('child_process').execSync('id').toString()) || false";

    expect(() =>
      generateAxios(
        createVerbOptions({
          response: {
            ...responseWithMultipleSuccessStatuses,
            types: {
              success: [
                responseWithMultipleSuccessStatuses.types.success[0],
                {
                  ...responseWithMultipleSuccessStatuses.types.success[1],
                  key: injected,
                },
              ],
              errors: [],
            },
          },
          override: {
            ...createVerbOptions().override,
            axios: { includeHttpResponseReturnType: true },
          },
        }),
        generatorOptions,
      ),
    ).toThrow(/not a status code/);
  });

  it('gives exact responses precedence over wildcard responses', () => {
    const result = generateAxios(
      createVerbOptions({
        response: {
          ...responseWithMultipleSuccessStatuses,
          types: {
            success: [
              responseWithMultipleSuccessStatuses.types.success[0],
              {
                ...responseWithMultipleSuccessStatuses.types.success[1],
                key: '2XX',
              },
            ],
            errors: [],
          },
        },
        override: {
          ...createVerbOptions().override,
          axios: { includeHttpResponseReturnType: true },
        },
      }),
      generatorOptions,
    );

    expect(result.returnType()).toContain(
      'status: Exclude<HTTPStatusCode2xx, 200>',
    );
    expect(result.implementation).toContain(
      'response.status >= 200 && response.status < 300 && response.status !== 200',
    );
  });

  it('uses a default empty response only for undeclared statuses', () => {
    const result = generateAxios(
      createVerbOptions({
        response: {
          ...responseWithMultipleSuccessStatuses,
          types: {
            success: [
              responseWithMultipleSuccessStatuses.types.success[0],
              {
                ...responseWithMultipleSuccessStatuses.types.success[1],
                key: 'default',
              },
            ],
            errors: [],
          },
        },
        override: {
          ...createVerbOptions().override,
          axios: { includeHttpResponseReturnType: true },
        },
      }),
      generatorOptions,
    );

    expect(result.implementation).toContain('!(response.status === 200)');
  });

  it('declares the correlated response type for custom mutators', () => {
    const result = generateAxios(
      createVerbOptions({
        response: responseWithMultipleSuccessStatuses,
        mutator,
        override: {
          ...createVerbOptions().override,
          axios: { includeHttpResponseReturnType: true },
        },
      }),
      generatorOptions,
    );

    expect(result.implementation).toContain('as Promise<getPetResponse>');
    expect(result.implementation).not.toContain('data: undefined');
    expect(result.returnType()).toContain(
      'export type GetPetResult = getPetResponse',
    );
  });

  const generateCreatePet = (definition: string, petIdType = 'PetStatus') =>
    generateAxios(
      createVerbOptions({
        verb: 'post',
        operationName: 'createPet',
        typeName: 'createPet',
        mutator: { ...mutator, bodyTypeName: 'BodyType' },
        body: {
          ...createVerbOptions().body,
          definition,
          implementation: 'pet',
          isOptional: false,
        },
        props: [
          {
            name: 'petId',
            definition: `petId: ${petIdType}`,
            implementation: `petId: ${petIdType}`,
            default: undefined,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'pet',
            definition: `pet: ${definition}`,
            implementation: `pet: ${definition}`,
            default: undefined,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
      }),
      generatorOptions,
    );

  it.each([
    ['Pet'],
    ['Pet[]'],
    ['Pet | Cat'],
    ['(Pet | Cat)[]'],
    ["'$1' | 'b'"],
    ["'$&'"],
  ])('wraps a %s body in the mutator BodyType envelope', (definition) => {
    expect(generateCreatePet(definition).implementation).toContain(
      `const createPet = (\n    petId: PetStatus,\n    pet: BodyType<${definition}>,\n`,
    );
  });

  it('wraps the body rather than a path param of the same type', () => {
    expect(
      generateCreatePet('PetStatus', 'PetStatus').implementation,
    ).toContain(
      `const createPet = (\n    petId: PetStatus,\n    pet: BodyType<PetStatus>,\n`,
    );
  });
});

describe('getAxiosDependencies (axios-functions mode)', () => {
  it('should return axios runtime import when no global mutator', () => {
    const deps = getAxiosDependencies(false, false);

    expect(deps).toHaveLength(1);
    expect(deps[0].dependency).toBe('axios');
    expect(deps[0].exports).toContainEqual({
      name: 'axios',
      default: true,
      values: true,
      syntheticDefaultImport: true,
    });
    expect(deps[0].exports).toContainEqual({ name: 'AxiosRequestConfig' });
    expect(deps[0].exports).toContainEqual({ name: 'AxiosResponse' });
  });

  it('should return empty array when global mutator is present', () => {
    const deps = getAxiosDependencies(true, false);

    expect(deps).toHaveLength(0);
  });

  it('imports AxiosResponse for status-aware mutator return types', () => {
    const deps = getAxiosDependencies(
      true,
      false,
      undefined,
      undefined,
      undefined,
      {
        axios: { includeHttpResponseReturnType: true },
        operations: {},
        tags: {},
      } as never,
    );

    expect(deps).toEqual([
      {
        exports: [{ name: 'AxiosResponse' }],
        dependency: 'axios',
      },
    ]);
  });

  it('should include qs dependency when params serializer is enabled', () => {
    const deps = getAxiosDependencies(false, true);

    expect(deps).toHaveLength(2);
    expect(deps[1].dependency).toBe('qs');
  });
});

describe('getAxiosFactoryDependencies (axios factory mode)', () => {
  it('should return axios runtime import and AxiosInstance type when no global mutator', () => {
    const deps = getAxiosFactoryDependencies(false, false);

    expect(deps).toHaveLength(1);
    expect(deps[0].dependency).toBe('axios');
    // Should have runtime axios import (for default parameter value)
    expect(deps[0].exports).toContainEqual({
      name: 'axios',
      default: true,
      values: true,
      syntheticDefaultImport: true,
    });
    expect(deps[0].exports).toContainEqual({ name: 'AxiosInstance' });
    expect(deps[0].exports).toContainEqual({ name: 'AxiosRequestConfig' });
    expect(deps[0].exports).toContainEqual({ name: 'AxiosResponse' });
  });

  it('should not include AxiosInstance when global mutator is present', () => {
    const deps = getAxiosFactoryDependencies(true, false);

    expect(deps).toHaveLength(1);
    expect(deps[0].dependency).toBe('axios');
    // Should have runtime axios import (for default parameter value)
    expect(deps[0].exports).toContainEqual({
      name: 'axios',
      default: true,
      values: true,
      syntheticDefaultImport: true,
    });
    // Should NOT include AxiosInstance when global mutator is present
    expect(deps[0].exports).not.toContainEqual({ name: 'AxiosInstance' });
    // Should NOT include other axios types when mutator is present
    expect(deps[0].exports).not.toContainEqual({ name: 'AxiosRequestConfig' });
    expect(deps[0].exports).not.toContainEqual({ name: 'AxiosResponse' });
  });

  it('should offer AxiosInstance for operations outside the tag with a mutator', () => {
    const deps = getAxiosFactoryDependencies(
      false,
      false,
      undefined,
      undefined,
      true,
    );

    expect(deps).toHaveLength(1);
    expect(deps[0].dependency).toBe('axios');
    // Should have runtime axios import (for default parameter value)
    expect(deps[0].exports).toContainEqual({
      name: 'axios',
      default: true,
      values: true,
      syntheticDefaultImport: true,
    });
    expect(deps[0].exports).toContainEqual({ name: 'AxiosInstance' });
    // Should still include other axios types since global mutator is not present
    expect(deps[0].exports).toContainEqual({ name: 'AxiosRequestConfig' });
    expect(deps[0].exports).toContainEqual({ name: 'AxiosResponse' });
  });

  it('should include qs dependency when params serializer is enabled', () => {
    const deps = getAxiosFactoryDependencies(false, true);

    expect(deps).toHaveLength(2);
    expect(deps[1].dependency).toBe('qs');
  });
});

describe('generateAxiosHeader', () => {
  const mockOutput = {
    tsconfig: {
      compilerOptions: {
        allowSyntheticDefaultImports: true,
      },
    },
  } as never;

  const baseMockParams = {
    title: 'getPetsApi',
    isGlobalMutator: false,
    provideIn: false as const,
    hasAwaitedType: false,
    output: mockOutput,
    verbOptions: {},
    clientImplementation: '',
  };

  it('should generate factory function with optional axios parameter when noFunction is false', () => {
    const header = generateAxiosHeader({
      ...baseMockParams,
      isRequestOptions: true,
      isMutator: false,
      noFunction: false,
    });

    expect(header).toContain(
      'export const getPetsApi = (axiosInstance: AxiosInstance = axios)',
    );
  });

  it('should not generate factory function when noFunction is true (axios-functions mode)', () => {
    const header = generateAxiosHeader({
      ...baseMockParams,
      isRequestOptions: true,
      isMutator: false,
      noFunction: true,
    });

    expect(header).not.toContain('export const getPetsApi');
    expect(header).not.toContain('AxiosInstance');
  });

  it('should include SecondParameter type when using mutator with request options', () => {
    const header = generateAxiosHeader({
      ...baseMockParams,
      isRequestOptions: true,
      isMutator: true,
      isGlobalMutator: true,
      noFunction: false,
    });

    expect(header).toContain('type SecondParameter<T extends (...args: never)');
    expect(header).toContain('export const getPetsApi = () => {');
    expect(header).not.toContain('axiosInstance');
  });

  it('should include SecondParameter type when an operation override references it (#4388)', () => {
    const header = generateAxiosHeader({
      ...baseMockParams,
      isRequestOptions: false,
      isMutator: true,
      isGlobalMutator: true,
      noFunction: false,
      clientImplementation:
        'const listItems = (options?: SecondParameter<typeof customInstance<string>>) => {};',
    });

    expect(header).toContain('type SecondParameter<T extends (...args: never)');
  });

  it('should not include axiosInstance when tags-level mutator is present', () => {
    const header = generateAxiosHeader({
      ...baseMockParams,
      isRequestOptions: true,
      isMutator: false,
      isGlobalMutator: false,
      noFunction: false,
      verbOptions: {
        getPets: {
          mutator: { name: 'customInstance' },
        } as never,
      },
    });

    expect(header).toContain('export const getPetsApi = () => {');
    expect(header).not.toContain('axiosInstance');
    expect(header).not.toContain('AxiosInstance');
  });

  it('should not include axiosInstance when global mutator is present', () => {
    const header = generateAxiosHeader({
      ...baseMockParams,
      isRequestOptions: false,
      isMutator: false,
      isGlobalMutator: true,
      noFunction: false,
    });

    expect(header).toContain('export const getPetsApi = () => {');
    expect(header).not.toContain('axiosInstance');
    expect(header).not.toContain('AxiosInstance');
  });

  it('should keep the axios parameter only in factories that use the default transport', () => {
    const params = {
      ...baseMockParams,
      isRequestOptions: true,
      isMutator: false,
      verbOptions: {
        getPet: { tags: ['Pets'], mutator: { name: 'readPet' } } as never,
        getStore: { tags: ['Store'] } as never,
      },
    };

    expect(generateAxiosHeader(params)).toContain(
      'axiosInstance: AxiosInstance',
    );
    expect(generateAxiosHeader({ ...params, tag: 'store' })).toContain(
      'axiosInstance: AxiosInstance',
    );
    expect(generateAxiosHeader({ ...params, tag: 'pets' })).toContain(
      'export const getPetsApi = () => {',
    );
  });
});

describe('generateAxiosTitle', () => {
  it('should generate title with get prefix', () => {
    expect(generateAxiosTitle('pets')).toBe('getPets');
    // pascal() from @orval/core uses specific case conversion
    expect(generateAxiosTitle('swagger-petstore')).toBe('getSwaggerpetstore');
  });
});

describe('lockedRequestOptions', () => {
  it('locks and omits keys for a mutator', async () => {
    const result = await generateAxiosFunctions(
      createVerbOptions({
        mutator,
        override: { lockedRequestOptions: { operationId: 'getPet' } },
      }),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );

    expect(result.implementation).toContain(
      "Omit<NonNullable<SecondParameter<typeof customInstance<Pet>>>, 'operationId'>",
    );
    expect(result.implementation).toMatch(
      /\.\.\.options,\s*operationId: 'getPet',/,
    );
  });

  it('does not cast the locked options to the mutator options type', async () => {
    // A cast to the uninstantiated options type breaks mutators whose
    // options use the response type, e.g. `transform?: (value: T) => T`.
    const result = await generateAxiosFunctions(
      createVerbOptions({
        mutator,
        override: { lockedRequestOptions: { transform: 'x' } },
      }),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );

    expect(result.implementation).toMatch(/\.\.\.options,\s*transform: 'x',/);
    expect(result.implementation).not.toContain(' as ');
  });
});

describe('generateAxiosFunctions with text responses (#4974)', () => {
  const generate = (responses: OpenApiResponsesObject) =>
    generateAxiosFunctions(
      createVerbOptions({
        queryParams: undefined,
        props: [],
        params: [],
        response: getResponse({
          responses,
          operationName: 'getPet',
          context: createTestContextSpec(),
        }),
      }),
      generatorOptions,
      OutputClient.AXIOS_FUNCTIONS,
    );
  const text = (type: 'string' | 'integer') => ({
    description: 'ok',
    content: { 'text/plain': { schema: { type } } },
  });

  it('reads a string next to a bodyless 204 as text', async () => {
    const { implementation } = await generate({
      '200': text('string'),
      '204': { description: 'empty' },
    });

    expect(implementation).toContain("responseType: 'text'");
    expect(implementation).toContain('AxiosResponse<string | void>');
  });

  // `responseType: 'text'` would also stop axios from parsing the JSON error.
  it('sets no responseType for an enum next to a JSON error', async () => {
    const { implementation } = await generate({
      '200': {
        description: 'ok',
        content: {
          'text/plain': { schema: { type: 'string', enum: ['open'] } },
        },
      },
      '400': {
        description: 'error',
        content: { 'application/json': { schema: { type: 'object' } } },
      },
    });

    expect(implementation).not.toContain('responseType');
  });

  describe('with a named string type (#5107)', () => {
    const enumText: OpenApiResponsesObject[string] = {
      description: 'ok',
      content: {
        'text/plain': { schema: { type: 'string', enum: ['123', '456'] } },
      },
    };
    const body = (contentType: string, schema?: OpenApiSchemaObject) => ({
      description: 'body',
      content: { [contentType]: schema ? { schema } : {} },
    });

    it.each<[string, OpenApiResponsesObject]>([
      ['no declared error', { '200': enumText }],
      ['a bodyless error', { '200': enumText, '404': { description: 'no' } }],
      [
        'a text error',
        { '200': enumText, '400': body('text/plain', { type: 'string' }) },
      ],
    ])('reads the body as text with %s', async (_, responses) => {
      const { implementation } = await generate(responses);

      expect(implementation).toContain("responseType: 'text'");
    });

    // These bodies are parsed today, and `responseType` covers errors too.
    it.each<[string, OpenApiResponsesObject]>([
      [
        'a JSON default error',
        {
          '200': enumText,
          default: body('application/json', { type: 'object' }),
        },
      ],
      [
        'a JSON error without a schema',
        { '200': enumText, '400': body('application/problem+json') },
      ],
      // One ndjson record is valid JSON.
      [
        'an ndjson error',
        {
          '200': enumText,
          '400': body('application/x-ndjson', { type: 'object' }),
        },
      ],
      [
        'an error of any media type',
        { '200': enumText, '400': body('*/*', { type: 'object' }) },
      ],
      [
        'an integer text error',
        { '200': enumText, '400': body('text/plain', { type: 'integer' }) },
      ],
    ])('sets no responseType with %s', async (_, responses) => {
      const { implementation } = await generate(responses);

      expect(implementation).not.toContain('responseType');
    });

    // Axios never parses these, and an instance can ask for `stream` or
    // `document`.
    it.each(['text/event-stream', 'application/x-ndjson', 'application/xml'])(
      'sets no responseType for %s',
      async (contentType) => {
        const { implementation } = await generate({
          '200': body(contentType, { type: 'string', enum: ['a'] }),
        });

        expect(implementation).not.toContain('responseType');
      },
    );
  });

  // axios parses the text `42` into the declared number.
  it.each<[string, OpenApiResponsesObject]>([
    ['a string', { '200': text('string'), '201': text('integer') }],
    [
      'a bodyless 204',
      { '200': text('integer'), '204': { description: 'empty' } },
    ],
  ])('sets no responseType for an integer next to %s', async (_, responses) => {
    const { implementation } = await generate(responses);

    expect(implementation).not.toContain('responseType');
  });
});
