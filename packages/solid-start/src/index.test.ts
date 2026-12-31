import { runInNewContext } from 'node:vm';

import type {
  ContextSpec,
  GeneratorOptions,
  GeneratorVerbOptions,
  OpenApiParameterObject,
  OpenApiPathItemObject,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '@orval/core';
import {
  GetterPropType,
  OutputClient,
  PropertySortOrder,
  Verbs,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { toScript } from '../../core/src/test-utils/typescript';
import { generateSolidStart, generateSolidStartHeader } from './index';

type SolidStartGeneratorOptions = Parameters<typeof generateSolidStart>[1];
type SolidStartGeneratorResult = Awaited<ReturnType<typeof generateSolidStart>>;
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

function makeContext(
  parameters: TestParameter[] = [],
  useDates = false,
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
      ...override,
    },
  });
}

function makeOptions(
  context: ContextSpec,
  overrides: Partial<GeneratorOptions> = {},
): SolidStartGeneratorOptions {
  return {
    ...createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
    }),
    context,
    ...overrides,
  } satisfies SolidStartGeneratorOptions;
}

function makeContextWithPathParams(
  pathParameters: TestParameter[] = [],
  operationParameters: TestParameter[] = [],
  useDates = false,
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
    },
    override: { useDates },
  });
  const pathItem = context.spec.paths?.['/pets'];
  if (pathItem) {
    pathItem.parameters = pathParameters as OpenApiParameterLike[];
    if (pathItem.get) {
      pathItem.get.parameters = operationParameters as OpenApiParameterLike[];
    }
  }
  return context;
}

const STUB_QUERY_PARAMS = {
  schema: {
    name: 'ListPetsParams',
    model: 'export type ListPetsParams = { limit?: string }',
    imports: [],
  },
  deps: [],
  isOptional: true,
} satisfies NonNullable<GeneratorVerbOptions['queryParams']>;

async function generateImplementation(
  verbOptions: GeneratorVerbOptions,
  options: SolidStartGeneratorOptions,
): Promise<SolidStartGeneratorResult['implementation']> {
  const result = await generateSolidStart(
    verbOptions,
    options,
    OutputClient.SOLID_START,
  );

  return result.implementation;
}

describe('generateSolidStart — query string serialization', () => {
  it('uses a simple url template when there are no query params', async () => {
    const verbOptions = makeVerbOptions();
    const options = makeOptions(makeContext());

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const url = `/pets`');
    expect(implementation).not.toContain('URLSearchParams');
  });

  it('uses URLSearchParams without explode logic for non-array params', async () => {
    const parameters = [
      { name: 'limit', in: 'query', schema: { type: 'string' } },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('new URLSearchParams()');
    // no per-element forEach for a non-array param
    expect(implementation).not.toContain('const explodeParameters');
    // standard scalar append
    expect(implementation).toContain('normalizedParams.append(key');
  });

  it('generates per-element append for an array param with explode:true', async () => {
    const parameters = [
      {
        name: 'country',
        in: 'query',
        explode: true,
        schema: { type: 'array', items: { type: 'string' } },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('new URLSearchParams()');
    expect(implementation).toContain('const explodeParameters = ["country"]');
    expect(implementation).toContain(
      'if (Array.isArray(value) && explodeParameters.includes(key))',
    );
    expect(implementation).toContain('value.forEach((v) => {');
    expect(implementation).toContain('normalizedParams.append(key,');
  });

  it('reads the parameters of a QUERY operation', async () => {
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/pets': {
            query: {
              parameters: [
                {
                  name: 'country',
                  in: 'query',
                  explode: true,
                  schema: { type: 'array', items: { type: 'string' } },
                },
              ],
              responses: { '200': { description: 'OK' } },
            },
          } as OpenApiPathItemObject,
        },
      },
    });

    const implementation = await generateImplementation(
      makeVerbOptions({ verb: Verbs.QUERY, queryParams: STUB_QUERY_PARAMS }),
      makeOptions(context),
    );

    expect(implementation).toContain('const explodeParameters = ["country"]');
  });

  it('does NOT generate explode logic for an array param with explode:false', async () => {
    const parameters = [
      {
        name: 'country',
        in: 'query',
        explode: false,
        schema: { type: 'array', items: { type: 'string' } },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('const explodeParameters');
    // still has the regular append (which internally uses Array.isArray for comma-joining)
    expect(implementation).toContain('normalizedParams.append(key');
  });

  it('joins pipeDelimited and spaceDelimited arrays with percent-encoded separators', async () => {
    const parameters = [
      {
        name: 'tags',
        in: 'query',
        style: 'pipeDelimited',
        schema: { type: 'array', items: { type: 'string' } },
      },
      {
        name: 'names',
        in: 'query',
        style: 'spaceDelimited',
        explode: false,
        schema: { type: 'array', items: { type: 'string' } },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain(
      'const delimitedParameters = new Map<string, string>([["tags","%7C"],["names","%20"]]);',
    );
    expect(implementation).toContain(
      "delimitedEntries.push(encodeURIComponent(key) + '=' + value.map((v) => encodeURIComponent(v === null ? 'null' : String(v))).join(delimitedParameters.get(key)));",
    );
    expect(implementation).toContain(
      "[normalizedParams.toString(), delimitedEntries.join('&')].filter(Boolean).join('&')",
    );
    expect(implementation).not.toContain('const explodeParameters');
  });

  it('serializes form-style object params instead of String(value)', async () => {
    const parameters = [
      {
        name: 'page',
        in: 'query',
        schema: {
          type: 'object',
          properties: { number: { type: 'integer' } },
        },
      },
    ];
    const verbOptions = makeVerbOptions({
      queryParams: {
        ...STUB_QUERY_PARAMS,
        objectQueryParams: [{ key: 'page', strategy: 'flatten' }],
      },
    });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain(
      'const formObjectParameters = new Map<string, string>([["page","flatten"]]);',
    );
    expect(implementation).toContain(
      "if (formObjectParameters.get(key) === 'flatten') {",
    );
  });

  it('sends objects and arrays declared with `content` as JSON', async () => {
    const json = (name: string, type: 'object' | 'array') => ({
      name,
      in: 'query',
      content: { 'application/json': { schema: { type } } },
    });
    const context = makeContext([
      json('filter', 'object'),
      json('ids', 'array'),
      json('raw', 'object'),
      { name: 'page', in: 'query', schema: { type: 'integer' } },
    ]);
    context.output.override.useBigInt = true;

    const implementation = await generateImplementation(
      makeVerbOptions({ queryParams: STUB_QUERY_PARAMS }),
      makeOptions(context),
    );
    const queryBuilder =
      /const normalizedParams = [\s\S]*?const queryString = .*;/.exec(
        implementation,
      )?.[0];
    expect(queryBuilder).toBeDefined();

    const queryString = runInNewContext(
      `(() => { ${toScript(queryBuilder ?? '')}; return queryString; })()`,
      {
        URLSearchParams,
        params: {
          filter: { limit: 2, name: 'a&b' },
          ids: [1n, 2n],
          raw: '{"a":1}',
          page: 3,
        },
      },
    ) as string;

    expect(Object.fromEntries(new URLSearchParams(queryString))).toEqual({
      filter: '{"limit":2,"name":"a&b"}',
      ids: '[1,2]',
      raw: '{"a":1}',
      page: '3',
    });
  });

  it('treats a query array param as exploded when style and explode are both omitted (OpenAPI default)', async () => {
    // Per OpenAPI spec: omitted style defaults to 'form', and 'form' defaults explode to true.
    const parameters = [
      {
        name: 'country',
        in: 'query',
        schema: { type: 'array', items: { type: 'string' } },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["country"]');
    expect(implementation).toContain('Array.isArray(value)');
  });

  it('handles multiple exploded array params', async () => {
    const parameters = [
      {
        name: 'country',
        in: 'query',
        explode: true,
        schema: { type: 'array', items: { type: 'string' } },
      },
      {
        name: 'status',
        in: 'query',
        explode: true,
        schema: { type: 'array', items: { type: 'string' } },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('"country"');
    expect(implementation).toContain('"status"');
    expect(implementation).toContain('Array.isArray(value)');
  });

  it('handles mixed exploded-array and scalar params', async () => {
    const parameters = [
      {
        name: 'country',
        in: 'query',
        explode: true,
        schema: { type: 'array', items: { type: 'string' } },
      },
      { name: 'limit', in: 'query', schema: { type: 'integer' } },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    // explode path for the array param
    expect(implementation).toContain('const explodeParameters = ["country"]');
    expect(implementation).toContain('Array.isArray(value)');
    // scalar fallback still present (the ternary after the Array.isArray branch)
    expect(implementation).toContain("value === null ? 'null' : String(value)");
  });

  it('generates per-element append for an array param declared via oneOf', async () => {
    const parameters = [
      {
        name: 'tag',
        in: 'query',
        explode: true,
        schema: {
          oneOf: [
            { type: 'array', items: { type: 'string' } },
            { type: 'null' },
          ],
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["tag"]');
    expect(implementation).toContain('Array.isArray(value)');
  });
});

describe('generateSolidStart — path-level parameter merging', () => {
  it('picks up an exploded array param defined at the path-item level', async () => {
    const context = makeContextWithPathParams([
      {
        name: 'country',
        in: 'query',
        explode: true,
        schema: { type: 'array', items: { type: 'string' } },
      },
    ]);
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(context);

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["country"]');
    expect(implementation).toContain('Array.isArray(value)');
  });

  it('operation-level parameter overrides path-level one with the same (in, name)', async () => {
    // path-item has explode:true; operation overrides to explode:false — explode logic must be absent
    const context = makeContextWithPathParams(
      [
        {
          name: 'status',
          in: 'query',
          explode: true,
          schema: { type: 'array', items: { type: 'string' } },
        },
      ],
      [
        {
          name: 'status',
          in: 'query',
          explode: false,
          schema: { type: 'array', items: { type: 'string' } },
        },
      ],
    );
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(context);

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('const explodeParameters');
  });

  it('merges path-level and operation-level params without duplicating shared names', async () => {
    // path-item contributes 'country'; operation contributes 'status'; 'country' appears only once
    const context = makeContextWithPathParams(
      [
        {
          name: 'country',
          in: 'query',
          explode: true,
          schema: { type: 'array', items: { type: 'string' } },
        },
      ],
      [
        {
          name: 'status',
          in: 'query',
          explode: true,
          schema: { type: 'array', items: { type: 'string' } },
        },
      ],
    );
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(context);

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('"country"');
    expect(implementation).toContain('"status"');
    // 'country' must not appear twice in the explodeParameters array literal
    expect(implementation.split('"country"').length - 1).toBe(1);
  });
});

describe('generateSolidStart — urlEncodeParameters', () => {
  const route = '/pets/${petId}';
  const generateGetPet = ({
    urlEncodeParameters,
    allowReserved = false,
    mutator,
  }: {
    urlEncodeParameters: boolean;
    allowReserved?: boolean;
    mutator?: GeneratorVerbOptions['mutator'];
  }) => {
    const context = makeContext();
    return generateImplementation(
      makeVerbOptions({
        route,
        mutator,
        params: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: false,
            required: true,
            allowReserved,
            imports: [],
          },
        ],
      }),
      makeOptions(
        { ...context, output: { ...context.output, urlEncodeParameters } },
        { route, pathRoute: '/pets/{petId}' },
      ),
    );
  };

  it('sends a date-only path parameter as YYYY-MM-DD', async () => {
    const day = {
      name: 'day',
      definition: 'day: Date',
      implementation: 'day: Date',
      default: undefined,
      required: true,
      imports: [],
      originalSchema: { type: 'string', format: 'date' },
    };
    const route = '/days/${day}';

    expect(
      await generateImplementation(
        makeVerbOptions({ route, params: [day] }),
        makeOptions(makeContext([], true), { route, pathRoute: '/days/{day}' }),
      ),
    ).toMatch(/`\/days\/\$\{.*\.toISOString\(\)\.slice\(0, 10\).*\(day\)\}`/);
  });

  it('encodes path parameters when urlEncodeParameters is true', async () => {
    expect(await generateGetPet({ urlEncodeParameters: true })).toContain(
      'const url = `/pets/${encodeURIComponent(String(petId))}`',
    );
    expect(
      await generateGetPet({
        urlEncodeParameters: true,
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
    ).toContain('url: `/pets/${encodeURIComponent(String(petId))}`');
  });

  it('skips allowReserved path parameters', async () => {
    expect(
      await generateGetPet({ urlEncodeParameters: true, allowReserved: true }),
    ).not.toContain('encodeURIComponent');
  });

  it('leaves the route unchanged when urlEncodeParameters is false', async () => {
    const implementation = await generateGetPet({ urlEncodeParameters: false });
    expect(implementation).toContain('const url = `/pets/${petId}`');
    expect(implementation).not.toContain('encodeURIComponent');
  });
});

describe('generateSolidStart — deepObject query parameters', () => {
  it('generates bracket notation for a style:deepObject query param', async () => {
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

    const implementation = await generateImplementation(verbOptions, options);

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

  it('does NOT generate deepObjectEntries when there are no deepObject params', async () => {
    const parameters = [
      { name: 'limit', in: 'query', schema: { type: 'string' } },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('deepObjectEntries');
  });

  it('does NOT generate deepObject logic for a plain object param without style:deepObject', async () => {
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

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('deepObjectParameters');
    expect(implementation).toContain('normalizedParams.append(key');
  });

  it('handles mixed deepObject and scalar params', async () => {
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

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).toContain('deepObjectEntries.push(');
    // scalar fallback still present for `limit`
    expect(implementation).toContain("value === null ? 'null' : String(value)");
  });

  it('handles mixed deepObject and exploded array params', async () => {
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

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["tags"]');
    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    // both branches handle all params, so no scalar fallback
    expect(implementation).not.toContain(
      "value === null ? 'null' : String(value)",
    );
  });

  it('picks up a deepObject param defined at the path-item level', async () => {
    const context = makeContextWithPathParams([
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
    ]);
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(context);

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).toContain('deepObjectEntries.push(');
  });

  it('handles multiple deepObject params', async () => {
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

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('"scope"');
    expect(implementation).toContain('"filter"');
    expect(implementation).toContain('deepObjectEntries.push(');
  });

  it('generates toISOString() for deepObject properties with date-time format when useDates is true', async () => {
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

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).toContain(
      'subValue instanceof Date ? subValue.toISOString()',
    );
  });

  it('does NOT generate toISOString() for deepObject when useDates is false', async () => {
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

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const deepObjectParameters = ["scope"]');
    expect(implementation).not.toContain(
      'subValue instanceof Date ? subValue.toISOString()',
    );
  });

  it.each(['valibot', 'effect'] as const)(
    'keeps date params as strings with %s schemas',
    async (type) => {
      const parameters = [
        {
          name: 'since',
          in: 'query',
          schema: { type: 'string', format: 'date-time' },
        },
      ];
      const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
      const context = makeContext(parameters, true);
      context.output.schemas = {
        path: './model',
        type,
      } as typeof context.output.schemas;
      const implementation = await generateImplementation(
        verbOptions,
        makeOptions(context),
      );

      expect(implementation).not.toContain('instanceof Date');
    },
  );
});

describe('generateSolidStart — date-time format on array items (useDates)', () => {
  it('generates toISOString() for an exploded array<date-time> param', async () => {
    const parameters = [
      {
        name: 'dates',
        in: 'query',
        explode: true,
        schema: {
          type: 'array',
          items: { type: 'string', format: 'date-time' },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, true));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["dates"]');
    expect(implementation).toContain('v instanceof Date ? v.toISOString()');
  });

  it('does NOT generate toISOString() for exploded array<date-time> when useDates is false', async () => {
    const parameters = [
      {
        name: 'dates',
        in: 'query',
        explode: true,
        schema: {
          type: 'array',
          items: { type: 'string', format: 'date-time' },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, false));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["dates"]');
    expect(implementation).not.toContain('v instanceof Date ? v.toISOString()');
  });

  it('generates toISOString() for a scalar date-time param (existing behaviour unchanged)', async () => {
    const parameters = [
      {
        name: 'since',
        in: 'query',
        schema: { type: 'string', format: 'date-time' },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, true));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain(
      'value instanceof Date ? value.toISOString()',
    );
    expect(implementation).not.toContain('const explodeParameters');
  });

  it('generates toISOString() inside the map callback for a non-exploded array<date-time> param when useDates is true', async () => {
    const parameters = [
      {
        name: 'dates',
        in: 'query',
        explode: false,
        schema: {
          type: 'array',
          items: { type: 'string', format: 'date-time' },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, true));

    const implementation = await generateImplementation(verbOptions, options);

    // No explode path — array is comma-joined via the normal params implementation
    expect(implementation).not.toContain('const explodeParameters');
    // The map callback must use toISOString() for Date values
    expect(implementation).toContain('v instanceof Date ? v.toISOString()');
  });

  it('does NOT generate toISOString() in the map callback for a non-exploded array<date-time> param when useDates is false', async () => {
    const parameters = [
      {
        name: 'dates',
        in: 'query',
        explode: false,
        schema: {
          type: 'array',
          items: { type: 'string', format: 'date-time' },
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, false));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('const explodeParameters');
    expect(implementation).not.toContain('v instanceof Date ? v.toISOString()');
  });

  it('generates toISOString() for a nullable date-time param written as anyOf', async () => {
    const parameters = [
      {
        name: 'since',
        in: 'query',
        schema: {
          anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, true));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain(
      'value instanceof Date ? value.toISOString()',
    );
  });

  it('generates toISOString() for an exploded nullable array<date-time> param written as anyOf', async () => {
    const parameters = [
      {
        name: 'dates',
        in: 'query',
        schema: {
          anyOf: [
            { type: 'array', items: { type: 'string', format: 'date-time' } },
            { type: 'null' },
          ],
        },
      },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, true));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).toContain('const explodeParameters = ["dates"]');
    expect(implementation).toContain('v instanceof Date ? v.toISOString()');
    // `null` is not an array, so only the plain fallback can write it
    expect(implementation).toContain("value === null ? 'null'");
  });

  it('does NOT generate toISOString() for query values when only a path param is date-time', async () => {
    const parameters = [
      {
        name: 'day',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'date-time' },
      },
      { name: 'limit', in: 'query', schema: { type: 'integer' } },
    ];
    const verbOptions = makeVerbOptions({ queryParams: STUB_QUERY_PARAMS });
    const options = makeOptions(makeContext(parameters, true));

    const implementation = await generateImplementation(verbOptions, options);

    expect(implementation).not.toContain('instanceof Date');
  });
});

describe('generateSolidStartHeader namespace collision', () => {
  const verbImporting = (
    tags: string[],
    importNames: string[],
  ): GeneratorVerbOptions => {
    return makeVerbOptions({
      tags,
      response: {
        definition: { success: 'Pet[]', errors: '' },
        contentTypes: ['application/json'],
        imports: importNames.map((name) => ({ name })),
      },
    });
  };

  const namespaceFor = (
    title: string,
    verbOptions: Record<string, GeneratorVerbOptions>,
    tag?: string,
  ) => {
    const header = generateSolidStartHeader({
      title,
      isRequestOptions: false,
      isMutator: false,
      isGlobalMutator: false,
      provideIn: false,
      hasAwaitedType: false,
      output: createTestContextSpec().output,
      verbOptions,
      tag,
      clientImplementation: '',
    });
    const source = typeof header === 'string' ? header : header.implementation;
    return /export const (\w+) = \{/.exec(source)?.[1];
  };

  it('keeps the plain tag name when nothing in the file collides', () => {
    expect(
      namespaceFor(
        'Pets',
        { listPets: verbImporting(['pets'], ['Pet']) },
        'pets',
      ),
    ).toBe('Pets');
  });

  it('suffixes when this file imports a schema of the same name', () => {
    expect(
      namespaceFor(
        'Pets',
        { listPets: verbImporting(['pets'], ['Pets']) },
        'pets',
      ),
    ).toBe('PetsApi');
  });

  it('does not suffix when only another tag imports the colliding name', () => {
    expect(
      namespaceFor(
        'Health',
        {
          healthCheck: verbImporting(['health'], []),
          listPets: verbImporting(['pets'], ['Health']),
        },
        'health',
      ),
    ).toBe('Health');
  });

  it('escalates past a suffixed name that is also taken', () => {
    expect(
      namespaceFor(
        'Pets',
        { listPets: verbImporting(['pets'], ['Pets', 'PetsApi']) },
        'pets',
      ),
    ).toBe('PetsApi2');
  });

  it('scans every operation when there is no tag bucket (single-file mode)', () => {
    expect(
      namespaceFor('Pets', { listPets: verbImporting([], ['Pets']) }),
    ).toBe('PetsApi');
  });
});

// The browser sets the multipart Content-Type itself, because only it knows
// the boundary. Media type names are case-insensitive (RFC 9110 §8.3.1), so
// a mixed-case declaration must not set it either (#4369).
describe('generateSolidStart — multipart Content-Type', () => {
  it('leaves the Content-Type of a mixed-case multipart body to the browser', async () => {
    const verbOptions = makeVerbOptions({
      verb: Verbs.POST,
      mutator: {
        name: 'customInstance',
        path: './custom-instance.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: true,
        hasThirdArg: false,
        isHook: false,
      },
      body: {
        definition: 'SubmitDataBody',
        implementation: 'submitDataBody: SubmitDataBody',
        contentType: 'Multipart/Form-Data',
        isOptional: false,
      },
    });

    const implementation = await generateImplementation(
      verbOptions,
      makeOptions(makeContext()),
    );

    expect(implementation).not.toContain("'Content-Type'");
  });
});

const requestHeadersDeclaration = (implementation: string) =>
  /const requestHeaders.+;$/m
    .exec(implementation)?.[0]
    .replace(': Record<string, string>', '');

describe('generateSolidStart — form bodies', () => {
  const headerParams = {
    schema: {
      name: 'CreatePetHeaders',
      model: 'export type CreatePetHeaders = { [key: string]: string }',
      imports: [],
    },
    deps: [],
    isOptional: true,
  } satisfies NonNullable<GeneratorVerbOptions['headers']>;

  const generateCreatePet = (
    body: Partial<GeneratorVerbOptions['body']>,
    {
      formUrlEncoded = false,
      headers,
    }: {
      formUrlEncoded?: boolean;
      headers?: GeneratorVerbOptions['headers'];
    } = {},
  ) =>
    generateImplementation(
      makeVerbOptions({
        verb: Verbs.POST,
        operationId: 'createPet',
        operationName: 'createPet',
        headers,
        body: {
          definition: 'CreatePetBody',
          implementation: 'createPetBody',
          isOptional: false,
          ...body,
        },
        override: { formUrlEncoded },
      }),
      makeOptions(makeContext()),
    );

  it('sends the FormData it builds and leaves the Content-Type to the browser', async () => {
    const implementation = await generateCreatePet({
      contentType: 'multipart/form-data',
      formData: 'const formData = new FormData();\n',
    });

    expect(implementation).toContain('body: formData');
    expect(implementation).toContain('headers: {}');
    expect(implementation).not.toContain('JSON.stringify');
    expect(implementation).not.toContain("'Content-Type'");
  });

  it('drops a caller Content-Type header from a multipart request', async () => {
    const implementation = await generateCreatePet(
      {
        contentType: 'multipart/form-data',
        formData: 'const formData = new FormData();\n',
      },
      { headers: headerParams },
    );

    expect(implementation).toContain(
      "headers: Object.fromEntries(Object.entries(requestHeaders).filter(([key]) => key.toLowerCase() !== 'content-type'))",
    );
  });

  it('sends no body when an optional form body is omitted', async () => {
    const implementation = await generateCreatePet({
      contentType: 'multipart/form-data',
      formData: 'const formData = new FormData();\n',
      isOptional: true,
    });

    expect(implementation).toContain(
      'const formData = createPetBody === undefined ? undefined : (() => {',
    );
    expect(implementation).toContain('body: formData');
  });

  it('sends the URLSearchParams it builds with the declared Content-Type', async () => {
    const implementation = await generateCreatePet(
      {
        contentType: 'application/x-www-form-urlencoded',
        formUrlEncoded: 'const formUrlEncoded = new URLSearchParams();\n',
      },
      { formUrlEncoded: true },
    );

    expect(implementation).toContain('body: formUrlEncoded');
    expect(implementation).toContain(
      "'Content-Type': 'application/x-www-form-urlencoded'",
    );
    expect(implementation).not.toContain('JSON.stringify');
  });

  it('converts the bigints of a JSON body to numbers with useBigInt', async () => {
    const context = makeContext();
    context.output.override.useBigInt = true;
    const implementation = await generateImplementation(
      makeVerbOptions({
        verb: Verbs.POST,
        body: {
          definition: 'CreatePetBody',
          implementation: 'createPetBody',
          contentType: 'application/json',
          isOptional: false,
        },
      }),
      makeOptions(context),
    );

    expect(implementation).toContain(
      "body: JSON.stringify(createPetBody, (_key, v: unknown) => typeof v === 'bigint' ? globalThis.Number(v) : v)",
    );
  });

  it('keeps sending a JSON body as JSON', async () => {
    const implementation = await generateCreatePet({
      contentType: 'application/json',
    });

    expect(implementation).toContain('body: JSON.stringify(createPetBody)');
    expect(implementation).toContain(
      "headers: { 'Content-Type': 'application/json' }",
    );
  });

  it.each([
    ['application/octet-stream', 'Blob', true],
    ['text/plain', 'string', false],
    ['text/csv;charset=utf-8', 'string', false],
    ['application/xml', 'string', false],
  ])(
    'sends a %s body as it is with its own Content-Type',
    async (contentType, definition, isBlob) => {
      const implementation = await generateCreatePet({
        contentType,
        definition,
        isBlob,
      });

      expect(implementation).toContain('body: createPetBody');
      expect(implementation).toContain(
        `headers: { 'Content-Type': '${contentType}' }`,
      );
      expect(implementation).not.toContain('JSON.stringify');
    },
  );

  it('sends a body that is binary for some media types as a Blob or as JSON', async () => {
    const body = {
      contentType: '',
      definition: 'CreatePetBodyOne | Blob',
      isBlob: true,
      nonBlobBody: {
        contentType: 'application/json',
        definition: 'CreatePetBodyOne',
      },
    };
    const contentType =
      "createPetBody instanceof Blob ? {} : { 'Content-Type': 'application/json' }";

    const implementation = await generateCreatePet(body);

    expect(implementation).toContain(
      'body: createPetBody instanceof Blob ? createPetBody : JSON.stringify(createPetBody)',
    );
    expect(implementation).toContain(`headers: ${contentType}`);
    expect(await generateCreatePet(body, { headers: headerParams })).toContain(
      `{ ...(${contentType}), ...requestHeaders }`,
    );
  });

  it('names the JSON type of a body that is binary for some media types', async () => {
    const implementation = await generateCreatePet({
      contentType: '',
      definition: 'CreatePetBodyOne | Blob',
      isBlob: true,
      nonBlobBody: {
        contentType: 'application/vnd.api+json',
        definition: 'CreatePetBodyOne',
      },
    });

    expect(implementation).toContain(
      "headers: createPetBody instanceof Blob ? {} : { 'Content-Type': 'application/vnd.api+json' }",
    );
  });

  it('sends a text as it is when a body can be text, JSON or binary', async () => {
    const implementation = await generateCreatePet({
      contentType: '',
      definition: 'CreatePetBodyOne | string | Blob',
      isBlob: true,
      nonBlobBody: {
        contentType: '',
        definition: 'CreatePetBodyOne | string',
        rawString: true,
      },
    });

    expect(implementation).toContain(
      "body: createPetBody instanceof Blob || typeof createPetBody === 'string' ? createPetBody : JSON.stringify(createPetBody)",
    );
    expect(implementation).toContain(
      "headers: createPetBody instanceof Blob || typeof createPetBody === 'string' ? {} : { 'Content-Type': 'application/json' }",
    );
  });

  it('defaults to the Content-Type of a raw body when header params are present', async () => {
    const implementation = await generateCreatePet(
      {
        contentType: 'application/octet-stream',
        definition: 'Blob',
        isBlob: true,
      },
      { headers: headerParams },
    );

    expect(implementation).toContain(
      "{ 'Content-Type': 'application/octet-stream', ...requestHeaders }",
    );
  });

  // A named schema can be a string, such as an XML payload, or an object
  it.each(['application/xml', 'text/plain'])(
    'encodes a %s body with a named schema only when it is not a string',
    async (contentType) => {
      const implementation = await generateCreatePet({ contentType });

      expect(implementation).toContain(
        "body: typeof createPetBody === 'string' ? createPetBody : JSON.stringify(createPetBody)",
      );
      expect(implementation).toContain(
        `headers: { 'Content-Type': '${contentType}' }`,
      );
    },
  );

  it('encodes a string body of a JSON text media type as JSON', async () => {
    const implementation = await generateCreatePet({
      contentType: 'text/json',
      definition: 'string',
    });

    expect(implementation).toContain('body: JSON.stringify(createPetBody)');
    expect(implementation).toContain(
      "headers: { 'Content-Type': 'application/json' }",
    );
  });

  const urlEncodedBody = {
    contentType: 'application/x-www-form-urlencoded',
    formUrlEncoded: 'const formUrlEncoded = new URLSearchParams();\n',
  };

  it.each([
    ['JSON', {}, { 'X-Trace': 't' }, 'application/json'],
    [
      'JSON',
      {},
      { 'Content-Type': 'application/merge-patch+json' },
      'application/merge-patch+json',
    ],
    [
      'JSON',
      {},
      { 'content-type': 'application/merge-patch+json' },
      'application/merge-patch+json',
    ],
    [
      'url-encoded',
      urlEncodedBody,
      { 'content-type': 'application/json' },
      'application/x-www-form-urlencoded',
    ],
  ])(
    'resolves the Content-Type of a %s body with caller headers %o',
    async (_kind, formBody, callerHeaders, contentType) => {
      const implementation = await generateCreatePet(
        { contentType: 'application/json', ...formBody },
        { formUrlEncoded: 'formUrlEncoded' in formBody, headers: headerParams },
      );
      const headersExpression = /headers: (.+),$/m.exec(implementation)?.[1];

      expect(
        new Headers(
          runInNewContext(
            `${requestHeadersDeclaration(implementation)} (${headersExpression})`,
            { headers: callerHeaders },
          ) as Record<string, string>,
        ).get('content-type'),
      ).toBe(contentType);
    },
  );

  it('sends typed header parameters as strings and skips unset ones', async () => {
    const implementation = await generateCreatePet(
      { contentType: 'application/json' },
      { headers: headerParams },
    );

    expect(
      runInNewContext(
        `${requestHeadersDeclaration(implementation)} requestHeaders`,
        {
          headers: {
            'X-Tenant-Id': 42,
            'X-Dry-Run': false,
            'X-Tags': ['a', 'b'],
            'X-Trace': undefined,
          },
        },
      ),
    ).toEqual({ 'X-Tenant-Id': '42', 'X-Dry-Run': 'false', 'X-Tags': 'a,b' });
  });
});

describe('generateSolidStart — Content-Type header escaping', () => {
  it('escapes single quotes in the request body media type key', async () => {
    const verbOptions = makeVerbOptions({
      verb: Verbs.POST,
      mutator: {
        name: 'customInstance',
        path: './custom-instance.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: true,
        hasThirdArg: false,
        isHook: false,
      },
      body: {
        definition: 'SubmitDataBody',
        implementation: 'submitDataBody: SubmitDataBody',
        contentType: "application/json', 'X-Evil': 'injected",
        isOptional: false,
      },
    });

    const implementation = await generateImplementation(
      verbOptions,
      makeOptions(makeContext()),
    );

    expect(implementation).toContain(
      String.raw`'Content-Type': 'application/json\', \'X-Evil\': \'injected'`,
    );
    expect(implementation).not.toContain("'X-Evil': 'injected'");
  });
});

describe('generateSolidStart — mutator body type', () => {
  const generateCreatePet = (definition: string, petIdType = 'PetStatus') =>
    generateImplementation(
      makeVerbOptions({
        verb: Verbs.POST,
        operationId: 'createPet',
        operationName: 'createPet',
        mutator: {
          name: 'customInstance',
          path: './custom-instance',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
          bodyTypeName: 'BodyType',
        },
        body: {
          ...makeVerbOptions().body,
          definition,
          implementation: 'pet',
          isOptional: false,
        },
        props: [
          {
            name: 'petId',
            definition: `petId: ${petIdType}`,
            implementation: `petId: ${petIdType}`,
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'pet',
            definition: `pet: ${definition}`,
            implementation: `pet: ${definition}`,
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
      }),
      makeOptions(makeContextWithPathParams()),
    );

  it.each([['Pet'], ['Pet[]'], ['Pet | Cat'], ["'$1' | 'b'"], ["'$&'"]])(
    'wraps a %s body in the mutator BodyType envelope',
    async (definition) => {
      expect(await generateCreatePet(definition)).toContain(
        `(petId: PetStatus,\n    pet: BodyType<${definition}>,)`,
      );
    },
  );

  it('wraps the body rather than a path param of the same type', async () => {
    expect(await generateCreatePet('PetStatus', 'PetStatus')).toContain(
      `(petId: PetStatus,\n    pet: BodyType<PetStatus>,)`,
    );
  });
});

describe('formatType query values', () => {
  it('builds the query from an encoded copy of the params', async () => {
    const verbOptions = makeVerbOptions({
      queryParams: {
        ...STUB_QUERY_PARAMS,
        formatTypeEncoding: {
          statements: ['encodedParams.after = toIso(encodedParams.after);'],
        },
      },
    });
    const implementation = await generateImplementation(
      verbOptions,
      makeOptions(
        makeContext([
          { name: 'after', in: 'query', schema: { type: 'string' } },
        ]),
      ),
    );

    expect(implementation).toContain(
      'encodedParams.after = toIso(encodedParams.after);',
    );
    expect(implementation).toContain(
      'Object.entries(encodedParams).forEach(([key, value]) => {',
    );
  });
});

describe('formatType form bodies', () => {
  it('sends the form body that encodes a mapped value', async () => {
    const context = makeContext();
    context.output.override.formatType = {
      'date-time': { type: 'Dayjs', encode: 'toIso' },
    };
    const verbOptions = makeVerbOptions({
      verb: Verbs.POST,
      operationName: 'addReminders',
      body: {
        originalSchema: {
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: {
                  note: { type: 'string' },
                  remindAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        contentType: 'multipart/form-data',
        definition: 'AddRemindersBody',
        implementation: 'addRemindersBody',
        formData:
          'const formData = new FormData();\nformData.append(`remindAt`, toIso(addRemindersBody.remindAt));\n',
      },
    });

    const implementation = await generateImplementation(
      verbOptions,
      makeOptions(context),
    );

    expect(implementation).toContain(
      'formData.append(`remindAt`, toIso(addRemindersBody.remindAt));',
    );
    expect(implementation).toContain('body: formData');
  });
});

describe('generateSolidStart — response body parsing', () => {
  const generate = (
    response: NonNullable<
      Parameters<typeof createTestGeneratorVerbOptions>[0]
    >['response'],
  ) =>
    generateImplementation(
      makeVerbOptions({ response }),
      makeOptions(makeContext()),
    );

  it('reads the body as text so an empty body is not parsed as JSON', async () => {
    const implementation = await generate({
      definition: { success: 'Pet[]', errors: '' },
      contentTypes: ['application/json'],
      types: {
        success: [
          { key: '200', value: 'Pet[]', contentType: 'application/json' },
        ],
      },
    });

    expect(implementation).toContain(
      'const responseBody = [204, 205, 304].includes(response.status) ? null : await response.text();',
    );
    expect(implementation).toContain(
      'return (responseBody ? JSON.parse(responseBody) : undefined) as Pet[];',
    );
    expect(implementation).not.toContain('response.json()');
  });

  it('returns undefined for a response without content', async () => {
    const implementation = await generate({
      definition: { success: 'void', errors: '' },
      contentTypes: [],
      types: { success: [{ key: '204', value: 'void', contentType: '' }] },
    });

    expect(implementation).toContain(
      'return (responseBody ? JSON.parse(responseBody) : undefined) as void;',
    );
  });

  it('returns a text response as it is', async () => {
    const implementation = await generate({
      definition: { success: 'string', errors: '' },
      contentTypes: ['text/plain'],
      types: {
        success: [{ key: '200', value: 'string', contentType: 'text/plain' }],
      },
    });

    expect(implementation).toContain(
      'return (responseBody ? responseBody : undefined) as string;',
    );
    expect(implementation).not.toContain('JSON.parse');
  });

  it.each(['Tick', '(number | string | boolean)[]'])(
    'asserts the text of an event stream to its item type %s (#5005)',
    async (value) => {
      const implementation = await generate({
        definition: { success: value, errors: '' },
        contentTypes: ['text/event-stream'],
        types: {
          success: [{ key: '200', value, contentType: 'text/event-stream' }],
        },
      });

      expect(implementation).toContain(
        `return (responseBody ? responseBody : undefined) as unknown as ${value};`,
      );
    },
  );

  it('parses JSON by the response Content-Type when text is also possible', async () => {
    const implementation = await generate({
      definition: { success: 'Pet | string', errors: '' },
      contentTypes: ['application/json', 'text/plain'],
      types: {
        success: [
          { key: '200', value: 'Pet', contentType: 'application/json' },
          { key: '200', value: 'string', contentType: 'text/plain' },
        ],
      },
    });

    expect(implementation).toContain(
      "return (responseBody ? response.headers.get('content-type')?.toLowerCase().includes('json') ? JSON.parse(responseBody) : responseBody : undefined) as Pet | string;",
    );
  });

  it('returns a binary response as a Blob', async () => {
    const implementation = await generate({
      definition: { success: 'Blob', errors: '' },
      contentTypes: ['application/octet-stream'],
      isBlob: true,
      types: {
        success: [
          {
            key: '200',
            value: 'Blob',
            contentType: 'application/octet-stream',
          },
        ],
      },
    });

    expect(implementation).toContain(
      'return response.blob() as Promise<Blob>;',
    );
    expect(implementation).not.toContain('response.text()');
  });

  it('returns undefined for an empty response when a binary one is also possible', async () => {
    const implementation = await generate({
      definition: { success: 'Blob | void', errors: '' },
      contentTypes: ['application/octet-stream'],
      isBlob: true,
      types: {
        success: [
          {
            key: '200',
            value: 'Blob',
            contentType: 'application/octet-stream',
          },
          { key: '204', value: 'void', contentType: '' },
        ],
      },
    });

    const noContent = implementation.indexOf(
      'if ([204, 205, 304].includes(response.status)) {',
    );
    expect(noContent).toBeGreaterThan(-1);
    expect(implementation).toContain(
      'return undefined as unknown as Blob | void;',
    );
    expect(noContent).toBeLessThan(implementation.indexOf('response.blob()'));
  });

  it('parses a JSON response when a binary one is also possible', async () => {
    const implementation = await generate({
      definition: { success: 'Pet | Blob', errors: '' },
      contentTypes: ['application/json', 'application/octet-stream'],
      isBlob: true,
      types: {
        success: [
          { key: '200', value: 'Pet', contentType: 'application/json' },
          {
            key: '200',
            value: 'Blob',
            contentType: 'application/octet-stream',
          },
        ],
      },
    });

    expect(implementation).toContain(
      "if (!(response.headers.get('content-type')?.toLowerCase().includes('json'))) {",
    );
    expect(implementation).toContain(
      'return (responseBody ? JSON.parse(responseBody) : undefined) as Pet | Blob;',
    );
  });

  it('reads a text response as text when a binary one is also possible', async () => {
    const implementation = await generate({
      definition: { success: 'string | Blob', errors: '' },
      contentTypes: ['text/plain', 'application/octet-stream'],
      isBlob: true,
      types: {
        success: [
          { key: '200', value: 'string', contentType: 'text/plain' },
          {
            key: '200',
            value: 'Blob',
            contentType: 'application/octet-stream',
          },
        ],
      },
    });

    expect(implementation).toContain(
      "if (!(response.headers.get('content-type')?.toLowerCase().startsWith('text/'))) {",
    );
    expect(implementation).toContain(
      'return (responseBody ? responseBody : undefined) as unknown as string | Blob;',
    );
  });

  // `x-codegen-request-body-name: body` names the request body parameter `body`
  it('does not redeclare a request body parameter named body', async () => {
    const implementation = await generateImplementation(
      makeVerbOptions({
        verb: Verbs.POST,
        body: {
          definition: 'Pet',
          implementation: 'body',
          contentType: 'application/json',
          isOptional: false,
        },
      }),
      makeOptions(makeContext()),
    );

    expect(implementation).toContain('body: JSON.stringify(body)');
    expect(implementation).not.toContain('const body =');
  });
});
