import { runInNewContext } from 'node:vm';

import type {
  ContextSpec,
  GeneratorOptions,
  GeneratorVerbOptions,
  OpenApiParameterObject,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
  ResReqTypesValue,
} from '@orval/core';
import {
  getBody,
  getDateOnlyQueryParams,
  getOperationParameters,
  getParams,
  getProps,
  getResponse,
  GetterPropType,
  HTTP_STATUS_CODE_SHARED_TYPES,
  logger,
  OutputClient,
  OutputHttpClient,
  PropertySortOrder,
  Verbs,
} from '@orval/core';
import { describe, expect, it, vi } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  parseTypeScript,
  toCommonJsScript,
  toScript,
} from '../../core/src/test-utils/typescript';
import {
  generateClient,
  generateFetchFooter,
  generateFetchHeader,
  generateRequestFunction,
  getFetchResponseValidationImports,
} from './index';
import { RUNTIME_TEMPLATE } from './runtime';
import { generateSharedRequestFunction } from './shared-runtime-style';
import { typeCheckFiles } from './test-utils';

type OpenApiParameterLike = OpenApiParameterObject | OpenApiReferenceObject;

type TestParameter = {
  name: string;
  in: string;
  style?: string;
  explode?: boolean;
  // Record keeps widened fixture objects assignable. OpenApiSchemaObject
  // adds JSON Schema booleans, which Record<string, unknown> rejects.
  schema?: OpenApiSchemaObject | Record<string, unknown>;
  content?: Record<string, unknown>;
};

const successType = (
  overrides: Partial<ResReqTypesValue> &
    Pick<ResReqTypesValue, 'key' | 'value'>,
): ResReqTypesValue => ({
  contentType: 'application/json',
  hasReadonlyProps: false,
  imports: [],
  isEnum: false,
  isRef: false,
  schemas: [],
  type: 'object',
  dependencies: [],
  ...overrides,
});

function makeContext(
  parameters: TestParameter[] = [],
  useDates = false,
  schemas?: ContextSpec['output']['schemas'],
): ContextSpec {
  const context = createTestContextSpec({
    spec: {
      paths: {
        '/pets': {
          get: {
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    },
    output: {
      propertySortOrder: PropertySortOrder.ALPHABETICAL,
      ...(schemas === undefined ? {} : { schemas }),
    },
    override: { useDates },
  });
  const operation = context.spec.paths?.['/pets']?.get;
  if (operation) {
    operation.parameters = parameters as OpenApiParameterLike[];
  }
  return context;
}

function makeVerbOptions(
  overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
): GeneratorVerbOptions {
  const { override, ...rest } = overrides;
  return createTestGeneratorVerbOptions({
    verb: Verbs.GET,
    route: '/pets',
    pathRoute: '/pets',
    operationId: 'listPets',
    operationName: 'listPets',
    typeName: 'listPets',
    response: {
      definition: { success: 'Pet[]', errors: '' },
      contentTypes: ['application/json'],
    },
    ...rest,
    override: {
      requestOptions: false,
      formUrlEncoded: false,
      fetch: {
        includeHttpResponseReturnType: false,
        forceSuccessResponse: false,
        runtimeValidation: { enabled: false, strategy: 'throw' },
      },
      ...override,
    },
  });
}

function makeOptions(
  context: ContextSpec,
  overrides: Partial<GeneratorOptions> = {},
): GeneratorOptions {
  return {
    ...createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
    }),
    context,
    ...overrides,
  } satisfies GeneratorOptions;
}

const STUB_QUERY_PARAMS = {
  schema: {
    name: 'ListPetsParams',
    model: 'type ListPetsParams = { limit?: string }',
    imports: [],
  },
  deps: [],
  isOptional: true,
} satisfies NonNullable<GeneratorVerbOptions['queryParams']>;

function generateImplementation(
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
): string {
  return generateRequestFunction(verbOptions, options);
}

describe('generateRequestFunction — deepObject query parameters', () => {
  it('generates bracket notation for a style:deepObject query param', () => {
    const parameters = [
      {
        name: 'scope',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: {
            call_id: { type: 'string' },
          },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).toContain(
      "typeof value === 'object' && value !== null && !Array.isArray(value) && deepObjectParameters.includes(key)",
    );
    expect(implementation).toContain(
      'Object.entries(value).forEach(([subKey, subValue])',
    );
    expect(implementation).toContain('deepObjectEntries.push(');
    expect(implementation).toContain('encodeURIComponent(key)');
    expect(implementation).toContain('encodeURIComponent(subKey)');
    expect(implementation).toContain(
      "[normalizedParams.toString(), deepObjectEntries.join('&')].filter(Boolean).join('&')",
    );
  });

  it('does NOT decode brackets when there are no deepObject params', () => {
    const parameters = [
      { name: 'limit', in: 'query', schema: { type: 'string' } },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('deepObjectEntries');
  });

  it('does NOT generate deepObject logic for a plain object param without style:deepObject', () => {
    const parameters = [
      {
        name: 'filter',
        in: 'query',
        schema: {
          type: 'object',
          properties: {
            status: { type: 'string' },
          },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('deepObjectParameters');
    expect(implementation).toContain('normalizedParams.append(key');
  });

  it('handles mixed deepObject and scalar params', () => {
    const parameters = [
      {
        name: 'scope',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: { call_id: { type: 'string' } },
        },
      },
      { name: 'limit', in: 'query', schema: { type: 'integer' } },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).toContain('deepObjectEntries.push(');
    // scalar fallback still present for `limit`
    expect(implementation).toContain("value === null ? 'null' : String(value)");
  });

  it('handles mixed deepObject and exploded array params', () => {
    const parameters = [
      {
        name: 'scope',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: { call_id: { type: 'string' } },
        },
      },
      {
        name: 'tags',
        in: 'query',
        explode: true,
        schema: { type: 'array', items: { type: 'string' } },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["tags"]');
    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    // both explode and deepObject are the only params, so no scalar fallback
    expect(implementation).not.toContain(
      "value === null ? 'null' : String(value)",
    );
  });

  it('omits scalar fallback when all params are deepObject', () => {
    const parameters = [
      {
        name: 'scope',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: { call_id: { type: 'string' } },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).not.toContain(
      "value === null ? 'null' : String(value)",
    );
  });

  it('generates toISOString() for deepObject properties with date-time format when useDates is true', () => {
    const parameters = [
      {
        name: 'scope',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: {
            created_at: { type: 'string', format: 'date-time' },
          },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, true));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).toContain(
      'subValue instanceof Date ? subValue.toISOString()',
    );
  });

  it('does NOT generate toISOString() for deepObject when useDates is false', () => {
    const parameters = [
      {
        name: 'scope',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: {
            created_at: { type: 'string', format: 'date-time' },
          },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, false));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).not.toContain(
      'subValue instanceof Date ? subValue.toISOString()',
    );
  });

  it('handles multiple deepObject params', () => {
    const parameters = [
      {
        name: 'scope',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: { call_id: { type: 'string' } },
        },
      },
      {
        name: 'filter',
        in: 'query',
        style: 'deepObject',
        explode: true,
        schema: {
          type: 'object',
          properties: { status: { type: 'string' } },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = generateImplementation(verbOptions, options);

    expect(implementation).toContain('"scope"');
    expect(implementation).toContain('"filter"');
    expect(implementation).toContain('deepObjectEntries.push(');
  });
});

describe('generateRequestFunction — form-style object query parameters', () => {
  const QUERY_PARAMS_PROP = {
    name: 'params',
    definition: 'params?: ListPetsParams',
    implementation: 'params?: ListPetsParams',
    default: false,
    required: false,
    type: GetterPropType.QUERY_PARAM,
  };

  const pageParameter: TestParameter = {
    name: 'page',
    in: 'query',
    schema: {
      type: 'object',
      properties: {
        number: { type: 'integer' },
        size: { type: 'integer' },
      },
    },
  };

  const buildUrl = (
    parameters: TestParameter[],
    objectQueryParams: NonNullable<
      GeneratorVerbOptions['queryParams']
    >['objectQueryParams'],
    params: Record<string, unknown>,
    useDates = false,
    useBigInt = false,
  ) => {
    const verbOptions = makeVerbOptions({
      queryParams: { ...STUB_QUERY_PARAMS, objectQueryParams },
      props: [QUERY_PARAMS_PROP],
    });
    const context = makeContext(parameters, useDates);
    context.output.override.useBigInt = useBigInt;
    const implementation = generateImplementation(
      verbOptions,
      makeOptions(context),
    );
    const urlHelper = /export const getListPetsUrl = [\s\S]*?\n}\n/.exec(
      implementation,
    )?.[0];
    expect(urlHelper).toBeDefined();
    const outputText = toScript((urlHelper ?? '').replace('export ', ''));
    // Share the host `Date` so `instanceof Date` holds inside the sandbox.
    const getListPetsUrl = runInNewContext(`${outputText}; getListPetsUrl`, {
      URLSearchParams,
      Date,
    }) as (params: Record<string, unknown>) => string;
    return getListPetsUrl(params);
  };

  it('sends objects and arrays declared with `content` as JSON', () => {
    const json = (name: string, type: 'object' | 'array') => ({
      name,
      in: 'query',
      content: { 'application/json': { schema: { type } } },
    });

    expect(
      buildUrl(
        [
          json('filter', 'object'),
          json('ids', 'array'),
          { name: 'page', in: 'query', schema: { type: 'integer' } },
        ],
        undefined,
        { filter: { limit: 2, name: 'a&b' }, ids: [1, 2], page: 3 },
      ),
    ).toBe(
      `/pets?${new URLSearchParams({ filter: '{"limit":2,"name":"a&b"}', ids: '[1,2]', page: '3' }).toString()}`,
    );
  });

  it('keeps a `content` value that is already a JSON string', () => {
    expect(
      buildUrl(
        [
          {
            name: 'filter',
            in: 'query',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        ],
        undefined,
        { filter: '{"limit":2}' },
      ),
    ).toBe(
      `/pets?${new URLSearchParams({ filter: '{"limit":2}' }).toString()}`,
    );
  });

  it('sends bigints of `content` params as JSON numbers with useBigInt', () => {
    const json = (name: string, type: 'object' | 'array') => ({
      name,
      in: 'query',
      content: { 'application/json': { schema: { type } } },
    });

    expect(
      buildUrl(
        [json('filter', 'object'), json('ids', 'array')],
        undefined,
        { filter: { owner: { id: 3n } }, ids: [1n, 2n] },
        false,
        true,
      ),
    ).toBe(
      `/pets?${new URLSearchParams({ filter: '{"owner":{"id":3}}', ids: '[1,2]' }).toString()}`,
    );
  });

  it('sends bigints nested in a form object param as JSON numbers with useBigInt', () => {
    expect(
      buildUrl(
        [pageParameter],
        [{ key: 'page', strategy: 'flatten' }],
        { page: { cursor: { id: 1n } } },
        false,
        true,
      ),
    ).toBe(`/pets?${new URLSearchParams({ cursor: '{"id":1}' }).toString()}`);
  });

  it('spreads an object param into its properties (form, explode: true)', () => {
    expect(
      buildUrl([pageParameter], [{ key: 'page', strategy: 'flatten' }], {
        page: { number: 2, size: 20, cursor: undefined },
      }),
    ).toBe('/pets?number=2&size=20');
  });

  it('joins an object param into comma-separated pairs (form, explode: false)', () => {
    expect(
      buildUrl(
        [{ ...pageParameter, explode: false }],
        [{ key: 'page', strategy: 'comma' }],
        { page: { number: 2, size: 20 } },
      ),
    ).toBe(`/pets?page=${encodeURIComponent('number,2,size,20')}`);
  });

  const rangeParameter: TestParameter = {
    name: 'range',
    in: 'query',
    schema: {
      type: 'object',
      properties: {
        since: { type: 'string', format: 'date-time' },
        limit: { type: 'integer' },
      },
    },
  };
  const since = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));

  it('serializes Date properties with toISOString() when useDates is set (form, explode: true)', () => {
    expect(
      buildUrl(
        [rangeParameter],
        [{ key: 'range', strategy: 'flatten' }],
        { range: { since, limit: null } },
        true,
      ),
    ).toBe(
      `/pets?since=${encodeURIComponent('2026-01-02T03:04:05.000Z')}&limit=null`,
    );
  });

  it('serializes Date properties with toISOString() when useDates is set (form, explode: false)', () => {
    expect(
      buildUrl(
        [{ ...rangeParameter, explode: false }],
        [{ key: 'range', strategy: 'comma' }],
        { range: { since, limit: null } },
        true,
      ),
    ).toBe(
      `/pets?range=${encodeURIComponent('since,2026-01-02T03:04:05.000Z,limit,null')}`,
    );
  });

  it('keeps scalar params alongside an object param', () => {
    expect(
      buildUrl(
        [
          pageParameter,
          { name: 'sort', in: 'query', schema: { type: 'string' } },
        ],
        [{ key: 'page', strategy: 'flatten' }],
        { page: { number: 1 }, sort: 'name' },
      ),
    ).toBe('/pets?number=1&sort=name');
  });

  it('serializes Date properties of a composed object schema', () => {
    expect(
      buildUrl(
        [
          {
            name: 'range',
            in: 'query',
            schema: { allOf: [rangeParameter.schema ?? {}] },
          },
        ],
        [{ key: 'range', strategy: 'flatten' }],
        { range: { since } },
        true,
      ),
    ).toBe(`/pets?since=${encodeURIComponent('2026-01-02T03:04:05.000Z')}`);
  });

  it('omits a comma-style object param with no defined properties', () => {
    expect(
      buildUrl(
        [
          { ...pageParameter, explode: false },
          { name: 'sort', in: 'query', schema: { type: 'string' } },
        ],
        [{ key: 'page', strategy: 'comma' }],
        { page: { number: undefined }, sort: 'name' },
      ),
    ).toBe('/pets?sort=name');
  });

  it('repeats array properties when flattened and appends them when comma-joined', () => {
    const filterParameter: TestParameter = {
      name: 'filter',
      in: 'query',
      schema: {
        type: 'object',
        properties: {
          tags: { type: 'array', items: { type: 'string' } },
          range: { type: 'object' },
        },
      },
    };
    const filter = { tags: ['a', 'b'], range: { from: 1 } };

    expect(
      buildUrl([filterParameter], [{ key: 'filter', strategy: 'flatten' }], {
        filter,
      }),
    ).toBe(`/pets?tags=a&tags=b&range=${encodeURIComponent('{"from":1}')}`);
    expect(
      buildUrl(
        [{ ...filterParameter, explode: false }],
        [{ key: 'filter', strategy: 'comma' }],
        { filter },
      ),
    ).toBe(`/pets?filter=${encodeURIComponent('tags,a,b,range,{"from":1}')}`);
  });

  it('typechecks flattened object query params with primitive array values', () => {
    const filterParameter: TestParameter = {
      name: 'filter',
      in: 'query',
      style: 'form',
      explode: true,
      schema: {
        type: 'object',
        additionalProperties: { type: 'array', items: { type: 'string' } },
      },
    };
    const verbOptions = makeVerbOptions({
      queryParams: {
        ...STUB_QUERY_PARAMS,
        objectQueryParams: [{ key: 'filter', strategy: 'flatten' }],
      },
      props: [QUERY_PARAMS_PROP],
    });
    const implementation = generateImplementation(
      verbOptions,
      makeOptions(makeContext([filterParameter])),
    );
    const source = `
      type ListPetsParams = { filter?: Record<string, string[]> };
      type Pet = { id: string };
      ${implementation}
    `;

    expect(
      typeCheckFiles({ '/client.ts': source }, [
        'lib.es2022.d.ts',
        'lib.dom.d.ts',
      ]),
    ).toEqual([]);
  });

  it('warns when a flattened property collides with another query param', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      buildUrl(
        [
          pageParameter,
          { name: 'size', in: 'query', schema: { type: 'integer' } },
        ],
        [{ key: 'page', strategy: 'flatten' }],
        {},
      );

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'query key `size` is written by `page.size` and `size`',
        ),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('generateRequestFunction — zod runtimeValidation response typing (#3938)', () => {
  const ZOD_RESPONSE: GeneratorVerbOptions['response'] = {
    definition: { success: 'Pets', errors: 'Error' },
    imports: [{ name: 'Pets', schemaName: 'Pets', values: true }],
    types: {
      success: [
        successType({
          key: '200',
          value: 'Pets',
          isRef: true,
        }),
      ],
      errors: [],
    },
    contentTypes: ['application/json'],
    schemas: [],
    isBlob: false,
  };

  function makeZodValidationVerbOptions(
    overrides: Parameters<typeof makeVerbOptions>[0] = {},
  ): GeneratorVerbOptions {
    return makeVerbOptions({
      response: ZOD_RESPONSE,
      typeName: 'listPets',
      override: {
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
      ...overrides,
    });
  }

  function makeZodContext(): ContextSpec {
    return makeContext([], false, {
      path: './model',
      type: 'zod',
      splitByTags: false,
    });
  }

  it('declares the parsed response as the zod output alias', () => {
    const implementation = generateRequestFunction(
      makeZodValidationVerbOptions(),
      makeOptions(makeZodContext()),
    );

    expect(implementation).toContain('): Promise<PetsOutput> =>');
    expect(implementation).toContain('Pets.parse(parsedBody)');
    expect(implementation).not.toContain('Promise<Pets>');
  });

  it('validates through the Standard Schema helper when opted in', () => {
    const verbOptions = makeZodValidationVerbOptions();
    verbOptions.override.fetch.runtimeValidation = {
      enabled: true,
      strategy: 'throw',
      standardSchema: true,
    };

    const implementation = generateRequestFunction(
      verbOptions,
      makeOptions(makeZodContext()),
    );

    expect(implementation).toContain(
      'orvalParseStandardSchema(Pets, parsedBody)',
    );
    expect(implementation).not.toContain('Pets.parse(');
  });

  it('logs through the safe helper under the both strategy', () => {
    const verbOptions = makeZodValidationVerbOptions();
    verbOptions.override.fetch.runtimeValidation = {
      enabled: true,
      strategy: 'both',
      standardSchema: true,
    };

    const implementation = generateRequestFunction(
      verbOptions,
      makeOptions(makeZodContext()),
    );

    expect(implementation).toContain(
      'orvalSafeParseStandardSchema(Pets, parsedBody)',
    );
    expect(implementation).not.toContain('.safeParse(');
  });

  it('uses the output alias for the data field with includeHttpResponseReturnType', () => {
    const verbOptions = makeZodValidationVerbOptions();
    verbOptions.override.fetch.includeHttpResponseReturnType = true;

    const implementation = generateRequestFunction(
      verbOptions,
      makeOptions(makeZodContext()),
    );

    expect(implementation).toContain('data: PetsOutput');
    expect(implementation).toContain('): Promise<listPetsResponse> =>');
  });

  it('keeps the schema (input) type when a custom mutator owns the request', () => {
    const verbOptions = makeZodValidationVerbOptions({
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
    });

    const implementation = generateRequestFunction(
      verbOptions,
      makeOptions(makeZodContext()),
    );

    expect(implementation).toContain('): Promise<Pets> =>');
    expect(implementation).not.toContain('PetsOutput');
  });

  it('keeps the Zod schema in the second argument alongside error metadata', () => {
    const operation = makeZodValidationVerbOptions({
      mutator: {
        name: 'customFetch',
        path: './mutator.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: true,
        hasThirdArg: true,
        isHook: false,
      },
    });
    Object.assign(operation.override.fetch, {
      includeHttpResponseReturnType: true,
      forceSuccessResponse: true,
      includeHttpErrorResponse: true,
    });
    const context = makeZodContext();
    context.output.override.includeSchemaInArguments = true;
    const implementation = generateRequestFunction(
      operation,
      makeOptions(context),
    );
    expect(implementation).toMatch(/schema: Pets\s*}\s*,/);
    expect(implementation).toContain(JSON.stringify({ errorResponses: [] }));
  });

  it('passes the schema to the mutator for a legacy-only normalized override', () => {
    const operation = makeZodValidationVerbOptions({
      mutator: {
        name: 'customFetch',
        path: './mutator.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: true,
        hasThirdArg: true,
        isHook: false,
      },
    });
    const context = makeZodContext();
    delete context.output.override.includeSchemaInArguments;
    context.output.override.includeZodSchemaInArguments = true;
    const implementation = generateRequestFunction(
      operation,
      makeOptions(context),
    );
    expect(implementation).toMatch(/schema: Pets\s*}/);
  });

  it('keeps the schema (input) type when the schemas output is not zod', () => {
    const implementation = generateRequestFunction(
      makeZodValidationVerbOptions(),
      makeOptions(makeContext()),
    );

    expect(implementation).toContain('): Promise<Pets> =>');
    expect(implementation).not.toContain('PetsOutput');
  });

  it('does not parse the response when the schemas are TypeScript types', () => {
    const implementation = generateRequestFunction(
      makeZodValidationVerbOptions(),
      makeOptions(makeContext()),
    );

    expect(implementation).not.toContain('Pets.parse(');
  });

  describe('with a response that is only text', () => {
    const makeTextVerbOptions = () =>
      makeZodValidationVerbOptions({
        response: {
          ...ZOD_RESPONSE,
          types: {
            success: [
              successType({
                key: '200',
                value: 'Pets',
                isRef: true,
                contentType: 'text/plain',
              }),
            ],
            errors: [],
          },
          contentTypes: ['text/plain'],
        },
      });

    it('declares the schema (input) type of the raw text it returns', () => {
      const implementation = generateRequestFunction(
        makeTextVerbOptions(),
        makeOptions(makeZodContext()),
      );

      expect(implementation).toContain('): Promise<Pets> =>');
      expect(implementation).not.toContain('PetsOutput');
      expect(implementation).not.toContain('Pets.parse(');
    });

    it('keeps the schema import type-only', () => {
      expect(
        getFetchResponseValidationImports(
          makeTextVerbOptions(),
          makeOptions(makeZodContext()),
        ),
      ).toBeUndefined();
    });
  });

  describe('with a text success response and a JSON error response', () => {
    const makeTextWithJsonErrorVerbOptions = (forceSuccessResponse: boolean) =>
      makeZodValidationVerbOptions({
        override: {
          fetch: {
            includeHttpResponseReturnType: false,
            forceSuccessResponse,
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
        response: {
          ...ZOD_RESPONSE,
          types: {
            success: [
              successType({
                key: '200',
                value: 'Pets',
                isRef: true,
                contentType: 'text/plain',
              }),
            ],
            errors: [
              successType({
                key: '404',
                value: 'Error',
                isRef: true,
                contentType: 'application/json',
              }),
            ],
          },
          contentTypes: ['text/plain', 'application/json'],
        },
      });

    it.each([false, true])(
      'declares the schema (input) type of the raw text it returns with forceSuccessResponse %s',
      (forceSuccessResponse) => {
        const implementation = generateRequestFunction(
          makeTextWithJsonErrorVerbOptions(forceSuccessResponse),
          makeOptions(makeZodContext()),
        );

        expect(implementation).toContain('): Promise<Pets> =>');
        expect(implementation).not.toContain('PetsOutput');
      },
    );

    it('keeps the parse of the JSON bodies when the errors share its block', () => {
      const verbOptions = makeTextWithJsonErrorVerbOptions(false);
      const options = makeOptions(makeZodContext());

      expect(generateRequestFunction(verbOptions, options)).toContain(
        'Pets.parse(parsedBody)',
      );
      const validation = getFetchResponseValidationImports(
        verbOptions,
        options,
      );
      expect(validation?.imports).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Pets', values: true }),
        ]),
      );
      expect(validation?.imports).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'PetsOutput' }),
        ]),
      );
    });

    it('emits no parse and keeps the imports type-only when the errors throw', () => {
      const verbOptions = makeTextWithJsonErrorVerbOptions(true);
      const options = makeOptions(makeZodContext());

      expect(generateRequestFunction(verbOptions, options)).not.toContain(
        'Pets.parse(',
      );
      expect(
        getFetchResponseValidationImports(verbOptions, options),
      ).toBeUndefined();
    });
  });

  it('declares the output type of a JSON success response with a text error response', () => {
    const verbOptions = makeZodValidationVerbOptions({
      response: {
        ...ZOD_RESPONSE,
        types: {
          success: ZOD_RESPONSE.types.success,
          errors: [
            successType({
              key: '500',
              value: 'string',
              contentType: 'text/plain',
            }),
          ],
        },
        contentTypes: ['application/json', 'text/plain'],
      },
    });

    const implementation = generateRequestFunction(
      verbOptions,
      makeOptions(makeZodContext()),
    );

    expect(implementation).toContain('): Promise<PetsOutput> =>');
    expect(implementation).toContain('Pets.parse(parsedBody)');
  });
});

describe('generateRequestFunction — inline array response validation (#4106)', () => {
  // An inline `type: array` response resolves to the definition `Item[]`, which
  // is never an import name, so the exact-name gate skipped validation entirely
  // while a `$ref` to a named array component validated normally.
  function makeArrayResponse(
    definition: string,
    imports: { name: string }[],
  ): GeneratorVerbOptions['response'] {
    return {
      definition: { success: definition, errors: 'Error' },
      imports,
      types: {
        success: [
          successType({
            key: '200',
            value: definition,
            type: 'array',
          }),
        ],
        errors: [],
      },
      contentTypes: ['application/json'],
      schemas: [],
      isBlob: false,
    };
  }

  function makeArrayVerbOptions(
    definition: string,
    imports: { name: string }[],
  ): GeneratorVerbOptions {
    return makeVerbOptions({
      response: makeArrayResponse(definition, imports),
      typeName: 'listPets',
      override: {
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
    });
  }

  function makeZodOptions() {
    return makeOptions(
      makeContext([], false, {
        path: './model',
        type: 'zod',
        splitByTags: false,
      }),
    );
  }

  it('validates an inline array through its element schema', () => {
    const implementation = generateRequestFunction(
      makeArrayVerbOptions('Pet[]', [{ name: 'Pet' }]),
      makeZodOptions(),
    );

    expect(implementation).toContain('zod.array(Pet).parse(parsedBody)');
    expect(implementation).toContain('): Promise<PetOutput[]> =>');
  });

  it('references the Error schema by its aliased binding', () => {
    const implementation = generateRequestFunction(
      makeArrayVerbOptions('Error[]', [{ name: 'Error' }]),
      makeZodOptions(),
    );

    expect(implementation).toContain(
      'zod.array(ErrorSchema).parse(parsedBody)',
    );
  });

  it('leaves a primitive element array unvalidated', () => {
    const implementation = generateRequestFunction(
      makeArrayVerbOptions('string[]', [{ name: 'Pet' }]),
      makeZodOptions(),
    );

    expect(implementation).not.toContain('zod.array(');
  });

  it('leaves a nested array unvalidated', () => {
    const implementation = generateRequestFunction(
      makeArrayVerbOptions('Pet[][]', [{ name: 'Pet' }]),
      makeZodOptions(),
    );

    expect(implementation).not.toContain('zod.array(');
  });

  it('leaves an array whose element has no schema import unvalidated', () => {
    const implementation = generateRequestFunction(
      makeArrayVerbOptions('Pet[]', []),
      makeZodOptions(),
    );

    expect(implementation).not.toContain('zod.array(');
  });
});

describe('generateRequestFunction — response status precedence', () => {
  it('excludes exact responses from matching wildcard responses', () => {
    const response: GeneratorVerbOptions['response'] = {
      definition: { success: 'Pet | void', errors: '' },
      imports: [],
      types: {
        success: [
          successType({ key: '200', value: 'Pet' }),
          successType({ key: '2XX', value: 'void', contentType: '' }),
        ],
        errors: [],
      },
      contentTypes: ['application/json'],
      schemas: [],
      isBlob: false,
    };
    const verbOptions = makeVerbOptions({
      response,
      override: {
        fetch: { includeHttpResponseReturnType: true },
      },
    });

    const implementation = generateRequestFunction(
      verbOptions,
      makeOptions(makeContext()),
    );

    expect(implementation).toContain('status: Exclude<HTTPStatusCode2xx, 200>');
  });

  // GHSA-rw75-cc5p-q7c9: the key lands in `status: <key>`, an unquoted type
  // position, so a key that closes the object early turns the rest into a
  // top-level statement. A type-stripping build (esbuild, Vite, tsx, swc) then
  // runs it at import time.
  it('refuses a response status key that is not a status code', () => {
    const injected =
      'number }; globalThis.__pwned = 1; type _Ignore = { _z: number';
    const response: GeneratorVerbOptions['response'] = {
      definition: { success: 'Pet', errors: '' },
      imports: [],
      types: {
        success: [
          successType({ key: '200', value: 'Pet' }),
          successType({ key: injected, value: 'Pet' }),
        ],
        errors: [],
      },
      contentTypes: ['application/json'],
      schemas: [],
      isBlob: false,
    };
    const verbOptions = makeVerbOptions({
      response,
      override: {
        fetch: { includeHttpResponseReturnType: true },
      },
    });

    expect(() =>
      generateRequestFunction(verbOptions, makeOptions(makeContext())),
    ).toThrow(/not a status code/);
  });
});

describe('inline optional form bodies (#4507)', () => {
  it.each([
    ['multipart/form-data', 'fetch', true],
    ['multipart/form-data', 'fetch', false],
    ['multipart/form-data', 'mutator', true],
    ['multipart/form-data', 'custom-headers', true],
    ['multipart/form-data', 'hook', true],
    ['application/x-www-form-urlencoded', 'fetch', true],
    ['application/x-www-form-urlencoded', 'fetch', false],
    ['application/x-www-form-urlencoded', 'mutator', true],
    ['application/x-www-form-urlencoded', 'custom-headers', true],
    ['application/x-www-form-urlencoded', 'hook', true],
  ] as const)(
    'typechecks and sends %s bodies (transport: %s, options: %s)',
    async (contentType, transport, requestOptions) => {
      const context = makeContext();
      context.output.override.components.requestBodies.suffix = 'Body';
      const body = getBody({
        operationName: 'listPets',
        context,
        requestBody: {
          content: {
            [contentType]: {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
      });
      const verb = makeVerbOptions({
        verb: Verbs.POST,
        body,
        props: getProps({
          body,
          params: [],
          operationName: 'listPets',
          context,
        }),
        override: {
          requestOptions: requestOptions ? { body: 'global default' } : false,
          formUrlEncoded: true,
          fetch: { includeHttpResponseReturnType: true },
        },
        mutator:
          transport !== 'fetch'
            ? {
                name: transport === 'hook' ? 'useCustomFetch' : 'customFetch',
                path: './custom-fetch',
                default: false,
                hasErrorType: false,
                errorTypeName: '',
                hasSecondArg: true,
                hasThirdArg: false,
                isHook: transport === 'hook',
              }
            : undefined,
      });
      const source = `
type Pet = { name?: string };
${body.schemas.map((schema) => schema.model).join('\n')}
type MutatorOptions = ${transport === 'custom-headers' ? "Omit<RequestInit, 'headers'> & { headers?: Record<string, string | undefined> }" : 'RequestInit'} & { traceId?: string };
declare function customFetch<T>(url: string, options: MutatorOptions): Promise<T>;
declare function useCustomFetch(): typeof customFetch;
${generateRequestFunction(verb, makeOptions(context))}
`;
      expect(
        typeCheckFiles({ '/form.ts': source }, [
          'lib.es2022.d.ts',
          'lib.dom.d.ts',
          'lib.dom.iterable.d.ts',
        ]),
      ).toEqual([]);

      const requests: RequestInit[] = [];
      const fetch = (_url: string, options: RequestInit) => {
        requests.push(options);
        return Promise.resolve(new Response(null, { status: 204 }));
      };
      const outputText = toCommonJsScript(source);
      const listPets = runInNewContext(
        `${outputText}; ${transport === 'hook' ? 'useListPetsHook()' : 'listPets'}`,
        {
          exports: {},
          fetch,
          customFetch: fetch,
          useCustomFetch: () => fetch,
          FormData,
          URLSearchParams,
          Headers,
        },
      ) as (
        body?: { name?: string },
        options?: RequestInit,
      ) => Promise<unknown>;

      const options = { body: 'must be overridden', traceId: 'trace' };
      await listPets(undefined, options);
      expect(requests[0]).not.toHaveProperty('body');
      if (requestOptions)
        expect(requests[0]).toHaveProperty('traceId', 'trace');
      expect(new Request('https://example.com', requests[0]).body).toBeNull();
      await listPets({});
      await listPets({ name: 'Fido' });
      const Form =
        contentType === 'multipart/form-data' ? FormData : URLSearchParams;
      expect(requests[1].body).toBeInstanceOf(Form);
      expect(requests[2].body).toBeInstanceOf(Form);
      expect((requests[2].body as FormData | URLSearchParams).get('name')).toBe(
        'Fido',
      );
    },
  );
});

describe('inline optional JSON bodies (#5183)', () => {
  it.each([true, false])(
    'omits Content-Type when the body is omitted (requestOptions: %s)',
    async (requestOptions) => {
      const context = makeContext();
      context.output.override.components.requestBodies.suffix = 'Body';
      const body = getBody({
        operationName: 'listPets',
        context,
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  ids: { type: 'array', items: { type: 'integer' } },
                },
              },
            },
          },
        },
      });
      const verb = makeVerbOptions({
        verb: Verbs.DELETE,
        body,
        props: getProps({
          body,
          params: [],
          operationName: 'listPets',
          context,
        }),
        override: {
          requestOptions,
          fetch: { includeHttpResponseReturnType: true },
        },
      });
      const source = `
type Pet = { name?: string };
${body.schemas.map((schema) => schema.model).join('\n')}
${generateRequestFunction(verb, makeOptions(context))}
`;
      expect(
        typeCheckFiles({ '/json-body.ts': source }, [
          'lib.es2022.d.ts',
          'lib.dom.d.ts',
          'lib.dom.iterable.d.ts',
        ]),
      ).toEqual([]);

      const requests: RequestInit[] = [];
      const fetch = (_url: string, options: RequestInit) => {
        requests.push(options);
        return Promise.resolve(new Response(null, { status: 204 }));
      };
      const listPets = runInNewContext(
        `${toCommonJsScript(source)}; listPets`,
        { exports: {}, fetch, Headers },
      ) as (
        body?: { ids?: number[] },
        options?: RequestInit,
      ) => Promise<unknown>;

      await listPets();
      const omitted = new Request('https://example.com', requests[0]);
      expect(omitted.headers.get('content-type')).toBeNull();
      expect(requests[0].body).toBeUndefined();

      if (requestOptions) {
        await listPets(undefined, {
          headers: { 'Content-Type': 'application/vnd.test+json' },
        });
        expect(
          new Request('https://example.com', requests[1]).headers.get(
            'content-type',
          ),
        ).toBe('application/vnd.test+json');
      }

      await listPets({ ids: [1, 2] });
      const sent = new Request('https://example.com', requests.at(-1));
      expect(sent.headers.get('content-type')).toBe('application/json');
      expect(requests.at(-1)?.body).toBe('{"ids":[1,2]}');
    },
  );
});

describe('inline optional form mutator types (#4507)', () => {
  it.each([
    ['multipart/form-data', false, true, true],
    ['multipart/form-data', true, true, true],
    ['application/x-www-form-urlencoded', false, true, true],
    ['application/x-www-form-urlencoded', true, true, true],
    ['multipart/form-data', false, false, true],
    ['multipart/form-data', false, true, { body: 'global default' }],
    ['multipart/form-data', true, true, { body: 'global default' }],
    [
      'application/x-www-form-urlencoded',
      false,
      true,
      { body: 'global default' },
    ],
    [
      'application/x-www-form-urlencoded',
      true,
      true,
      { body: 'global default' },
    ],
  ] as const)(
    'accepts a custom encoded %s body (hook: %s, declared body: %s, options: %j)',
    (contentType, hook, declaredBody, requestOptions) => {
      const context = makeContext();
      context.output.override.components.requestBodies.suffix = 'Body';
      const body = getBody({
        operationName: 'listPets',
        context,
        requestBody: {
          content: {
            [contentType]: {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
      });
      const encoder = {
        name: 'encodeForm',
        path: './encode-form',
        isHook: false,
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: false,
        hasThirdArg: false,
      };
      const verb = makeVerbOptions({
        verb: Verbs.POST,
        body,
        props: getProps({
          body,
          params: [],
          operationName: 'listPets',
          context,
        }),
        override: { requestOptions, formUrlEncoded: true },
        formData: encoder,
        formUrlEncoded: encoder,
        mutator: {
          ...encoder,
          name: hook ? 'useCustomFetch' : 'customFetch',
          path: './custom-fetch',
          hasSecondArg: true,
          isHook: hook,
        },
      });
      const source = `
type Pet = { name?: string };
${body.schemas.map((schema) => schema.model).join('\n')}
type CustomForm = { payload: string };
type MutatorOptions = { method?: string; headers?: Record<string, string>; ${declaredBody ? 'body?: CustomForm' : ''} };
declare function encodeForm(input: { name?: string }): CustomForm;
declare function customFetch<T>(url: string, options: MutatorOptions): Promise<T>;
declare function useCustomFetch(): typeof customFetch;
${generateRequestFunction(verb, makeOptions(context))}
`;
      const files = { '/custom-form.ts': source };
      expect(
        typeCheckFiles(files, [
          'lib.es2022.d.ts',
          'lib.dom.d.ts',
          'lib.dom.iterable.d.ts',
        ]),
      ).toEqual([]);
      if (contentType === 'multipart/form-data') {
        expect(typeCheckFiles(files)).toEqual([]);
      }
    },
  );

  it.each([
    [false, false],
    [true, false],
    [false, true],
  ])(
    'preserves schema inference (hook: %s, shadowed RequestInit: %s)',
    (hook, shadowed) => {
      const context = makeContext([], false, {
        path: './model',
        type: 'zod',
        splitByTags: false,
      });
      context.output.override.includeSchemaInArguments = true;
      const verb = makeVerbOptions({
        verb: Verbs.POST,
        body: {
          definition: 'UploadBody',
          implementation: 'uploadBody',
          contentType: 'multipart/form-data',
          isOptional: true,
          formData: 'const formData = new FormData();\n',
        },
        props: [
          {
            name: 'uploadBody',
            definition: 'uploadBody?: UploadBody',
            implementation: 'uploadBody?: UploadBody',
            required: false,
            default: undefined,
            type: GetterPropType.BODY,
          },
        ],
        response: {
          definition: { success: 'Pet', errors: '' },
          imports: [{ name: 'Pet' }],
          types: {
            success: [successType({ key: '200', value: 'Pet', isRef: true })],
          },
        },
        override: {
          requestOptions: true,
          fetch: {
            includeHttpResponseReturnType: false,
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
        mutator: {
          name: hook ? 'useCustomFetch' : 'customFetch',
          path: './custom-fetch',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: hook,
        },
      });
      const source = `
${shadowed ? 'type RequestInit = { requiredModelField: string };' : ''}
type UploadBody = { name?: string };
type Pet = { id: string };
declare const Pet: { parse(value: unknown): Pet };
declare function customFetch<T>(url: string, options: globalThis.RequestInit & { schema?: { parse(value: unknown): T } }): Promise<T>;
declare function useCustomFetch(): typeof customFetch;
${generateRequestFunction(verb, makeOptions(context))}
const result: Promise<Pet> = ${hook ? 'useListPetsHook()' : 'listPets'}();
`;
      expect(
        typeCheckFiles({ '/form-schema.ts': source }, [
          'lib.es2022.d.ts',
          'lib.dom.d.ts',
          'lib.dom.iterable.d.ts',
        ]),
      ).toEqual([]);
    },
  );
});

describe('generateRequestFunction — Content-Type header escaping', () => {
  it('escapes single quotes in the request body media type key', () => {
    const verbOptions = makeVerbOptions({
      verb: Verbs.POST,
      body: {
        definition: 'SubmitDataBody',
        implementation: 'submitDataBody: SubmitDataBody',
        contentType: "application/json', 'X-Evil': 'injected",
        isOptional: false,
      },
    });

    const implementation = generateImplementation(
      verbOptions,
      makeOptions(makeContext()),
    );

    expect(implementation).toContain(
      String.raw`'Content-Type': 'application/json\', \'X-Evil\': \'injected'`,
    );
    expect(implementation).not.toContain("'X-Evil': 'injected'");
  });
});

// Media type names are case-insensitive (RFC 9110 §8.3.1), so a media type
// declared in another case has to be handled like its lowercase spelling,
// while requests keep the declared spelling (#4369).
describe('generateRequestFunction — media types declared in another case', () => {
  const bodyVerbOptions = (contentType: string) =>
    makeVerbOptions({
      verb: Verbs.POST,
      body: {
        definition: 'SubmitDataBody',
        implementation: 'submitDataBody: SubmitDataBody',
        contentType,
        isOptional: false,
      },
    });

  // The browser has to set the multipart Content-Type itself, because only
  // it knows the boundary.
  it('leaves the Content-Type of a mixed-case multipart body to the browser', () => {
    const implementation = generateImplementation(
      bodyVerbOptions('Multipart/Form-Data'),
      makeOptions(makeContext()),
    );

    expect(implementation).not.toContain("'Content-Type'");
  });

  it('sends an uppercase text/plain body unencoded', () => {
    const implementation = generateImplementation(
      bodyVerbOptions('TEXT/PLAIN'),
      makeOptions(makeContext()),
    );

    expect(implementation).toContain("'Content-Type': 'TEXT/PLAIN'");
    expect(implementation).toContain('body: submitDataBody');
    expect(implementation).not.toContain('JSON.stringify(submitDataBody)');
  });

  it('streams an uppercase ndjson response', () => {
    const verbOptions = makeVerbOptions({
      response: {
        definition: { success: 'Pet', errors: '' },
        contentTypes: ['Application/X-NDJSON'],
        types: {
          success: [
            successType({
              key: '200',
              value: 'Pet',
              contentType: 'Application/X-NDJSON',
            }),
          ],
          errors: [],
        },
      },
    });

    const implementation = generateImplementation(
      verbOptions,
      makeOptions(makeContext()),
    );

    expect(implementation).toContain("Accept: 'Application/X-NDJSON'");
    expect(implementation).toContain('const stream = await fetch(');
  });
});

describe('generateRequestFunction — non-JSON request bodies', () => {
  const generate = (contentType: string, definition: string) =>
    generateImplementation(
      makeVerbOptions({
        verb: Verbs.POST,
        body: {
          definition,
          implementation: 'submitDataBody',
          contentType,
          isOptional: false,
        },
      }),
      makeOptions(makeContext()),
    );

  it.each([
    ['text/csv', 'string'],
    ['text/plain;charset=utf-8', 'string'],
    ['application/xml', 'string'],
    ['application/yaml', 'string'],
  ])(
    'sends a %s body with a %s schema unencoded',
    (contentType, definition) => {
      const implementation = generate(contentType, definition);

      expect(implementation).toContain(`'Content-Type': '${contentType}'`);
      expect(implementation).toContain('body: submitDataBody');
      expect(implementation).not.toContain('JSON.stringify(submitDataBody)');
    },
  );

  it.each([
    ['application/json', 'string'],
    ['application/vnd.api+json', 'string'],
    ['text/json', 'string'],
  ])(
    'still encodes a %s body with a %s schema as JSON',
    (contentType, definition) => {
      expect(generate(contentType, definition)).toContain(
        'body: JSON.stringify(submitDataBody)',
      );
    },
  );

  // A named schema can be a string, such as an XML payload, or an object
  it.each(['application/xml', 'text/xml'])(
    'encodes a %s body with a named schema only when it is not a string',
    (contentType) => {
      expect(generate(contentType, 'SubmitDataBody')).toContain(
        "body: typeof submitDataBody === 'string' ? submitDataBody : JSON.stringify(submitDataBody)",
      );
    },
  );
});

describe('request bodies that are binary for some media types (#5000)', () => {
  const mixedBody = (
    contentType: string,
    definition: string,
    rawString = false,
  ) => ({
    definition: `${definition} | Blob`,
    implementation: 'uploadBody',
    contentType: '',
    isBlob: true,
    nonBlobBody: { contentType, definition, rawString },
    isOptional: false,
  });

  const send = async (
    contentType: string,
    definition: string,
    body: unknown,
    rawString = false,
  ) => {
    const implementation = generateImplementation(
      makeVerbOptions({
        verb: Verbs.POST,
        operationId: 'upload',
        operationName: 'upload',
        body: mixedBody(contentType, definition, rawString),
        props: [
          {
            name: 'uploadBody',
            definition: `uploadBody: ${definition} | Blob`,
            implementation: `uploadBody: ${definition} | Blob`,
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
      }),
      makeOptions(makeContext()),
    );
    const fetch = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(new Response('[]')),
    );
    const upload = runInNewContext(
      `${toCommonJsScript(implementation)}; upload`,
      { exports: {}, fetch, Headers, Blob },
    ) as (body: unknown) => Promise<unknown>;
    await upload(body);
    const init = fetch.mock.calls[0]?.[1];
    const request = new Request('https://example.test/upload', init);
    return {
      body: init.body,
      contentType: request.headers.get('content-type'),
    };
  };

  it('sends an object as JSON', async () => {
    expect(await send('application/json', 'Config', { image: 'a' })).toEqual({
      body: '{"image":"a"}',
      contentType: 'application/json',
    });
  });

  it('sends a Blob as it is with its own type', async () => {
    const blob = new Blob(['file'], { type: 'image/png' });
    const sent = await send('application/json', 'Config', blob);
    expect(sent.body).toBe(blob);
    expect(sent.contentType).toBe('image/png');
  });

  it('sends a text body unencoded', async () => {
    expect(await send('text/plain', 'string', 'hello')).toEqual({
      body: 'hello',
      contentType: 'text/plain',
    });
  });

  it.each([
    ['a text unencoded', 'hello', 'hello'],
    ['an object as JSON', { image: 'a' }, '{"image":"a"}'],
  ])('sends %s when both have a media type', async (_name, body, expected) => {
    const sent = await send('', 'Config | string', body, true);
    expect(sent.body).toBe(expected);
  });
});

describe('generateRequestFunction — getHeaders helper (#4034)', () => {
  const verbOptionsWithHeaders = () =>
    makeVerbOptions({
      verb: Verbs.POST,
      override: { ...makeVerbOptions().override, requestOptions: true },
      body: {
        definition: 'CreatePetBody',
        implementation: 'createPetBody',
        contentType: 'application/json',
        isOptional: false,
      },
    });

  it('includes the helper when generating a standalone client operation', async () => {
    const { implementation } = await generateClient(
      verbOptionsWithHeaders(),
      makeOptions(makeContext()),
      OutputClient.FETCH,
    );

    expect(implementation).toContain('const getHeaders =');
    expect(implementation).toContain(
      "getHeaders({ 'Content-Type': 'application/json' }, options?.headers)",
    );
  });

  it('keeps static body headers without referencing disabled request options', () => {
    const verb = verbOptionsWithHeaders();
    verb.override.requestOptions = false;
    const implementation = generateImplementation(
      verb,
      makeOptions(makeContext()),
    );
    expect(implementation).toContain("'Content-Type': 'application/json'");
    expect(implementation).not.toContain('options?.headers');
    expect(implementation).not.toContain('const getHeaders');
  });

  const createRequest = () => {
    const context = makeContext();
    const verbOptions = verbOptionsWithHeaders();
    verbOptions.override.requestOptions = {
      headers: { 'x-trace': 'configured', 'X-Static': 'keep' },
    };
    verbOptions.headers = STUB_QUERY_PARAMS;
    verbOptions.props = getProps({ ...verbOptions, context });
    const implementation = generateImplementation(
      verbOptions,
      makeOptions(context),
    );
    const outputText = toCommonJsScript(implementation);
    const fetch = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(new Response('[]')),
    );
    const request = runInNewContext(`${outputText}; listPets`, {
      exports: {},
      fetch,
      Headers,
    }) as (
      body: string,
      headers: Record<string, string | number | boolean | bigint>,
      options?: { headers: unknown },
    ) => Promise<unknown>;
    return { request, fetch };
  };

  it.each([
    [
      'Headers',
      new Headers({ 'content-type': 'text/plain', 'x-trace': 'call' }),
    ],
    [
      'tuples',
      [
        ['content-type', 'text/plain'],
        ['x-trace', 'call'],
      ],
    ],
    ['record', { 'content-type': 'text/plain', 'x-trace': 'call' }],
    [
      'iterables',
      new Set([
        new Set(['content-type', 'text/plain']),
        new Set(['x-trace', 'call']),
      ]),
    ],
  ])(
    'lets %s override lower-priority header names in any casing',
    async (_shape, headers) => {
      const { request, fetch } = createRequest();

      await request('body', { 'X-Trace': 'operation' }, { headers });

      const init = fetch.mock.calls[0]?.[1];
      const sent = new Request('https://example.test/pets', init);
      expect(sent.headers.get('content-type')).toBe('text/plain');
      expect(sent.headers.get('x-trace')).toBe('call');
      expect(sent.headers.get('x-static')).toBe('keep');
    },
  );

  it('skips undefined, keeps array values and preserves variants within one source', async () => {
    const { request, fetch } = createRequest();
    await request(
      'body',
      { 'X-Trace': 'operation' },
      {
        headers: {
          'content-type': undefined,
          'x-trace': undefined,
          'X-Values': ['one', 'two'],
          'X-Repeat': 'one',
          'x-repeat': 'two',
        },
      },
    );

    expect(fetch.mock.calls[0]?.[1].headers).toEqual({
      'Content-Type': 'application/json',
      'X-Static': 'keep',
      'X-Trace': 'operation',
      'X-Values': ['one', 'two'],
      'X-Repeat': 'one',
      'x-repeat': 'two',
    });
  });

  it.each([
    [
      'tuples',
      [
        ['Accept', 'application/json'],
        ['Accept', 'text/plain;q=0.1'],
        ['X-Trace', 'first'],
        ['X-Trace', 'second'],
        ['Cookie', 'a=1'],
        ['Cookie', 'b=2'],
      ],
    ],
    [
      'Headers',
      new Headers([
        ['Accept', 'application/json'],
        ['Accept', 'text/plain;q=0.1'],
        ['X-Trace', 'first'],
        ['X-Trace', 'second'],
        ['Cookie', 'a=1'],
        ['Cookie', 'b=2'],
      ]),
    ],
    [
      'record',
      {
        Accept: 'application/json, text/plain;q=0.1',
        'X-Trace': 'first, second',
        Cookie: 'a=1; b=2',
      },
    ],
  ])(
    'combines repeated names in %s and replaces earlier sources',
    async (_shape, headers) => {
      const { request, fetch } = createRequest();
      await request('body', { 'x-trace': 'operation' }, { headers });

      const sent = new Headers(fetch.mock.calls[0]?.[1].headers);
      expect(sent.get('accept')).toBe('application/json, text/plain;q=0.1');
      expect(sent.get('x-trace')).toBe('first, second');
      expect(sent.get('cookie')).toBe('a=1; b=2');
    },
  );

  it('combines tuples in order under the first spelling of the name', async () => {
    const { request, fetch } = createRequest();
    await request(
      'body',
      {},
      {
        headers: [
          ['Accept', 'a'],
          ['accept', 'b'],
          ['Accept', 'c'],
          ['cookie', 'a=1'],
          ['Cookie', 'b=2'],
        ],
      },
    );

    expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({
      Accept: 'a, b, c',
      cookie: 'a=1; b=2',
    });
    expect(fetch.mock.calls[0]?.[1].headers).not.toHaveProperty('accept');
  });

  it('keeps the names of a record that differ only in case', async () => {
    const { request, fetch } = createRequest();
    await request(
      'body',
      {},
      {
        headers: { 'X-Trace': 'first', 'x-trace': 'second' },
      },
    );

    expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({
      'X-Trace': 'first',
      'x-trace': 'second',
    });
  });

  it('sends number, boolean and bigint header parameters as strings', async () => {
    const { request, fetch } = createRequest();
    await request('body', {
      'X-Tenant-Id': 42,
      'X-Dry-Run': false,
      'X-Big-Id': 9007199254740993n,
    });

    expect(fetch.mock.calls[0]?.[1].headers).toEqual({
      'Content-Type': 'application/json',
      'X-Static': 'keep',
      'x-trace': 'configured',
      'X-Tenant-Id': '42',
      'X-Dry-Run': 'false',
      'X-Big-Id': '9007199254740993',
    });
  });

  it('does not emit the helper when no headers are added', () => {
    const implementation = generateImplementation(
      makeVerbOptions(),
      makeOptions(makeContext()),
    );

    expect(implementation).not.toContain('const getHeaders');
  });
});

describe.each([
  ['inline', generateRequestFunction],
  ['shared', generateSharedRequestFunction],
] as const)('%s fetch Date header parameters', (_, generate) => {
  const headerParameters = [
    {
      name: 'X-Request-Date',
      in: 'header',
      schema: { type: 'string', format: 'date' },
    },
    {
      name: 'X-Request-At',
      in: 'header',
      schema: { type: 'string', format: 'date-time' },
    },
    {
      name: 'X-Request-Id',
      in: 'header',
      schema: { type: 'string' },
    },
  ];
  const headersType = 'Record<string, Date | string | undefined>';

  const implementation = (
    useDates = true,
    parameters = headerParameters,
    context = makeContext(parameters as TestParameter[], useDates),
  ) => {
    const verbOptions = makeVerbOptions({
      override: {
        ...makeVerbOptions().override,
        requestOptions: true,
        useDates,
      },
    });
    verbOptions.headers = {
      schema: { name: headersType, model: '', imports: [] },
      deps: [],
      isOptional: true,
    };
    verbOptions.props = [
      {
        name: 'headers',
        definition: `headers?: ${headersType}`,
        implementation: `headers?: ${headersType}`,
        default: undefined,
        required: false,
        type: GetterPropType.HEADER,
      },
    ];
    return generate(verbOptions, makeOptions(context));
  };

  it('formats Date-only headers as YYYY-MM-DD and date-time headers as ISO', () => {
    const code = implementation();
    expect(code).toContain(
      "(headers?.['X-Request-Date'] as unknown) instanceof globalThis.Date ?",
    );
    expect(code).toContain('value.toISOString().slice(0, 10)');
    expect(code).toContain(
      "(headers?.['X-Request-At'] as unknown) instanceof globalThis.Date ?",
    );
    expect(code).toContain('value.toISOString()');
  });

  it('formats an explicit Date mapping for a date-only header', () => {
    const context = makeContext(headerParameters as TestParameter[], false);
    context.output.override.formatType = { date: { type: 'Date' } };
    const verbOptions = makeVerbOptions({
      override: {
        ...makeVerbOptions().override,
        requestOptions: true,
        formatType: { date: { type: 'Date' } },
      },
    });
    verbOptions.headers = {
      schema: { name: headersType, model: '', imports: [] },
      deps: [],
      isOptional: true,
    };
    verbOptions.props = [
      {
        name: 'headers',
        definition: `headers?: ${headersType}`,
        implementation: `headers?: ${headersType}`,
        default: undefined,
        required: false,
        type: GetterPropType.HEADER,
      },
    ];
    expect(generate(verbOptions, makeOptions(context))).toContain(
      "(headers?.['X-Request-Date'] as unknown) instanceof globalThis.Date ?",
    );
  });

  it('leaves header strings untouched when useDates is off', () => {
    const code = implementation(
      false,
      headerParameters,
      makeContext(headerParameters as TestParameter[], false),
    );
    expect(code).not.toContain('globalThis.Date');
    expect(code).not.toContain('...headers');
  });

  it('formats Date-only headers with the configured encoder', () => {
    const context = makeContext(headerParameters as TestParameter[], true);
    context.output.override.formatType = {
      date: { type: 'Date', encode: 'formatDay' },
    };
    expect(implementation(true, headerParameters, context)).toContain(
      'formatDay(value)',
    );
  });

  it('stops at a nullable reference to the header schema itself', () => {
    const context = makeContext(
      [
        {
          name: 'X-Node',
          in: 'header',
          schema: { $ref: '#/components/schemas/Node' },
        },
      ] as TestParameter[],
      true,
    );
    context.spec.components = {
      schemas: {
        Node: {
          oneOf: [
            { type: 'string', format: 'date' },
            { $ref: '#/components/schemas/Node', type: ['string', 'null'] },
          ],
        },
      },
    } as typeof context.spec.components;

    expect(implementation(true, headerParameters, context)).toContain(
      '.toISOString().slice(0, 10)',
    );
  });

  if (generate === generateRequestFunction) {
    it('sends formatted Date-only and Date-time headers', async () => {
      const code = implementation();
      const fetch = vi.fn((_url: string, _init: RequestInit) =>
        Promise.resolve(
          new Response('[]', {
            headers: { 'content-type': 'application/json' },
          }),
        ),
      );
      const request = runInNewContext(`${toCommonJsScript(code)}; listPets`, {
        exports: {},
        fetch,
        Headers,
        Date,
        Number,
        Response,
      }) as (
        headers: Record<string, Date | string | undefined>,
        options?: RequestInit,
      ) => Promise<unknown>;

      const date = new Date('2024-05-06T15:20:30.123Z');
      await request({
        'X-Request-Date': date,
        'X-Request-At': date,
        'X-Request-Id': 'abc',
      });

      expect(fetch.mock.calls[0]?.[1].headers).toEqual({
        'X-Request-Date': '2024-05-06',
        'X-Request-At': '2024-05-06T15:20:30.123Z',
        'X-Request-Id': 'abc',
      });
    });

    const send = async (parameters: object[], headers: object) => {
      const fetch = vi.fn((_url: string, _init: RequestInit) =>
        Promise.resolve(new Response('[]')),
      );
      const code = implementation(true, parameters as typeof headerParameters);
      const request = runInNewContext(`${toCommonJsScript(code)}; listPets`, {
        exports: {},
        fetch,
        Headers,
        Date,
        Response,
      }) as (headers: object) => Promise<unknown>;
      await request(headers);
      return fetch.mock.calls[0]?.[1].headers;
    };

    it('does not send an omitted header with an inherited name', async () => {
      const schema = { type: 'string', format: 'date' };
      const parameters = [
        { name: 'toString', in: 'header', schema },
        { name: '__proto__', in: 'header', schema },
      ];
      const sent = await send(parameters, { 'X-Other': 'a' });
      expect(Object.entries(sent ?? {})).toEqual([['X-Other', 'a']]);
      expect(
        await send(parameters, { toString: new Date('2024-05-06') }),
      ).toEqual({ toString: '2024-05-06' });
    });

    it('type-checks an inherited name, an enum and an array next to a date', () => {
      const date = { type: 'string', format: 'date' };
      const code = implementation(true, [
        { name: 'toString', in: 'header', schema: date },
        {
          name: 'X-Enum',
          in: 'header',
          schema: { ...date, enum: ['2020-01-01'] },
        },
        {
          name: 'X-Either',
          in: 'header',
          schema: {
            anyOf: [date, { type: 'array', items: { type: 'string' } }],
          },
        },
      ] as unknown as typeof headerParameters).replaceAll(
        headersType,
        'PetHeaders',
      );
      expect(
        typeCheckFiles(
          {
            '/client.ts': `type Pet = { id: number };\ntype PetHeaders = { toString?: Date; 'X-Either'?: Date | string[]; 'X-Enum'?: '2020-01-01' };\n${code}`,
          },
          ['lib.es2022.d.ts', 'lib.dom.d.ts'],
        ),
      ).toEqual([]);
    });

    it('formats the items of a Date array', async () => {
      const parameters = [
        {
          name: 'X-Days',
          in: 'header',
          schema: { type: 'array', items: { type: 'string', format: 'date' } },
        },
      ];
      const day = new Date('2024-05-06T15:20:30.123Z');
      expect(await send(parameters, { 'X-Days': [day, day] })).toEqual({
        'X-Days': ['2024-05-06', '2024-05-06'],
      });
      expect(await send(parameters, {})).toEqual({});
    });

    it('sends an invalid Date header as Invalid Date', async () => {
      const code = implementation();
      const fetch = vi.fn((_url: string, _init: RequestInit) =>
        Promise.resolve(
          new Response('[]', {
            headers: { 'content-type': 'application/json' },
          }),
        ),
      );
      const request = runInNewContext(`${toCommonJsScript(code)}; listPets`, {
        exports: {},
        fetch,
        Headers,
        Date,
        Number,
        Response,
      }) as (
        headers: Record<string, Date | string | undefined>,
      ) => Promise<unknown>;

      await request({ 'X-Request-Date': new Date(NaN) });
      expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({
        'X-Request-Date': 'Invalid Date',
      });
    });

    it('type-checks the generated header serialization', () => {
      expect(
        typeCheckFiles(
          { '/client.ts': `type Pet = { id: number };\n${implementation()}` },
          ['lib.es2022.d.ts', 'lib.dom.d.ts'],
        ),
      ).toEqual([]);
    });
  }
});

describe('useBigInt JSON request bodies', () => {
  // `scope` declares names a generated file can import, such as schemas.
  const sendBody = async (contentType: string, body: unknown, scope = '') => {
    const context = makeContext();
    context.output.override.useBigInt = true;
    const implementation = generateImplementation(
      makeVerbOptions({
        verb: Verbs.POST,
        operationId: 'createPet',
        operationName: 'createPet',
        body: {
          definition: 'CreatePetBody',
          implementation: 'createPetBody',
          contentType,
          isOptional: false,
        },
        props: [
          {
            name: 'createPetBody',
            definition: 'createPetBody: CreatePetBody',
            implementation: 'createPetBody: CreatePetBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
      }),
      makeOptions(context),
    );
    const fetch = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(new Response('[]')),
    );
    const createPet = runInNewContext(
      `(() => { ${scope}\n${toCommonJsScript(implementation)}; return createPet; })()`,
      { exports: {}, fetch, Headers },
    ) as (body: unknown) => Promise<unknown>;
    await createPet(body);
    return fetch.mock.calls[0]?.[1].body;
  };

  it.each(['application/json', 'application/xml'])(
    'sends the bigints of a %s body as JSON numbers',
    async (contentType) => {
      expect(
        await sendBody(contentType, {
          id: 1n,
          name: 'Pet',
          tags: [{ id: 2n }],
        }),
      ).toBe('{"id":1,"name":"Pet","tags":[{"id":2}]}');
    },
  );

  it('is not affected by a schema named Number', async () => {
    expect(
      await sendBody('application/json', { id: 1n }, 'const Number = {};'),
    ).toBe('{"id":1}');
  });

  it('rounds a bigint beyond Number.MAX_SAFE_INTEGER', async () => {
    expect(await sendBody('application/json', { id: 9007199254740993n })).toBe(
      '{"id":9007199254740992}',
    );
  });
});

describe('includeHttpErrorResponse', () => {
  function operation(enabled = true) {
    const operation = makeVerbOptions({
      typeName: 'ListPets',
      mutator: {
        name: 'customFetch',
        path: './mutator.ts',
        default: false,
        hasErrorType: true,
        errorTypeName: 'ErrorType',
        hasSecondArg: true,
        hasThirdArg: true,
        isHook: false,
      },
    });
    Object.assign(operation.override.fetch, {
      includeHttpResponseReturnType: true,
      forceSuccessResponse: true,
      includeHttpErrorResponse: enabled,
    });
    operation.response.originalSchema = {
      200: { description: 'Success', content: { 'application/json': {} } },
      404: {
        description: 'Not found',
        content: { 'application/json': {} },
      },
      422: {
        description: 'Invalid',
        content: { 'application/json': {}, 'text/plain': {} },
      },
    };
    operation.response.types = {
      success: [successType({ key: '200', value: 'Pet[]', type: 'array' })],
      errors: [
        successType({ key: '404', value: 'NotFound' }),
        successType({ key: '422', value: 'Invalid' }),
        successType({
          key: '422',
          value: 'string',
          contentType: 'text/plain',
          type: 'string',
        }),
      ],
    };
    return operation;
  }

  it('passes declared statuses and media types separately from request options', () => {
    const result = generateImplementation(
      operation(),
      makeOptions(makeContext()),
    );
    expect(result).toContain(
      JSON.stringify({
        errorResponses: [
          { status: 404, contentType: 'application/json' },
          { status: 422, contentType: 'application/json' },
          { status: 422, contentType: 'text/plain' },
        ],
      }),
    );
    expect(result).toContain('customFetch<ListPetsResponseSuccess>');
  });

  it('respects the configured media type filter', () => {
    const options = operation();
    options.override.contentType = { include: ['application/json'] };
    options.response.types.errors = options.response.types.errors.filter(
      (entry) => entry.contentType === 'application/json',
    );
    const result = generateImplementation(options, makeOptions(makeContext()));
    expect(result).not.toContain('text/plain');
    expect(result).toContain(
      JSON.stringify({
        errorResponses: [
          { status: 404, contentType: 'application/json' },
          { status: 422, contentType: 'application/json' },
        ],
      }),
    );
  });

  it('keeps the existing call when disabled', () => {
    expect(
      generateImplementation(operation(false), makeOptions(makeContext())),
    ).not.toContain('errorResponses');
  });

  it('passes an empty list when no errors are declared', () => {
    const options = operation();
    options.response.types.errors = [];
    expect(
      generateImplementation(options, makeOptions(makeContext())),
    ).toContain(JSON.stringify({ errorResponses: [] }));
  });

  it.each(['default', '4XX'])('rejects unsupported error status %s', (key) => {
    const options = operation();
    // oxlint-disable-next-line typescript/no-non-null-assertion
    options.response.types.errors[0]!.key = key;
    // oxlint-disable-next-line typescript/no-non-null-assertion
    options.response.originalSchema![key] =
      // oxlint-disable-next-line typescript/no-non-null-assertion
      options.response.originalSchema!['404']!;
    expect(() =>
      generateImplementation(options, makeOptions(makeContext())),
    ).toThrow(/includeHttpErrorResponse.*explicit/i);
  });

  it.each(['includeHttpResponseReturnType', 'forceSuccessResponse'] as const)(
    'requires %s',
    (key) => {
      const options = operation();
      options.override.fetch[key] = false;
      expect(() =>
        generateImplementation(options, makeOptions(makeContext())),
      ).toThrow(/includeHttpErrorResponse/);
    },
  );

  it('requires a three-argument non-hook mutator', () => {
    for (const mutator of [
      undefined,
      // oxlint-disable-next-line typescript/no-non-null-assertion
      { ...operation().mutator!, hasThirdArg: false },
      // oxlint-disable-next-line typescript/no-non-null-assertion
      { ...operation().mutator!, isHook: true },
    ]) {
      const options = operation();
      options.mutator = mutator;
      expect(() =>
        generateImplementation(options, makeOptions(makeContext())),
      ).toThrow(/includeHttpErrorResponse/);
    }
  });
});

describe('includeSecurity', () => {
  const basicOrNone: Record<string, string[]>[] = [{ ClientBasicAuth: [] }, {}];

  function operation(security?: Record<string, string[]>[]) {
    const options = makeVerbOptions({
      typeName: 'ListPets',
      mutator: {
        name: 'customFetch',
        path: './mutator.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: 'ErrorType',
        hasSecondArg: true,
        hasThirdArg: true,
        isHook: false,
      },
      originalOperation: security ? { security } : {},
    });
    options.override.fetch.includeSecurity = true;
    return options;
  }

  function contextWithDocumentSecurity(
    security: Record<string, string[]>[] | undefined,
  ) {
    const context = makeContext();
    context.spec = { ...context.spec, ...(security ? { security } : {}) };
    return makeOptions(context);
  }

  it('passes the operation security as written, keeping {} and scopes', () => {
    const security = [...basicOrNone, { OAuth2: ['read:pets'] }];
    expect(
      generateImplementation(operation(security), makeOptions(makeContext())),
    ).toContain(`, ${JSON.stringify({ security })}`);
  });

  it('keeps a __proto__ scheme name an own key', () => {
    // A parsed document can carry a real own `__proto__` key.
    const security = JSON.parse('[{"__proto__":["read"]}]') as Record<
      string,
      string[]
    >[];
    const implementation = generateImplementation(
      operation(security),
      makeOptions(makeContext()),
    );
    expect(implementation).toContain(`{"security":[{["__proto__"]:["read"]}]}`);
  });

  it('falls back to the document security when the operation has none', () => {
    expect(
      generateImplementation(
        operation(),
        contextWithDocumentSecurity([{ BearerAuth: [] }]),
      ),
    ).toContain(JSON.stringify({ security: [{ BearerAuth: [] }] }));
  });

  it('lets an empty operation security override the document security', () => {
    expect(
      generateImplementation(
        operation([]),
        contextWithDocumentSecurity([{ BearerAuth: [] }]),
      ),
    ).toContain(JSON.stringify({ security: [] }));
  });

  it('passes an empty list when nothing declares security', () => {
    expect(
      generateImplementation(
        operation(),
        contextWithDocumentSecurity(undefined),
      ),
    ).toContain(JSON.stringify({ security: [] }));
  });

  it('shares the third argument with includeHttpErrorResponse', () => {
    const options = operation(basicOrNone);
    Object.assign(options.override.fetch, {
      includeHttpResponseReturnType: true,
      forceSuccessResponse: true,
      includeHttpErrorResponse: true,
    });
    options.response.originalSchema = {
      404: { description: 'Not found', content: { 'application/json': {} } },
    };
    options.response.types = {
      success: [successType({ key: '200', value: 'Pet[]', type: 'array' })],
      errors: [successType({ key: '404', value: 'NotFound' })],
    };
    expect(
      generateImplementation(options, makeOptions(makeContext())),
    ).toContain(
      JSON.stringify({
        errorResponses: [{ status: 404, contentType: 'application/json' }],
        security: basicOrNone,
      }),
    );
  });

  it('keeps the existing call when disabled', () => {
    const options = operation(basicOrNone);
    options.override.fetch.includeSecurity = false;
    expect(
      generateImplementation(options, makeOptions(makeContext())),
    ).not.toContain('security');
  });

  it('requires a three-argument non-hook mutator', () => {
    for (const mutator of [
      undefined,
      // oxlint-disable-next-line typescript/no-non-null-assertion
      { ...operation().mutator!, hasThirdArg: false },
      // oxlint-disable-next-line typescript/no-non-null-assertion
      { ...operation().mutator!, isHook: true },
    ]) {
      const options = operation(basicOrNone);
      options.mutator = mutator;
      expect(() =>
        generateImplementation(options, makeOptions(makeContext())),
      ).toThrow(/includeSecurity/);
    }
  });
});

describe('generateRequestFunction — useDatesTransform', () => {
  const DATED = {
    type: 'object',
    required: ['day'],
    properties: { day: { type: 'string', format: 'date' } },
  } satisfies OpenApiSchemaObject;

  const entry = (
    key: string,
    value: string,
    originalSchema: OpenApiSchemaObject,
  ) =>
    successType({
      key,
      value,
      originalSchema,
      isRef: true,
    });

  function datedVerbOptions({
    successKey = '200',
    errorKeys = [] as string[],
    contentTypes = ['application/json'],
    fetch = {},
    useDatesTransform = true,
  } = {}): GeneratorVerbOptions {
    return makeVerbOptions({
      verb: Verbs.PUT,
      operationName: 'updateAppointment',
      typeName: 'updateAppointment',
      response: {
        definition: {
          success: 'Appointment',
          errors: errorKeys.length ? 'Error' : '',
        },
        types: {
          success: [entry(successKey, 'Appointment', DATED)],
          errors: errorKeys.map((key) =>
            entry(key, 'Error', { type: 'object' }),
          ),
        },
        contentTypes,
      },
      body: {
        definition: 'Appointment',
        implementation: 'appointment',
        contentType: 'application/json',
        isOptional: false,
        originalSchema: { content: { 'application/json': { schema: DATED } } },
      },
      props: [
        {
          name: 'appointment',
          definition: 'appointment: Appointment',
          implementation: 'appointment: Appointment',
          default: undefined,
          required: true,
          type: GetterPropType.BODY,
        },
      ],
      override: {
        useDatesTransform,
        fetch: {
          includeHttpResponseReturnType: true,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: false, strategy: 'throw' },
          ...fetch,
        },
      },
    });
  }

  const generate = (
    verbOptions: GeneratorVerbOptions,
    context = makeContext(),
  ) => generateRequestFunction(verbOptions, makeOptions(context));

  it('serializes the JSON request body', () => {
    expect(generate(datedVerbOptions())).toContain(
      'body: JSON.stringify(serializeUpdateAppointmentRequest(appointment))',
    );
  });

  it('converts the parsed body only for the declared success status', () => {
    const implementation = generate(datedVerbOptions({ errorKeys: ['400'] }));
    expect(implementation).toContain(
      'if (body && (res.status === 200)) {\n    data = deserializeUpdateAppointmentResponse(data as Appointment);\n  }',
    );
  });

  // fetch parses this body with `JSON.parse`, so it has to convert its dates.
  it('converts a text response with a JSON parameter', () => {
    const verbOptions = datedVerbOptions();
    verbOptions.response.types.success[0].contentType =
      'text/plain; profile=json';
    const implementation = generate(verbOptions);

    expect(implementation).toContain('JSON.parse(body)');
    expect(implementation).toContain(
      'data = deserializeUpdateAppointmentResponse(data as Appointment);',
    );
  });

  it('assigns the conversion back through a mutable binding', () => {
    // The deserializer both mutates in place and returns the value, and only
    // the return value carries a root-scalar date (`data = new Date(data)`
    // inside the deserializer never escapes it). Discarding the result left
    // such a response a raw string typed `Date`, which still compiled.
    const implementation = generate(datedVerbOptions());
    expect(implementation).toContain(
      "let data: updateAppointmentResponse['data'] = body ? JSON.parse(body) : {}",
    );
    expect(implementation).toContain(
      'data = deserializeUpdateAppointmentResponse(data as Appointment);',
    );
  });

  it('leaves the parsed body a const with the flag off', () => {
    // The mutable binding is emitted only alongside a deserializer, so
    // `useDatesTransform`-off output stays byte-identical.
    const implementation = generate(
      datedVerbOptions({ useDatesTransform: false }),
    );
    expect(implementation).toContain(
      "const data: updateAppointmentResponse['data'] = body ? JSON.parse(body) : {}",
    );
    expect(implementation).not.toContain('let data');
  });

  it('builds the guard from a wildcard success key', () => {
    expect(generate(datedVerbOptions({ successKey: '2XX' }))).toContain(
      'if (body && (res.status >= 200 && res.status < 300)) {',
    );
  });

  it('converts before runtime validation parses the body', () => {
    const context = makeContext([], false, {
      path: './model',
      type: 'zod',
      splitByTags: false,
    });
    const verbOptions = datedVerbOptions({
      fetch: { runtimeValidation: { enabled: true, strategy: 'throw' } },
    });
    verbOptions.response.imports = [
      { name: 'Appointment', schemaName: 'Appointment', values: true },
    ];

    const implementation = generate(verbOptions, context);
    const conversion = implementation.indexOf(
      'parsedBody = deserializeUpdateAppointmentResponse(parsedBody as Appointment)',
    );
    const parse = implementation.indexOf('Appointment.parse(parsedBody)');
    expect(conversion).toBeGreaterThan(-1);
    expect(parse).toBeGreaterThan(conversion);
  });

  it('emits the helpers after the operation', () => {
    const implementation = generate(datedVerbOptions());
    const operation = implementation.indexOf('export const updateAppointment');
    expect(operation).toBeGreaterThan(-1);
    expect(
      implementation.indexOf('const deserializeUpdateAppointmentResponse'),
    ).toBeGreaterThan(operation);
    expect(
      implementation.indexOf('const serializeUpdateAppointmentRequest'),
    ).toBeGreaterThan(operation);
  });

  it('converts only the request for the mcp client', () => {
    const context = makeContext();
    context.output.client = OutputClient.MCP;
    const implementation = generate(datedVerbOptions(), context);
    expect(implementation).toContain(
      'body: JSON.stringify(serializeUpdateAppointmentRequest(appointment))',
    );
    expect(implementation).not.toContain(
      'deserializeUpdateAppointmentResponse',
    );
  });

  it('emits no response conversion for an ndjson response', () => {
    const verbOptions = datedVerbOptions({
      contentTypes: ['application/x-ndjson'],
    });
    verbOptions.response.types.success[0].contentType = 'application/x-ndjson';
    expect(generate(verbOptions)).not.toContain(
      'deserializeUpdateAppointmentResponse',
    );
  });

  it('emits no transform and leaves the body untouched with the flag off', () => {
    const implementation = generate(
      datedVerbOptions({ useDatesTransform: false }),
    );
    expect(implementation).not.toContain('serializeUpdateAppointmentRequest');
    expect(implementation).not.toContain(
      'deserializeUpdateAppointmentResponse',
    );
    expect(implementation).toContain('body: JSON.stringify(appointment)');
  });

  const MUTATOR = {
    name: 'customFetch',
    path: './mutator.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
  } satisfies NonNullable<GeneratorVerbOptions['mutator']>;

  it('guards a normal mutator response on its status', () => {
    // The conversion is assigned back onto the wrapper for the same
    // root-scalar reason as the built-in path, in the same shape the axios
    // client already emits (`res.data = deserialize…(res.data)`).
    const verbOptions = datedVerbOptions();
    verbOptions.mutator = MUTATOR;
    expect(generate(verbOptions)).toContain(
      '.then((res) => {\n    if (res.status === 200) {\n      res.data = deserializeUpdateAppointmentResponse(res.data as Appointment);\n    }\n    return res;\n  })',
    );
  });

  it('converts dates on a readonly mutator envelope and preserves identity', async () => {
    const verbOptions = datedVerbOptions();
    verbOptions.mutator = MUTATOR;
    verbOptions.override.useReadonly = true;
    const context = makeContext();
    context.output.override.useReadonly = true;
    const implementation = generate(verbOptions, context);
    expect(
      typeCheckFiles(
        {
          '/endpoint.ts': `
type Appointment = { readonly day: Date };
declare function customFetch<T>(url: string, options: RequestInit): Promise<T>;
${implementation}`,
        },
        ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
      ),
    ).toEqual([]);

    const response = {
      data: { day: '2026-01-02' },
      status: 200,
      headers: new Headers(),
    };
    const updateAppointment = runInNewContext(
      `${toScript(implementation)}\nupdateAppointment;`,
      { customFetch: async () => response, Date, Headers },
    ) as (appointment: { day: Date }) => Promise<unknown>;
    await expect(updateAppointment({ day: new Date(0) })).resolves.toBe(
      response,
    );
    expect(response.data.day).toEqual(new Date('2026-01-02'));
  });

  describe('with several success responses', () => {
    const makeDated = (key: string) =>
      ({
        type: 'object',
        required: [key],
        properties: { [key]: { type: 'string', format: 'date' } },
      }) satisfies OpenApiSchemaObject;

    it.each([
      { style: 'inline', mutator: undefined },
      { style: 'inline', mutator: MUTATOR },
      { style: 'shared', mutator: undefined },
      { style: 'shared', mutator: MUTATOR },
    ] as const)(
      'converts the dates of each declared body ($style, mutator: $mutator.name)',
      async ({ style, mutator }) => {
        const verbOptions = datedVerbOptions();
        verbOptions.mutator = mutator;
        verbOptions.response.definition.success = 'Booking | Request | void';
        verbOptions.response.types.success = [
          entry('200', 'Booking', makeDated('bookedOn')),
          entry('202', 'Request', makeDated('queuedOn')),
          // The range takes in both of the statuses above.
          entry('2XX', 'Request', makeDated('queuedOn')),
          successType({ key: '204', value: 'void' }),
        ];
        const context = makeContext();
        context.output.override.fetch.runtimeImplementationStyle = style;
        context.output.override.mutator = mutator;
        const source = [
          style === 'shared'
            ? // The client config module binds the mutator to `execute`.
              RUNTIME_TEMPLATE.replace(
                'config?: ClientConfig',
                mutator
                  ? 'config: ClientConfig = { mutator: customFetch }'
                  : '$&',
              )
            : HTTP_STATUS_CODE_SHARED_TYPES.map(({ code }) => code).join('\n'),
          'type Appointment = { day: Date };',
          'type Booking = { bookedOn: Date };',
          'type Request = { queuedOn: Date };',
          'declare function customFetch<T>(url: string, options: RequestInit): Promise<T>;',
          generate(verbOptions, context),
        ].join('\n');
        expect(
          typeCheckFiles({ 'endpoint.ts': source }, [
            'lib.es2022.d.ts',
            'lib.dom.d.ts',
            'lib.dom.iterable.d.ts',
          ]),
        ).toEqual([]);

        const send = async (status: number, body: unknown) => {
          const text = body === undefined ? null : JSON.stringify(body);
          const headers = { 'content-type': 'application/json' };
          const updateAppointment = runInNewContext(
            `${toScript(source)}\nupdateAppointment;`,
            {
              customFetch: () => Promise.resolve({ data: body, status }),
              fetch: () =>
                Promise.resolve(new Response(text, { status, headers })),
              Date,
              Headers,
              URLSearchParams,
            },
          ) as (appointment: { day: Date }) => Promise<{ data: unknown }>;
          const { data } = await updateAppointment({ day: new Date(0) });
          return data;
        };
        const iso = '2026-01-02';
        const date = new Date(iso);

        expect(await send(200, { bookedOn: iso })).toEqual({ bookedOn: date });
        expect(await send(202, { queuedOn: iso })).toEqual({ queuedOn: date });
        expect(await send(204, undefined)).toEqual(mutator ? undefined : {});
        expect(await send(500, { queuedOn: iso })).toEqual({ queuedOn: iso });
      },
    );
  });

  it('converts a normal mutator response directly without the response wrapper', () => {
    const verbOptions = datedVerbOptions({
      fetch: { includeHttpResponseReturnType: false },
    });
    verbOptions.mutator = MUTATOR;
    expect(generate(verbOptions)).toContain(
      '.then(deserializeUpdateAppointmentResponse)',
    );
  });

  it('casts a hook mutator result once and returns the cast value', () => {
    const verbOptions = datedVerbOptions();
    verbOptions.mutator = { ...MUTATOR, name: 'useCustomFetch', isHook: true };
    expect(generate(verbOptions)).toContain(
      '.then((value) => {\n    const res = value as updateAppointmentResponse;\n    if (res.status === 200) {\n      res.data = deserializeUpdateAppointmentResponse(res.data as Appointment);\n    }\n    return res;\n  })',
    );
  });

  it('casts a hook mutator result once without the response wrapper', () => {
    const verbOptions = datedVerbOptions({
      fetch: { includeHttpResponseReturnType: false },
    });
    verbOptions.mutator = { ...MUTATOR, name: 'useCustomFetch', isHook: true };
    expect(generate(verbOptions)).toContain(
      '.then((value) => deserializeUpdateAppointmentResponse(value as Appointment))',
    );
  });

  describe('with the zod schema handed to the mutator (#4346)', () => {
    function validatedMutatorVerbOptions({ useDatesTransform = true } = {}) {
      const verbOptions = datedVerbOptions({
        useDatesTransform,
        fetch: {
          includeHttpResponseReturnType: false,
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      });
      verbOptions.mutator = MUTATOR;
      verbOptions.response.imports = [
        { name: 'Appointment', schemaName: 'Appointment', values: true },
      ];
      return verbOptions;
    }

    function zodContext({ variant = 'classic' as 'classic' | 'mini' } = {}) {
      const context = makeContext([], false, {
        path: './model',
        type: 'zod',
        splitByTags: false,
      });
      context.output.override.includeSchemaInArguments = true;
      context.output.override.zod.variant = variant;
      return context;
    }

    // A body the deserializer can't walk reaches zod unchanged, so the
    // mutator's `safeParse` reports the mismatch instead of throwing.
    const convertDates = `(value: unknown) => {
      try {
        return deserializeUpdateAppointmentResponse(value as Appointment);
      } catch {
        return value;
      }
    }`;

    it('converts dates before the mutator validates the response', () => {
      expect(generate(validatedMutatorVerbOptions(), zodContext())).toContain(
        `schema: zod.custom<Appointment>().transform(${convertDates}).pipe(Appointment)`,
      );
    });

    it('pipes through zod.transform for zod/mini, which has no method chains', () => {
      const implementation = generate(
        validatedMutatorVerbOptions(),
        zodContext({ variant: 'mini' }),
      );
      expect(implementation).toContain(
        `schema: zod.pipe(zod.transform(${convertDates}), Appointment)`,
      );
      expect(implementation).not.toContain('zod.custom');
    });

    it('passes the plain schema when dates are not converted', () => {
      const implementation = generate(
        validatedMutatorVerbOptions({ useDatesTransform: false }),
        zodContext(),
      );
      expect(implementation).toMatch(/schema: Appointment\s*}/);
      expect(implementation).not.toContain('zod.custom');
    });

    it('tells query and swr to import the zod namespace', () => {
      const context = zodContext();
      expect(
        getFetchResponseValidationImports(
          validatedMutatorVerbOptions(),
          makeOptions(context),
        )?.composesZod,
      ).toBe(true);
      expect(
        getFetchResponseValidationImports(
          validatedMutatorVerbOptions({ useDatesTransform: false }),
          makeOptions(context),
        )?.composesZod,
      ).toBe(false);
    });
  });

  it('gives an inferred mutator no response transform but still serializes the body', () => {
    const verbOptions = datedVerbOptions();
    verbOptions.mutator = { ...MUTATOR, inferred: true };
    const implementation = generate(verbOptions);
    expect(implementation).not.toContain('.then(');
    expect(implementation).not.toContain(
      'deserializeUpdateAppointmentResponse',
    );
    expect(implementation).toContain(
      'serializeUpdateAppointmentRequest(appointment)',
    );
  });

  it('optionally rejects preparation errors while dispatching immediately', async () => {
    const options = datedVerbOptions({
      fetch: { asyncInferredMutator: true },
      useDatesTransform: false,
    });
    options.mutator = { ...MUTATOR, inferred: true };
    const implementation = generate(options);
    const outputText = toCommonJsScript(implementation);
    const exports: Record<string, unknown> = {};
    const customFetch = vi.fn((_url: string, _options: RequestInit) =>
      Promise.resolve('result'),
    );
    runInNewContext(outputText, { exports, customFetch });
    const request = exports.updateAppointment as (
      body: unknown,
    ) => Promise<string>;
    const error = new Error('serialization');
    const rejected = request({
      toJSON() {
        throw error;
      },
    });
    await expect(rejected).rejects.toBe(error);
    expect(customFetch).not.toHaveBeenCalled();
    const result = request({ id: 1 });
    expect(customFetch).toHaveBeenCalledOnce();
    expect(customFetch.mock.calls[0]?.[1]).toMatchObject({ body: '{"id":1}' });
    await expect(result).resolves.toBe('result');
  });

  it('keeps inferred mutators synchronous by default and only makes hook callbacks async', () => {
    const options = datedVerbOptions({ useDatesTransform: false });
    options.mutator = { ...MUTATOR, inferred: true };
    expect(generate(options)).toContain('updateAppointment = (');
    options.override.fetch.asyncInferredMutator = false;
    expect(generate(options)).toContain('updateAppointment = (');
    options.override.fetch.asyncInferredMutator = true;
    const factoryContext = makeContext();
    factoryContext.output.client = OutputClient.FETCH;
    factoryContext.output.override.fetch.httpClientInjection = 'factory';
    expect(generate(options, factoryContext)).toContain(
      'const updateAppointment = async (',
    );
    options.mutator.isHook = true;
    const implementation = generate(options);
    expect(implementation).toContain('useUpdateAppointmentHook = () => {');
    expect(implementation).toContain('return async (');
    expect(parseTypeScript(implementation).errors).toEqual([]);
  });

  describe('with a formatType value in the response', () => {
    const MAPPED = {
      type: 'object',
      required: ['startsAt'],
      properties: { startsAt: { type: 'string', format: 'date-time' } },
    } satisfies OpenApiSchemaObject;

    const mappedVerbOptions = (fetch = {}) => {
      const verbOptions = datedVerbOptions({ fetch });
      verbOptions.response.types.success = [
        entry('200', 'Appointment', MAPPED),
      ];
      verbOptions.response.imports = [
        { name: 'Appointment', schemaName: 'Appointment', values: true },
      ];
      return verbOptions;
    };

    const mappedContext = (zodSchemas = false) => {
      const context = zodSchemas
        ? makeContext([], false, {
            path: './model',
            type: 'zod',
            splitByTags: false,
          })
        : makeContext();
      context.output.override.formatType = {
        'date-time': { type: 'Dayjs', decode: 'dayjs' },
      };
      return context;
    };

    it('decodes it', () => {
      expect(generate(mappedVerbOptions(), mappedContext())).toContain(
        "data.startsAt = typeof data.startsAt === 'string' ? dayjs(data.startsAt as unknown as string) : data.startsAt;",
      );
    });

    it('leaves it to the zod schema that validates the response', () => {
      const implementation = generate(
        mappedVerbOptions({
          runtimeValidation: { enabled: true, strategy: 'throw' },
        }),
        mappedContext(true),
      );
      expect(implementation).toContain('Appointment.parse(parsedBody)');
      expect(implementation).not.toContain(
        'deserializeUpdateAppointmentResponse',
      );
    });
  });
});

describe('httpClientInjection: factory', () => {
  const factoryContext = (client: OutputClient = OutputClient.FETCH) =>
    createTestContextSpec({
      output: {
        client,
        override: { fetch: { httpClientInjection: 'factory' } },
      },
    });

  const headerParams = (
    output: ContextSpec['output'],
    clientImplementation = '',
  ) => ({
    title: 'getPetstore',
    isRequestOptions: true,
    isMutator: false,
    isGlobalMutator: false,
    provideIn: false as const,
    hasAwaitedType: true,
    output,
    verbOptions: {},
    clientImplementation,
  });

  it('opens the closure even when no status-code types are needed', () => {
    const output = factoryContext().output;
    output.override.fetch.includeHttpResponseReturnType = false;

    expect(generateFetchHeader(headerParams(output))).toBe(
      'export const getPetstore = (fetchFn: typeof globalThis.fetch = fetch) => {\n',
    );
  });

  it('emits status-code types with the closure for response return types', () => {
    const output = factoryContext().output;
    output.override.fetch.includeHttpResponseReturnType = true;

    const header = generateFetchHeader(headerParams(output));

    expect(typeof header === 'string' ? undefined : header).toEqual({
      implementation:
        'export const getPetstore = (fetchFn: typeof globalThis.fetch = fetch) => {\n',
      sharedTypes: HTTP_STATUS_CODE_SHARED_TYPES,
    });
  });

  it('ignores the factory option for clients that reuse the fetch generators', () => {
    const context = factoryContext(OutputClient.REACT_QUERY);

    expect(generateFetchHeader(headerParams(context.output))).toBe('');
    expect(
      generateFetchFooter({
        operationNames: ['listPets'],
        hasAwaitedType: true,
        hasMutator: false,
        output: context.output,
      }),
    ).toBe('');
    expect(
      generateRequestFunction(makeVerbOptions(), makeOptions(context)),
    ).toContain('export const listPets = async');
  });

  it('declares operations locally and hands response types to the footer', () => {
    const response: GeneratorVerbOptions['response'] = {
      definition: { success: 'Pet', errors: '' },
      imports: [],
      types: {
        success: [successType({ key: '200', value: 'Pet' })],
        errors: [],
      },
      contentTypes: ['application/json'],
      schemas: [],
      isBlob: false,
    };
    const verbOptions = makeVerbOptions({
      response,
      override: { fetch: { includeHttpResponseReturnType: true } },
    });

    const client = generateClient(
      verbOptions,
      makeOptions(factoryContext()),
      OutputClient.FETCH,
    ) as Awaited<ReturnType<typeof generateClient>>;

    expect(client.implementation).toContain('const getListPetsUrl = (');
    expect(client.implementation).toContain('const listPets = async');
    expect(client.implementation).not.toContain('export ');
    expect(client.returnType?.()).toContain('export type listPetsResponse =');
  });
});

describe('generateRequestFunction — pipeDelimited and spaceDelimited query arrays', () => {
  const QUERY_PARAMS_PROP = {
    name: 'params',
    definition: 'params?: ListPetsParams',
    implementation: 'params?: ListPetsParams',
    default: false,
    required: false,
    type: GetterPropType.QUERY_PARAM,
  };

  const arrayParameter = (
    name: string,
    style: string,
    explode?: boolean,
  ): TestParameter => ({
    name,
    in: 'query',
    style,
    ...(explode === undefined ? {} : { explode }),
    schema: { type: 'array', items: { type: 'string' } },
  });

  const buildUrl = (
    parameters: TestParameter[],
    params: Record<string, unknown>,
    arrayFormat?: 'repeat' | 'brackets' | 'comma',
    useDates = false,
  ) => {
    const verbOptions = makeVerbOptions({
      queryParams: STUB_QUERY_PARAMS,
      props: [QUERY_PARAMS_PROP],
      ...(arrayFormat
        ? {
            override: {
              requestOptions: false,
              formUrlEncoded: false,
              fetch: {
                includeHttpResponseReturnType: false,
                forceSuccessResponse: false,
                runtimeValidation: { enabled: false, strategy: 'throw' },
                arrayFormat,
              },
            },
          }
        : {}),
    });
    const implementation = generateImplementation(
      verbOptions,
      makeOptions(makeContext(parameters, useDates)),
    );
    const urlHelper = /export const getListPetsUrl = [\s\S]*?\n}\n/.exec(
      implementation,
    )?.[0];
    expect(urlHelper).toBeDefined();
    const outputText = toScript((urlHelper ?? '').replace('export ', ''));
    const getListPetsUrl = runInNewContext(`${outputText}; getListPetsUrl`, {
      URLSearchParams,
      Map,
      Date,
    }) as (params: Record<string, unknown>) => string;
    return getListPetsUrl(params);
  };

  const decodedQuery = (url: string) => [
    ...new URL(url, 'http://localhost').searchParams.entries(),
  ];

  it('joins a pipeDelimited array with "|"', () => {
    expect(
      decodedQuery(
        buildUrl([arrayParameter('tags', 'pipeDelimited', false)], {
          tags: ['a', 'b', 'c'],
        }),
      ),
    ).toEqual([['tags', 'a|b|c']]);
  });

  it('joins a spaceDelimited array with a space', () => {
    expect(
      decodedQuery(
        buildUrl([arrayParameter('tags', 'spaceDelimited', false)], {
          tags: ['a', 'b', 'c'],
        }),
      ),
    ).toEqual([['tags', 'a b c']]);
  });

  it('treats a missing explode as false for delimited styles', () => {
    expect(
      decodedQuery(
        buildUrl([arrayParameter('tags', 'pipeDelimited')], {
          tags: ['a', 'b'],
        }),
      ),
    ).toEqual([['tags', 'a|b']]);
  });

  it('keeps the delimiter when an arrayFormat override is set', () => {
    expect(
      decodedQuery(
        buildUrl(
          [arrayParameter('tags', 'pipeDelimited')],
          { tags: ['a', 'b'] },
          'comma',
        ),
      ),
    ).toEqual([['tags', 'a|b']]);
  });

  it('serializes Date items with toISOString() when useDates is set', () => {
    expect(
      decodedQuery(
        buildUrl(
          [
            {
              name: 'at',
              in: 'query',
              style: 'pipeDelimited',
              schema: {
                type: 'array',
                items: { type: 'string', format: 'date-time' },
              },
            },
          ],
          {
            at: [
              new Date(Date.UTC(2026, 0, 1)),
              new Date(Date.UTC(2026, 0, 2)),
            ],
          },
          undefined,
          true,
        ),
      ),
    ).toEqual([['at', '2026-01-01T00:00:00.000Z|2026-01-02T00:00:00.000Z']]);
  });

  it('leaves form-style arrays alongside a delimited one unchanged', () => {
    expect(
      decodedQuery(
        buildUrl(
          [
            arrayParameter('tags', 'pipeDelimited', false),
            arrayParameter('ids', 'form', false),
          ],
          { tags: ['a', 'b'], ids: ['1', '2'] },
        ),
      ),
    ).toEqual([
      // Delimited entries are written after the URLSearchParams ones.
      ['ids', '1,2'],
      ['tags', 'a|b'],
    ]);
  });

  it('writes the delimiters percent-encoded, with %20 rather than +', () => {
    expect(
      buildUrl(
        [
          arrayParameter('tags', 'pipeDelimited'),
          arrayParameter('names', 'spaceDelimited'),
        ],
        { tags: ['a', 'b'], names: ['x y', 'z'] },
      ),
    ).toBe('/pets?tags=a%7Cb&names=x%20y%20z');
  });

  it.each([
    ['form', false, undefined],
    ['form', true, undefined],
    ['form', undefined, 'comma'],
    ['pipeDelimited', false, undefined],
    ['spaceDelimited', false, undefined],
  ] as const)(
    'leaves out an empty array (style: %s, explode: %s, arrayFormat: %s)',
    (style, explode, arrayFormat) => {
      expect(
        buildUrl(
          [arrayParameter('tags', style, explode)],
          { tags: [] },
          arrayFormat,
        ),
      ).toBe('/pets');
    },
  );

  it.each([
    [false, undefined],
    [undefined, 'comma'],
  ] as const)(
    'leaves out an empty nullable array (explode: %s, arrayFormat: %s)',
    (explode, arrayFormat) => {
      const parameter = arrayParameter('tags', 'form', explode);
      parameter.schema = {
        type: ['array', 'null'],
        items: { type: 'string' },
      };

      expect(buildUrl([parameter], { tags: [] }, arrayFormat)).toBe('/pets');
    },
  );

  it('keeps an array that holds one empty string', () => {
    expect(
      buildUrl([arrayParameter('tags', 'form', false)], { tags: [''] }),
    ).toBe('/pets?tags=');
  });

  it('repeats the key for a delimited array with explode: true', () => {
    expect(
      decodedQuery(
        buildUrl([arrayParameter('tags', 'pipeDelimited', true)], {
          tags: ['a', 'b'],
        }),
      ),
    ).toEqual([
      ['tags', 'a'],
      ['tags', 'b'],
    ]);
  });

  it('still sends a scalar value for a delimited param when arrayFormat is set', () => {
    expect(
      decodedQuery(
        buildUrl(
          [
            {
              name: 'tags',
              in: 'query',
              style: 'pipeDelimited',
              schema: {
                oneOf: [
                  { type: 'string' },
                  { type: 'array', items: { type: 'string' } },
                ],
              },
            },
          ],
          { tags: 'a' },
          'repeat',
        ),
      ),
    ).toEqual([['tags', 'a']]);
  });

  it('serializes Date items of a composed array schema when useDates is set', () => {
    expect(
      decodedQuery(
        buildUrl(
          [
            {
              name: 'at',
              in: 'query',
              style: 'pipeDelimited',
              schema: {
                oneOf: [
                  {
                    type: 'array',
                    items: { type: 'string', format: 'date-time' },
                  },
                  { type: 'string' },
                ],
              },
            },
          ],
          { at: [new Date(Date.UTC(2026, 0, 1))] },
          undefined,
          true,
        ),
      ),
    ).toEqual([['at', '2026-01-01T00:00:00.000Z']]);
  });

  it('serializes Date items of an exploded form array when useDates is set', () => {
    expect(
      decodedQuery(
        buildUrl(
          [
            {
              name: 'at',
              in: 'query',
              schema: {
                type: 'array',
                items: { type: 'string', format: 'date-time' },
              },
            },
          ],
          { at: [new Date(Date.UTC(2026, 0, 1))] },
          undefined,
          true,
        ),
      ),
    ).toEqual([['at', '2026-01-01T00:00:00.000Z']]);
  });

  const stringOrArrayParameter = (name: string): TestParameter => ({
    name,
    in: 'query',
    schema: {
      oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    },
  });

  it('still sends a scalar value for an exploded form param that may be an array', () => {
    expect(
      decodedQuery(buildUrl([stringOrArrayParameter('tags')], { tags: 'a' })),
    ).toEqual([['tags', 'a']]);
  });

  it('still sends a scalar value for a form param that may be an array when arrayFormat is set', () => {
    expect(
      decodedQuery(
        buildUrl([stringOrArrayParameter('tags')], { tags: 'a' }, 'repeat'),
      ),
    ).toEqual([['tags', 'a']]);
  });
});

describe('runtimeImplementationStyle: shared dispatch', () => {
  const sharedOptions = (client: OutputClient = OutputClient.FETCH) => {
    const options = makeOptions(makeContext());
    options.context.output.target = '/proj/src/api/endpoints.ts';
    options.context.output.client = client;
    options.context.output.override.fetch.runtimeImplementationStyle = 'shared';
    return options;
  };

  const sharedHeaderParams = (output: ContextSpec['output']) => ({
    title: 'getPetstore',
    isRequestOptions: true,
    isMutator: false,
    isGlobalMutator: false,
    provideIn: false as const,
    hasAwaitedType: true,
    output,
    verbOptions: {},
    clientImplementation: 'Exclude<HTTPStatusCodes, 200>',
  });

  it('emits no header types and no factory closure', () => {
    const output = sharedOptions().context.output;

    expect(generateFetchHeader(sharedHeaderParams(output))).toBe('');
    expect(
      generateFetchFooter({
        operationNames: ['listPets'],
        output,
        hasMutator: false,
        hasAwaitedType: true,
        title: 'getPetstore',
      }),
    ).toBe('');
  });

  it.each([OutputClient.FETCH, OutputClient.REACT_QUERY, OutputClient.SWR])(
    'switches to the shared emitter for %s with the fetch http client',
    (client) => {
      expect(
        generateImplementation(makeVerbOptions(), sharedOptions(client)),
      ).toContain('execute<');
    },
  );

  it.each([
    ['mcp', OutputClient.MCP, OutputHttpClient.FETCH],
    ['the axios http client', OutputClient.REACT_QUERY, OutputHttpClient.AXIOS],
  ])('keeps the inline emitter for %s', (_, client, httpClient) => {
    const options = sharedOptions(client);
    options.context.output.httpClient = httpClient;
    const implementation = generateImplementation(makeVerbOptions(), options);
    expect(implementation).toContain('export const listPets = async (');
    expect(implementation).not.toContain('execute<');
  });
});

describe('generateRequestFunction — formatType query values', () => {
  const encodedQueryParams = {
    ...STUB_QUERY_PARAMS,
    formatTypeEncoding: {
      statements: ['encodedParams.after = toIso(encodedParams.after);'],
    },
  };

  it('builds the query from an encoded copy of the params', () => {
    const implementation = generateImplementation(
      makeVerbOptions({ queryParams: encodedQueryParams }),
      makeOptions(makeContext([])),
    );
    expect(implementation).toContain(
      'const encodedParams = { ...params };\nencodedParams.after = toIso(encodedParams.after);',
    );
    expect(implementation).toContain(
      'Object.entries(encodedParams).forEach(([key, value]) => {',
    );
  });

  it('warns about a value without encode', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    generateImplementation(
      makeVerbOptions({
        queryParams: {
          ...STUB_QUERY_PARAMS,
          formatTypeEncoding: {
            statements: ['encodedParams.after = String(encodedParams.after);'],
            warnings: ['has no `encode`'],
          },
        },
      }),
      makeOptions(makeContext([])),
    );
    expect(warn).toHaveBeenCalledExactlyOnceWith('has no `encode`');
    warn.mockRestore();
  });
});

describe('generateRequestFunction — formatType path values', () => {
  it('encodes them into the URL', () => {
    const implementation = generateImplementation(
      makeVerbOptions({
        route: '/pets/${bornAt}',
        params: [
          {
            name: 'bornAt',
            definition: 'bornAt: Dayjs',
            implementation: 'bornAt: Dayjs',
            default: undefined,
            required: true,
            imports: [],
            formatTypeEncoding: { encode: 'toIso' },
          },
        ],
      }),
      makeOptions(makeContext([]), { route: '/pets/${bornAt}' }),
    );
    expect(implementation).toContain('`/pets/${toIso(bornAt)}`');
  });
});

describe.each([
  ['inline', generateRequestFunction],
  ['shared', generateSharedRequestFunction],
] as const)('%s fetch Date path parameters', (_, generate) => {
  const pathRoute = '/pets/{bornAt}';
  const route = '/pets/${bornAt}';
  const dateSchema = { type: 'string', format: 'date' } as const;
  const timestampSchema = { type: 'string', format: 'date-time' } as const;
  const timestamp = '2024-05-06T15:20:30.123Z';

  const implementation = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject,
    context = makeContext([], true),
    required = true,
    allowReserved = false,
  ) => {
    const params = getParams({
      context,
      output: context.output,
      pathRoute,
      operationId: 'listPets',
      pathParams: [
        {
          parameter: {
            name: 'bornAt',
            in: 'path',
            schema,
            required,
            allowReserved,
          },
          imports: [],
        },
      ],
    });
    return generate(
      makeVerbOptions({
        route,
        pathRoute,
        params,
        props: params.map((param) => ({
          ...param,
          type: GetterPropType.PARAM,
        })),
      }),
      makeOptions(context, { route, pathRoute }),
    );
  };

  it('formats a date-only path parameter', () => {
    expect(implementation(dateSchema)).toContain('.toISOString().slice(0, 10)');
  });

  it('formats an explicit Date mapping with useDates off', () => {
    const context = makeContext();
    context.output.override.formatType = { date: { type: 'Date' } };
    const code = implementation(dateSchema, context);
    expect(code).toContain('bornAt: Date');
    expect(code).toContain('.toISOString().slice(0, 10)');
  });

  it('keeps the whole timestamp in either union member order', () => {
    for (const anyOf of [
      [dateSchema, timestampSchema],
      [timestampSchema, dateSchema],
    ]) {
      const code = implementation({ anyOf });
      expect(code).toContain('value.toISOString()');
      expect(code).not.toContain('.slice(0, 10)');
    }
  });

  it('keeps route interpolation when date members have different encoders', () => {
    const context = makeContext([], true);
    context.output.override.formatType = {
      date: { type: 'Date', encode: 'formatDay' },
      'date-time': { type: 'Date', encode: 'formatTimestamp' },
    };
    expect(
      implementation({ anyOf: [dateSchema, timestampSchema] }, context),
    ).toContain('`/pets/${bornAt}`');
  });

  it('visits all composition keywords on the same schema', () => {
    for (const keyword of ['allOf', 'oneOf', 'anyOf'] as const) {
      const code = implementation({
        allOf: [dateSchema],
        oneOf: [dateSchema],
        anyOf: [dateSchema],
        [keyword]: [timestampSchema],
      });
      expect(code).toContain('value.toISOString()');
      expect(code).not.toContain('.slice(0, 10)');
    }
  });

  it('formats the string branch of a schema type array', () => {
    for (const otherType of ['integer', 'null'] as const) {
      const code = implementation({
        ...dateSchema,
        type: ['string', otherType],
      });
      expect(code).toContain('bornAt: Date |');
      expect(code).toContain('.toISOString().slice(0, 10)');
    }
  });

  it('stringifies an invalid Date without throwing', () => {
    const code = implementation(timestampSchema);
    const urlBuilder = code.slice(0, code.indexOf('}\n') + 1);
    const exports: { getListPetsUrl?: (bornAt: Date) => string } = {};
    runInNewContext(toCommonJsScript(urlBuilder), { exports, Date });
    expect(exports.getListPetsUrl?.(new Date(timestamp))).toBe(
      `/pets/${timestamp}`,
    );
    expect(exports.getListPetsUrl?.(new Date(NaN))).toBe('/pets/Invalid Date');
  });

  it('formats a referenced timestamp before URL encoding', () => {
    const context = makeContext([], true);
    context.spec.components = { schemas: { Timestamp: timestampSchema } };
    context.output.urlEncodeParameters = true;
    const code = implementation(
      { $ref: '#/components/schemas/Timestamp' },
      context,
    );
    expect(code).toContain('/pets/${encodeURIComponent(String(');
    expect(code).toContain('value.toISOString()');
    expect(code).not.toContain('.slice(0, 10)');
  });

  it('uses the configured formatType encoder', () => {
    const context = makeContext([], true);
    context.output.override.formatType = {
      date: { type: 'Dayjs', encode: 'formatDay' },
    };
    expect(implementation(dateSchema, context)).toContain(
      '`/pets/${formatDay(bornAt)}`',
    );
  });

  it('uses a configured encoder for the built-in Date type', () => {
    const context = makeContext([], true);
    context.output.override.formatType = {
      date: {
        type: 'Date',
        encode: '(date) => date.getUTCFullYear().toString()',
      },
    };
    const code = implementation(dateSchema, context);
    const urlBuilder = code.slice(0, code.indexOf('}\n') + 1);
    expect(typeCheckFiles({ '/client.ts': urlBuilder })).toEqual([]);
    expect(urlBuilder).toContain('date.getUTCFullYear().toString()');
    expect(urlBuilder).not.toContain('.toISOString()');
  });

  it.each([
    { anyOf: [dateSchema, timestampSchema] },
    { anyOf: [timestampSchema, dateSchema] },
  ])('keeps the time when only `date` has an encoder', (schema) => {
    const context = makeContext([], true);
    context.output.override.formatType = {
      date: { type: 'Date', encode: 'formatDay' },
    };
    const code = implementation(schema, context);
    expect(code).toContain('value.toISOString()');
    expect(code).not.toContain('formatDay(');
  });

  it('keeps a date enum as its literals', () => {
    const code = implementation({
      ...dateSchema,
      enum: ['2024-05-06', '2024-05-07'],
    });
    expect(code).toContain("bornAt: '2024-05-06' | '2024-05-07'");
    expect(code).toContain('`/pets/${bornAt}`');
  });

  it('calls a configured encoder named like the callback parameter', () => {
    const context = makeContext([], true);
    context.output.override.formatType = {
      date: { type: 'Date', encode: 'value' },
    };
    expect(implementation(dateSchema, context)).toContain('value(_value)');
  });

  it('leaves a null-only enum with a date format alone', () => {
    const code = implementation({
      type: ['string', 'null'],
      format: 'date',
      enum: [null],
    });
    expect(code).toContain('`/pets/${bornAt}`');
  });

  it('leaves date strings alone when useDates is off', () => {
    const code = implementation(dateSchema, makeContext());
    expect(code).toContain('bornAt: string');
    expect(code).toContain('`/pets/${bornAt}`');
  });

  it('leaves date strings alone with Valibot output', () => {
    const context = makeContext([], true, {
      path: './schemas',
      splitByTags: false,
      type: 'valibot',
    });
    const code = implementation(dateSchema, context);
    expect(code).toContain('bornAt: string');
    expect(code).toContain('`/pets/${bornAt}`');
  });

  it('preserves reserved characters, strings, null, and undefined', () => {
    const context = makeContext([], true);
    context.output.urlEncodeParameters = true;
    const code = implementation(
      {
        anyOf: [timestampSchema, { type: 'string' }, { type: 'null' }],
      },
      context,
      false,
      true,
    );
    const urlBuilder = code.slice(0, code.indexOf('}\n') + 1);
    expect(typeCheckFiles({ '/client.ts': urlBuilder })).toEqual([]);

    const exports: {
      getListPetsUrl?: (bornAt?: Date | string | null) => string;
    } = {};
    runInNewContext(toCommonJsScript(urlBuilder), { exports, Date });
    const getUrl = exports.getListPetsUrl;
    expect(getUrl?.(new Date('2024-05-06T15:20:30.000Z'))).toBe(
      '/pets/2024-05-06T15:20:30.000Z',
    );
    expect(getUrl?.('already/formatted')).toBe('/pets/already/formatted');
    expect(getUrl?.(null)).toBe('/pets/null');
    expect(getUrl?.()).toBe('/pets/undefined');
  });
});

describe('generateRequestFunction - lockedRequestOptions', () => {
  const generate = (override: Partial<GeneratorVerbOptions['override']>) =>
    generateImplementation(
      makeVerbOptions({
        override: { requestOptions: true, ...override },
      }),
      makeOptions(makeContext()),
    );

  it('applies to the native fetch client', () => {
    const implementation = generate({
      lockedRequestOptions: { cache: 'no-store' },
    });

    expect(implementation).toContain(
      "options?: Omit<NonNullable<RequestInit>, 'cache'>",
    );
    expect(implementation.indexOf("cache: 'no-store'")).toBeGreaterThan(
      implementation.indexOf('...options'),
    );
  });

  it('merges locked headers after generated and caller headers', () => {
    const implementation = generate({
      lockedRequestOptions: { headers: { 'X-Tenant': 'a' } },
    });

    expect(implementation.replaceAll(/\s+/g, ' ')).toMatch(
      /headers: getHeaders\(.*options\?\.headers, \{ 'X-Tenant': 'a', \}\)/,
    );
    expect(implementation.match(/headers:/g)).toHaveLength(1);
  });

  it('does not repeat a static key that is also locked', () => {
    const implementation = generate({
      requestOptions: { credentials: 'omit' },
      lockedRequestOptions: { credentials: 'include' },
    });

    expect(implementation.match(/credentials/g)).toHaveLength(2);
    expect(implementation).toContain("credentials: 'include'");
    expect(implementation).not.toContain("credentials: 'omit'");
  });
});

describe('generateRequestFunction — httpClient: ky', () => {
  const generate = (
    overrides: Parameters<typeof makeVerbOptions>[0] = {},
    httpClient: OutputHttpClient = OutputHttpClient.KY,
  ) => {
    const context = makeContext();
    context.output.httpClient = httpClient;
    const { override, ...rest } = overrides;
    return generateImplementation(
      makeVerbOptions({
        response: {
          definition: { success: 'Pet[]', errors: 'Error' },
          contentTypes: ['application/json'],
          types: {
            success: [successType({ key: '200', value: 'Pet[]' })],
            errors: [successType({ key: 'default', value: 'Error' })],
          },
        },
        ...rest,
        override: {
          requestOptions: true,
          fetch: {
            includeHttpResponseReturnType: true,
            // Set by `generateVerbOptions` for ky.
            forceSuccessResponse: true,
          },
          ...override,
        },
      }),
      makeOptions(context),
    );
  };

  const body = {
    definition: 'CreatePetBody',
    implementation: 'createPetBody',
    contentType: 'application/json',
    isOptional: false,
  };

  const mutator = {
    name: 'customKy',
    path: './custom-ky',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
  };

  it('issues the request with ky and its options', () => {
    const implementation = generate();

    expect(implementation).toContain('const res = await ky(getListPetsUrl(');
    expect(implementation).toContain('options?: KyRequestOptions');
    expect(implementation).toContain('...options,');
    expect(implementation).not.toMatch(/\bfetch\(/);
    expect(implementation).not.toContain('RequestInit');
  });

  it('returns the success response only and leaves throwing to ky', () => {
    const implementation = generate();

    expect(implementation).toContain('Promise<listPetsResponseSuccess>');
    expect(implementation).not.toContain('.ok');
    expect(implementation).not.toContain('new globalThis.Error()');
    // The same operation throws by itself with fetch.
    expect(generate({}, OutputHttpClient.FETCH)).toContain('if (!res.ok)');
  });

  it('merges the headers of the caller into the generated ones', () => {
    expect(generate({ verb: Verbs.POST, body })).toContain(
      "getHeaders({ 'Content-Type': 'application/json' }, options?.headers as RequestInit['headers'])",
    );
  });

  it('omits locked keys from the options of ky', () => {
    expect(
      generate({
        override: { requestOptions: true, lockedRequestOptions: { retry: 0 } },
      }),
    ).toContain("options?: Omit<NonNullable<KyRequestOptions>, 'retry'>");
  });

  it('streams an ndjson response from ky', () => {
    const implementation = generate({
      response: {
        definition: { success: 'Pet', errors: '' },
        contentTypes: ['application/x-ndjson'],
        types: {
          success: [
            successType({
              key: '200',
              value: 'Pet',
              contentType: 'application/x-ndjson',
            }),
          ],
          errors: [],
        },
      },
    });

    expect(implementation).toContain('const stream = await ky(');
    expect(implementation).not.toContain('stream.ok');
  });

  it('leaves the request and its options to a mutator', () => {
    const implementation = generate({ mutator });

    expect(implementation).toContain(
      'return customKy<listPetsResponseSuccess>(',
    );
    expect(implementation).toContain(
      'options?: Parameters<typeof customKy>[1]',
    );
    expect(implementation).not.toContain('await ky(');
    expect(implementation).not.toContain('KyRequestOptions');
    // It may take the options of ky, whose headers allow more than `RequestInit`.
    expect(generate({ verb: Verbs.POST, body, mutator })).toContain(
      "options?.headers as RequestInit['headers']",
    );
  });

  it('rejects an event stream, unless a mutator issues the request', () => {
    const response = {
      definition: { success: 'Pet', errors: '' },
      contentTypes: ['text/event-stream'],
      types: {
        success: [
          successType({
            key: '200',
            value: 'Pet',
            contentType: 'text/event-stream',
          }),
        ],
        errors: [],
      },
    };

    expect(() => generate({ response })).toThrow(
      /event stream of `listPets`.*for this operation.*`throwHttpErrors: false`/,
    );
    expect(generate({ response, mutator })).toContain('customKy');
  });
});

describe('text next to a response without content (#4974)', () => {
  it('reads an empty text body as an empty object', () => {
    const context = makeContext();
    const implementation = generateRequestFunction(
      makeVerbOptions({
        response: getResponse({
          responses: {
            '200': {
              description: 'ok',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
            '204': { description: 'empty' },
          },
          operationName: 'listPets',
          context,
        }),
      }),
      makeOptions(context),
    );

    expect(implementation).toContain(
      "body ? (contentType.includes('json') ? JSON.parse(body) : body) : body !== null && contentType && !contentType.includes('json') ? body : {}",
    );
  });
});

describe('generateRequestFunction — date-only query parameters (#5147)', () => {
  const dateSchema = { type: 'string', format: 'date' };
  const timestampSchema = { type: 'string', format: 'date-time' };
  const date = new Date('2024-05-06T15:20:30.123Z');
  const DAY = '2024-05-06';
  const TIMESTAMP = encodeURIComponent('2024-05-06T15:20:30.123Z');

  const param = (
    name: string,
    schema: Record<string, unknown>,
    rest: Partial<TestParameter> = {},
  ): TestParameter => ({ name, in: 'query', schema, ...rest });
  const dateArray = (name: string, rest: Partial<TestParameter> = {}) =>
    param(name, { type: 'array', items: dateSchema }, rest);
  const deepObject = (properties: Record<string, unknown>) =>
    param(
      'filter',
      { type: 'object', properties },
      { style: 'deepObject', explode: true },
    );

  const generateUrlHelper = (
    parameters: TestParameter[],
    arrayFormat?: 'repeat' | 'brackets' | 'comma',
    context = makeContext(parameters, true),
  ) => {
    const implementation = generateImplementation(
      makeVerbOptions({
        queryParams: {
          ...STUB_QUERY_PARAMS,
          dateOnlyParams: getDateOnlyQueryParams(
            getOperationParameters(
              { pathRoute: '/pets', verb: Verbs.GET },
              context,
            ).map((parameter) => ({ parameter, imports: [] })),
            context,
          ),
        },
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
        override: {
          requestOptions: false,
          formUrlEncoded: false,
          fetch: {
            includeHttpResponseReturnType: false,
            forceSuccessResponse: false,
            runtimeValidation: { enabled: false, strategy: 'throw' },
            arrayFormat,
          },
        },
      }),
      makeOptions(context),
    );
    const urlHelper = /export const getListPetsUrl = [\s\S]*?\n}\n/.exec(
      implementation,
    )?.[0];
    expect(urlHelper).toBeDefined();
    return urlHelper ?? '';
  };

  const buildUrl = (
    parameters: TestParameter[],
    params: Record<string, unknown>,
    arrayFormat?: 'repeat' | 'brackets' | 'comma',
  ) => {
    const script = toScript(
      generateUrlHelper(parameters, arrayFormat).replace('export ', ''),
    );
    // Share the host `Date` so `instanceof Date` holds inside the sandbox.
    const getListPetsUrl = runInNewContext(`${script}; getListPetsUrl`, {
      URLSearchParams,
      Map,
      Date,
    }) as (params: Record<string, unknown>) => string;
    return getListPetsUrl(params);
  };

  it.each([
    ['a scalar', param('since', dateSchema)],
    [
      'a union with null',
      param('since', { anyOf: [dateSchema, { type: 'null' }] }),
    ],
  ])('sends the day of %s', (_, parameter) => {
    expect(buildUrl([parameter], { since: date })).toBe(`/pets?since=${DAY}`);
  });

  it.each([
    ['exploded', dateArray('days'), undefined, `days=${DAY}&days=${DAY}`],
    ['repeat', dateArray('days'), 'repeat', `days=${DAY}&days=${DAY}`],
    [
      'brackets',
      dateArray('days'),
      'brackets',
      `days%5B%5D=${DAY}&days%5B%5D=${DAY}`,
    ],
    ['comma', dateArray('days'), 'comma', `days=${DAY}%2C${DAY}`],
    [
      'pipe delimited',
      dateArray('days', { style: 'pipeDelimited' }),
      undefined,
      `days=${DAY}%7C${DAY}`,
    ],
    [
      'space delimited',
      dateArray('days', { style: 'spaceDelimited' }),
      undefined,
      `days=${DAY}%20${DAY}`,
    ],
  ] as const)(
    'sends the days of %s array items',
    (_, parameter, format, query) => {
      expect(buildUrl([parameter], { days: [date, date] }, format)).toBe(
        `/pets?${query}`,
      );
    },
  );

  it.each([
    [undefined, `from=${DAY}&at=${TIMESTAMP}`],
    ['repeat', `from=${DAY}&at=${TIMESTAMP}`],
  ] as const)(
    'keeps the time of date-time arrays next to date arrays (arrayFormat %s)',
    (arrayFormat, query) => {
      expect(
        buildUrl(
          [
            dateArray('from'),
            param('at', { type: 'array', items: timestampSchema }),
          ],
          { from: [date], at: [date] },
          arrayFormat,
        ),
      ).toBe(`/pets?${query}`);
    },
  );

  it('formats each key of a mixed operation by its own format', () => {
    const parameters = [
      param('since', dateSchema),
      param('updatedAt', timestampSchema),
    ];
    expect(buildUrl(parameters, { since: date, updatedAt: date })).toBe(
      `/pets?since=${DAY}&updatedAt=${TIMESTAMP}`,
    );
  });

  it.each(['oneOf', 'anyOf'])(
    'keeps the time of a %s of date and date-time',
    (composition) => {
      expect(
        buildUrl(
          [
            param('since', dateSchema),
            param('at', { [composition]: [dateSchema, timestampSchema] }),
          ],
          { since: date, at: date },
        ),
      ).toBe(`/pets?since=${DAY}&at=${TIMESTAMP}`);
    },
  );

  it('formats deepObject properties by their own format', () => {
    expect(
      decodeURIComponent(
        buildUrl(
          [
            deepObject({
              from: dateSchema,
              at: timestampSchema,
              either: { oneOf: [dateSchema, timestampSchema] },
            }),
          ],
          { filter: { from: date, at: date, either: date } },
        ),
      ),
    ).toBe(
      `/pets?filter[from]=${DAY}&filter[at]=2024-05-06T15:20:30.123Z&filter[either]=2024-05-06T15:20:30.123Z`,
    );
  });

  it('sends the day of a date-only deepObject property', () => {
    expect(
      decodeURIComponent(
        buildUrl([deepObject({ from: dateSchema })], {
          filter: { from: date, to: null },
        }),
      ),
    ).toBe(`/pets?filter[from]=${DAY}&filter[to]=null`);
  });

  it.each([
    ['date', 'date-time', `filter%5Bfrom%5D=${TIMESTAMP}&filter[from]=${DAY}`],
    ['date-time', 'date', `filter%5Bfrom%5D=${DAY}&filter[from]=${TIMESTAMP}`],
  ])(
    'keeps a deepObject %s property apart from a %s param of the same key',
    (propertyFormat, paramFormat, query) => {
      expect(
        buildUrl(
          [
            deepObject({ from: { type: 'string', format: propertyFormat } }),
            param('filter[from]', { type: 'string', format: paramFormat }),
          ],
          { filter: { from: date }, 'filter[from]': date },
        ),
      ).toBe(`/pets?${query}`);
    },
  );

  it('keeps the time of an array with a date-time tuple member', () => {
    const tuple = param('at', {
      type: 'array',
      prefixItems: [timestampSchema],
      items: dateSchema,
    });
    expect(
      buildUrl([dateArray('days'), tuple], { days: [date], at: [date] }),
    ).toBe(`/pets?days=${DAY}&at=${TIMESTAMP}`);
    expect(generateUrlHelper([tuple])).not.toContain('.slice(0, 10)');
  });

  it('sends the days of a date tuple', () => {
    const tuple = param('days', {
      type: 'array',
      prefixItems: [dateSchema, dateSchema],
    });
    expect(buildUrl([tuple], { days: [date, date] })).toBe(
      `/pets?days=${DAY}&days=${DAY}`,
    );
  });

  it('sends the day of a nullable date type', () => {
    const since = param('since', { type: ['string', 'null'], format: 'date' });
    expect(buildUrl([since], { since: date })).toBe(`/pets?since=${DAY}`);
  });

  it('sends the day of a referenced param with a referenced schema', () => {
    const reference = { $ref: '#/components/parameters/Since' };
    const context = makeContext([reference as unknown as TestParameter], true);
    context.spec.components = {
      parameters: {
        Since: {
          name: 'since',
          in: 'query',
          schema: { $ref: '#/components/schemas/Day' },
        },
      },
      schemas: { Day: { type: 'string', format: 'date' } },
    };
    const script = toScript(
      generateUrlHelper([], undefined, context).replace('export ', ''),
    );
    const getListPetsUrl = runInNewContext(`${script}; getListPetsUrl`, {
      URLSearchParams,
      Date,
    }) as (params: Record<string, unknown>) => string;
    expect(getListPetsUrl({ since: date })).toBe(`/pets?since=${DAY}`);
  });

  it('declares nothing unread next to a deepObject array', () => {
    const code = generateUrlHelper(
      [dateArray('days', { style: 'deepObject' }), param('since', dateSchema)],
      'repeat',
    );
    expect(
      typeCheckFiles(
        {
          '/client.ts': [
            // The checker loads no DOM lib.
            'declare class URLSearchParams {',
            '  append(name: string, value: string): void;',
            '}',
            'type ListPetsParams = Record<string, unknown>;',
            code,
          ].join('\n'),
        },
        undefined,
        { noUnusedLocals: true },
      ),
    ).toEqual([]);
  });

  it('throws on an invalid Date, as for a date-time param', () => {
    expect(() =>
      buildUrl([param('since', dateSchema)], { since: new Date('nope') }),
    ).toThrow(RangeError);
  });

  it('emits type-correct code for a mixed operation', () => {
    const code = generateUrlHelper([
      param('since', dateSchema),
      param('updatedAt', timestampSchema),
      dateArray('days'),
      deepObject({ from: dateSchema }),
    ]);
    expect(
      typeCheckFiles({
        '/client.ts': [
          // The checker loads no DOM lib.
          'declare class URLSearchParams {',
          '  append(name: string, value: string): void;',
          '}',
          'type ListPetsParams = Record<string, unknown>;',
          code,
        ].join('\n'),
      }),
    ).toEqual([]);
  });

  it('leaves a date mapped to a string alone', () => {
    const parameters = [param('since', dateSchema)];
    const context = makeContext(parameters, true);
    context.output.override.formatType = { date: { type: 'string' } };
    expect(generateUrlHelper(parameters, undefined, context)).not.toContain(
      'toISOString',
    );
  });

  it('leaves a date with its own encoder to the params encoding', () => {
    const parameters = [param('since', dateSchema)];
    const context = makeContext(parameters, true);
    context.output.override.formatType = {
      date: { type: 'Date', encode: 'formatDay' },
    };
    expect(generateUrlHelper(parameters, undefined, context)).not.toContain(
      '.slice(0, 10)',
    );
  });

  it('leaves the output without date-only params unchanged', () => {
    expect(
      generateUrlHelper([
        param('at', timestampSchema),
        param('ats', { type: 'array', items: timestampSchema }),
        deepObject({ at: timestampSchema }),
      ]),
    ).toMatchInlineSnapshot(`
      "export const getListPetsUrl = (params?: ListPetsParams,) => {
        const normalizedParams = new URLSearchParams();
        const deepObjectEntries: string[] = [];

        Object.entries(params || {}).forEach(([key, value]) => {
          const explodeParameters = ["ats"];

          if (Array.isArray(value) && explodeParameters.includes(key)) {
            value.forEach((v) => {
              normalizedParams.append(key, v === null ? 'null' : v instanceof Date ? v.toISOString() : String(v));
            });
            return;
          }
            const deepObjectParameters = ["filter"];

          if (typeof value === 'object' && value !== null && !Array.isArray(value) && deepObjectParameters.includes(key)) {
            Object.entries(value).forEach(([subKey, subValue]) => {
              if (subValue !== undefined) {
                deepObjectEntries.push(encodeURIComponent(key) + '[' + encodeURIComponent(subKey) + ']=' + (subValue === null ? 'null' : encodeURIComponent(subValue instanceof Date ? subValue.toISOString() : String(subValue))));
              }
            });
            return;
          }
            
          if (value !== undefined) {
            normalizedParams.append(key, value === null ? 'null' : value instanceof Date ? value.toISOString() : String(value))
          }
        });

        const stringifiedParams = [normalizedParams.toString(), deepObjectEntries.join('&')].filter(Boolean).join('&');

        return stringifiedParams.length > 0 ? \`/pets?\${stringifiedParams}\` : \`/pets\`
      }
      "
    `);
  });
});
