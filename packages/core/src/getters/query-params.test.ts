import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import {
  EnumGeneration,
  type OpenApiParameterObject,
  type OpenApiSchemaObject,
} from '../types';
import { getParameters } from './parameters';
import { getQueryParams } from './query-params';

// Fully-typed context via the shared factory — no unsafe cast, so missing
// or renamed fields surface at compile time if getQueryParams starts
// reading additional context. `Filter` backs the $ref test cases below.
const context = createTestContextSpec({
  spec: {
    components: {
      schemas: {
        Filter: {
          type: 'object',
          properties: { field: { type: 'string' } },
        },
        Flag: { type: 'boolean' },
      },
    },
  },
  override: {
    useDates: true,
    components: {
      schemas: {
        prefix: '',
        itemPrefix: '',
        suffix: 'Dto',
        itemSuffix: 'Item',
      },
      responses: { prefix: '', suffix: 'Response' },
      parameters: { prefix: '', suffix: 'Params' },
      requestBodies: { prefix: '', suffix: 'Body' },
    },
  },
});

const queryParams: {
  parameter: OpenApiParameterObject;
  optional: boolean;
}[] = [
  {
    parameter: {
      name: 'queryParamWithSchemaNotRequired',
      in: 'query',
      schema: {
        type: 'string',
      },
      required: false,
    },
    optional: true,
  },
  {
    parameter: {
      name: 'queryParamWithSchemaRequired',
      in: 'query',
      schema: {
        type: 'string',
      },
      required: true,
    },
    optional: false,
  },
  {
    parameter: {
      name: 'queryParamWithSchemaDefaultValue',
      in: 'query',
      schema: {
        default: 'defaultValue',
        type: 'string',
      },
    },
    optional: true,
  },
  {
    parameter: {
      name: 'queryParamWithContentNotRequired',
      in: 'query',
      content: {
        'application/json': {
          schema: {
            type: 'string',
          },
        },
      },
      required: false,
    },
    optional: true,
  },
  {
    parameter: {
      name: 'queryParamWithContentRequired',
      in: 'query',
      content: {
        'application/json': {
          schema: {
            type: 'string',
          },
        },
      },
      required: true,
    },
    optional: false,
  },
  {
    parameter: {
      name: 'queryParamWithContentDefaultValue',
      in: 'query',
      content: {
        'application/json': {
          schema: {
            default: 'defaultValue',
            type: 'string',
          },
        },
      },
      required: true,
    },
    optional: true,
  },
];

describe('getQueryParams getter', () => {
  for (const { parameter, optional } of queryParams) {
    it(`${parameter.name} should${optional ? ' ' : ' NOT '}be optional`, () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter,
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.schema.model.trim()).toBe(
        `export type Params = {\n  ${parameter.name}${
          optional ? '?' : ''
        }: string;\n};`,
      );
    });
  }

  it('uses x-enum-varnames on the parameter itself for primitive enums (post Swagger 2 upgrade)', () => {
    // After Swagger 2 → OAS 3 upgrade, primitive enum params end up with
    // `schema` holding the type/enum but `x-enum-varnames` left at the
    // parameter level.
    const constContext = createTestContextSpec({
      override: {
        enumGenerationType: EnumGeneration.CONST,
      },
    });

    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'sortBy',
            in: 'query',
            schema: {
              type: 'integer',
              enum: [0, 1, 2],
            },
            'x-enum-varnames': [
              'SORT_BY_UNSPECIFIED',
              'SORT_BY_START',
              'SORT_BY_END',
            ],
          },
          imports: [],
        },
      ],
      operationName: 'list',
      context: constContext,
    });

    const enumDep = result?.deps[0];
    expect(enumDep?.model).toContain('SORT_BY_UNSPECIFIED: 0');
    expect(enumDep?.model).toContain('SORT_BY_START: 1');
    expect(enumDep?.model).toContain('SORT_BY_END: 2');
    expect(enumDep?.model).not.toContain('NUMBER_');
  });

  // Media type names are case-insensitive (RFC 9110 §8.3.1), so a
  // content-based parameter declared as `APPLICATION/JSON` has a schema (#4369).
  it('reads the schema of a content-based parameter declared in uppercase', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'filter',
            in: 'query',
            content: { 'APPLICATION/JSON': { schema: { type: 'string' } } },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });

    expect(result?.schema.model.trim()).toBe(
      'export type Params = {\n  filter?: string;\n};',
    );
  });

  it('queryParamWithDescription should be documented', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'queryParamWithDescription',
            in: 'query',
            description: 'Parameter description.',
            schema: {
              type: 'string',
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });
    expect(result?.schema.model.trim()).toBe(
      [
        'export type Params = {',
        '  /** Parameter description. */',
        '  queryParamWithDescription?: string;',
        '};',
      ].join('\n'),
    );
  });

  it('renders multi-line query param docs indented like schema properties (issue #4385)', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'limit',
            in: 'query',
            description: 'How many items to return.',
            schema: {
              type: 'integer',
              minimum: 1,
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });
    expect(result?.schema.model.trim()).toBe(
      [
        'export type Params = {',
        '  /**',
        '   * How many items to return.',
        '   * @minimum 1',
        '   */',
        '  limit?: number;',
        '};',
      ].join('\n'),
    );
  });

  it('does not import schemas used only behind reusable parameter aliases (issue #4057)', () => {
    const whereItem = {
      type: 'object',
      properties: {
        attribute: { type: 'string' },
        value: { type: 'string' },
      },
    } as const;
    const whereParameter: OpenApiParameterObject = {
      name: 'where',
      in: 'query',
      description: 'Complex filtering criteria',
      style: 'deepObject',
      explode: true,
      schema: { $ref: '#/components/schemas/WhereItem' },
    };
    const reusableParameterContext = createTestContextSpec({
      spec: {
        components: {
          parameters: { Where: whereParameter },
          schemas: { WhereItem: whereItem },
        },
      },
      override: {
        components: {
          schemas: {
            prefix: '',
            itemPrefix: '',
            suffix: '',
            itemSuffix: '',
          },
          responses: { prefix: '', suffix: '' },
          parameters: { prefix: '', suffix: 'Parameter' },
          requestBodies: { prefix: '', suffix: '' },
        },
      },
    });
    const parameters = getParameters({
      parameters: [{ $ref: '#/components/parameters/Where' }],
      context: reusableParameterContext,
    });

    const result = getQueryParams({
      queryParams: parameters.query,
      operationName: 'getItems',
      context: reusableParameterContext,
    });

    expect(result?.schema.imports).toEqual([
      { name: 'WhereParameter', schemaName: 'Where' },
    ]);
    expect(result?.schema.model.trim()).toBe(
      [
        'export type GetItemsParams = {',
        '  /** Complex filtering criteria */',
        '  where?: WhereParameter;',
        '};',
      ].join('\n'),
    );
  });

  it('queryParam with anyOf and null should be nullable and optional', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'affiliations',
            in: 'query',
            required: false,
            schema: {
              anyOf: [
                {
                  format: 'uuid',
                  type: 'string',
                },
                {
                  type: 'null',
                },
              ],
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });

    expect(result?.schema.model.trim()).toBe(
      `export type Params = {\n  affiliations?: string | null;\n};`,
    );
  });

  // OpenAPI 3.1 lets users express a nullable enum either as
  // `{type: ['string','null'], enum: [...]}` (already extracted) or as
  // `anyOf: [{enum: [...]}, {type: 'null'}]`. Both spellings should produce
  // a named parameter type. See issue #2710.
  it('queryParam with anyOf containing enum and null extracts a named nullable enum type', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'status',
            in: 'query',
            required: false,
            schema: {
              anyOf: [{ enum: ['new', 'in_progress'] }, { type: 'null' }],
              title: 'Status',
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });

    expect(result?.schema.model.trim()).toBe(
      `export type Params = {\n  status?: Status;\n};`,
    );

    const statusEnum = result?.deps.find((schema) => schema.name === 'Status');
    expect(statusEnum).toBeDefined();
    expect(statusEnum?.model).toContain(`'new' | 'in_progress' | null`);
  });

  // Under enumGenerationType: 'const', getEnum's stripNullUnion handling moves
  // `| null` off the const body onto the type alias, producing the same
  // typeof+const pattern as a non-nullable enum. Pins that #2710's fix routes
  // through that same helper rather than emitting a broken `null: null` member.
  it('queryParam with anyOf [enum, null] under const enum mode emits typeof+const pattern', () => {
    const constContext = createTestContextSpec({
      override: {
        enumGenerationType: EnumGeneration.CONST,
      },
    });

    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'status',
            in: 'query',
            required: false,
            schema: {
              anyOf: [{ enum: ['new', 'in_progress'] }, { type: 'null' }],
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context: constContext,
    });

    expect(result?.schema.model.trim()).toBe(
      `export type Params = {\n  status?: Status;\n};`,
    );

    const statusEnum = result?.deps.find((schema) => schema.name === 'Status');
    expect(statusEnum).toBeDefined();
    expect(statusEnum?.model).toContain(
      `export type Status = typeof Status[keyof typeof Status] | null;`,
    );
    expect(statusEnum?.model).toContain(`export const Status = {`);
    // The const body must contain the enum members (not just the wrapper),
    // so we know the values made it across the nullable composition.
    expect(statusEnum?.model).toContain(`new:`);
    expect(statusEnum?.model).toContain(`in_progress:`);
    // The null variant must not leak into the const body as a `null: null`
    // member — that would emit invalid TypeScript.
    expect(statusEnum?.model).not.toContain('null: null');
  });

  // A native enum cannot hold `null`, so the reference carries it (#4203).
  it('queryParam with nullable enum under native enum mode keeps | null on the reference', () => {
    const enumContext = createTestContextSpec({
      override: {
        enumGenerationType: EnumGeneration.ENUM,
      },
    });

    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'status',
            in: 'query',
            required: false,
            schema: { type: ['string', 'null'], enum: ['new', null] },
          },
          imports: [],
        },
      ],
      operationName: '',
      context: enumContext,
    });

    expect(result?.schema.model.trim()).toBe(
      `export type Params = {\n  /** @nullable */\n  status?: Status | null;\n};`,
    );

    const statusEnum = result?.deps.find((schema) => schema.name === 'Status');
    expect(statusEnum?.model).toContain(`export enum Status {`);
    expect(statusEnum?.model).not.toContain('null');
  });

  // Parallel integration coverage for `oneOf`. Same processing path as anyOf
  // but worth pinning so future combine.ts refactors don't accidentally
  // narrow the fix.
  it('queryParam with oneOf containing enum and null extracts a named nullable enum type', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'priority',
            in: 'query',
            required: false,
            schema: {
              oneOf: [{ enum: ['low', 'high'] }, { type: 'null' }],
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });

    expect(result?.schema.model.trim()).toBe(
      `export type Params = {\n  priority?: Priority;\n};`,
    );

    const priorityEnum = result?.deps.find((s) => s.name === 'Priority');
    expect(priorityEnum).toBeDefined();
    expect(priorityEnum?.model).toContain(`'low' | 'high' | null`);
  });

  // Negative: a `$ref` enum branch should reuse the referenced component, not
  // be re-extracted as a parallel inline enum. Without the isRef guard in
  // combine.ts the caller would emit a nested `{Status: Status}` const.
  it('queryParam with anyOf [$ref enum, null] reuses the referenced type', () => {
    const refContext = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Status: {
              type: 'string',
              enum: ['new', 'in_progress'],
            },
          },
        },
      },
    });

    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'status',
            in: 'query',
            required: false,
            schema: {
              anyOf: [
                { $ref: '#/components/schemas/Status' },
                { type: 'null' },
              ],
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context: refContext,
    });

    // The param should reference the existing Status type (with null), not
    // a freshly extracted inline enum named after the parameter.
    expect(result?.schema.model.trim()).toBe(
      `export type Params = {\n  status?: Status | null;\n};`,
    );
    // No parameter-scoped enum should be emitted.
    expect(result?.deps.find((s) => s.name === 'Status')).toBeUndefined();
  });

  // Negative regression: anyOf with multiple non-null variants is a genuine
  // union, not a nullable enum, and must stay inlined. This guards the
  // #2710 fix from over-matching.
  it('queryParam with anyOf [enum, non-null scalar] stays inlined', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'status',
            in: 'query',
            required: false,
            schema: {
              anyOf: [{ enum: ['new', 'in_progress'] }, { type: 'string' }],
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });

    expect(result?.schema.model.trim()).toBe(
      `export type Params = {\n  status?: 'new' | 'in_progress' | string;\n};`,
    );
    // No named Status type should be emitted for this case.
    expect(result?.deps.find((s) => s.name === 'Status')).toBeUndefined();
  });

  it('tracks required nullable keys for downstream generators', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'requiredNullableParam',
            in: 'query',
            required: true,
            schema: {
              type: ['string', 'null'],
            },
          },
          imports: [],
        },
        {
          parameter: {
            name: 'optionalNullableParam',
            in: 'query',
            required: false,
            schema: {
              type: ['string', 'null'],
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });

    expect(result?.requiredNullableKeys).toEqual(['requiredNullableParam']);
  });

  it('tracks boolean keys for downstream generators', () => {
    const parameter = (name: string, schema: OpenApiSchemaObject) => ({
      parameter: { name, in: 'header' as const, required: true, schema },
      imports: [],
    });
    const result = getQueryParams({
      queryParams: [
        parameter('X-Boolean', { type: 'boolean' }),
        parameter('X-Nullable', { type: ['boolean', 'null'] }),
        parameter('X-Reference', { $ref: '#/components/schemas/Flag' }),
        parameter('X-String', { type: 'string' }),
      ],
      operationName: '',
      context,
    });

    expect(result?.booleanKeys).toEqual([
      'X-Boolean',
      'X-Nullable',
      'X-Reference',
    ]);
  });

  it('tracks required nullable keys when nullability comes from oneOf', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'requiredOneOfNullableParam',
            in: 'query',
            required: true,
            schema: {
              oneOf: [
                {
                  type: 'string',
                },
                {
                  type: 'null',
                },
              ],
            },
          },
          imports: [],
        },
      ],
      operationName: '',
      context,
    });

    expect(result?.requiredNullableKeys).toEqual([
      'requiredOneOfNullableParam',
    ]);
  });

  it('tracks raw query parameter names for downstream generators', () => {
    const result = getQueryParams({
      queryParams: [
        {
          parameter: {
            name: 'cursor',
            in: 'query',
            required: false,
            schema: {
              type: 'string',
            },
          },
          imports: [],
        },
        {
          parameter: {
            name: 'page-size',
            in: 'query',
            required: false,
            schema: {
              type: 'number',
            },
          },
          imports: [],
        },
      ],
      operationName: 'listPets',
      context,
    });

    expect(result?.paramNames).toEqual(['cursor', 'page-size']);
  });

  // Tracking non-primitive keys lets Angular generators preserve schema-
  // declared object/array-of-object params through the default filterParams
  // helper instead of silently dropping them. See issue #3326.
  describe('nonPrimitiveKeys (Angular passthrough)', () => {
    it('flags object-typed query params', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              schema: { type: 'object' },
            },
            imports: [],
          },
          {
            parameter: {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['filters']);
    });

    it('flags arrays of objects', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'items',
              in: 'query',
              required: false,
              schema: {
                type: 'array',
                items: { type: 'object' },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['items']);
    });

    it('flags nullable arrays of objects', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'items',
              in: 'query',
              required: false,
              schema: {
                type: ['array', 'null'],
                items: { type: 'object' },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['items']);
    });
    it('flags object via oneOf composition', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'either',
              in: 'query',
              required: false,
              schema: {
                oneOf: [{ type: 'string' }, { type: 'object' }],
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['either']);
    });

    it('flags type-less schemas with additionalProperties', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              schema: {
                additionalProperties: { type: 'string' },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['filters']);
    });
    it('omits the field when all params are primitive', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'id',
              in: 'query',
              required: true,
              schema: { type: 'string' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toBeUndefined();
    });

    it('flags arrays whose items are a $ref', () => {
      // `items` is a reference object, not an inline schema. It almost
      // always points at a component object and must survive the filter
      // (when a paramsSerializer is configured). See #3326.
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              schema: {
                type: 'array',
                items: { $ref: '#/components/schemas/Filter' },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['filters']);
    });

    it('flags arrays without an items schema', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              schema: {
                type: 'array',
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['filters']);
    });

    it('flags a $ref variant inside a composition', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'either',
              in: 'query',
              required: false,
              schema: {
                oneOf: [
                  { type: 'string' },
                  { $ref: '#/components/schemas/Filter' },
                ],
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toEqual(['either']);
    });

    it('does not flag arrays of primitives', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'tags',
              in: 'query',
              required: false,
              schema: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.nonPrimitiveKeys).toBeUndefined();
    });
  });

  // Derives the Angular object-serialization strategy (issue #3705) from a
  // query parameter's declared `style`/`explode`, per the OpenAPI spec
  // defaults (style: form, explode: true for form).
  describe('objectQueryParams (style/explode)', () => {
    it('defaults an object param with no style/explode to flatten (form + explode:true)', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'arg0',
              in: 'query',
              required: false,
              schema: {
                type: 'object',
                properties: {
                  itemReferences: { type: 'array', items: { type: 'string' } },
                  pageNumber: { type: 'integer' },
                },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toEqual([
        { key: 'arg0', strategy: 'flatten' },
      ]);
    });

    it('maps style:form + explode:false to comma', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              style: 'form',
              explode: false,
              schema: { type: 'object' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toEqual([
        { key: 'filters', strategy: 'comma' },
      ]);
    });

    it('maps style:deepObject to deepObject regardless of explode', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              style: 'deepObject',
              explode: false,
              schema: { type: 'object' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toEqual([
        { key: 'filters', strategy: 'deepObject' },
      ]);
    });

    it('honors an explicit explode:true with style:form as flatten', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              style: 'form',
              explode: true,
              schema: { type: 'object' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toEqual([
        { key: 'filters', strategy: 'flatten' },
      ]);
    });

    it('excludes arrays of objects (no style/explode object serialization defined for them)', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'items',
              in: 'query',
              required: false,
              schema: {
                type: 'array',
                items: { type: 'object' },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toBeUndefined();
      // Still tracked as non-primitive for the existing passthrough path.
      expect(result?.nonPrimitiveKeys).toEqual(['items']);
    });

    it('excludes primitive params', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'id',
              in: 'query',
              required: true,
              schema: { type: 'string' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toBeUndefined();
    });

    it('excludes content-based (application/json) object params', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toBeUndefined();
      expect(result?.jsonKeys).toEqual(['filters']);
    });

    it('aggregates multiple object params with mixed strategies alongside primitives', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'arg0',
              in: 'query',
              required: false,
              schema: { type: 'object' },
            },
            imports: [],
          },
          {
            parameter: {
              name: 'filters',
              in: 'query',
              required: false,
              style: 'deepObject',
              schema: { type: 'object' },
            },
            imports: [],
          },
          {
            parameter: {
              name: 'q',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
      });

      expect(result?.objectQueryParams).toEqual([
        { key: 'arg0', strategy: 'flatten' },
        { key: 'filters', strategy: 'deepObject' },
      ]);
    });
  });

  // Locks the contract that getParameters/issue-1879 fix relies on: when the
  // caller surfaces an import (i.e. the parameter resolved to a named
  // `#/components/parameters/*` slot), the type must be that import name, and
  // when it does not, the parameter's `schema` must be inlined as `string`.
  describe('parameter import handling', () => {
    it('renders the import name when a non-empty import is supplied', () => {
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'Content-Type',
              in: 'header',
              schema: { type: 'string' },
            },
            imports: [
              { name: 'ContentTypeHeader', schemaName: 'ContentTypeHeader' },
            ],
          },
        ],
        operationName: '',
        context,
        suffix: 'headers',
      });

      expect(result?.schema.model.trim()).toBe(
        `export type Headers = {\n  'Content-Type'?: ContentTypeHeader;\n};`,
      );
    });

    it('inlines the resolved schema as `string` when no import is surfaced (issue #1879)', () => {
      // Mirrors what getParameters now feeds in for header refs like
      // `#/paths/~1requestA/post/parameters/0`: the resolved parameter object
      // with empty imports. Without the upstream fix the resolver would have
      // emitted `{ name: 'N0', ... }` here, producing a dangling `N0` type.
      const result = getQueryParams({
        queryParams: [
          {
            parameter: {
              name: 'Content-Type',
              in: 'header',
              schema: { type: 'string' },
            },
            imports: [],
          },
        ],
        operationName: '',
        context,
        suffix: 'headers',
      });

      expect(result?.schema.model.trim()).toBe(
        `export type Headers = {\n  'Content-Type'?: string;\n};`,
      );
    });
  });
});
