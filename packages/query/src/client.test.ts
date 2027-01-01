import type {
  GeneratorMutator,
  GeneratorOptions,
  GeneratorVerbOptions,
  OpenApiResponseObject,
  OpenApiSchemaObject,
  PackageJson,
  ResReqTypesValue,
} from '@orval/core';
import {
  getAngularHeadersExpression,
  getResponse,
  GetterPropType,
  getOperationUrlHelperNames,
  OutputHttpClient,
} from '@orval/core';
import { describe, expect, it, vi } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
  type TestOverride,
} from '../../core/src/test-utils';
import {
  generateAngularHttpRequestFunction,
  generateAxiosRequestFunction,
  generateRequestOptionsArguments,
  getHookOptions,
  getHooksOptionImplementation,
  getMutationRequestArgs,
  getQueryArgumentsRequestType,
  getQueryHeader,
  getQueryErrorType,
  getQueryOptions,
  getRawResponseType,
  getSignalDefinition,
} from './client';
import { createFrameworkAdapter } from './frameworks';
import { logger } from './logger';

describe('getRawResponseType', () => {
  it.each([
    ['Upload', 'Blob'],
    ['Blob', 'globalThis.Blob'],
  ])('names the built-in Blob next to a schema named %s', (name, expected) => {
    const response = getResponse({
      responses: {
        200: { description: 'OK', content: { 'application/octet-stream': {} } },
      },
      operationName: 'getFile',
      context: createTestContextSpec({
        spec: { components: { schemas: { [name]: { type: 'object' } } } },
      }),
    });

    expect(getRawResponseType(response)).toBe(expected);
  });
});

describe('getQueryHeader', () => {
  it('emits filterParams helper for Angular when a non-tagged file has query params', () => {
    const header = getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      verbOptions: {
        listPets: {
          tags: ['pets'],
          queryParams: { schema: { name: 'ListPetsParams' } },
        },
        healthCheck: {
          tags: ['health'],
          queryParams: undefined,
        },
      },
    } as never);

    expect(header).toContain('function filterParams');
  });

  it('does not emit filterParams helper for a tag file with no query params', () => {
    const header = getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      tag: 'health',
      verbOptions: {
        listPets: {
          tags: ['pets'],
          queryParams: { schema: { name: 'ListPetsParams' } },
        },
        healthCheck: {
          tags: ['health'],
          queryParams: undefined,
        },
      },
    } as never);

    expect(header).toBe('');
  });

  it('emits filterParams helper for a tag file whose operations use query params', () => {
    const header = getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      tag: 'pets',
      verbOptions: {
        listPets: {
          tags: ['pets'],
          queryParams: { schema: { name: 'ListPetsParams' } },
        },
        healthCheck: {
          tags: ['health'],
          queryParams: undefined,
        },
      },
    } as never);

    expect(header).toContain('function filterParams');
  });

  it('matches tags using the same normalized pattern as the Angular generator', () => {
    const header = getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      tag: 'pet-status',
      verbOptions: {
        listPetStatus: {
          tags: ['PetStatus', 'pets'],
          queryParams: { schema: { name: 'ListPetStatusParams' } },
        },
      },
    } as never);

    expect(header).toContain('function filterParams');
  });

  it('does not emit filterParams when the current tag is not the first operation tag', () => {
    const header = getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      tag: 'pets',
      verbOptions: {
        healthCheck: {
          tags: ['health', 'pets'],
          queryParams: { schema: { name: 'HealthCheckParams' } },
        },
      },
    } as never);

    expect(header).toBe('');
  });

  it('emits filterParams when the current tag matches the first operation tag among multi-tag operations', () => {
    const header = getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      tag: 'pets',
      verbOptions: {
        healthCheck: {
          tags: ['health', 'pets'],
          queryParams: { schema: { name: 'HealthCheckParams' } },
        },
        listPets: {
          tags: ['pets', 'health'],
          queryParams: { schema: { name: 'ListPetsParams' } },
        },
      },
    } as never);

    expect(header).toContain('function filterParams');
  });
  it('emits the object-serialization filterParams overload for object query params', () => {
    const header = getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      verbOptions: {
        listPets: {
          tags: ['pets'],
          queryParams: {
            schema: { name: 'ListPetsParams' },
            objectQueryParams: [{ key: 'filter', strategy: 'deepObject' }],
          },
          override: { angular: { queryObjectSerialization: 'spec' } },
        },
      },
    } as never);

    expect(header).toContain('type AngularObjectParamStrategy');
  });

  const makeHookHeader = (listPetsHooks: object, searchPetsHooks: object) =>
    getQueryHeader({
      output: { httpClient: OutputHttpClient.ANGULAR, override: {} },
      clientImplementation: '',
      verbOptions: {
        listPets: {
          tags: ['pets'],
          queryParams: { schema: { name: 'ListPetsParams' } },
          ...listPetsHooks,
        },
        searchPets: {
          tags: ['pets'],
          queryParams: { schema: { name: 'SearchPetsParams' } },
          ...searchPetsHooks,
        },
      },
    } as never);

  it('does not emit filterParams when every operation with query params uses a paramsFilter', () => {
    const paramsFilter = { name: 'customFilter' };

    expect(makeHookHeader({ paramsFilter }, { paramsFilter })).toBe('');
    expect(makeHookHeader({ paramsFilter }, {})).toContain(
      'function filterParams',
    );
  });

  it('emits filterParams for a paramsSerializer only with a mutator, which ignores it', () => {
    const paramsSerializer = { name: 'customSerializer' };
    const mutator = { name: 'customInstance' };

    expect(makeHookHeader({ paramsSerializer }, { paramsSerializer })).toBe('');
    expect(
      makeHookHeader({ paramsSerializer }, { paramsSerializer, mutator }),
    ).toContain('function filterParams');
  });
});

describe('getQueryOptions', () => {
  const mockMutator = {
    name: 'customInstance',
    hasSecondArg: true,
    mutatorFn: [],
    hasThirdArg: false,
    isHook: false,
    bodyTypeName: undefined,
    path: '/path/to/mutator.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
  };

  describe('without mutator', () => {
    it('should return fetchOptions without fetcherFn for fetch client by default', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: undefined,
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
        httpClient: OutputHttpClient.FETCH,
      });
      expect(result).toBe('fetchOptions');
    });

    it('should return axiosOptions for axios client', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: undefined,
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
        httpClient: OutputHttpClient.AXIOS,
      });
      expect(result).toBe('axiosOptions');
    });

    it('should wrap signal in object for fetch client with signal without fetcherFn by default', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: undefined,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.FETCH,
      });
      expect(result).toBe('{ signal, ...fetchOptions }');
    });

    it('should omit options args for Angular client when hasSignal is false', () => {
      expect(
        getQueryOptions({
          isRequestOptions: true,
          mutator: undefined,
          isExactOptionalPropertyTypes: false,
          hasSignal: false,
          httpClient: OutputHttpClient.ANGULAR,
        }),
      ).toBe('');
      expect(
        getHookOptions({
          isRequestOptions: true,
          httpClient: OutputHttpClient.ANGULAR,
          hasSignal: false,
        }),
      ).toBe('const {query: queryOptions} = options ?? {};');
    });
  });

  describe('with mutator', () => {
    it('should return http and signal for Angular mutator with hasSecondArg', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mockMutator,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.ANGULAR,
      });
      // Angular mutators need HttpClient passed, not requestOptions
      expect(result).toBe('http, signal');
    });

    it('should return separate requestOptions and signal for axios with mutator', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mockMutator,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.AXIOS,
      });
      expect(result).toBe('requestOptions, signal');
    });

    it('should return just http when no signal with Angular mutator', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mockMutator,
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
        httpClient: OutputHttpClient.ANGULAR,
      });
      // Angular mutators need HttpClient passed, not requestOptions
      expect(result).toBe('http');
    });

    it('should return just signal for mutator without hasSecondArg', () => {
      const mutatorNoSecondArg = { ...mockMutator, hasSecondArg: false };
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mutatorNoSecondArg,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.ANGULAR,
      });
      expect(result).toBe('signal');
    });
  });

  describe('signal handling with mutator vs without', () => {
    it('should return signal as separate arg for Angular mutator case', () => {
      const mutatorNoSecondArg = { ...mockMutator, hasSecondArg: false };
      const result = getQueryOptions({
        isRequestOptions: false,
        mutator: mutatorNoSecondArg,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.ANGULAR,
      });
      expect(result).toBe('signal');
    });

    it('should return signal wrapped in object for non-mutator Angular case', () => {
      const result = getQueryOptions({
        isRequestOptions: false,
        mutator: undefined,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.ANGULAR,
      });
      expect(result).toBe('{ signal }');
    });

    it('should return signal wrapped in object for fetch mutator case', () => {
      const mutatorNoSecondArg = { ...mockMutator, hasSecondArg: false };
      const result = getQueryOptions({
        isRequestOptions: false,
        mutator: mutatorNoSecondArg,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.FETCH,
      });
      expect(result).toBe('{ signal }');
    });

    it('should wrap signal in options for fetch mutator with hasSecondArg', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mockMutator,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.FETCH,
      });
      expect(result).toBe('{ signal, ...requestOptions }');
    });
  });

  describe('hasSignalParam (API param named "signal")', () => {
    it('should rename AbortSignal to querySignal when API has signal param', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.AXIOS,
        hasSignalParam: true,
      });
      expect(result).toBe('{ signal: querySignal, ...axiosOptions }');
    });

    it('should use querySignal for fetch with signal param conflict without fetcherFn by default', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.FETCH,
        hasSignalParam: true,
      });
      expect(result).toBe('{ signal: querySignal, ...fetchOptions }');
    });

    it('should use querySignal for fetch with signal param conflict and append fetcherFn when useRuntimeFetcher is true', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.FETCH,
        hasSignalParam: true,
        useRuntimeFetcher: true,
      });
      expect(result).toBe(
        '{ signal: querySignal, ...fetchOptions }, fetcherFn',
      );
    });

    it('should use querySignal for axios without request options', () => {
      const result = getQueryOptions({
        isRequestOptions: false,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.AXIOS,
        hasSignalParam: true,
      });
      expect(result).toBe('querySignal');
    });

    it('should use querySignal in wrapped form for fetch without request options', () => {
      const result = getQueryOptions({
        isRequestOptions: false,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.FETCH,
        hasSignalParam: true,
      });
      expect(result).toBe('{ signal: querySignal }');
    });

    it('should use querySignal with exactOptionalPropertyTypes', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        isExactOptionalPropertyTypes: true,
        hasSignal: true,
        httpClient: OutputHttpClient.AXIOS,
        hasSignalParam: true,
      });
      expect(result).toBe(
        '{ ...(querySignal ? { signal: querySignal } : {}), ...axiosOptions }',
      );
    });

    it('should use querySignal for Angular mutator with hasSecondArg', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mockMutator,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.ANGULAR,
        hasSignalParam: true,
      });
      expect(result).toBe('http, querySignal');
    });

    it('should use querySignal for Axios mutator with hasSecondArg', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mockMutator,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.AXIOS,
        hasSignalParam: true,
      });
      expect(result).toBe('requestOptions, querySignal');
    });

    it('should use querySignal wrapped for Fetch mutator with hasSecondArg', () => {
      const result = getQueryOptions({
        isRequestOptions: true,
        mutator: mockMutator,
        isExactOptionalPropertyTypes: false,
        hasSignal: true,
        httpClient: OutputHttpClient.FETCH,
        hasSignalParam: true,
      });
      expect(result).toBe('{ signal: querySignal, ...requestOptions }');
    });
  });
});

describe('getSignalDefinition', () => {
  it('should return signal?: AbortSignal when no conflict', () => {
    const result = getSignalDefinition({
      hasSignal: true,
      hasSignalParam: false,
    });
    expect(result).toBe('signal?: AbortSignal\n');
  });

  it('should return querySignal?: AbortSignal when API has signal param', () => {
    const result = getSignalDefinition({
      hasSignal: true,
      hasSignalParam: true,
    });
    expect(result).toBe('querySignal?: AbortSignal\n');
  });

  it('should return empty string when hasSignal is false', () => {
    const result = getSignalDefinition({
      hasSignal: false,
      hasSignalParam: false,
    });
    expect(result).toBe('');
  });

  it('should return empty string when hasSignal is false even with signal param', () => {
    const result = getSignalDefinition({
      hasSignal: false,
      hasSignalParam: true,
    });
    expect(result).toBe('');
  });
});

describe('generateRequestOptionsArguments with locked options', () => {
  it('omits the locked keys from the axios request options', () => {
    expect(
      generateRequestOptionsArguments({
        isRequestOptions: true,
        lockedRequestOptions: { timeout: 1, headers: { A: 'b' } },
        hasSignal: false,
      }).trim(),
    ).toBe("options?: Omit<NonNullable<AxiosRequestConfig>, 'timeout'>");
  });
});

describe('generateRequestOptionsArguments with hasSignalParam', () => {
  it('should use querySignal when API has signal param', () => {
    const result = generateRequestOptionsArguments({
      isRequestOptions: false,
      hasSignal: true,
      hasSignalParam: true,
    });
    expect(result).toBe('querySignal?: AbortSignal\n');
  });

  it('should use signal when no conflict', () => {
    const result = generateRequestOptionsArguments({
      isRequestOptions: false,
      hasSignal: true,
      hasSignalParam: false,
    });
    expect(result).toBe('signal?: AbortSignal\n');
  });
});

describe('getQueryArgumentsRequestType - fetcher support', () => {
  it('should not include fetcher type for fetch client by default', () => {
    const result = getQueryArgumentsRequestType(OutputHttpClient.FETCH);
    expect(result).toBe('fetch?: RequestInit');
  });

  it('should include fetcher type for fetch client when useRuntimeFetcher is true', () => {
    const result = getQueryArgumentsRequestType(
      OutputHttpClient.FETCH,
      undefined,
      true,
    );
    expect(result).toBe(
      'fetch?: RequestInit, fetcher?: typeof globalThis.fetch',
    );
  });

  it('should not include fetcher type for axios client', () => {
    const result = getQueryArgumentsRequestType(OutputHttpClient.AXIOS);
    expect(result).toBe('axios?: AxiosRequestConfig');
  });

  it('should not include fetcher type for angular client', () => {
    const result = getQueryArgumentsRequestType(OutputHttpClient.ANGULAR);
    expect(result).toBe('fetch?: RequestInit');
  });

  it('should not include fetcher type when mutator is present', () => {
    const mutator = {
      name: 'customFetch',
      hasSecondArg: true,
      mutatorFn: [],
      hasThirdArg: false,
      isHook: false,
      bodyTypeName: undefined,
      path: '/path/to/mutator.ts',
      default: false,
      hasErrorType: false,
      errorTypeName: '',
    };
    const result = getQueryArgumentsRequestType(
      OutputHttpClient.FETCH,
      mutator,
      true,
    );
    expect(result).toBe('request?: SecondParameter<typeof customFetch>');
  });
});

describe('getHookOptions - fetcher support', () => {
  it('should not extract fetcherFn for fetch client by default', () => {
    const result = getHookOptions({
      isRequestOptions: true,
      httpClient: OutputHttpClient.FETCH,
      mutator: undefined,
    });
    expect(result).toBe(
      'const {query: queryOptions, fetch: fetchOptions} = options ?? {};',
    );
  });

  it('should extract fetcherFn for fetch client when useRuntimeFetcher is true', () => {
    const result = getHookOptions({
      isRequestOptions: true,
      httpClient: OutputHttpClient.FETCH,
      mutator: undefined,
      useRuntimeFetcher: true,
    });
    expect(result).toBe(
      'const {query: queryOptions, fetch: fetchOptions, fetcher: fetcherFn} = options ?? {};',
    );
  });

  it('should not extract fetcherFn for axios client', () => {
    const result = getHookOptions({
      isRequestOptions: true,
      httpClient: OutputHttpClient.AXIOS,
      mutator: undefined,
    });
    expect(result).toBe(
      'const {query: queryOptions, axios: axiosOptions} = options ?? {};',
    );
  });

  it('should not extract fetcherFn for angular client', () => {
    const result = getHookOptions({
      isRequestOptions: true,
      httpClient: OutputHttpClient.ANGULAR,
      mutator: undefined,
    });
    expect(result).toBe(
      'const {query: queryOptions, fetch: fetchOptions} = options ?? {};',
    );
  });

  // Angular passes `http` as the second argument of the mutator, so a declared
  // `requestOptions` fails to compile under `noUnusedLocals`.
  it('should extract the request option for every client but angular', () => {
    const mutator = {
      name: 'customInstance',
      path: './mutator',
      default: false,
      hasErrorType: false,
      errorTypeName: 'ErrorType',
      hasSecondArg: true,
      hasThirdArg: false,
      isHook: false,
    };
    const hookOptions = (httpClient: OutputHttpClient) =>
      getHookOptions({ isRequestOptions: true, httpClient, mutator });
    const mutationOptions = (httpClient: OutputHttpClient) =>
      getHooksOptionImplementation(true, httpClient, 'getKey', mutator);

    expect(hookOptions(OutputHttpClient.AXIOS)).toContain(
      'request: requestOptions',
    );
    expect(mutationOptions(OutputHttpClient.AXIOS)).toContain(
      'request: requestOptions',
    );
    expect(hookOptions(OutputHttpClient.ANGULAR)).toBe(
      'const {query: queryOptions} = options ?? {};',
    );
    expect(mutationOptions(OutputHttpClient.ANGULAR)).not.toContain('request');
  });

  it('should not extract fetcherFn when isRequestOptions is false', () => {
    const result = getHookOptions({
      isRequestOptions: false,
      httpClient: OutputHttpClient.FETCH,
      mutator: undefined,
    });
    expect(result).toBe('');
  });
});

describe('getQueryOptions - fetcher support', () => {
  it('should not append fetcherFn for fetch client by default', () => {
    const result = getQueryOptions({
      isRequestOptions: true,
      mutator: undefined,
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
      httpClient: OutputHttpClient.FETCH,
    });
    expect(result).toBe('fetchOptions');
  });

  it('should append fetcherFn for fetch client when useRuntimeFetcher is true', () => {
    const result = getQueryOptions({
      isRequestOptions: true,
      mutator: undefined,
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
      httpClient: OutputHttpClient.FETCH,
      useRuntimeFetcher: true,
    });
    expect(result).toBe('fetchOptions, fetcherFn');
  });

  it('should not append fetcherFn for axios client', () => {
    const result = getQueryOptions({
      isRequestOptions: true,
      mutator: undefined,
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
      httpClient: OutputHttpClient.AXIOS,
    });
    expect(result).toBe('axiosOptions');
  });

  it('should not append fetcherFn for angular client without mutator', () => {
    const result = getQueryOptions({
      isRequestOptions: true,
      mutator: undefined,
      isExactOptionalPropertyTypes: false,
      hasSignal: true,
      httpClient: OutputHttpClient.ANGULAR,
    });
    expect(result).toBe('{ signal, ...fetchOptions }');
  });

  it('should append fetcherFn with exactOptionalPropertyTypes for fetch when useRuntimeFetcher is true', () => {
    const result = getQueryOptions({
      isRequestOptions: true,
      mutator: undefined,
      isExactOptionalPropertyTypes: true,
      hasSignal: true,
      httpClient: OutputHttpClient.FETCH,
      useRuntimeFetcher: true,
    });
    expect(result).toBe(
      '{ ...(signal ? { signal } : {}), ...fetchOptions }, fetcherFn',
    );
  });
});

describe('generateAxiosRequestFunction with the QUERY method', () => {
  it('sends a QUERY operation through request()', () => {
    const implementation = generateAxiosRequestFunction(
      createTestGeneratorVerbOptions({ verb: 'query' }),
      createTestGeneratorOptions({ route: '/pets', pathRoute: '/pets' }),
      createFrameworkAdapter({ outputClient: 'react-query' }),
    );

    expect(implementation).toMatch(/return axios(\.default)?\.request\(\{/);
    expect(implementation).toContain("method: 'QUERY'");
    expect(implementation).toContain('url: `/pets`');
  });
});

describe('generateAxiosRequestFunction with useDatesTransform', () => {
  const datedSchema: OpenApiSchemaObject = {
    type: 'object',
    required: ['createdAt'],
    properties: { createdAt: { type: 'string', format: 'date-time' } },
  };

  const createSuccessType = (
    overrides: Partial<ResReqTypesValue> = {},
  ): ResReqTypesValue => ({
    value: 'Pet',
    contentType: 'application/json',
    key: '200',
    type: 'object',
    isEnum: false,
    hasReadonlyProps: false,
    imports: [],
    schemas: [],
    isRef: false,
    dependencies: [],
    ...overrides,
  });

  const createResponse = (
    overrides: Partial<GeneratorVerbOptions['response']> = {},
  ): GeneratorVerbOptions['response'] => ({
    imports: [],
    definition: { success: 'Pet', errors: 'unknown' },
    types: {
      success: [createSuccessType({ originalSchema: datedSchema })],
      errors: [],
    },
    contentTypes: ['application/json'],
    isBlob: false,
    schemas: [],
    ...overrides,
  });

  const mutator: GeneratorMutator = {
    name: 'customInstance',
    path: '/path/to/mutator.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
  };

  const createVerbOptions = (
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ) =>
    createTestGeneratorVerbOptions({
      operationId: 'getPet',
      operationName: 'getPet',
      typeName: 'getPet',
      verb: 'get',
      route: '/pets',
      pathRoute: '/pets',
      response: createResponse(),
      mutator,
      override: {
        requestOptions: true,
        formData: { disabled: true, arrayHandling: 'serialize' },
        formUrlEncoded: true,
        useDatesTransform: true,
      },
      ...overrides,
    });

  const createOptions = (
    overrides: Parameters<typeof createTestGeneratorOptions>[0] = {},
  ): GeneratorOptions =>
    createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      output: '/tmp/pet.ts',
      override: { useDatesTransform: true },
      context: {
        target: 'query-test',
        workspace: '/tmp',
        spec: {
          info: { title: 'Pets', version: '1.0.0' },
        },
        output: {
          urlEncodeParameters: false,
          tsconfig: {},
          optionsParamRequired: false,
        },
      },
      ...overrides,
    });

  const verbOptions = createVerbOptions();
  const options = createOptions();
  const adapter = createFrameworkAdapter({ outputClient: 'react-query' });

  it('appends .then(deserializer) after the mutator call', () => {
    const result = generateAxiosRequestFunction(verbOptions, options, adapter);
    expect(result).toContain(
      'const deserializeGetPetResponse = (data: Pet): Pet =>',
    );
    expect(result).toMatch(/\)\.then\(deserializeGetPetResponse\);/);
    // The deserializer const must come AFTER the operation const so the
    // writer-prepended doc comment stays attached to the operation.
    expect(result.indexOf('const getPet')).toBeLessThan(
      result.indexOf('const deserializeGetPetResponse'),
    );
  });

  it('appends .then(deserializer) after the hook-mutator call', () => {
    const hookVerbOptions = createVerbOptions({
      mutator: { ...mutator, isHook: true },
    });
    const result = generateAxiosRequestFunction(
      hookVerbOptions,
      options,
      adapter,
    );
    expect(result).toContain(
      'const deserializeGetPetResponse = (data: Pet): Pet =>',
    );
    expect(result).toMatch(/\)\.then\(deserializeGetPetResponse\);/);
    expect(result.indexOf('const useGetPetHook')).toBeLessThan(
      result.indexOf('const deserializeGetPetResponse'),
    );
  });

  it('transforms res.data for the plain axios client', () => {
    const result = generateAxiosRequestFunction(
      { ...verbOptions, mutator: undefined },
      options,
      adapter,
    );
    expect(result).toContain(
      '.then((res) => { res.data = deserializeGetPetResponse(res.data); return res; })',
    );
    expect(result.indexOf('const getPet')).toBeLessThan(
      result.indexOf('const deserializeGetPetResponse'),
    );
  });

  it('exports the Axios URL helper without replacing the request call', () => {
    const result = generateAxiosRequestFunction(
      { ...verbOptions, mutator: undefined },
      options,
      adapter,
    );

    expect(result).toContain('export const getGetPetUrl');
    expect(result).toContain('axios.default.create({');
    expect(result).toContain("baseURL: '',");
    expect(result).toContain('params: null,');
    expect(result).toContain('}).getUri({');
    expect(result).toContain('axios.default.get(');
    expect(result).not.toContain('axios.default.get(getGetPetUrl(');
  });

  it('uses the resolved helper name for colliding Axios operations', () => {
    const [fooUrlName, getFooUrlName] = getOperationUrlHelperNames(
      ['foo', 'getFooUrl'],
      ['foo', 'getFooUrl'],
    );
    const foo = generateAxiosRequestFunction(
      {
        ...verbOptions,
        operationName: 'foo',
        urlHelperName: fooUrlName,
        mutator: undefined,
      },
      options,
      adapter,
    );
    const getFoo = generateAxiosRequestFunction(
      {
        ...verbOptions,
        operationName: 'getFooUrl',
        urlHelperName: getFooUrlName,
        mutator: undefined,
      },
      options,
      adapter,
    );

    expect(`${foo}\n${getFoo}`).toContain('export const getFooUrl2');
    expect(`${foo}\n${getFoo}`).toContain('export const getGetFooUrlUrl');
    expect(`${foo}\n${getFoo}`).not.toMatch(/export const getFooUrl\s*=/);
  });

  it('unwraps Vue MaybeRef path values inside the URL helper', () => {
    const vueAdapter = createFrameworkAdapter({ outputClient: 'vue-query' });
    const result = generateAxiosRequestFunction(
      {
        ...verbOptions,
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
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
            type: 'param',
          },
        ],
        mutator: undefined,
      },
      createOptions({ route: '/pets/${petId}' }),
      vueAdapter,
    );

    expect(result).toContain('export const getGetPetUrl');
    expect(result).toContain('petId: MaybeRef<string>');
    expect(result).toContain('petId = unref(petId);');
  });

  it('uses Vue toValue for MaybeRefOrGetter URL parameters in Query v5', () => {
    const vueAdapter = createFrameworkAdapter({
      outputClient: 'vue-query',
      packageJson: {
        dependencies: { '@tanstack/vue-query': '5.92.7' },
      } as PackageJson,
    });
    const result = generateAxiosRequestFunction(
      {
        ...verbOptions,
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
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
            type: 'param',
          },
        ],
        mutator: undefined,
      },
      createOptions({ route: '/pets/${petId}' }),
      vueAdapter,
    );

    expect(result).toContain('petId: MaybeRefOrGetter<string>');
    expect(result).toContain('petId = toValue(petId);');
  });

  it('does not unwrap body-only parameters inside the URL helper', () => {
    const vueAdapter = createFrameworkAdapter({ outputClient: 'vue-query' });
    const result = generateAxiosRequestFunction(
      {
        ...verbOptions,
        route: '/pets',
        pathRoute: '/pets',
        props: [
          {
            name: 'createPetsBody',
            definition: 'createPetsBody: CreatePetsBody',
            implementation: 'createPetsBody: CreatePetsBody',
            default: undefined,
            required: true,
            type: 'body',
          },
          {
            name: 'params',
            definition: 'params: CreatePetsParams',
            implementation: 'params: CreatePetsParams',
            default: undefined,
            required: true,
            type: 'queryParam',
          },
        ],
        mutator: undefined,
      },
      createOptions({ route: '/pets' }),
      vueAdapter,
    );

    const helper = result.slice(result.indexOf('export const getGetPetUrl'));
    expect(helper).not.toContain('createPetsBody = toValue(createPetsBody);');
    expect(helper).toContain('params = unref(params);');
  });

  it('does not export a URL helper for Axios mutators', () => {
    const result = generateAxiosRequestFunction(verbOptions, options, adapter);

    expect(result).not.toContain('getGetPetUrl');
  });

  it('emits identical output to today when the flag is off or no dates exist', () => {
    const off = generateAxiosRequestFunction(
      {
        ...verbOptions,
        override: { ...verbOptions.override, useDatesTransform: false },
      },
      options,
      adapter,
    );
    expect(off).not.toContain('deserializeGetPetResponse');

    const dateFree = generateAxiosRequestFunction(
      {
        ...verbOptions,
        response: createResponse({
          types: {
            success: [
              createSuccessType({
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
              }),
            ],
            errors: [],
          },
        }),
      },
      options,
      adapter,
    );
    expect(dateFree).not.toContain('deserializeGetPetResponse');
    expect(dateFree).not.toContain('.then(');
  });
  const generateCreatePet = (definition: string, petIdType = 'Pet[]Status') =>
    generateAxiosRequestFunction(
      createVerbOptions({
        verb: 'post',
        operationName: 'createPet',
        typeName: 'createPet',
        mutator: { ...mutator, bodyTypeName: 'BodyType' },
        body: {
          ...verbOptions.body,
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
      options,
      adapter,
    );

  it.each([
    ['Pet'],
    ['Pet[]'],
    ['Pet[][]'],
    ['Pet | Cat'],
    ['(Pet | Cat)[]'],
    ["'$1' | 'b'"],
    ["'$&'"],
  ])('wraps a %s body in the mutator BodyType envelope', (definition) => {
    expect(generateCreatePet(definition)).toContain(
      `petId: Pet[]Status,\n    pet: BodyType<${definition}>,\n`,
    );
  });

  it('wraps the body rather than a path param of the same type', () => {
    expect(generateCreatePet('PetStatus', 'PetStatus')).toContain(
      `petId: PetStatus,\n    pet: BodyType<PetStatus>,\n`,
    );
  });

  describe('request body serializer wiring', () => {
    // A realistic JSON body — `implementation`/`definition`/`contentType` are
    // all non-empty and `originalSchema` carries a real `format: date`
    // property — unlike `verbOptions.body` above (whose fields are all `''`
    // so `generateRequestDateSerializer` bails out before ever reaching
    // `bodyForRequest`). `verb: 'put'` is required too: `getIsBodyVerb`
    // excludes 'get', so a body-verb operation is needed to exercise the
    // `data:` wiring at all.
    const datedBody: GeneratorVerbOptions['body'] = {
      implementation: 'appointment',
      definition: 'Appointment',
      imports: [],
      schemas: [],
      originalSchema: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['day'],
              properties: { day: { type: 'string', format: 'date' } },
            },
          },
        },
      },
      contentType: 'application/json',
      formData: '',
      formUrlEncoded: '',
      isOptional: false,
      isBlob: false,
    };

    const dateBodyVerbOptions = createVerbOptions({
      operationName: 'updateAppointment',
      verb: 'put',
      body: datedBody,
    });

    it('serializes the request body before the mutator call', () => {
      const result = generateAxiosRequestFunction(
        dateBodyVerbOptions,
        options,
        adapter,
      );
      expect(result).toContain(
        'data: serializeUpdateAppointmentRequest(appointment)',
      );
      expect(result).toContain(
        'const serializeUpdateAppointmentRequest = (data: Appointment): Appointment =>',
      );
    });

    it('serializes the request body before the plain-axios call', () => {
      const result = generateAxiosRequestFunction(
        { ...dateBodyVerbOptions, mutator: undefined },
        options,
        adapter,
      );
      expect(result).toContain(
        'serializeUpdateAppointmentRequest(appointment)',
      );
      expect(result).toContain(
        'const serializeUpdateAppointmentRequest = (data: Appointment): Appointment =>',
      );
    });

    it('emits the operation const before the serializer implementation, so the writer-prepended JSDoc stays attached to the operation', () => {
      const result = generateAxiosRequestFunction(
        dateBodyVerbOptions,
        options,
        adapter,
      );
      expect(result.indexOf('const updateAppointment')).toBeLessThan(
        result.indexOf('const serializeUpdateAppointmentRequest'),
      );
    });

    it('leaves the body identifier bare when useDatesTransform is disabled', () => {
      const result = generateAxiosRequestFunction(
        {
          ...dateBodyVerbOptions,
          override: {
            ...dateBodyVerbOptions.override,
            useDatesTransform: false,
          },
        },
        options,
        adapter,
      );
      expect(result).not.toContain('serializeUpdateAppointmentRequest');
      expect(result).toContain('data: appointment');
    });

    it('emits no serializer for a body-less verb, even when the body has a JSON date field', () => {
      // GET is excluded from `getIsBodyVerb`, so the body is never wired
      // into `data:` at all — a serializer generated anyway would be an
      // unreferenced `const` that fails a consumer's
      // `noUnusedLocals`/`no-unused-vars` build.
      const result = generateAxiosRequestFunction(
        { ...dateBodyVerbOptions, verb: 'get' },
        options,
        adapter,
      );
      expect(result).not.toContain('serializeUpdateAppointmentRequest');
    });
  });
});

describe('getHooksOptionImplementation', () => {
  it('reads the mutation key from the hoisted getter', () => {
    const implementation = getHooksOptionImplementation(
      true,
      OutputHttpClient.FETCH,
      'getCreatePetsMutationKey',
    );

    expect(implementation).toContain(
      'const mutationKey = getCreatePetsMutationKey();',
    );
  });

  it('emits nothing when request options are disabled', () => {
    expect(
      getHooksOptionImplementation(
        false,
        OutputHttpClient.FETCH,
        'getCreatePetsMutationKey',
      ),
    ).toBe('');
  });
});

describe('generateAngularHttpRequestFunction — zod runtimeValidation response typing (#3941)', () => {
  const makeResponse = (
    successName = 'Pets',
  ): GeneratorVerbOptions['response'] => ({
    definition: { success: successName, errors: 'Error' },
    imports: [{ name: successName, schemaName: successName, values: true }],
    types: {
      success: [
        {
          key: '200',
          contentType: 'application/json',
          value: successName,
          hasReadonlyProps: false,
          imports: [],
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
  });

  const makeVerbOptions = (
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ) =>
    createTestGeneratorVerbOptions({
      verb: 'get',
      route: '/pets',
      pathRoute: '/pets',
      operationId: 'listPets',
      operationName: 'listPets',
      typeName: 'listPets',
      response: makeResponse(),
      override: {
        requestOptions: false,
        query: {
          runtimeValidation: { enabled: true, strategy: 'throw' },
          shouldExportHttpClient: true,
        },
      },
      ...overrides,
    });

  const makeAngularOptions = (
    schemas: string | { path: string; type: 'zod'; splitByTags: boolean } = {
      path: './model',
      type: 'zod',
      splitByTags: false,
    },
  ) =>
    createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      context: {
        output: {
          schemas: typeof schemas === 'string' ? schemas : schemas,
          httpClient: OutputHttpClient.ANGULAR,
        },
      },
    });

  it('declares the validated response as the zod output alias', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions(),
      makeAngularOptions(),
    );

    expect(implementation).toContain('): Promise<PetsOutput> =>');
    expect(implementation).toContain('http.get<PetsOutput>(url)');
    expect(implementation).toContain('Pets.parse(data)');
    expect(implementation).not.toContain('Promise<Pets>');
  });

  it('leaves out undefined params under exactOptionalPropertyTypes', () => {
    const verbOptions = makeVerbOptions({
      queryParams: {
        schema: { name: 'ListPetsParams', model: '', imports: [] },
        deps: [],
        isOptional: true,
      },
    });
    const options = makeAngularOptions();
    expect(generateAngularHttpRequestFunction(verbOptions, options)).toContain(
      '(url, { params: httpParams })',
    );

    options.context.output.tsconfig = {
      compilerOptions: { exactOptionalPropertyTypes: true },
    };
    expect(generateAngularHttpRequestFunction(verbOptions, options)).toContain(
      '(url, { ...(httpParams ? { params: httpParams } : {}) })',
    );
  });

  // `HttpClient.query()` does not exist before Angular 22.3.
  it('sends a QUERY operation through HttpClient.request()', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({ verb: 'query' }),
      makeAngularOptions(),
    );

    expect(implementation).toContain("http.request<PetsOutput>('QUERY', url)");
  });

  it('references the ErrorSchema value alias for an `Error` response schema', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({ response: makeResponse('Error') }),
      makeAngularOptions(),
    );

    expect(implementation).toContain('): Promise<ErrorOutput> =>');
    expect(implementation).toContain('http.get<ErrorOutput>(url)');
    expect(implementation).toContain('ErrorSchema.parse(data)');
  });

  it('validates an inline array response through its element schema', () => {
    const response = makeResponse('Item');
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({
        response: {
          ...response,
          definition: { success: 'Item[]', errors: 'Error' },
        },
      }),
      makeAngularOptions(),
    );

    expect(implementation).toContain('): Promise<ItemOutput[]> =>');
    expect(implementation).toContain('http.get<ItemOutput[]>(url)');
    expect(implementation).toContain('zod.array(Item).parse(data)');
  });

  it('validates through the Standard Schema helper when opted in', () => {
    const verbOptions = makeVerbOptions();
    verbOptions.override.query.runtimeValidation = {
      enabled: true,
      strategy: 'throw',
      standardSchema: true,
    };

    const implementation = generateAngularHttpRequestFunction(
      verbOptions,
      makeAngularOptions(),
    );

    expect(implementation).toContain(
      '.pipe(map(data => orvalParseStandardSchema(Pets, data)))',
    );
    expect(implementation).not.toContain('Pets.parse(');
  });

  it('keeps the schema (input) type when the schemas output is not zod', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions(),
      makeAngularOptions('./model'),
    );

    expect(implementation).toContain('): Promise<Pets> =>');
    expect(implementation).not.toContain('PetsOutput');
    expect(implementation).not.toContain('.parse(');
  });

  it('keeps the schema (input) type when validation is disabled', () => {
    const verbOptions = makeVerbOptions();
    verbOptions.override.query.runtimeValidation = {
      enabled: false,
      strategy: 'throw',
    };

    const implementation = generateAngularHttpRequestFunction(
      verbOptions,
      makeAngularOptions(),
    );

    expect(implementation).toContain('): Promise<Pets> =>');
    expect(implementation).not.toContain('PetsOutput');
  });

  const hook = {
    name: 'customParams',
    path: './custom-params.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: false,
    hasThirdArg: false,
    isHook: false,
  };

  it('filters an encoded copy of formatType query values', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({
        queryParams: {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          formatTypeEncoding: {
            statements: ['encodedParams.after = toIso(encodedParams.after);'],
          },
        },
      }),
      makeAngularOptions(),
    );

    expect(implementation).toContain(
      'const encodedParams = { ...params };\nencodedParams.after = toIso(encodedParams.after);',
    );
    expect(implementation).toContain('fromObject: filterParams(encodedParams');
  });

  it.each(['post', 'delete', 'query'] as const)(
    'serializes the JSON body of a %s request with useBigInt',
    (verb) => {
      const generate = (useBigInt: boolean) =>
        generateAngularHttpRequestFunction(
          makeVerbOptions({
            verb,
            body: {
              definition: 'Pet',
              implementation: 'pet',
              contentType: 'application/json',
              isOptional: false,
            },
            override: { requestOptions: false, useBigInt },
          }),
          makeAngularOptions('./model'),
        );

      expect(generate(true)).toContain(
        'globalThis.JSON.stringify(pet, (_key, v: unknown)',
      );
      expect(generate(true)).toContain(
        "headers: new HttpHeaders({ 'Content-Type': 'application/json' })",
      );
      expect(generate(false)).not.toContain('JSON.stringify');
      expect(generate(false)).not.toContain('Content-Type');
    },
  );

  it('encodes `content` query values as JSON', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({
        queryParams: {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          jsonKeys: ['filter'],
        },
      }),
      makeAngularOptions(),
    );

    expect(implementation).toContain(
      'fromObject: filterParams(Object.fromEntries(Object.entries({ ...params })',
    );
    expect(implementation).toContain("['filter'].includes(key)");
  });

  describe('params hooks (#4919)', () => {
    const paramsFilter = { ...hook, name: 'customFilter' };
    const paramsSerializer = { ...hook, name: 'customSerializer' };
    const mutator = { ...hook, name: 'customInstance' };

    // `name` is a string param, `where` an object one.
    const generate = (
      overrides: Parameters<typeof createTestGeneratorVerbOptions>[0],
    ) =>
      generateAngularHttpRequestFunction(
        makeVerbOptions({
          queryParams: {
            schema: { name: 'ListPetsParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            nonPrimitiveKeys: ['where'],
            objectQueryParams: [{ key: 'where', strategy: 'deepObject' }],
          },
          ...overrides,
        }),
        makeAngularOptions(),
      );

    it.each([
      [
        'paramsFilter',
        { paramsFilter },
        'const httpParams = customFilter(params ?? {});',
      ],
      [
        'paramsSerializer',
        { paramsSerializer },
        'const httpParams = customSerializer(Object.fromEntries(Object.entries(params ?? {}).filter(([, value]) => value != null)));',
      ],
      [
        'paramsFilter, then paramsSerializer',
        { paramsFilter, paramsSerializer },
        'const httpParams = customSerializer(customFilter(params ?? {}));',
      ],
    ])('calls %s with HttpClient', (_, overrides, expected) => {
      const implementation = generate(overrides);

      expect(implementation).toContain(expected);
      expect(implementation).toContain('params: httpParams');
      expect(implementation).not.toContain('new HttpParams(');
      for (const { name } of Object.values(overrides)) {
        expect(implementation.split(`${name}(`)).toHaveLength(2);
      }
    });

    it.each([
      ['paramsFilter', { paramsFilter }],
      [
        'paramsFilter without the paramsSerializer, which the mutator replaces',
        { paramsFilter, paramsSerializer },
      ],
    ])('calls %s with a mutator', (_, overrides) => {
      const implementation = generate({ ...overrides, mutator });

      expect(implementation).toContain('params: customFilter(params ?? {})');
      expect(implementation.split('customFilter(')).toHaveLength(2);
      expect(implementation).not.toContain('filterParams(');
      expect(implementation).not.toContain('customSerializer');
    });

    it('keeps the built-in filter for a mutator with only a paramsSerializer', () => {
      const implementation = generate({ paramsSerializer, mutator });

      expect(implementation).toContain('params: filterParams(params ?? {}');
      expect(implementation).not.toContain('customSerializer');
    });

    const rawValueParams = {
      schema: { name: 'ListPetsParams', model: '', imports: [] },
      deps: [],
      isOptional: true,
      nonPrimitiveKeys: ['where'],
      jsonKeys: ['where', 'json'],
      requiredNullableKeys: ['page'],
      formatTypeEncoding: {
        statements: ['encodedParams.after = toIso(encodedParams.after);'],
      },
    };

    it.each([
      [
        'paramsFilter',
        { paramsFilter },
        'const httpParams = customFilter(params ?? {});',
      ],
      [
        'paramsSerializer, with the `null` of a required param',
        { paramsSerializer },
        'const httpParams = customSerializer(Object.fromEntries(Object.entries(params ?? {}).filter(([key, value]) => value != null || (value === null && ["page"].includes(key)))));',
      ],
      [
        'paramsFilter with a mutator',
        { paramsFilter, mutator },
        'params: customFilter(params ?? {})',
      ],
    ])(
      'passes mapped and `content` values as they are to %s',
      (_, hooks, expected) => {
        const implementation = generate({
          ...hooks,
          queryParams: rawValueParams,
        });

        expect(implementation).toContain(expected);
        expect(implementation).not.toContain('encodedParams');
        expect(implementation).not.toContain('JSON.stringify');
      },
    );
  });

  it('filters an encoded copy of formatType query values for a mutator', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({
        queryParams: {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          formatTypeEncoding: {
            statements: ['encodedParams.after = toIso(encodedParams.after);'],
          },
        },
        mutator: {
          name: 'customInstance',
          path: './custom-instance.ts',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      }),
      makeAngularOptions(),
    );

    expect(implementation).toContain(
      'const encodedParams = { ...params };\nencodedParams.after = toIso(encodedParams.after);',
    );
    expect(implementation).toContain('params: filterParams(encodedParams');
  });

  it('stringifies typed header parameters for HttpHeaders', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({
        headers: {
          schema: { name: 'ListPetsHeaders', model: '', imports: [] },
          deps: [],
          isOptional: false,
          requiredNullableKeys: ['X-Reviewer'],
        },
      }),
      makeAngularOptions(),
    );

    expect(implementation).toContain(
      `headers: new HttpHeaders(${getAngularHeadersExpression('headers ?? {}', ['X-Reviewer'])})`,
    );
  });

  it('passes object query param strategies to filterParams', () => {
    const implementation = generateAngularHttpRequestFunction(
      makeVerbOptions({
        queryParams: {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          objectQueryParams: [{ key: 'filter', strategy: 'deepObject' }],
        },
      }),
      makeAngularOptions(),
    );

    expect(implementation).toContain('{"filter":"deepObject"} as const');
  });
});

describe('generateAngularHttpRequestFunction with useDatesTransform (#4592)', () => {
  const datedSchema: OpenApiSchemaObject = {
    type: 'object',
    required: ['createdAt'],
    properties: { createdAt: { type: 'string', format: 'date-time' } },
  };

  const response: GeneratorVerbOptions['response'] = {
    imports: [{ name: 'Pet', schemaName: 'Pet', values: true }],
    definition: { success: 'Pet', errors: 'unknown' },
    types: {
      success: [
        {
          value: 'Pet',
          contentType: 'application/json',
          key: '200',
          type: 'object',
          isEnum: false,
          hasReadonlyProps: false,
          imports: [],
          schemas: [],
          isRef: false,
          dependencies: [],
          originalSchema: datedSchema,
        },
      ],
      errors: [],
    },
    contentTypes: ['application/json'],
    isBlob: false,
    schemas: [],
  };

  const datedBody: GeneratorVerbOptions['body'] = {
    implementation: 'appointment',
    definition: 'Appointment',
    imports: [],
    schemas: [],
    originalSchema: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['day'],
            properties: { day: { type: 'string', format: 'date' } },
          },
        },
      },
    },
    contentType: 'application/json',
    formData: '',
    formUrlEncoded: '',
    isOptional: false,
    isBlob: false,
  };

  const bodyProp = {
    name: 'appointment',
    definition: 'appointment: Appointment',
    implementation: 'appointment: Appointment',
    default: undefined,
    required: true,
    type: GetterPropType.BODY,
  };

  const mutator: GeneratorMutator = {
    name: 'customClient',
    path: '/path/to/mutator.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
  };

  const makeVerbOptions = (
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
    override: Record<string, unknown> = {},
  ) =>
    createTestGeneratorVerbOptions({
      operationId: 'updatePet',
      operationName: 'updatePet',
      typeName: 'updatePet',
      verb: 'put',
      route: '/pets',
      pathRoute: '/pets',
      response,
      body: datedBody,
      props: [bodyProp],
      override: {
        requestOptions: false,
        formData: { disabled: true, arrayHandling: 'serialize' },
        formUrlEncoded: false,
        useDatesTransform: true,
        ...override,
      },
      ...overrides,
    });

  const makeOptions = (
    schemas:
      | string
      | { path: string; type: 'zod'; splitByTags: boolean } = './model',
  ) =>
    createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      context: {
        output: { schemas, httpClient: OutputHttpClient.ANGULAR },
      },
    });

  it('converts the response and serializes the body on the HttpClient call', () => {
    const result = generateAngularHttpRequestFunction(
      makeVerbOptions(),
      makeOptions(),
    );

    expect(result).toContain(
      'http.put<Pet>(url, serializeUpdatePetRequest(appointment)).pipe(map((data) => deserializeUpdatePetResponse(data as Pet)))',
    );
    expect(result).toContain(
      'const deserializeUpdatePetResponse = (data: Pet): Pet =>',
    );
    expect(result).toContain(
      'const serializeUpdatePetRequest = (data: Appointment): Appointment =>',
    );
    // The helpers follow the operation, so its doc comment stays attached.
    expect(result.indexOf('const updatePet')).toBeLessThan(
      result.indexOf('const deserializeUpdatePetResponse'),
    );
  });

  it('converts the dates before the Zod schema validates them', () => {
    const result = generateAngularHttpRequestFunction(
      makeVerbOptions(
        {},
        {
          query: {
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      ),
      makeOptions({ path: './model', type: 'zod', splitByTags: false }),
    );

    const deserialize = result.indexOf(
      'deserializeUpdatePetResponse(data as unknown as Pet)',
    );
    expect(deserialize).toBeGreaterThan(-1);
    expect(deserialize).toBeLessThan(result.indexOf('Pet.parse(data)'));
  });

  it('chains the deserializer onto the Promise a mutator returns', () => {
    const result = generateAngularHttpRequestFunction(
      makeVerbOptions({ mutator }),
      makeOptions(),
    );

    expect(result).toContain('data: serializeUpdatePetRequest(appointment)');
    expect(result).toMatch(/\)\.then\(deserializeUpdatePetResponse\);/);
  });

  it('leaves a body typed through the mutator BodyType to the mutator', () => {
    const result = generateAngularHttpRequestFunction(
      makeVerbOptions({ mutator: { ...mutator, bodyTypeName: 'BodyType' } }),
      makeOptions(),
    );

    expect(result).not.toContain('serializeUpdatePetRequest');
    expect(result).toContain('.then(deserializeUpdatePetResponse)');
  });

  it('generates no helpers when useDatesTransform is off', () => {
    const result = generateAngularHttpRequestFunction(
      makeVerbOptions({}, { useDatesTransform: false }),
      makeOptions(),
    );

    expect(result).not.toContain('serializeUpdatePetRequest');
    expect(result).not.toContain('deserializeUpdatePetResponse');
    expect(result).toContain('http.put<Pet>(url, appointment)');
  });
});

describe('getQueryErrorType with response envelopes', () => {
  const errorType = (
    key: string,
  ): GeneratorVerbOptions['response']['types']['errors'][number] => ({
    key,
    value: key === '404' ? 'NotFound' : 'Invalid',
    contentType: 'application/json',
    hasReadonlyProps: false,
    imports: [],
    isEnum: false,
    isRef: false,
    schemas: [],
    type: 'object',
    dependencies: [],
  });

  const response: GeneratorVerbOptions['response'] = {
    imports: [],
    definition: { success: 'Pet', errors: 'NotFound | Invalid' },
    types: { success: [], errors: [errorType('404'), errorType('422')] },
    contentTypes: [],
    isBlob: false,
    schemas: [],
  };
  const mutator = {
    name: 'customInstance',
    path: './mutator.ts',
    default: false,
    hasErrorType: true,
    errorTypeName: '',
    hasSecondArg: false,
    hasThirdArg: false,
    isHook: false,
  } satisfies GeneratorMutator;

  it('keeps body unions by default', () => {
    expect(
      getQueryErrorType(
        'ListPets',
        response,
        OutputHttpClient.FETCH,
        mutator,
        true,
      ),
    ).toBe('ErrorType<NotFound | Invalid>');
  });

  it.each([false, true])(
    'passes the response union with default export %s',
    (isDefault) => {
      expect(
        getQueryErrorType(
          'ListPets',
          response,
          OutputHttpClient.FETCH,
          { ...mutator, default: isDefault },
          true,
          true,
        ),
      ).toBe(`${isDefault ? 'ListPets' : ''}ErrorType<ListPetsResponseError>`);
    },
  );

  it('uses never when no error responses are declared', () => {
    expect(
      getQueryErrorType(
        'Health',
        { ...response, types: { success: [], errors: [] } },
        OutputHttpClient.FETCH,
        mutator,
        true,
        true,
      ),
    ).toBe('ErrorType<never>');
  });

  it('does not change axios error types', () => {
    expect(
      getQueryErrorType(
        'ListPets',
        response,
        OutputHttpClient.AXIOS,
        mutator,
        true,
        true,
      ),
    ).toBe('ErrorType<NotFound | Invalid>');
  });
});

describe('fetch request function with requestOptions: false (#4387)', () => {
  const adapter = createFrameworkAdapter({ outputClient: 'react-query' });
  const options = createTestGeneratorOptions({
    route: '/items',
    pathRoute: '/items',
    context: { output: { httpClient: OutputHttpClient.FETCH } },
  });
  const makeVerbOptions = (signal: boolean) =>
    createTestGeneratorVerbOptions({
      verb: 'get',
      route: '/items',
      pathRoute: '/items',
      operationId: 'listItems',
      operationName: 'listItems',
      typeName: 'listItems',
      override: { requestOptions: false, query: { signal } },
    });

  it('accepts a signal-only options argument so queries can cancel', () => {
    const result = adapter.generateRequestFunction(
      makeVerbOptions(true),
      options,
    );

    expect(result).toContain("options?: Pick<RequestInit, 'signal'>");
    expect(result).toContain('...options,');
  });

  it('keeps the request function argument-free when query.signal is off', () => {
    const result = adapter.generateRequestFunction(
      makeVerbOptions(false),
      options,
    );

    expect(result).not.toContain('options?:');
    expect(result).not.toContain('...options');
  });
});

describe('getQueryArgumentsRequestType with locked request options', () => {
  it('omits locked keys from the built-in clients', () => {
    const locked = { operationId: 'getItem' };
    expect(
      getQueryArgumentsRequestType(
        OutputHttpClient.FETCH,
        undefined,
        false,
        locked,
      ),
    ).toBe("fetch?: Omit<NonNullable<RequestInit>, 'operationId'>");
    expect(
      getQueryArgumentsRequestType(
        OutputHttpClient.AXIOS,
        undefined,
        false,
        locked,
      ),
    ).toBe("axios?: Omit<NonNullable<AxiosRequestConfig>, 'operationId'>");
  });
});

describe('ky http client', () => {
  const mutator: GeneratorMutator = {
    name: 'customKy',
    path: './mutator.ts',
    default: false,
    hasErrorType: true,
    errorTypeName: 'ErrorType',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
  };

  it('types the hook option with the options of ky, or of a mutator', () => {
    expect(getQueryArgumentsRequestType(OutputHttpClient.KY)).toBe(
      'ky?: KyRequestOptions',
    );
    expect(getQueryArgumentsRequestType(OutputHttpClient.KY, mutator)).toBe(
      'request?: SecondParameter<typeof customKy>',
    );
    expect(
      getQueryArgumentsRequestType(OutputHttpClient.KY, undefined, false, {
        timeout: 1,
      }),
    ).toBe("ky?: Omit<NonNullable<KyRequestOptions>, 'timeout'>");
  });

  it('passes the hook option and the signal to a query', () => {
    expect(
      getHookOptions({
        isRequestOptions: true,
        httpClient: OutputHttpClient.KY,
      }),
    ).toBe('const {query: queryOptions, ky: kyOptions} = options ?? {};');

    const query = {
      isRequestOptions: true,
      isExactOptionalPropertyTypes: false,
      hasSignal: true,
      httpClient: OutputHttpClient.KY,
    };
    expect(getQueryOptions(query)).toBe('{ signal, ...kyOptions }');
    expect(getQueryOptions({ ...query, hasSignal: false })).toBe('kyOptions');
    expect(getQueryOptions({ ...query, hasSignalParam: true })).toBe(
      '{ signal: querySignal, ...kyOptions }',
    );
    expect(getQueryOptions({ ...query, isRequestOptions: false })).toBe(
      '{ signal }',
    );
    expect(getQueryOptions({ ...query, mutator })).toBe(
      '{ signal, ...requestOptions }',
    );
  });

  it('passes the hook option to a mutation', () => {
    const implementation = getHooksOptionImplementation(
      true,
      OutputHttpClient.KY,
      'getCreatePetsMutationKey',
    );

    expect(implementation).toContain(
      'const {mutation: mutationOptions, ky: kyOptions}',
    );
    expect(implementation).toContain(
      '{mutation: { mutationKey, }, ky: undefined}',
    );
    expect(getMutationRequestArgs(true, OutputHttpClient.KY)).toBe('kyOptions');
  });

  it('wraps the error type in the errors of ky', () => {
    const response = {
      definition: { success: 'Pets', errors: 'NotFound | Invalid' },
    } as Parameters<typeof getQueryErrorType>[1];

    expect(getQueryErrorType('ListPets', response, OutputHttpClient.KY)).toBe(
      'KyRequestError<NotFound | Invalid>',
    );
    // ky always throws, so the fetch error of `forceSuccessResponse` never applies.
    expect(
      getQueryErrorType(
        'ListPets',
        response,
        OutputHttpClient.KY,
        undefined,
        true,
      ),
    ).toBe('KyRequestError<NotFound | Invalid>');
    expect(
      getQueryErrorType('ListPets', response, OutputHttpClient.KY, mutator),
    ).toBe('ErrorType<NotFound | Invalid>');
  });
});

describe('getQueryErrorType with the Angular HttpClient (#4939)', () => {
  const response = {
    definition: { success: 'Pets', errors: 'NotFound | Invalid' },
  } as Parameters<typeof getQueryErrorType>[1];
  const mutator = {
    name: 'customInstance',
    path: './mutator.ts',
    default: false,
    hasErrorType: true,
    errorTypeName: '',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
  } satisfies GeneratorMutator;
  const errorType = (
    errorMutator?: GeneratorMutator,
    forceSuccessResponse?: boolean,
  ) =>
    getQueryErrorType(
      'ListPets',
      response,
      OutputHttpClient.ANGULAR,
      errorMutator,
      forceSuccessResponse,
      false,
      'HttpErrorResponse',
    );

  it('is HttpErrorResponse with the error body', () => {
    expect(errorType()).toBe('$HttpErrorResponseWithBody<NotFound | Invalid>');
    // `forceSuccessResponse` only changes what the fetch client throws.
    expect(errorType(undefined, true)).toBe(
      '$HttpErrorResponseWithBody<NotFound | Invalid>',
    );
  });

  it('has an unknown body for an operation without error responses', () => {
    expect(
      getQueryErrorType(
        'Health',
        { ...response, definition: { success: 'void', errors: '' } },
        OutputHttpClient.ANGULAR,
        undefined,
        false,
        false,
        'HttpErrorResponse',
      ),
    ).toBe('$HttpErrorResponseWithBody<unknown>');
  });

  it('keeps the error type of a custom mutator', () => {
    expect(errorType(mutator)).toBe('ErrorType<NotFound | Invalid>');
    expect(errorType({ ...mutator, hasErrorType: false })).toBe(
      'NotFound | Invalid',
    );
  });

  it('keeps the error body for a framework without HttpClient', () => {
    expect(
      getQueryErrorType('ListPets', response, OutputHttpClient.ANGULAR),
    ).toBe('NotFound | Invalid');
  });
});

describe('generateAngularHttpRequestFunction with text and blob responses (#4921)', () => {
  const generate = (
    success: Partial<ResReqTypesValue>[],
    {
      isBlob = false,
      mutator = undefined as GeneratorMutator | undefined,
    } = {},
  ) => {
    const definition = [...new Set(success.map(({ value }) => value))].join(
      ' | ',
    );
    return generateAngularHttpRequestFunction(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/events',
        pathRoute: '/events',
        operationName: 'streamEvents',
        mutator,
        response: {
          definition: { success: definition, errors: 'unknown' },
          imports: success.map(({ value }) => ({
            name: value as string,
            values: true,
          })),
          types: {
            success: success as ResReqTypesValue[],
            errors: [],
          },
          isBlob,
        },
        override: {
          requestOptions: false,
          query: {
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      }),
      createTestGeneratorOptions({
        route: '/events',
        pathRoute: '/events',
        context: {
          output: {
            schemas: { path: './model', type: 'zod', splitByTags: false },
            httpClient: OutputHttpClient.ANGULAR,
          },
        },
      }),
    );
  };

  const eventStream = {
    key: '200',
    contentType: 'text/event-stream',
    value: 'StreamEvents200',
  };

  it('types an event stream as the string HttpClient returns, without parsing it', () => {
    const implementation = generate([eventStream]);

    expect(implementation).toContain('): Promise<string> =>');
    expect(implementation).toContain(
      "http.get(url, { responseType: 'text' });",
    );
    expect(implementation).not.toContain('StreamEvents200');
  });

  it('types a blob response as Blob', () => {
    const implementation = generate(
      [{ key: '200', contentType: 'application/octet-stream', value: 'Blob' }],
      { isBlob: true },
    );

    expect(implementation).toContain('): Promise<Blob> =>');
  });

  it('types a blob or text response as what HttpClient returns for each', () => {
    const implementation = generate(
      [
        { key: '200', contentType: 'application/octet-stream', value: 'Blob' },
        { key: '201', contentType: 'text/plain', value: 'Receipt' },
      ],
      { isBlob: true },
    );

    expect(implementation).toContain('): Promise<Blob | string> =>');
    expect(implementation).not.toContain('Receipt');
  });

  it('keeps the declared union when a JSON type comes with the blob', () => {
    const implementation = generate(
      [
        { key: '200', contentType: 'application/octet-stream', value: 'Blob' },
        { key: '200', contentType: 'application/json', value: 'Problem' },
      ],
      { isBlob: true },
    );

    expect(implementation).toContain('): Promise<Blob | Problem> =>');
  });

  // A `$ref` response lists its further media types on the first one.
  it('leaves a response component with a JSON media type as it is', () => {
    const implementation = generate([
      {
        key: '200',
        contentType: 'text/plain',
        value: 'Report',
        additionalRepresentations: [{ contentType: 'application/json' }],
      },
    ]);

    expect(implementation).toContain('): Promise<ReportOutput> =>');
  });

  it('warns once that an open event stream does not resolve', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(vi.fn());

    generate([eventStream]);

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "streamEvents: `lastValueFrom` does not resolve until the server closes the `text/event-stream` response. Use `client: 'fetch'` to read the events as they arrive.",
    );
    warn.mockRestore();
  });

  it('does not warn for other text responses or a mutator', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(vi.fn());

    generate([{ key: '200', contentType: 'text/plain', value: 'string' }]);
    generate([eventStream], {
      mutator: {
        name: 'customClient',
        path: '/path/to/mutator.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      },
    });

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('omits options?.signal handling when query.signal is false (#4977)', () => {
    const implementation = generateAngularHttpRequestFunction(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/items',
        pathRoute: '/items',
        operationName: 'readItems',
        override: { query: { signal: false } },
      }),
      createTestGeneratorOptions({
        route: '/items',
        pathRoute: '/items',
        context: {
          output: { httpClient: OutputHttpClient.ANGULAR },
        },
      }),
    );

    expect(implementation).not.toContain('options?.signal');
    expect(implementation).not.toContain('fromEvent(');
    expect(implementation).toContain('return lastValueFrom(request$);');
  });
});

describe('generateAngularHttpRequestFunction with a bodyless 204 (#4974)', () => {
  const generate = (
    content: NonNullable<OpenApiResponseObject['content']>,
    override: TestOverride = {},
  ) =>
    generateAngularHttpRequestFunction(
      createTestGeneratorVerbOptions({
        verb: 'get',
        route: '/x',
        pathRoute: '/x',
        operationName: 'readX',
        response: getResponse({
          responses: {
            '200': { description: 'ok', content },
            '204': { description: 'empty' },
          },
          operationName: 'readX',
          context: createTestContextSpec({
            spec: { components: { schemas: { Name: { type: 'string' } } } },
            override,
          }),
        }),
        override: { requestOptions: false },
      }),
      createTestGeneratorOptions({
        route: '/x',
        pathRoute: '/x',
        context: {
          output: {
            httpClient: OutputHttpClient.ANGULAR,
            override,
          },
        },
      }),
    );

  it('reads a text body as text and keeps void in the return type', () => {
    const implementation = generate({
      'text/plain': { schema: { type: 'string' } },
    });

    expect(implementation).toContain(
      "http.get(url, { responseType: 'text' });",
    );
    expect(implementation).toContain('): Promise<string | void> =>');
  });

  // A branded alias does not accept the string that `HttpClient` returns.
  it.each([
    ['its name', false, 'Name | void'],
    ['string with branded types', true, 'string | void'],
  ])(
    'reads text with a named string schema as %s',
    (_type, useBrandedTypes, returnType) => {
      const implementation = generate(
        { 'text/plain': { schema: { $ref: '#/components/schemas/Name' } } },
        { useBrandedTypes },
      );

      expect(implementation).toContain(
        "http.get(url, { responseType: 'text' });",
      );
      expect(implementation).toContain(`): Promise<${returnType}> =>`);
    },
  );

  // `formatType` changes the type of the schema, not the `Blob` that arrives.
  it.each([
    ['mapped to string', { raw: { type: 'string' } }],
    ['not mapped', undefined],
  ])('returns a Blob for binary text with a format %s', (_name, formatType) => {
    const implementation = generate(
      {
        'text/plain': {
          schema: {
            type: 'string',
            format: 'raw',
            contentMediaType: 'application/octet-stream',
          },
        },
      },
      { formatType },
    );

    expect(implementation).toContain(
      "http.get(url, { responseType: 'blob' });",
    );
    expect(implementation).toContain('): Promise<Blob | void> =>');
  });

  it('keeps void in the return type of a binary body', () => {
    const implementation = generate({ 'image/png': {} });

    expect(implementation).toContain(
      "http.get(url, { responseType: 'blob' });",
    );
    expect(implementation).toContain('): Promise<Blob | void> =>');
  });
});

describe('angular-query native request without httpClient angular (#4967)', () => {
  it.each([OutputHttpClient.FETCH, OutputHttpClient.AXIOS])(
    'throws for %s',
    (httpClient) => {
      expect(() =>
        generateAngularHttpRequestFunction(
          createTestGeneratorVerbOptions(),
          createTestGeneratorOptions({
            context: { output: { httpClient } },
          }),
        ),
      ).toThrow("needs `httpClient: 'angular'`");
    },
  );
});

describe('generateAxiosRequestFunction with a Date path parameter', () => {
  it('sends a date-only value as YYYY-MM-DD', () => {
    const day = {
      name: 'day',
      definition: 'day: Date',
      implementation: 'day: Date',
      default: undefined,
      required: true,
      imports: [],
      originalSchema: { type: 'string', format: 'date' },
    };
    const implementation = generateAxiosRequestFunction(
      createTestGeneratorVerbOptions({ verb: 'get', params: [day] }),
      createTestGeneratorOptions({
        route: '/days/${day}',
        pathRoute: '/days/{day}',
        context: {
          output: { httpClient: 'axios' },
          override: { useDates: true },
        },
      }),
      createFrameworkAdapter({ outputClient: 'react-query' }),
    );

    expect(implementation).toContain('.toISOString().slice(0, 10)');
  });
});

describe('generateAngularHttpRequestFunction with a Date path parameter', () => {
  it('sends a date-only value as YYYY-MM-DD', () => {
    const day = {
      name: 'day',
      definition: 'day: Date',
      implementation: 'day: Date',
      default: undefined,
      required: true,
      imports: [],
      originalSchema: { type: 'string', format: 'date' },
    };
    const implementation = generateAngularHttpRequestFunction(
      createTestGeneratorVerbOptions({ verb: 'get', params: [day] }),
      createTestGeneratorOptions({
        route: '/days/${day}',
        pathRoute: '/days/{day}',
        context: {
          output: { httpClient: 'angular' },
          override: { useDates: true },
        },
      }),
    );

    expect(implementation).toContain('.toISOString().slice(0, 10)');
  });
});
