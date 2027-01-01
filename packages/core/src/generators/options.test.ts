import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vite-plus/test';

import {
  toScript,
  typeCheck as typeCheckFiles,
} from '../test-utils/typescript';
import {
  type GeneratorMutator,
  type GeneratorSchema,
  type GetterBody,
  type GetterQueryParam,
  type ResReqTypesValue,
  Verbs,
} from '../types';
import {
  buildAngularParamsFilterExpression,
  generateAxiosOptions,
  generateAxiosUrl,
  generateBodyOptions,
  generateFormDataAndUrlEncodedFunction,
  getLockedRequestOptionsUnsupportedReason,
  combineLockedHeaders,
  splitLockedRequestOptions,
  getGeneratedRequestOptionKeys,
  generateMutatorConfig,
  generateMutatorRequestOptions,
  generateOptions,
  getAngularFilteredParamsCallExpression,
  getAngularFilteredParamsExpression,
  getAngularFilteredParamsHelperBody,
  getAngularHeadersExpression,
  getAngularContentTypeMember,
  getAngularJsonBody,
  getMutatorConfigHeaders,
  getAngularJsonParamsExpression,
  getAngularObjectParamStrategies,
  omitLockedRequestOptions,
} from './options';

const evaluateGeneratedUrl = (
  source: string,
  uriClient: { getUri: (config: Record<string, unknown>) => string },
  functionName = 'getGetPetUrl',
  globals: Record<string, unknown> = {},
) => {
  const client = {
    create: (defaults: Record<string, unknown>) => {
      expect(defaults).toEqual({ baseURL: '', params: null });
      return {
        getUri: (config: Record<string, unknown>) =>
          uriClient.getUri({ ...defaults, ...config }),
      };
    },
  };
  const transpiled = toScript(
    `const axios = client;\n${source.replaceAll('export ', '')}`,
  );

  return runInNewContext(`${transpiled}; ${functionName}`, {
    client,
    ...globals,
  }) as (...args: unknown[]) => string;
};

describe('generateAxiosUrl', () => {
  it('emits a static route helper without query parameters', () => {
    const source = generateAxiosUrl({
      functionName: 'getGetPetsUrl',
      propsImplementation: '',
      route: '/pets',
      axiosRef: 'axios',
      hasQueryParams: false,
    });
    const getUrl = evaluateGeneratedUrl(
      source,
      { getUri: (config) => config.url as string },
      'getGetPetsUrl',
    );

    expect(getUrl()).toBe('/pets');
  });

  it('preserves multiple path parameters in the generated route', () => {
    const source = generateAxiosUrl({
      functionName: 'getGetUserPostUrl',
      propsImplementation: 'userId: string, postId: string',
      route: '/users/${userId}/posts/${postId}',
      axiosRef: 'axios',
      hasQueryParams: false,
    });
    const getUrl = evaluateGeneratedUrl(
      source,
      { getUri: (config) => config.url as string },
      'getGetUserPostUrl',
    );

    expect(getUrl('user-1', 'post-2')).toBe('/users/user-1/posts/post-2');
  });

  it('emits an Axios-compatible route helper without leaking the runtime baseURL', () => {
    const source = generateAxiosUrl({
      functionName: 'getGetPetUrl',
      propsImplementation: 'petId: string, params?: Record<string, unknown>',
      route: '/pets/${petId}',
      axiosRef: 'axios',
      hasQueryParams: true,
    });

    const getUrl = evaluateGeneratedUrl(source, {
      getUri: (config) => {
        expect(config.baseURL).toBe('');
        const query = new URLSearchParams(
          // oxlint-disable-next-line typescript/no-unnecessary-condition
          Object.entries((config.params as Record<string, unknown>) ?? {})
            .filter(([, value]) => value !== undefined)
            .flatMap(([key, value]): [string, string][] =>
              Array.isArray(value)
                ? value.map((item) => [key, String(item)])
                : [[key, String(value)]],
            ),
        ).toString();
        const url = config.url as string;
        return `${url}${query ? `?${query}` : ''}`;
      },
    });

    expect(
      getUrl('a/b', { page: 2, tags: ['red', 'blue'], optional: undefined }),
    ).toBe('/pets/a/b?page=2&tags=red&tags=blue');
  });

  it('keeps optional query values in the params object for Axios to serialize', () => {
    const source = generateAxiosUrl({
      functionName: 'getGetPetUrl',
      propsImplementation: 'params?: Record<string, unknown>',
      route: '/pets',
      axiosRef: 'axios',
      hasQueryParams: true,
    });
    const received: Record<string, unknown>[] = [];
    const getUrl = evaluateGeneratedUrl(source, {
      getUri: (config) => {
        received.push(config.params as Record<string, unknown>);
        return config.url as string;
      },
    });

    expect(getUrl({ page: undefined, tag: null })).toBe('/pets');
    expect(received).toEqual([{ page: undefined, tag: null }]);
  });

  it('uses the exact supplied route, including existing path escaping', () => {
    const source = generateAxiosUrl({
      functionName: 'getGetPetUrl',
      propsImplementation: 'petId: string',
      route: '/pets/${encodeURIComponent(String(petId))}',
      axiosRef: 'axios',
      hasQueryParams: false,
    });
    const getUrl = evaluateGeneratedUrl(source, {
      getUri: (config) => config.url as string,
    });

    expect(getUrl('a/b')).toBe('/pets/a%2Fb');
  });

  it('uses a custom serializer through Axios getUri', () => {
    const customSerializer = (params: Record<string, unknown>) =>
      `tag=${(params.tag as string[]).join('|')}`;
    const source = generateAxiosUrl({
      functionName: 'getGetPetUrl',
      propsImplementation: 'petId: string, params?: Record<string, unknown>',
      route: '/pets/${petId}',
      axiosRef: 'axios',
      hasQueryParams: true,
      paramsSerializer: 'customSerializer',
    });

    const getUrl = evaluateGeneratedUrl(
      source,
      {
        getUri: (config) => {
          expect(config.baseURL).toBe('');
          return `${config.url as string}?${(
            config.paramsSerializer as (
              params: Record<string, unknown>,
            ) => string
          )(config.params as Record<string, unknown>)}`;
        },
      },
      'getGetPetUrl',
      { customSerializer },
    );

    expect(getUrl('pet-1', { tag: ['red', 'blue'] })).toBe(
      '/pets/pet-1?tag=red|blue',
    );
  });

  it('uses qs options through Axios getUri', () => {
    const qs = {
      stringify: (params: Record<string, unknown>, options: unknown) => {
        expect(options).toEqual({ arrayFormat: 'repeat' });
        return (params.tag as string[]).map((tag) => `tag=${tag}`).join('&');
      },
    };

    const source = generateAxiosUrl({
      functionName: 'getGetPetUrl',
      propsImplementation: 'petId: string, params?: Record<string, unknown>',
      route: '/pets/${petId}',
      axiosRef: 'axios',
      hasQueryParams: true,
      paramsSerializerOptions: { qs: { arrayFormat: 'repeat' } },
    });

    const getUrl = evaluateGeneratedUrl(
      source,
      {
        getUri: (config) =>
          `${config.url as string}?${(
            config.paramsSerializer as (
              params: Record<string, unknown>,
            ) => string
          )(config.params as Record<string, unknown>)}`,
      },
      'getGetPetUrl',
      { qs },
    );

    expect(getUrl('pet-1', { tag: ['red', 'blue'] })).toBe(
      '/pets/pet-1?tag=red&tag=blue',
    );
  });
});

const minimalSchema: GeneratorSchema = {
  name: 'TestSchema',
  model: 'TestSchema',
  imports: [],
};

const minimalQueryParam: GetterQueryParam = {
  schema: minimalSchema,
  deps: [],
  isOptional: false,
};

const minimalBody: GetterBody = {
  originalSchema: { content: {} },
  imports: [],
  definition: '',
  implementation: 'data',
  schemas: [],
  formData: undefined,
  formUrlEncoded: undefined,
  contentType: 'application/json',
  isBlob: false,
  isOptional: false,
};

const minimalParamsSerializer: GeneratorMutator = {
  name: 'paramsSerializerMutator',
  path: './paramsSerializerMutator',
  default: false,
  hasErrorType: false,
  errorTypeName: '',
  hasSecondArg: false,
  hasThirdArg: false,
  isHook: false,
};

const minimalParamsFilter: GeneratorMutator = {
  name: 'paramsFilterMutator',
  path: './paramsFilterMutator',
  default: false,
  hasErrorType: false,
  errorTypeName: '',
  hasSecondArg: false,
  hasThirdArg: false,
  isHook: false,
};

const buildScalarValue = (
  overrides: Partial<ResReqTypesValue>,
): ResReqTypesValue => ({
  value: 'string',
  isEnum: false,
  type: 'string',
  imports: [],
  schemas: [],
  isRef: false,
  hasReadonlyProps: false,
  dependencies: [],
  example: undefined,
  examples: undefined,
  key: '200',
  contentType: 'application/json',
  ...overrides,
});

describe('generateAxiosOptions', () => {
  it('should return "...options"', () => {
    const result = generateAxiosOptions({
      response: {
        imports: [],
        definition: {
          success: 'string',
          errors: 'unknown',
        },
        isBlob: false,
        types: {
          success: [
            buildScalarValue({
              originalSchema: {
                type: 'string',
                format: 'uuid',
              },
            }),
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
        schemas: [],
        originalSchema: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'string',
                  format: 'uuid',
                },
              },
            },
          },
        },
      },
      isExactOptionalPropertyTypes: false,
      queryParams: undefined,
      headers: undefined,
      requestOptions: true,
      hasSignal: false,
      isAngular: false,
      paramsSerializer: undefined,
      paramsSerializerOptions: undefined,
    });
    expect(result).toBe('\n    ...options,');
  });

  it('should return "options"', () => {
    const result = generateAxiosOptions({
      response: {
        imports: [
          {
            name: 'Pet',
            schemaName: 'Pet',
          },
        ],
        definition: {
          success: 'Pet',
          errors: 'unknown',
        },
        isBlob: false,
        types: {
          success: [
            buildScalarValue({
              value: 'Pet',
              type: 'object',
              imports: [
                {
                  name: 'Pet',
                  schemaName: 'Pet',
                },
              ],
              originalSchema: {
                type: 'object',
                required: ['id', 'name'],
                properties: {
                  id: {
                    type: 'integer',
                    format: 'int64',
                  },
                  name: {
                    type: 'string',
                  },
                  tag: {
                    type: 'string',
                  },
                  status: {
                    $ref: '#/components/schemas/Domain.Status.Enum',
                  },
                  email: {
                    type: 'string',
                    format: 'email',
                  },
                },
              },
              isRef: true,
            }),
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
        schemas: [],
        originalSchema: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/Pet',
                },
              },
            },
          },
        },
      },
      isExactOptionalPropertyTypes: false,
      queryParams: undefined,
      headers: undefined,
      requestOptions: true,
      hasSignal: true,
      isAngular: false,
      paramsSerializer: undefined,
      paramsSerializerOptions: undefined,
    });
    expect(result).toBe('options');
  });

  it(`should return "responseType: 'text', ...options"`, () => {
    const result = generateAxiosOptions({
      response: {
        imports: [],
        definition: {
          success: 'string',
          errors: 'unknown',
        },
        isBlob: false,
        types: {
          success: [
            buildScalarValue({
              contentType: 'text/plain',
              originalSchema: {
                type: 'string',
                format: 'uuid',
              },
            }),
          ],
          errors: [],
        },
        contentTypes: ['text/plain'],
        schemas: [],
        originalSchema: {
          '200': {
            description: 'OK',
            content: {
              'text/plain': {
                schema: {
                  type: 'string',
                  format: 'uuid',
                },
              },
            },
          },
        },
      },
      isExactOptionalPropertyTypes: false,
      queryParams: undefined,
      headers: undefined,
      requestOptions: true,
      hasSignal: true,
      isAngular: false,
      paramsSerializer: undefined,
      paramsSerializerOptions: undefined,
    });
    expect(result).toBe("\n        responseType: 'text',\n    ...options,");
  });

  describe('hasSignalParam (API param named "signal")', () => {
    const minimalResponse = {
      imports: [],
      definition: { success: 'Pet', errors: 'unknown' },
      isBlob: false,
      types: { success: [], errors: [] },
      contentTypes: ['application/json'],
      schemas: [],
      originalSchema: {},
    };

    it('should return "signal: querySignal" when hasSignalParam is true', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: undefined,
        headers: undefined,
        requestOptions: false,
        hasSignal: true,
        hasSignalParam: true,
        isAngular: false,
      });
      expect(result).toBe('signal: querySignal');
    });

    it('should return "signal" when hasSignalParam is false', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: undefined,
        headers: undefined,
        requestOptions: false,
        hasSignal: true,
        hasSignalParam: false,
        isAngular: false,
      });
      expect(result).toBe('signal');
    });

    it('should use querySignal in spread form with exactOptionalPropertyTypes', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: true,
        queryParams: undefined,
        headers: undefined,
        requestOptions: false,
        hasSignal: true,
        hasSignalParam: true,
        isAngular: false,
      });
      expect(result).toBe('...(querySignal ? { signal: querySignal } : {})');
    });
  });

  describe('request params', () => {
    const minimalResponse = {
      imports: [],
      definition: { success: 'Pet', errors: 'unknown' },
      isBlob: false,
      types: { success: [], errors: [] },
      contentTypes: ['application/json'],
      schemas: [],
      originalSchema: {},
    };

    it.each([false, true])(
      'keeps caller replacement when no query is declared (Angular: %s)',
      (isAngular) => {
        const result = generateAxiosOptions({
          response: minimalResponse,
          isExactOptionalPropertyTypes: false,
          requestOptions: { params: { lang: 'en' } },
          hasSignal: false,
          isAngular,
        });
        const code = toScript(`({${result}}).params`);
        expect(runInNewContext(code, { options: {} })).toEqual({ lang: 'en' });
        const params = { page: 2 };
        expect(runInNewContext(code, { options: { params } })).toBe(params);
      },
    );

    it('puts static Axios params below declared and caller params', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        requestOptions: { params: { lang: 'en', page: 1, q: 'default' } },
        hasSignal: false,
        isAngular: false,
      });

      expect(result.match(/params:/g)).toHaveLength(1);
      expect(
        runInNewContext(`({${result}}).params`, {
          params: { page: 2, q: 'declared' },
          options: { params: { q: 'caller' } },
        }),
      ).toEqual({ lang: 'en', page: 2, q: 'caller' });
    });

    it('should filter null/undefined params (including array entries) for Angular', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        headers: undefined,
        requestOptions: true,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: undefined,
        paramsSerializerOptions: undefined,
      });

      expect(result).toContain(
        'params: filterParams({...params, ...options?.params}',
      );
      expect(result).toContain('new Set<string>([])');
    });

    it('should drop only missing values before paramsSerializer for Angular', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        requiredNullableQueryParamKeys: ['requiredNullableParam'],
        headers: undefined,
        requestOptions: true,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: minimalParamsSerializer,
        paramsSerializerOptions: undefined,
      });

      expect(result).toContain(
        'params: paramsSerializerMutator(Object.fromEntries(Object.entries({...params, ...options?.params})',
      );
      expect(result).toContain(
        'value === null && ["requiredNullableParam"].includes(key)',
      );
    });

    it('should filter params for Angular when requestOptions is false', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        headers: undefined,
        requestOptions: false,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: undefined,
        paramsSerializerOptions: undefined,
      });

      expect(result).toContain(
        'for (const [key, value] of Object.entries(params ?? {}))',
      );
      expect(result).toContain(
        'const filteredParams: Record<string, string | number | boolean | Array<string | number | boolean>> = {};',
      );
      expect(result).not.toContain('false &&');
    });

    it('should preserve required nullable params for Angular serializers when requestOptions is false', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        requiredNullableQueryParamKeys: ['requiredNullableParam'],
        headers: undefined,
        requestOptions: false,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: minimalParamsSerializer,
        paramsSerializerOptions: undefined,
      });

      expect(result).toContain(
        'params: paramsSerializerMutator(Object.fromEntries(Object.entries(params ?? {})',
      );
      expect(result).toContain(
        'value === null && ["requiredNullableParam"].includes(key)',
      );
    });

    it('emits empty-string fallback for required nullable params without a serializer (IIFE path, #3712)', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        requiredNullableQueryParamKeys: ['requiredNullableParam'],
        headers: undefined,
        requestOptions: false,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: undefined,
        paramsSerializerOptions: undefined,
      });

      expect(result).toContain(
        '} else if (value === null && requiredNullableParamKeys.has(key)) {',
      );
      expect(result).toContain("filteredParams[key] = '';");
      expect(result).toContain('new Set<string>(["requiredNullableParam"])');
      expect(result).toContain(
        'const filteredParams: Record<string, string | number | boolean | Array<string | number | boolean>> = {};',
      );
    });

    it('omits the required-nullable branch when there are no required nullable keys and no serializer', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        requiredNullableQueryParamKeys: [],
        headers: undefined,
        requestOptions: false,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: undefined,
        paramsSerializerOptions: undefined,
      });

      expect(result).not.toContain('requiredNullableParamKeys');
    });

    it('shared filterParams helper falls back to empty string for required nullable keys without a serializer (#3712)', () => {
      const body = getAngularFilteredParamsHelperBody();

      expect(body).toContain(
        "filteredParams[key] = preserveRequiredNullables ? null : '';",
      );
      expect(body).toContain(
        'function filterParams(\n' +
          '  params: object,\n' +
          '  requiredNullableKeys?: ReadonlySet<string>,\n' +
          '  preserveRequiredNullables?: false,\n' +
          '  passthroughKeys?: undefined,\n' +
          '): Record<string, AngularHttpParamValue>;',
      );
    });

    // Issue #3326: `filterParams` must not drop schema-declared object params
    // that a paramsSerializer can handle.
    it('passes the merged params to a paramsSerializer with only missing values dropped', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        headers: undefined,
        requestOptions: true,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: minimalParamsSerializer,
        paramsSerializerOptions: undefined,
      });

      expect(result).toContain(
        'params: paramsSerializerMutator(Object.fromEntries(Object.entries({...params, ...options?.params}).filter(([, value]) => value != null)))',
      );
    });

    it('replaces the built-in filter when paramsFilter is configured', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        headers: undefined,
        requestOptions: true,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: undefined,
        paramsSerializerOptions: undefined,
        paramsFilter: minimalParamsFilter,
      });

      // The user's paramsFilter is the sole filter — `filterParams(...)` is
      // not emitted alongside it.
      expect(result).toContain(
        'params: paramsFilterMutator({...params, ...options?.params})',
      );
      expect(result).not.toContain('filterParams(');
    });

    it('composes paramsSerializer around paramsFilter when both are set', () => {
      const result = generateAxiosOptions({
        response: minimalResponse,
        isExactOptionalPropertyTypes: false,
        queryParams: minimalSchema,
        headers: undefined,
        requestOptions: true,
        hasSignal: false,
        isAngular: true,
        paramsSerializer: minimalParamsSerializer,
        paramsSerializerOptions: undefined,
        paramsFilter: minimalParamsFilter,
      });

      expect(result).toContain(
        'params: paramsSerializerMutator(paramsFilterMutator({...params, ...options?.params}))',
      );
      expect(result).not.toContain('filterParams(');
    });
  });
});

// Issue #3705: object-typed query params are serialized per their OpenAPI
// `style`/`explode` (form+explode:true -> flatten, form+explode:false ->
// comma, deepObject -> bracketed keys) instead of being silently dropped,
// when no `paramsSerializer`/`paramsFilter` is configured.
describe('Angular object query param serialization (issue #3705)', () => {
  // Hard constraint: the emitted `filterParams` helper MUST stay byte-for-byte
  // identical to its pre-#3705 shape whenever no operation in the file needs
  // the object-serialization overload — this pins the exact string so any
  // accidental drift in the base helper (which would blow up the snapshot
  // blast radius across every Angular/angular-query file) fails loudly here.
  const PRE_3705_HELPER_BODY = `type AngularHttpParamValue = string | number | boolean | Array<string | number | boolean>;
type AngularHttpParamValueWithNullable = AngularHttpParamValue | null;

function filterParams(
  params: object,
  requiredNullableKeys?: ReadonlySet<string>,
  preserveRequiredNullables?: false,
  passthroughKeys?: undefined,
): Record<string, AngularHttpParamValue>;
function filterParams(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: true,
  passthroughKeys?: undefined,
): Record<string, AngularHttpParamValueWithNullable>;
function filterParams(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: boolean | undefined,
  passthroughKeys: ReadonlySet<string>,
): Record<string, unknown>;
function filterParams(
  params: object,
  requiredNullableKeys: ReadonlySet<string> = new Set(),
  preserveRequiredNullables = false,
  passthroughKeys: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const filteredParams: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (passthroughKeys.has(key)) {
      if (value !== undefined) {
        filteredParams[key] = value;
      }
      continue;
    }
    if (Array.isArray(value)) {
      const filtered = value
        .filter(
          (item) =>
            item != null &&
            (typeof item === 'string' ||
              typeof item === 'number' ||
              typeof item === 'boolean' ||
              (item instanceof Date && !Number.isNaN(item.getTime()))),
        )
        .map((item) =>
          item instanceof Date ? item.toISOString() : item,
        ) as Array<string | number | boolean>;
      if (filtered.length) {
        filteredParams[key] = filtered;
      }
    } else if (value === null && requiredNullableKeys.has(key)) {
      // With a paramsSerializer (preserveRequiredNullables) the literal null
      // is passed through for it to consume; without one, emit an empty
      // string so the required key still reaches the wire as \`?key=\`
      // instead of being silently dropped.
      filteredParams[key] = preserveRequiredNullables ? null : '';
    } else if (value instanceof Date && !Number.isNaN(value.getTime())) {
      // useDates produces Date query params; serialize to ISO so they reach
      // the wire instead of being dropped by the primitive check below.
      filteredParams[key] = value.toISOString();
    } else if (
      value != null &&
      (typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean')
    ) {
      filteredParams[key] = value;
    }
  }
  return filteredParams;
}`;

  describe('getAngularFilteredParamsHelperBody byte-identity', () => {
    it('returns the exact pre-#3705 body with no arguments', () => {
      expect(getAngularFilteredParamsHelperBody()).toBe(PRE_3705_HELPER_BODY);
    });

    it('returns the exact pre-#3705 body when hasObjectParams is false', () => {
      expect(
        getAngularFilteredParamsHelperBody({ hasObjectParams: false }),
      ).toBe(PRE_3705_HELPER_BODY);
    });

    it('adds the object-serialization overload only when hasObjectParams is true', () => {
      const body = getAngularFilteredParamsHelperBody({
        hasObjectParams: true,
      });

      expect(body).not.toBe(PRE_3705_HELPER_BODY);
      expect(body).toContain('objectParamStrategies');
      expect(body).toContain("'flatten' | 'comma' | 'deepObject'");
    });
  });

  // Issue #4478: lint autofixes such as
  // `@typescript-eslint/consistent-type-definitions` rewrite generated params
  // `type` aliases into `interface`s. Interfaces have no implicit index
  // signature, so the helper must accept them, not only `Record<string, unknown>`.
  describe('filterParams accepts interface-typed params (issue #4478)', () => {
    const typeCheck = (source: string): string[] =>
      typeCheckFiles(
        { 'filter-params-4478.ts': source },
        {
          compilerOptions: {
            strict: true,
            target: 'ES2020',
            lib: ['es2020'],
            types: [],
          },
        },
      );

    const usage = `
interface ListPetsParams {
  limit?: number;
  tags?: string[];
}
declare const params: ListPetsParams;
export const a = filterParams(params, new Set<string>([]));
export const b = filterParams(params, new Set<string>([]), true);
export const c = filterParams(params, new Set<string>([]), false, new Set<string>(["tags"]));
`;

    it('type-checks with an interface argument (base helper)', () => {
      expect(typeCheck(getAngularFilteredParamsHelperBody() + usage)).toEqual(
        [],
      );
    });

    it('type-checks with an interface argument (object-param helper)', () => {
      expect(
        typeCheck(
          getAngularFilteredParamsHelperBody({ hasObjectParams: true }) +
            usage +
            `export const d = filterParams(params, new Set<string>([]), false, undefined, { limit: 'flatten' } as const);\n`,
        ),
      ).toEqual([]);
    });
  });

  describe('getAngularFilteredParamsExpression (inline IIFE)', () => {
    it('is byte-identical when no strategies are passed', () => {
      const withoutStrategies = getAngularFilteredParamsExpression(
        'params ?? {}',
        [],
        false,
        [],
      );
      const withEmptyStrategies = getAngularFilteredParamsExpression(
        'params ?? {}',
        [],
        false,
        [],
        {},
      );

      expect(withEmptyStrategies).toBe(withoutStrategies);
      expect(withoutStrategies).not.toContain('objectParamStrategies');
    });

    it('emits the strategies map and branch when provided', () => {
      const result = getAngularFilteredParamsExpression(
        'params ?? {}',
        [],
        false,
        [],
        { arg0: 'flatten' },
      );

      expect(result).toContain(
        `const objectParamStrategies: Readonly<Record<string, 'flatten' | 'comma' | 'deepObject'>> = {"arg0":"flatten"};`,
      );
      expect(result).toContain(
        'Object.prototype.hasOwnProperty.call(objectParamStrategies, key)',
      );
    });
  });

  describe('getAngularFilteredParamsCallExpression', () => {
    it('is byte-identical when no strategies are passed', () => {
      expect(
        getAngularFilteredParamsCallExpression('params', [], false, []),
      ).toBe(
        getAngularFilteredParamsCallExpression('params', [], false, [], {}),
      );
    });

    it('emits a 5-argument call with the strategies literal when provided', () => {
      const result = getAngularFilteredParamsCallExpression(
        'params',
        [],
        false,
        [],
        { arg0: 'flatten' },
      );

      expect(result).toBe(
        `filterParams(params, new Set<string>([]), false, new Set<string>([]), {"arg0":"flatten"} as const)`,
      );
    });
  });

  describe('getAngularJsonParamsExpression', () => {
    const queryParams = { ...minimalQueryParam, jsonKeys: ['filter', 'ids'] };
    const encode = (params: unknown, useBigInt = false) =>
      runInNewContext(
        toScript(
          `(${getAngularJsonParamsExpression({
            paramsExpression: 'params',
            queryParams,
            queryObjectSerialization: 'spec',
            useBigInt,
          })})`,
        ),
        { params },
      ) as Record<string, unknown>;

    it('encodes the objects and arrays of `content` params as JSON', () => {
      expect({
        ...encode({ filter: { limit: 2 }, ids: [1, 2], tags: ['a'], page: 1 }),
      }).toEqual({ filter: '{"limit":2}', ids: '[1,2]', tags: ['a'], page: 1 });
    });

    it('keeps strings and missing values, and sends null as JSON', () => {
      expect({ ...encode({ filter: '{"limit":2}', ids: undefined }) }).toEqual({
        filter: '{"limit":2}',
        ids: undefined,
      });
      expect({ ...encode({ filter: null }) }).toEqual({ filter: 'null' });
      expect({ ...encode(undefined) }).toEqual({});
    });

    it('escapes the parameter names', () => {
      const key = "it's\u2028\\";
      const expression = getAngularJsonParamsExpression({
        paramsExpression: 'params',
        queryParams: { ...minimalQueryParam, jsonKeys: [key] },
        queryObjectSerialization: 'spec',
      });

      expect(expression).not.toContain('\u2028');
      expect({
        ...(runInNewContext(`(${expression})`, {
          params: { [key]: [1] },
        }) as Record<string, unknown>),
      }).toEqual({ [key]: '[1]' });
    });

    it('sends bigints as JSON numbers with useBigInt', () => {
      expect({ ...encode({ ids: [1n] }, true) }).toEqual({ ids: '[1]' });
      expect({ ...encode({ ids: [9007199254740993n] }, true) }).toEqual({
        ids: '[9007199254740993]',
      });
    });

    it.each([
      ['there are no `content` params', { queryParams: minimalQueryParam }],
      [
        'a paramsSerializer is configured',
        { paramsSerializer: minimalParamsSerializer },
      ],
      ['a paramsFilter is configured', { paramsFilter: minimalParamsFilter }],
      [
        'queryObjectSerialization is legacy',
        { queryObjectSerialization: 'legacy' as const },
      ],
    ])('returns the expression unchanged when %s', (_, overrides) => {
      expect(
        getAngularJsonParamsExpression({
          paramsExpression: 'params',
          queryParams,
          queryObjectSerialization: 'spec',
          ...overrides,
        }),
      ).toBe('params');
    });
  });

  describe('getAngularJsonBody', () => {
    const jsonBody = (overrides: Partial<GetterBody>, useBigInt = true) =>
      getAngularJsonBody({
        body: {
          ...minimalBody,
          definition: 'Item',
          implementation: 'item',
          isOptional: false,
          contentType: 'application/json',
          ...overrides,
        },
        useBigInt,
      });

    it.each([
      ['application/json', '{"id":9007199254740993}'],
      ['application/JSON; charset=utf-8', '{"id":9007199254740993}'],
      ['application/merge-patch+json', '{"id":9007199254740993}'],
    ])('serializes a %s body with every digit', (contentType, text) => {
      const body = jsonBody({ contentType });

      expect(body?.contentType).toBe(contentType);
      expect(
        runInNewContext(toScript(`(${body?.implementation})`), {
          item: { id: 9007199254740993n },
        }),
      ).toBe(text);
    });

    it('keeps every digit in a file with a schema named JSON', () => {
      const params = getAngularJsonParamsExpression({
        paramsExpression: 'params',
        queryParams: { ...minimalQueryParam, jsonKeys: ['filter'] },
        queryObjectSerialization: 'spec',
        useBigInt: true,
      });
      const item = { id: 9007199254740993n };

      expect(
        runInNewContext(
          toScript(
            `const JSON = { a: 'a' }; [${jsonBody({})?.implementation}, (${params}).filter].join()`,
          ),
          { item, params: { filter: item } },
        ),
      ).toBe('{"id":9007199254740993},{"id":9007199254740993}');
    });

    it('rounds in a runtime without JSON.rawJSON', () => {
      expect(
        runInNewContext(
          `delete JSON.rawJSON; ${toScript(`(${jsonBody({})?.implementation})`)}`,
          { item: { id: 9007199254740993n } },
        ),
      ).toBe('{"id":9007199254740992}');
    });

    it.each([
      ['useBigInt is off', {}, false],
      ['there is no body', { definition: '' }, true],
      ['the body is a Blob', { isBlob: true }, true],
      ['the body is a form', { contentType: 'multipart/form-data' }, true],
      [
        'the body is a JSON stream',
        { contentType: 'application/x-ndjson' },
        true,
      ],
      ['the body has several media types', { contentType: '' }, true],
    ])('returns undefined when %s', (_, overrides, useBigInt) => {
      expect(jsonBody(overrides, useBigInt)).toBeUndefined();
    });

    it('spells the Content-Type as a header parameter does', () => {
      expect(
        getAngularContentTypeMember({ contentType: 'application/json' }, [
          'X-Trace',
          'content-type',
        ]),
      ).toBe("'content-type': 'application/json'");
    });

    it('leaves out the Content-Type of an omitted body', () => {
      expect(
        getAngularContentTypeMember({
          contentType: 'application/json',
          optionalSource: 'item',
        }),
      ).toBe(
        "...(item === undefined ? {} : { 'Content-Type': 'application/json' })",
      );
    });
  });

  describe('getAngularObjectParamStrategies gating', () => {
    const objectQueryParams: GetterQueryParam['objectQueryParams'] = [
      { key: 'arg0', strategy: 'flatten' },
    ];

    it('returns the strategy map when nothing suppresses it', () => {
      expect(
        getAngularObjectParamStrategies({
          queryParams: { ...minimalQueryParam, objectQueryParams },
          queryObjectSerialization: 'spec',
        }),
      ).toEqual({ arg0: 'flatten' });
    });

    it('suppresses strategies when queryObjectSerialization is legacy', () => {
      expect(
        getAngularObjectParamStrategies({
          queryParams: { ...minimalQueryParam, objectQueryParams },
          queryObjectSerialization: 'legacy',
        }),
      ).toEqual({});
    });

    it('suppresses strategies when a paramsSerializer is configured', () => {
      expect(
        getAngularObjectParamStrategies({
          queryParams: { ...minimalQueryParam, objectQueryParams },
          paramsSerializer: minimalParamsSerializer,
          queryObjectSerialization: 'spec',
        }),
      ).toEqual({});
    });

    it('suppresses strategies when a paramsFilter is configured', () => {
      expect(
        getAngularObjectParamStrategies({
          queryParams: { ...minimalQueryParam, objectQueryParams },
          paramsFilter: minimalParamsFilter,
          queryObjectSerialization: 'spec',
        }),
      ).toEqual({});
    });

    it('returns an empty map when there are no object query params', () => {
      expect(
        getAngularObjectParamStrategies({
          queryParams: minimalQueryParam,
          queryObjectSerialization: 'spec',
        }),
      ).toEqual({});
    });
  });

  describe('buildAngularParamsFilterExpression threading', () => {
    it.each([true, false])(
      'hands bigint values to a paramsSerializer as they are, useSharedHelper: %s',
      (useSharedHelper) => {
        const result = buildAngularParamsFilterExpression({
          paramsExpression: 'params',
          preserveRequiredNullables: true,
          useSharedHelper,
          useBigInt: true,
        });

        expect(result).toBe(
          'Object.fromEntries(Object.entries(params).filter(([, value]) => value != null))',
        );
      },
    );

    it('still converts bigint values without a paramsSerializer', () => {
      const result = buildAngularParamsFilterExpression({
        paramsExpression: 'params',
        useSharedHelper: false,
        useBigInt: true,
      });

      expect(result).toContain("typeof value === 'bigint'");
    });

    it('threads objectParamStrategies through the shared-helper call', () => {
      const result = buildAngularParamsFilterExpression({
        paramsExpression: 'params',
        objectParamStrategies: { arg0: 'flatten' },
        useSharedHelper: true,
      });

      expect(result).toContain('{"arg0":"flatten"} as const');
    });

    it('threads objectParamStrategies through the inline IIFE', () => {
      const result = buildAngularParamsFilterExpression({
        paramsExpression: 'params',
        objectParamStrategies: { arg0: 'flatten' },
        useSharedHelper: false,
      });

      expect(result).toContain('objectParamStrategies');
    });

    it('bypasses strategies entirely when a paramsFilter is configured', () => {
      const result = buildAngularParamsFilterExpression({
        paramsExpression: 'params',
        objectParamStrategies: { arg0: 'flatten' },
        paramsFilter: minimalParamsFilter,
        useSharedHelper: true,
      });

      expect(result).toBe('paramsFilterMutator(params)');
    });
  });

  describe('filterParams runtime behavior', () => {
    // Transpiles the emitted helper body (type annotations + overload
    // signatures) down to plain JS so the actual runtime branching can be
    // exercised directly, instead of only asserting on the generated string.
    const loadFilterParams = (
      body: string,
    ): ((
      params: Record<string, unknown>,
      requiredNullableKeys?: ReadonlySet<string>,
      preserveRequiredNullables?: boolean,
      passthroughKeys?: ReadonlySet<string>,
      objectParamStrategies?: Record<string, string>,
    ) => Record<string, unknown>) => {
      const outputText = toScript(body);
      const moduleObject: { exports: unknown } = { exports: {} };
      // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func
      const factory = new Function(
        'module',
        'exports',
        `${outputText}\nmodule.exports = filterParams;`,
      );
      // oxlint-disable-next-line typescript/no-unsafe-call
      factory(moduleObject, moduleObject.exports);
      return moduleObject.exports as ReturnType<typeof loadFilterParams>;
    };

    it.each([
      ['the inline filter', undefined],
      ['the helper without object params', false],
      ['the helper with object params', true],
    ])('sends the digits of a bigint with useBigInt in %s', (_, helper) => {
      const large = 9007199254740993n;
      const object = { min: large, ids: [1n, large] };
      const strategies = {
        flat: 'flatten',
        deep: 'deepObject',
        comma: 'comma',
      } as const;
      const params = {
        id: large,
        ids: [1n, large],
        ...(helper !== false && { flat: object, deep: object, comma: object }),
      };
      const filtered =
        helper === undefined
          ? (runInNewContext(
              toScript(
                `(${getAngularFilteredParamsExpression('params', [], false, [], strategies, true)})`,
              ),
              { params },
            ) as Record<string, unknown>)
          : loadFilterParams(
              getAngularFilteredParamsHelperBody({
                hasObjectParams: helper,
                useBigInt: true,
              }),
            )(params, new Set(), false, new Set(), strategies);

      const digits = '9007199254740993';
      expect(JSON.parse(JSON.stringify(filtered))).toEqual({
        id: digits,
        ids: ['1', digits],
        ...(helper !== false && {
          min: digits,
          'deep[min]': digits,
          'deep[ids]': ['1', digits],
          comma: `min,${digits},ids,1,${digits}`,
        }),
      });
    });

    it('flattens a form+explode:true object, dropping nested non-primitives', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );

      const result = filterParams(
        {
          arg0: {
            itemReferences: ['a', 'b', null],
            pageNumber: 1,
            nested: { a: 1 },
            tags: [{ x: 1 }],
          },
        },
        new Set(),
        false,
        new Set(),
        { arg0: 'flatten' },
      );

      expect(result).toEqual({ itemReferences: ['a', 'b'], pageNumber: 1 });
    });

    it('joins a form+explode:false object into a single comma value', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );

      const result = filterParams(
        { filters: { a: 1, b: 'x', nested: { c: 1 } } },
        new Set(),
        false,
        new Set(),
        { filters: 'comma' },
      );

      expect(result).toEqual({ filters: 'a,1,b,x' });
    });

    it('includes primitive array items in the comma-joined value', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );

      const result = filterParams(
        { arg0: { itemReferences: ['a', 'b'], pageNumber: 1 } },
        new Set(),
        false,
        new Set(),
        { arg0: 'comma' },
      );

      expect(result).toEqual({ arg0: 'itemReferences,a,b,pageNumber,1' });
    });

    it('filters null and object items out of comma-joined array values', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );

      const result = filterParams(
        {
          arg0: {
            itemReferences: ['a', null, { x: 1 }, 'b'],
            nested: { c: 1 },
            pageNumber: 1,
          },
        },
        new Set(),
        false,
        new Set(),
        { arg0: 'comma' },
      );

      expect(result).toEqual({ arg0: 'itemReferences,a,b,pageNumber,1' });
    });

    it('serializes Date array elements to ISO instead of dropping them (#3856)', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );
      const date = new Date('2026-01-02T03:04:05.000Z');

      const result = filterParams(
        { dates: [date, 'a', null, { x: 1 }] },
        new Set(),
        false,
        new Set(),
      );

      expect(result).toEqual({ dates: ['2026-01-02T03:04:05.000Z', 'a'] });
    });

    it('serializes Date properties in comma object params to ISO (#3856)', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );
      const date = new Date('2026-01-02T03:04:05.000Z');

      const result = filterParams(
        { filter: { since: date, page: 1 } },
        new Set(),
        false,
        new Set(),
        { filter: 'comma' },
      );

      expect(result).toEqual({
        filter: 'since,2026-01-02T03:04:05.000Z,page,1',
      });
    });

    it('serializes Date properties in flatten/deepObject params to ISO (#3856)', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );
      const date = new Date('2026-01-02T03:04:05.000Z');

      const result = filterParams(
        { filter: { since: date, page: 1 } },
        new Set(),
        false,
        new Set(),
        { filter: 'deepObject' },
      );

      expect(result).toEqual({
        'filter[since]': '2026-01-02T03:04:05.000Z',
        'filter[page]': 1,
      });
    });

    it('emits bracketed keys for deepObject, preserving array values', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );

      const result = filterParams(
        { filters: { a: 1, tags: ['x', 'y'], nested: { c: 1 } } },
        new Set(),
        false,
        new Set(),
        { filters: 'deepObject' },
      );

      expect(result).toEqual({ 'filters[a]': 1, 'filters[tags]': ['x', 'y'] });
    });

    it('leaves non-strategy keys and sibling primitives untouched', () => {
      const filterParams = loadFilterParams(
        getAngularFilteredParamsHelperBody({ hasObjectParams: true }),
      );

      const result = filterParams(
        { arg0: { pageNumber: 1 }, q: 'search' },
        new Set(),
        false,
        new Set(),
        { arg0: 'flatten' },
      );

      expect(result).toEqual({ pageNumber: 1, q: 'search' });
    });
  });
});

describe('generateBodyOptions', () => {
  it('should return formData when form data handling is enabled', () => {
    expect(
      generateBodyOptions(
        { ...minimalBody, formData: 'something' },
        true,
        false,
      ),
    ).toBe('formData');
  });

  it('should return formUrlEncoded when url encoded handling is enabled', () => {
    expect(
      generateBodyOptions(
        { ...minimalBody, formUrlEncoded: 'something' },
        false,
        true,
      ),
    ).toBe('formUrlEncoded');
  });

  it('should return a plain body identifier without formatting', () => {
    expect(
      generateBodyOptions(
        { ...minimalBody, implementation: 'data' },
        false,
        false,
      ),
    ).toBe('data');
  });

  it('should return undefined when no request body is available', () => {
    expect(
      generateBodyOptions(
        {
          ...minimalBody,
          implementation: '',
          formData: '',
          formUrlEncoded: '',
        },
        false,
        false,
      ),
    ).toBeUndefined();
  });
});

describe('generateFormDataAndUrlEncodedFunction', () => {
  const formBody: GetterBody = {
    ...minimalBody,
    implementation: 'pet',
    formData: 'const formData = new FormData();\n',
    formUrlEncoded: 'const formUrlEncoded = new URLSearchParams();\n',
  };

  it('returns the form of a required body unchanged', () => {
    expect(
      generateFormDataAndUrlEncodedFunction({
        body: formBody,
        isFormData: true,
        isFormUrlEncoded: false,
      }),
    ).toBe('const formData = new FormData();\n');
  });

  it('calls form handlers through localAlias when set (#5105)', () => {
    const handler = {
      name: 'applyOrvalRequestExtension',
      localAlias: 'applyOrvalRequestExtension2',
      path: './helpers.ts',
      default: false,
      hasErrorType: false,
      errorTypeName: '',
      hasSecondArg: false,
      hasThirdArg: false,
      isHook: false,
    };

    expect(
      generateFormDataAndUrlEncodedFunction({
        body: formBody,
        formData: handler,
        isFormData: true,
        isFormUrlEncoded: false,
      }),
    ).toBe('const formData = applyOrvalRequestExtension2(pet)');
    expect(
      generateFormDataAndUrlEncodedFunction({
        body: formBody,
        formUrlEncoded: handler,
        isFormData: false,
        isFormUrlEncoded: true,
      }),
    ).toBe('const formUrlEncoded = applyOrvalRequestExtension2(pet)');
  });

  it('builds no form for an omitted optional body', () => {
    const body = { ...formBody, isOptional: true };

    expect(
      generateFormDataAndUrlEncodedFunction({
        body,
        isFormData: true,
        isFormUrlEncoded: false,
      }),
    ).toBe(
      'const formData = pet === undefined ? undefined : (() => {\nconst formData = new FormData();\nreturn formData;\n})();\n',
    );
    expect(
      generateFormDataAndUrlEncodedFunction({
        body,
        isFormData: false,
        isFormUrlEncoded: true,
      }),
    ).toBe(
      'const formUrlEncoded = pet === undefined ? undefined : (() => {\nconst formUrlEncoded = new URLSearchParams();\nreturn formUrlEncoded;\n})();\n',
    );
    expect(
      generateFormDataAndUrlEncodedFunction({
        body,
        formData: { ...minimalParamsSerializer, name: 'toFormData' },
        isFormData: true,
        isFormUrlEncoded: false,
      }),
    ).toBe('const formData = pet === undefined ? undefined : toFormData(pet)');
  });

  const mappedBody: GetterBody = {
    ...minimalBody,
    formData: 'const formData = new FormData();\n',
    formatTypeError: 'needs `encode`',
  };

  it('raises the formatType error of the form code it emits', () => {
    expect(() =>
      generateFormDataAndUrlEncodedFunction({
        body: mappedBody,
        isFormData: true,
        isFormUrlEncoded: false,
      }),
    ).toThrow('needs `encode`');
  });

  it('leaves the values to a formData mutator', () => {
    expect(
      generateFormDataAndUrlEncodedFunction({
        body: mappedBody,
        formData: { ...minimalParamsSerializer, name: 'customFormData' },
        isFormData: true,
        isFormUrlEncoded: false,
      }),
    ).toBe('const formData = customFormData(data)');
  });
});

describe('generateMutatorConfig', () => {
  const minimalResponse = {
    imports: [],
    definition: { success: 'Pet', errors: 'unknown' },
    isBlob: false,
    types: { success: [], errors: [] },
    contentTypes: ['application/json'],
    schemas: [],
    originalSchema: {},
  };

  // Angular's HttpClient sets the multipart Content-Type, boundary included,
  // itself. Media type names are case-insensitive (RFC 9110 §8.3.1), so a
  // mixed-case declaration must not override it either (#4369).
  it.each(['multipart/form-data', 'Multipart/Form-Data'])(
    'leaves the Content-Type of a "%s" body to Angular',
    (contentType) => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: { ...minimalBody, contentType },
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: true,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
        isAngular: true,
      });
      expect(result).not.toContain('Content-Type');
    },
  );

  describe('hasSignalParam (API param named "signal")', () => {
    it('should output "signal: querySignal" when hasSignalParam is true', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: minimalBody,
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: true,
        hasSignalParam: true,
        isExactOptionalPropertyTypes: false,
      });
      expect(result).toContain('signal: querySignal');
    });

    it('should output "signal" when hasSignalParam is false', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: minimalBody,
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: true,
        hasSignalParam: false,
        isExactOptionalPropertyTypes: false,
      });
      expect(result).toContain(', signal');
      expect(result).not.toContain('querySignal');
    });

    it('should use querySignal in spread form with exactOptionalPropertyTypes', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: minimalBody,
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: true,
        hasSignalParam: true,
        isExactOptionalPropertyTypes: true,
        isAngular: false,
      });
      expect(result).toContain('...(querySignal ? { signal: querySignal }');
    });
  });

  describe('Angular params filtering', () => {
    it('should filter null/undefined params (including array entries) for Angular mutators', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: minimalBody,
        headers: undefined,
        queryParams: minimalQueryParam,
        response: minimalResponse,
        verb: Verbs.GET,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
        isAngular: true,
      });

      expect(result).toContain(
        'params: filterParams(params ?? {}, new Set<string>([]))',
      );
      expect(result).not.toContain(
        'for (const [key, value] of Object.entries(params ?? {}))',
      );
    });
  });

  describe('Content-Type header handling', () => {
    it('should set Content-Type header for application/json', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: { ...minimalBody, contentType: 'application/json' },
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
      });
      expect(result).toContain("'Content-Type': 'application/json'");
    });

    it('should not set Content-Type header for multipart/form-data in Angular', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: { ...minimalBody, contentType: 'multipart/form-data' },
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: true,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
        isAngular: true,
      });
      expect(result).not.toContain('Content-Type');
      expect(result).not.toContain('multipart/form-data');
    });

    it('should set Content-Type header for multipart/form-data when not Angular', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: { ...minimalBody, contentType: 'multipart/form-data' },
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: true,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
        isAngular: false,
      });
      expect(result).toContain("'Content-Type': 'multipart/form-data'");
    });

    it('should skip Content-Type but include headers for multipart/form-data with headers in Angular', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: { ...minimalBody, contentType: 'multipart/form-data' },
        headers: minimalQueryParam,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: true,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
        isAngular: true,
      });
      expect(result).not.toContain('Content-Type');
      expect(result).toContain('headers');
    });

    it('should escape single quotes in the request body media type key', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: {
          ...minimalBody,
          contentType: "application/json', 'X-Evil': 'injected",
        },
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
      });

      expect(result).toContain(
        "'Content-Type': 'application/json\\', \\'X-Evil\\': \\'injected'",
      );
      expect(result).not.toContain("'X-Evil': 'injected'");
    });

    it('should set Content-Type header for application/x-www-form-urlencoded', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: {
          ...minimalBody,
          contentType: 'application/x-www-form-urlencoded',
        },
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: true,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
      });
      expect(result).toContain(
        "'Content-Type': 'application/x-www-form-urlencoded'",
      );
    });

    it('should not include headers section when contentType is empty and no headers', () => {
      const result = generateMutatorConfig({
        route: '/api/test',
        body: { ...minimalBody, contentType: '' },
        headers: undefined,
        queryParams: undefined,
        response: minimalResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
      });
      expect(result).not.toContain('headers');
      expect(result).not.toContain('Content-Type');
    });

    it('should emit responseType text for Angular text-only success responses even with JSON errors', () => {
      const response = {
        ...minimalResponse,
        types: {
          success: [
            {
              value: 'string',
              imports: [],
              schemas: [],
              type: 'string' as const,
              key: '200',
              isRef: false,
              isEnum: false,
              dependencies: [],
              hasReadonlyProps: false,
              contentType: 'text/plain',
            },
          ],
          errors: [
            {
              value: 'ErrorResponse',
              imports: [],
              schemas: [],
              type: 'object' as const,
              key: '400',
              isRef: false,
              isEnum: false,
              dependencies: [],
              hasReadonlyProps: false,
              contentType: 'application/json',
            },
          ],
        },
        contentTypes: ['text/plain', 'application/json'],
      };
      const angularResult = generateMutatorConfig({
        route: '/health',
        body: { ...minimalBody, contentType: '' },
        headers: undefined,
        queryParams: undefined,
        response,
        verb: Verbs.GET,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
        isAngular: true,
      });
      const nonAngularResult = generateMutatorConfig({
        route: '/health',
        body: { ...minimalBody, contentType: '' },
        headers: undefined,
        queryParams: undefined,
        response,
        verb: Verbs.GET,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes: false,
        isAngular: false,
      });
      expect(angularResult).toContain("responseType: 'text'");
      expect(nonAngularResult).not.toContain('responseType');
    });
  });
});

describe('generateOptions', () => {
  it('should not double-wrap Angular observe object literal options for body verbs', () => {
    const result = generateOptions({
      route: '/pets',
      body: minimalBody,
      response: {
        imports: [],
        definition: { success: 'Pet', errors: 'unknown' },
        isBlob: false,
        types: { success: [], errors: [] },
        contentTypes: ['application/json'],
        schemas: [],
        originalSchema: {},
      },
      verb: Verbs.POST,
      requestOptions: true,
      isFormData: false,
      isFormUrlEncoded: false,
      isAngular: true,
      angularObserve: 'events',
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
    });

    expect(result).toContain('data,');
    expect(result).toContain("observe: 'events'");
    expect(result).not.toContain(',{{');
    expect(result).not.toContain('{\n      data,{{');
  });

  describe.each([
    { verb: Verbs.QUERY, isAngular: true, key: 'body' },
    { verb: Verbs.DELETE, isAngular: true, key: 'body' },
    { verb: Verbs.DELETE, isAngular: false, key: 'data' },
  ])('$verb with a $key option', ({ verb, isAngular, key }) => {
    const generate = (
      body: GetterBody,
      requestOptions: boolean | object,
      queryParams?: GetterQueryParam,
    ) =>
      generateOptions({
        route: '/pets',
        body,
        response: {
          imports: [],
          definition: { success: 'Pet', errors: 'unknown' },
          isBlob: false,
          types: { success: [], errors: [] },
          contentTypes: ['application/json'],
          schemas: [],
          originalSchema: {},
        },
        verb,
        requestOptions,
        queryParams,
        isFormData: false,
        isFormUrlEncoded: false,
        isAngular,
        angularObserve: isAngular ? 'body' : undefined,
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
      });

    it('puts the operation body after the caller options', () => {
      const result = generate(minimalBody, true);
      expect(result.indexOf('options')).toBeGreaterThan(-1);
      expect(result.indexOf(`${key}: data`)).toBeGreaterThan(
        result.indexOf('options'),
      );
      expect(result).not.toMatch(/,\s*,/);
    });

    it.each([undefined, minimalQueryParam])(
      'keeps unrelated defaults with query params %j',
      (queryParams) => {
        const result = generate(
          minimalBody,
          { [key]: 'stray', timeout: 500 },
          queryParams,
        );
        expect(result).not.toContain('stray');
        expect(result).toContain('timeout: 500');
        expect(result).toContain(`${key}: data`);
      },
    );

    it('uses the caller options alone when the body replaces the only static key', () => {
      expect(generate(minimalBody, { [key]: 'stray' })).toBe(
        generate(minimalBody, true),
      );
    });

    it('keeps the static option when the operation has no body', () => {
      const result = generate(
        { ...minimalBody, implementation: '' },
        { [key]: 'fallback' },
      );
      expect(result).toContain(`${key}: 'fallback'`);
    });
  });

  describe('QUERY through axios.request()', () => {
    const generate = (
      overrides: Partial<Parameters<typeof generateOptions>[0]> = {},
    ) =>
      generateOptions({
        route: '/pets',
        body: minimalBody,
        response: {
          imports: [],
          definition: { success: 'Pet', errors: 'unknown' },
          isBlob: false,
          types: { success: [], errors: [] },
          contentTypes: ['application/json'],
          schemas: [],
          originalSchema: {},
        },
        verb: Verbs.QUERY,
        requestOptions: true,
        isFormData: false,
        isFormUrlEncoded: false,
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
        ...overrides,
      });
    // Evaluates the generated config the way the emitted client would.
    const evaluate = (config: string, options?: object): unknown =>
      runInNewContext(`(${config})`, {
        data: { name: 'Rex' },
        params: { limit: 1 },
        options,
      });

    it('builds one config that the caller options cannot redirect', () => {
      expect(
        evaluate(generate({ queryParams: minimalQueryParam }), {
          timeout: 500,
          method: 'GET',
          url: '/stray',
          data: 'stray',
          params: { page: 2 },
        }),
      ).toEqual({
        timeout: 500,
        method: 'QUERY',
        url: '/pets',
        data: { name: 'Rex' },
        params: { limit: 1, page: 2 },
      });
    });

    it('leaves out the options and the body that the operation does not have', () => {
      expect(
        evaluate(
          generate({
            body: { ...minimalBody, implementation: '' },
            requestOptions: false,
          }),
        ),
      ).toEqual({ method: 'QUERY', url: '/pets' });
    });

    it('leaves out a static method and url', () => {
      expect(
        evaluate(
          generate({
            requestOptions: { method: 'POST', url: '/stray', timeout: 500 },
          }),
        ),
      ).toEqual({
        timeout: 500,
        method: 'QUERY',
        url: '/pets',
        data: { name: 'Rex' },
      });
      expect(
        generate({ requestOptions: { method: 'POST' } }).match(/method:/g),
      ).toHaveLength(1);
    });
  });

  it('puts the response type and headers of an Angular dispatch last', () => {
    const result = generateOptions({
      route: '/pets',
      body: minimalBody,
      headers: {
        schema: { name: 'GetPetsHeaders', model: '', imports: [] },
        deps: [],
        isOptional: false,
        originalSchema: {},
      },
      response: {
        imports: [],
        definition: { success: 'string', errors: 'unknown' },
        isBlob: false,
        types: { success: [], errors: [] },
        contentTypes: ['text/plain'],
        schemas: [],
        originalSchema: {},
      },
      verb: Verbs.GET,
      requestOptions: {
        withCredentials: true,
        headers: { 'X-Static': 'yes' },
        responseType: 'text',
      },
      isFormData: false,
      isFormUrlEncoded: false,
      isAngular: true,
      angularObserve: 'body',
      angularDispatch: { responseType: 'blob', headersRef: 'requestHeaders' },
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
    });

    expect(result.match(/withCredentials|\.\.\.|\w+(?=: )/g)).toEqual([
      'withCredentials',
      '...',
      'observe',
      'responseType',
      'headers',
    ]);
    expect(result).toContain("responseType: 'blob'");
    expect(result).toContain('headers: requestHeaders');
  });

  describe('Angular static observe option', () => {
    const generate = (requestOptions: boolean | object) =>
      generateOptions({
        route: '/pets',
        body: { ...minimalBody, implementation: '' },
        response: {
          imports: [],
          definition: { success: 'Pet', errors: 'unknown' },
          isBlob: false,
          types: { success: [], errors: [] },
          contentTypes: ['application/json'],
          schemas: [],
          originalSchema: {},
        },
        verb: Verbs.GET,
        requestOptions,
        isFormData: false,
        isFormUrlEncoded: false,
        isAngular: true,
        angularObserve: 'body',
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
      });

    it('omits a static observe that duplicates the generated one', () => {
      const result = generate({ observe: 'events', timeout: 500 });
      expect(result).not.toContain("observe: 'events'");
      expect(result).toContain("observe: 'body'");
      expect(result).toContain('timeout: 500');
      expect(result).not.toMatch(/,\s*,/);
    });

    it('keeps the shortcut when observe is the only static key', () => {
      expect(generate({ observe: 'events' })).toBe(generate(true));
    });

    it('keeps a static observe when no angularObserve is generated', () => {
      const result = generateOptions({
        route: '/pets',
        body: { ...minimalBody, implementation: '' },
        response: {
          imports: [],
          definition: { success: 'Pet', errors: 'unknown' },
          isBlob: false,
          types: { success: [], errors: [] },
          contentTypes: ['application/json'],
          schemas: [],
          originalSchema: {},
        },
        verb: Verbs.GET,
        requestOptions: { observe: 'events' },
        isFormData: false,
        isFormUrlEncoded: false,
        isAngular: true,
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
      });
      expect(result).toContain("observe: 'events'");
    });
  });

  describe('axios request Content-Type', () => {
    const generate = (
      contentType: string,
      headers?: GetterQueryParam,
      requestOptions: object | boolean = true,
    ) =>
      generateOptions({
        route: '/pets/1',
        body: { ...minimalBody, contentType },
        headers,
        response: {
          imports: [],
          definition: { success: 'Pet', errors: 'unknown' },
          isBlob: false,
          types: { success: [], errors: [] },
          contentTypes: ['application/json'],
          schemas: [],
          originalSchema: {},
        },
        verb: Verbs.PATCH,
        requestOptions,
        isFormData: false,
        isFormUrlEncoded: false,
        isExactOptionalPropertyTypes: false,
        hasSignal: false,
      });

    it('merges the static headers of override.requestOptions into one headers key', () => {
      const result = generate('application/merge-patch+json', undefined, {
        headers: { 'X-App': 'web' },
        timeout: 1000,
      });

      expect(result).toContain('timeout: 1000');
      expect(result.match(/headers:/g)).toHaveLength(1);
      expect(result).toContain(
        "headers: {'Content-Type': 'application/merge-patch+json', ...{ 'X-App': 'web', }, ...options?.headers},",
      );
    });

    it('keeps static headers that are not plain objects, such as AxiosHeaders', () => {
      class StaticHeaders {
        readonly [Symbol.toStringTag] = 'AxiosHeaders';
        'X-App' = 'web';
      }

      expect(
        generate('application/merge-patch+json', minimalQueryParam, {
          headers: new StaticHeaders(),
        }),
      ).toContain(
        "headers: {'Content-Type': 'application/merge-patch+json', ...{ 'X-App': 'web', }, ...headers, ...options?.headers},",
      );
    });

    it('leaves the declared type out when the static headers set Content-Type in any case', () => {
      expect(
        generate('application/merge-patch+json', undefined, {
          headers: { 'content-type': 'application/json' },
        }),
      ).toContain(
        "headers: {...{ 'content-type': 'application/json', }, ...options?.headers},",
      );
    });

    it('sends a media type that axios cannot infer from the data', () => {
      expect(generate('application/merge-patch+json')).toContain(
        "headers: {'Content-Type': 'application/merge-patch+json', ...options?.headers},",
      );
    });

    it('lets header parameters and options override it', () => {
      expect(
        generate('application/merge-patch+json', minimalQueryParam),
      ).toContain(
        "headers: {'Content-Type': 'application/merge-patch+json', ...headers, ...options?.headers},",
      );
    });

    it.each([
      'application/json',
      'multipart/form-data',
      'application/x-www-form-urlencoded',
    ])('leaves %s to axios', (contentType) => {
      expect(generate(contentType)).not.toContain('Content-Type');
    });
  });
});

describe('boolean header parameters of axios requests', () => {
  const headers = { ...minimalQueryParam, booleanKeys: ['X-Flag'] };
  const generate = (
    requestOptions: object | boolean = true,
    contentType = '',
    isAngular = false,
  ) =>
    generateOptions({
      route: '/pets/1',
      body: { ...minimalBody, contentType },
      headers,
      response: {
        imports: [],
        definition: { success: 'Pet', errors: 'unknown' },
        isBlob: false,
        types: { success: [], errors: [] },
        contentTypes: ['application/json'],
        schemas: [],
        originalSchema: {},
      },
      verb: Verbs.PATCH,
      requestOptions,
      isFormData: false,
      isFormUrlEncoded: false,
      isAngular,
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
    });
  // `generateOptions` returns the arguments after the url.
  const sentHeaders = (args: string, variables: object): unknown =>
    (
      runInNewContext(`[${args}].at(-1)`, {
        data: {},
        options: undefined,
        ...variables,
      }) as { headers: unknown }
    ).headers;

  it.each([
    ['', true],
    ['', false],
    ['application/merge-patch+json', true],
    ['application/merge-patch+json', false],
  ])(
    'sends booleans as text (content type: %j, request options: %j)',
    (contentType, requestOptions) => {
      const args = generate(requestOptions, contentType);
      expect(
        sentHeaders(args, { headers: { 'X-Flag': false, 'X-Id': 1 } }),
      ).toMatchObject({ 'X-Flag': 'false', 'X-Id': 1 });
      expect(sentHeaders(args, { headers: { 'X-Flag': true } })).toMatchObject({
        'X-Flag': 'true',
      });
    },
  );

  it('uses no global that a name of the spec can shadow', () => {
    const args = generate();
    expect(args).toContain("headers['X-Flag'] ? 'true' : 'false'");
    expect(args).not.toMatch(/\b(?:globalThis|String)\b/);
  });

  it('keeps a `false` of the caller, which removes the header', () => {
    expect(
      sentHeaders(generate(), {
        headers: { 'X-Flag': false },
        options: { headers: { 'X-Flag': false } },
      }),
    ).toEqual({ 'X-Flag': false });
  });

  it('keeps a static header when the parameter is omitted', () => {
    expect(
      sentHeaders(generate({ headers: { 'X-Flag': 'static' } }), {
        headers: {},
      }),
    ).toEqual({ 'X-Flag': 'static' });
  });

  it('passes no headers for an omitted argument without request options', () => {
    expect(
      sentHeaders(generate(false), { headers: undefined }),
    ).toBeUndefined();
  });

  it('leaves the headers of a mutator as they are', () => {
    const configHeaders = (contentType: string) =>
      getMutatorConfigHeaders({
        body: { ...minimalBody, contentType },
        headers,
      });
    expect(configHeaders('')).toBe('headers');
    expect(configHeaders('text/plain')).toBe(
      "{'Content-Type': 'text/plain', ...headers}",
    );
  });

  it('gives a mutator dates as text and booleans as they are', () => {
    const configHeaders = (contentType: string, isAngular = false) =>
      getMutatorConfigHeaders({
        body: { ...minimalBody, contentType },
        headers: { ...headers, dateHeaderMembers: ['...dates'] },
        isAngular,
      });
    expect(configHeaders('')).toBe('headers && {...headers, ...dates}');
    expect(configHeaders('text/plain')).toBe(
      "{'Content-Type': 'text/plain', ...headers, ...dates}",
    );
    expect(configHeaders('', true)).not.toContain('...dates');
  });

  it('leaves the Angular output as it is', () => {
    expect(generate(true, '', true)).not.toContain("'X-Flag'");
  });
});

describe('Angular header parameters', () => {
  const headerResponse = {
    imports: [],
    definition: { success: 'Pet', errors: 'unknown' },
    isBlob: false,
    types: { success: [], errors: [] },
    contentTypes: ['application/json'],
    schemas: [],
    originalSchema: {},
  };

  const evaluate = (expression: string, headers: unknown): unknown =>
    runInNewContext(toScript(`(${expression})`), { headers, Date });

  it('stringifies values and drops missing ones', () => {
    expect(
      evaluate(getAngularHeadersExpression('headers'), {
        'X-Tenant-Id': 42,
        'X-Dry-Run': false,
        'X-Tags': [1, 'a', null, undefined],
        'X-Since': new Date(0),
        'X-Days': [new Date(0)],
        'X-Null-Text': 'null',
        'X-Empty-Text': '',
        'X-Null': null,
        'X-Undefined': undefined,
        'X-No-Tags': [],
        'X-Null-Tags': [null],
      }),
    ).toEqual({
      'X-Tenant-Id': '42',
      'X-Dry-Run': 'false',
      'X-Tags': ['1', 'a'],
      'X-Since': '1970-01-01T00:00:00.000Z',
      'X-Days': ['1970-01-01T00:00:00.000Z'],
      'X-Null-Text': 'null',
      'X-Empty-Text': '',
    });
  });

  it('keeps null for the required nullable headers only', () => {
    expect(
      evaluate(getAngularHeadersExpression('headers', ['X-Required']), {
        'X-Required': null,
        'X-Optional': null,
      }),
    ).toEqual({ 'X-Required': 'null' });
    expect(
      evaluate(getAngularHeadersExpression('headers', ['X-Required']), {
        'X-Required': [null],
      }),
    ).toEqual({});
  });

  describe('with a mutator', () => {
    const mutatorHeaders = (
      body: Partial<GetterBody> = {},
      requiredNullableKeys: string[] = [],
    ) =>
      getMutatorConfigHeaders({
        body: { ...minimalBody, contentType: '', ...body },
        headers: { ...minimalQueryParam, requiredNullableKeys },
        isAngular: true,
      });
    const optionalHeadersConfig = (
      isExactOptionalPropertyTypes: boolean,
      contentType = '',
    ) =>
      generateMutatorConfig({
        route: '/items',
        body: { ...minimalBody, contentType, implementation: '' },
        headers: { ...minimalQueryParam, isOptional: true },
        response: headerResponse,
        verb: Verbs.POST,
        isFormData: false,
        isFormUrlEncoded: false,
        hasSignal: false,
        isExactOptionalPropertyTypes,
        isAngular: true,
      });

    it.each([false, true])(
      'gives the mutator no headers when the caller passes none (exact: %s)',
      (isExact) => {
        const read = (headers: unknown, contentType?: string) => {
          const config = evaluate(
            optionalHeadersConfig(isExact, contentType),
            headers,
          );
          expect(config).toHaveProperty('headers');
          return (config as { headers: unknown }).headers;
        };

        expect(read(undefined)).toBeUndefined();
        expect(read({ 'X-Null': null, 'X-Trace': 'a' })).toEqual({
          'X-Trace': 'a',
        });
        expect(read({ 'X-Null': null })).toEqual({});
        expect(read(undefined, 'application/json')).toEqual({
          'Content-Type': 'application/json',
        });
      },
    );

    it('drops missing values and keeps the others as they are', () => {
      const since = new Date(0);

      expect(
        evaluate(
          mutatorHeaders({ contentType: 'application/json' }, ['X-Required']),
          {
            'X-Tenant-Id': 42,
            'X-Tags': [1, null],
            'X-Since': since,
            'X-Required': null,
            'X-Null': null,
            'X-Undefined': undefined,
            'X-No-Tags': [],
            'X-Null-Tags': [null],
          },
        ),
      ).toEqual({
        'Content-Type': 'application/json',
        'X-Tenant-Id': 42,
        'X-Tags': [1],
        'X-Since': since,
        'X-Required': null,
        'X-No-Tags': [],
        'X-Null-Tags': [],
      });
      expect(evaluate(mutatorHeaders(), undefined)).toEqual({});
    });

    const typeCheck = (source: string, exactOptionalPropertyTypes: boolean) =>
      typeCheckFiles(
        { 'mutator-headers.ts': source },
        {
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes,
            noUncheckedIndexedAccess: true,
            target: 'ES2020',
            lib: ['es2020'],
            types: [],
          },
        },
      );

    it.each([false, true])(
      'fits the header type of the mutator for required headers (exact: %s)',
      (isExact) => {
        const source = `
type Headers = { 'X-Tenant': string; 'X-Trace'?: string };
type RichHeaders = {
  'X-Since': Date;
  'X-Tags': string[];
  'X-Limit': number;
  'X-Note'?: string | null;
  'X-Labels'?: (string | null)[] | null;
};
declare const mutator: (config: { headers?: Record<string, string> }) => void;
declare const typedMutator: <T>(config: { headers?: T }) => void;
export const send = (headers: Headers) => {
  mutator({ headers: ${mutatorHeaders()} });
  mutator({ headers: ${mutatorHeaders({ contentType: 'application/json' })} });
  typedMutator<Headers>({ headers: ${mutatorHeaders()} });
};
export const sendRich = (headers: RichHeaders) => {
  typedMutator<RichHeaders>({ headers: ${mutatorHeaders()} });
  typedMutator<RichHeaders>({ headers: ${mutatorHeaders({}, ['X-Tenant'])} });
};
`;

        expect(typeCheck(source, isExact)).toEqual([]);
      },
    );

    const sendOptionalHeaders = (
      headersMember: string,
      isExact: boolean,
      contentType?: string,
    ) => `
type Headers = { 'X-Trace'?: string };
declare const mutator: (config: {
  url: string;
  method: string;
  ${headersMember};
}) => void;
export const send = (headers?: Headers) => {
  mutator(${optionalHeadersConfig(isExact, contentType)});
};
`;

    it.each([
      ['headers?: Headers', false],
      ['headers?: Record<string, string>', false],
      ['headers: Headers | undefined', false],
      ['headers: Headers | undefined', true],
      ['headers?: Headers | undefined', true],
    ])(
      'fits a mutator with `%s` for optional headers (exact: %s)',
      (headersMember, isExact) => {
        expect(
          typeCheck(sendOptionalHeaders(headersMember, isExact), isExact),
        ).toEqual([]);
      },
    );

    it('needs a mutator that accepts undefined for exact optional headers', () => {
      const errors = typeCheck(
        sendOptionalHeaders('headers?: Headers', true),
        true,
      );

      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('exactOptionalPropertyTypes');
      expect(
        typeCheck(
          sendOptionalHeaders(
            'headers?: Record<string, string>',
            true,
            'application/json',
          ),
          true,
        ),
      ).toEqual([]);
    });

    it('passes headers as they are without Angular', () => {
      expect(
        getMutatorConfigHeaders({
          body: { ...minimalBody, contentType: '' },
          headers: minimalQueryParam,
        }),
      ).toBe('headers');
    });
  });

  it('converts header parameters before merging request options', () => {
    const result = generateAxiosOptions({
      response: headerResponse,
      isExactOptionalPropertyTypes: false,
      queryParams: undefined,
      headers: minimalSchema,
      requestOptions: true,
      hasSignal: false,
      isAngular: true,
    });

    const headersExpression =
      /headers: (options\?\.headers instanceof HttpHeaders[\s\S]*?\.\.\.options\?\.headers\}),/.exec(
        result,
      )?.[1];
    expect(headersExpression).toBeDefined();

    class HttpHeaders {
      constructor(readonly entries: Record<string, string | string[]>) {}
      has(key: string) {
        return key in this.entries;
      }
      set(key: string, value: string | string[]) {
        return new HttpHeaders({ ...this.entries, [key]: value });
      }
    }
    const headers = { 'X-Tenant-Id': 42, 'X-Trace': 'param', 'X-Note': null };
    const run = (options: unknown): unknown =>
      runInNewContext(toScript(`(${headersExpression})`), {
        headers,
        options,
        HttpHeaders,
      });

    expect(run({ headers: { 'X-Trace': 'option' } })).toEqual({
      'X-Tenant-Id': '42',
      'X-Trace': 'option',
    });
    const merged = run({
      headers: new HttpHeaders({
        Authorization: 'Bearer x',
        'X-Trace': 'option',
      }),
    });
    expect(merged).toBeInstanceOf(HttpHeaders);
    expect((merged as HttpHeaders).entries).toEqual({
      Authorization: 'Bearer x',
      'X-Trace': 'option',
      'X-Tenant-Id': '42',
    });
  });

  it('converts header parameters without request options', () => {
    const result = generateAxiosOptions({
      response: headerResponse,
      isExactOptionalPropertyTypes: false,
      queryParams: undefined,
      headers: minimalSchema,
      requestOptions: false,
      hasSignal: false,
      isAngular: true,
    });

    expect(result).toContain(
      `headers: ${getAngularHeadersExpression('headers ?? {}')},`,
    );
  });

  it('keeps header parameters as they are for axios', () => {
    const result = generateAxiosOptions({
      response: headerResponse,
      isExactOptionalPropertyTypes: false,
      queryParams: undefined,
      headers: minimalSchema,
      requestOptions: true,
      hasSignal: false,
      isAngular: false,
    });

    expect(result).toContain('headers: {...headers, ...options?.headers},');
  });
});

describe('lockedRequestOptions', () => {
  const squash = (value: string) => value.replaceAll(/\s+/g, ' ');
  const response = {
    imports: [],
    definition: { success: 'Pet', errors: '' },
    isBlob: false,
    types: { success: [], errors: [] },
    contentTypes: [],
    schemas: [],
  };

  it('omits locked keys from the caller type, except the merged headers', () => {
    expect(
      omitLockedRequestOptions('RequestInit', { headers: { A: 'b' } }),
    ).toBe('RequestInit');
    expect(
      omitLockedRequestOptions('F', { headers: { A: 'b' }, cache: 'no-store' }),
    ).toBe("Omit<NonNullable<F>, 'cache'>");
  });

  it('spreads locked options after the caller options in mutator calls', () => {
    expect(generateMutatorRequestOptions(true, true)).toBe('options');
    expect(squash(generateMutatorRequestOptions(true, true, { a: 1 }))).toBe(
      '{...options, a: 1, }',
    );
    expect(generateMutatorRequestOptions(true, false, { b: 2 })).toBe('');
  });

  it('drops static keys that are locked', () => {
    expect(
      squash(generateMutatorRequestOptions({ a: 1, b: 2 }, true, { a: 3 })),
    ).toBe('{ b: 2, ...options, a: 3, }');
    const generated = generateAxiosOptions({
      response,
      requestOptions: { withCredentials: true },
      lockedRequestOptions: { withCredentials: true },
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
      isAngular: false,
    });
    expect(generated.match(/withCredentials/g)).toHaveLength(1);
    expect(generated.indexOf('withCredentials')).toBeGreaterThan(
      generated.indexOf('...options'),
    );
  });

  it('merges config, static, caller and locked headers for mutators', () => {
    const expression = generateMutatorRequestOptions(
      { headers: { Static: 's' } },
      true,
      { headers: { 'X-Tenant': 'locked' } },
      "{'Content-Type': 'application/json', ...headers}",
    );
    const { headers } = runInNewContext(`(${expression})`, {
      headers: { 'X-Param': 'p' },
      options: { headers: { 'X-Tenant': 'caller', 'X-Caller': 'c' } },
    }) as { headers: Record<string, string> };
    expect(headers).toEqual({
      'Content-Type': 'application/json',
      'X-Param': 'p',
      Static: 's',
      'X-Tenant': 'locked',
      'X-Caller': 'c',
    });
    const { headers: replaced } = runInNewContext(`(${expression})`, {
      headers: {},
      options: { headers: { 'x-tenant': 'caller' } },
    }) as { headers: Record<string, string> };
    expect(replaced['x-tenant']).toBeUndefined();
    expect(replaced['X-Tenant']).toBe('locked');
  });

  it('merges locked headers last in the axios literal', () => {
    const generated = generateAxiosOptions({
      response,
      requestOptions: true,
      lockedRequestOptions: { headers: { 'X-Tenant': 'a' } },
      isExactOptionalPropertyTypes: false,
      hasSignal: false,
      isAngular: false,
    });
    expect(generated.match(/headers:/g)).toHaveLength(1);
    const { headers } = runInNewContext(`({${generated}})`, {
      options: { headers: { 'x-tenant': 'caller', 'X-Caller': 'c' } },
    }) as { headers: Record<string, string> };
    expect(headers).toEqual({ 'X-Caller': 'c', 'X-Tenant': 'a' });
  });

  it('combines locked headers across levels case-insensitively', () => {
    expect(
      combineLockedHeaders([
        { 'X-Tenant': 'global', 'X-Other': '1' },
        { 'x-tenant': 'tag' },
        undefined,
        { 'X-Tenant': 'operation' },
      ]),
    ).toEqual({ 'X-Tenant': 'operation', 'X-Other': '1' });
  });

  it('merges no locked header names without a filter', () => {
    const { headers, headerNames } = splitLockedRequestOptions({ headers: {} });
    expect(headerNames).toEqual([]);
    expect(headers).toBe('{}');
    expect(
      generateMutatorRequestOptions(true, true, { headers: {} }, "'a': 'b'"),
    ).not.toContain('includes');
  });

  it('reports why locked options cannot apply', () => {
    const base = { requestOptions: true, fetch: {} };
    const fetchOutput = { client: 'fetch', httpClient: 'fetch' } as const;
    expect(
      getLockedRequestOptionsUnsupportedReason(fetchOutput, base),
    ).toBeUndefined();
    expect(
      getLockedRequestOptionsUnsupportedReason(fetchOutput, {
        ...base,
        requestOptions: false,
      }),
    ).toContain('requestOptions');
    expect(
      getLockedRequestOptionsUnsupportedReason(fetchOutput, {
        ...base,
        fetch: { runtimeImplementationStyle: 'shared' },
      }),
    ).toContain('shared');
    expect(
      getLockedRequestOptionsUnsupportedReason(
        { client: 'axios', httpClient: 'fetch' },
        { ...base, fetch: { runtimeImplementationStyle: 'shared' } },
      ),
    ).toBeUndefined();
    for (const client of ['angular', 'angular-query', 'swr', 'solid-start']) {
      expect(
        getLockedRequestOptionsUnsupportedReason(
          { client, httpClient: 'fetch' } as never,
          base,
        ),
      ).toContain(client);
    }
    expect(
      getLockedRequestOptionsUnsupportedReason(
        { client: 'angular-query', httpClient: 'angular' },
        base,
      ),
    ).toBeUndefined();
  });

  it('skips keys the generated code writes itself', () => {
    expect(
      getGeneratedRequestOptionKeys(
        { client: 'axios', httpClient: 'axios' },
        {},
      ),
    ).toEqual(expect.arrayContaining(['params', 'url', 'method', 'data']));
    expect(
      getGeneratedRequestOptionKeys(
        { client: 'axios', httpClient: 'axios' },
        { mutator: {} },
      ),
    ).toEqual([]);
    expect(
      getGeneratedRequestOptionKeys(
        { client: 'fetch', httpClient: 'fetch' },
        {},
      ),
    ).toEqual(['method', 'body', 'schema']);
    const angularQuery = {
      client: 'angular-query',
      httpClient: 'angular',
    } as const;
    expect(getGeneratedRequestOptionKeys(angularQuery, {})).toEqual([
      'url',
      'method',
      'body',
      'params',
      'observe',
      'responseType',
      'signal',
      'context',
    ]);
    expect(
      getGeneratedRequestOptionKeys(angularQuery, { mutator: {} }),
    ).toEqual([]);
  });
});
