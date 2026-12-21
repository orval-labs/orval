import { describe, expect, it } from 'vite-plus/test';

import { getResReqTypes } from '../getters/res-req-types';
import {
  createTestContextSpec,
  type CreateTestContextSpecOptions,
} from '../test-utils';
import type {
  ContextSpec,
  InputFiltersOptions,
  OpenApiDocument,
  OpenApiSchemaObject,
  OpenApiSchemasObject,
} from '../types';
import { generateSchemasDefinition } from './schema-definition';

describe('generateSchemasDefinition', () => {
  const context = createTestContextSpec({
    target: 'typescript',
    output: { factoryMethods: undefined },
  });

  const withContext = ({
    override,
    spec,
  }: {
    override?: CreateTestContextSpecOptions['override'];
    spec?: CreateTestContextSpecOptions['spec'];
  } = {}): ContextSpec =>
    createTestContextSpec({
      target: 'typescript',
      spec,
      output: { factoryMethods: undefined },
      override,
    });

  it('should return an empty array if schemas are empty', () => {
    const result = generateSchemasDefinition({}, context, 'Suffix');
    expect(result).toEqual([]);
  });

  it('records the key each declaration is generated from', () => {
    const schemas: OpenApiSchemasObject = {
      'pet-item': {
        type: 'object',
        properties: { tag: { type: 'string', enum: ['cat', 'dog'] } },
      },
    };
    const result = generateSchemasDefinition(
      schemas,
      withContext({ spec: { openapi: '3.1.0', components: { schemas } } }),
      'Dto',
      undefined,
      'Api',
    );

    expect(
      result.map(({ name, componentName }) => ({ name, componentName })),
    ).toEqual([
      { name: 'ApiPetItemDtoTag', componentName: undefined },
      { name: 'ApiPetItemDto', componentName: 'pet-item' },
    ]);
  });

  it.each([
    ['object', 'null'],
    ['null', 'object'],
  ] as const)(
    'should emit a single nullable object alias for type order %j',
    (...types) => {
      const schemas: OpenApiSchemasObject = {
        ArbitraryErrorResponse: {
          description: 'Optional arbitrary JSON data.',
          type: [...types],
          additionalProperties: true,
        },
      };
      const nullableContext = withContext({
        spec: { openapi: '3.1.0', components: { schemas } },
        override: { aliasCombinedTypes: true },
      });
      const result = generateSchemasDefinition(schemas, nullableContext, '');
      const responses = getResReqTypes(
        [
          [
            '400',
            {
              description: 'err',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/ArbitraryErrorResponse',
                  },
                },
              },
            },
          ],
        ],
        'getA',
        { ...nullableContext, projectName: types.join('-') },
      );
      expect(responses[0].schemas).toEqual([]);
      expect(responses[0].value).toBe('ArbitraryErrorResponse | null');
      const schema = result.find(
        (entry) => entry.name === 'ArbitraryErrorResponse',
      );
      expect(schema).toBeDefined();
      expect(
        schema?.model.match(/export type ArbitraryErrorResponse =/g),
      ).toHaveLength(1);
      expect(schema?.model).toContain(
        types[0] === 'null'
          ? 'export type ArbitraryErrorResponse = null | ArbitraryErrorResponseAnyOf;'
          : 'export type ArbitraryErrorResponse = ArbitraryErrorResponseAnyOf | null;',
      );
      expect(schema?.model).not.toContain(
        'export type ArbitraryErrorResponse = ArbitraryErrorResponse | null;',
      );
      expect(schema?.imports.map((entry) => entry.name)).not.toContain(
        'ArbitraryErrorResponse',
      );
      expect(
        result.some((entry) => entry.name === 'ArbitraryErrorResponseAnyOf'),
      ).toBe(true);
    },
  );

  it('should generate schemas without filters', () => {
    const schemas: OpenApiSchemasObject = {
      TestSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
      },
    };

    const result = generateSchemasDefinition(schemas, context, 'Suffix');
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('TestSchemaSuffix');
  });

  it('types an optional property with not: {} as never in a union', () => {
    const result = generateSchemasDefinition(
      {
        ConnectionAction: {
          anyOf: [
            {
              type: 'object',
              required: ['action'],
              properties: {
                action: { const: 'START' },
                channelId: { not: {} },
                metadata: { not: { type: 'number' } },
              },
            },
            {
              type: 'object',
              required: ['action', 'channelId'],
              properties: {
                action: { const: 'UPDATE' },
                channelId: { type: 'string' },
              },
            },
          ],
        },
      },
      context,
      '',
    );

    expect(result[0].model).toBe(
      "export type ConnectionAction = {\n  action: 'START';\n  channelId?: never;\n  metadata?: unknown;\n} | {\n  action: 'UPDATE';\n  channelId: string;\n};\n",
    );
  });

  it('should preserve enum and schema kinds on generated entries', () => {
    const result = generateSchemasDefinition(
      {
        User: {
          type: 'object',
          properties: {
            role: {
              type: 'string',
              enum: ['active', 'disabled'],
            },
          },
        },
        UserStatus: {
          type: 'string',
          enum: ['active', 'disabled'],
        },
      },
      context,
      '',
    );

    expect(result.find((schema) => schema.name === 'User')?.kind).toBe(
      'schema',
    );
    expect(result.find((schema) => schema.name === 'UserStatus')?.kind).toBe(
      'enum',
    );
  });

  it('should generate schemas with include filters', () => {
    const schemas: OpenApiSchemasObject = {
      TestSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
      },
      AnotherSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
        },
      },
    };

    const filters: InputFiltersOptions = {
      schemas: ['TestSchema'],
      mode: 'include',
    };

    const result = generateSchemasDefinition(
      schemas,
      context,
      'Suffix',
      filters,
    );
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('TestSchemaSuffix');
  });

  it('should generate schemas with exclude filters', () => {
    const schemas: OpenApiSchemasObject = {
      TestSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
      },
      AnotherSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
        },
      },
    };

    const filters: InputFiltersOptions = {
      schemas: ['TestSchema'],
      mode: 'exclude',
    };

    const result = generateSchemasDefinition(
      schemas,
      context,
      'Suffix',
      filters,
    );
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('AnotherSchemaSuffix');
  });

  it('should generate schemas when filters.schemas is undefined with other filters', () => {
    const schemas: OpenApiSchemasObject = {
      TestSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
      },
      AnotherSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
        },
      },
    };

    const filters: InputFiltersOptions = {
      tags: ['TestTag'],
    };

    const result = generateSchemasDefinition(
      schemas,
      context,
      'Suffix',
      filters,
    );
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('TestSchemaSuffix');
    expect(result[1].name).toBe('AnotherSchemaSuffix');
  });

  it('should generate schemas with changed enum nameConvention', () => {
    const context = withContext({
      override: {
        enumGenerationType: 'enum',
        namingConvention: {
          enum: 'PascalCase',
        },
      },
    });

    const schemas: OpenApiSchemasObject = {
      TestSchema: {
        type: 'object',
        properties: {
          testedEnum: {
            type: 'string',
            enum: ['snake_case', 'camelCase'],
          },
        },
      },
    };

    const result = generateSchemasDefinition(schemas, context, 'Suffix');
    expect(result[0].model.includes('SnakeCase')).toBe(true);
    expect(result[0].model.includes('CamelCase')).toBe(true);
  });

  it('keeps | null on nullable inline enums under enumGenerationType enum (#4203)', () => {
    const context = withContext({
      override: { enumGenerationType: 'enum' },
    });

    const schemas: OpenApiSchemasObject = {
      Thing: {
        type: 'object',
        properties: {
          // OAS 3.0 `nullable: true` after the 3.1 upgrade
          status: { type: ['string', 'null'], enum: ['x', null] },
          label: { enum: ['a', null] },
          kind: { type: 'string', enum: ['k'] },
        },
      },
    };

    const result = generateSchemasDefinition(schemas, context, '');
    const thing = result.find((schema) => schema.name === 'Thing');
    expect(thing?.model).toContain('status?: ThingStatus | null;');
    expect(thing?.model).toContain('label?: ThingLabel | null;');
    expect(thing?.model).toContain('kind?: ThingKind;');
    expect(thing?.model).not.toContain('ThingKind | null');
  });

  // resolveObject caches by schema and name, not by override, so each case
  // needs its own schema name.
  it.each([
    // null is not an enum member, so the union alias cannot carry it
    ['union', ['x'], 'UnionThing', 'status?: UnionThingStatus | null;'],
    // null is a union member, so the alias already carries it
    ['union', ['x', null], 'UnionNullThing', 'status?: UnionNullThingStatus;'],
    // the const type alias always carries it
    ['const', ['x', null], 'ConstThing', 'status?: ConstThingStatus;'],
  ] as const)(
    'adds | null to nullable inline enum references only when the %s type lacks it (%j)',
    (enumGenerationType, values, name, expected) => {
      const context = withContext({ override: { enumGenerationType } });

      const schemas: OpenApiSchemasObject = {
        [name]: {
          type: 'object',
          properties: {
            status: { type: ['string', 'null'], enum: [...values] },
          },
        },
      };

      const result = generateSchemasDefinition(schemas, context, '');
      const thing = result.find((schema) => schema.name === name);
      expect(thing?.model).toContain(expected);
    },
  );

  it.each([
    ['anyOf', '|', 'AnyOf'],
    ['oneOf', '|', 'OneOf'],
    ['allOf', '&', 'AllOf'],
  ] as const)(
    'should generate %s with inline objects: type aliases when aliasCombinedTypes is true, inlined by default',
    (combiner, operator, combinerName) => {
      const schemas: OpenApiSchemasObject = {
        Response: {
          [combiner]: [
            { type: 'object', properties: { success: { type: 'boolean' } } },
            { type: 'object', properties: { error: { type: 'string' } } },
          ],
        },
      };

      // With aliasCombinedTypes: true - creates intermediate type aliases
      const aliasContext = withContext({
        override: { aliasCombinedTypes: true },
      });
      const aliasResult = generateSchemasDefinition(schemas, aliasContext, '');
      expect(aliasResult).toHaveLength(3);
      expect(aliasResult[0].name).toBe(`Response${combinerName}`);
      expect(aliasResult[0].model).toBe(
        `export type Response${combinerName} = {\n  success?: boolean;\n};\n`,
      );
      expect(aliasResult[1].name).toBe(`Response${combinerName}Two`);
      expect(aliasResult[1].model).toBe(
        `export type Response${combinerName}Two = {\n  error?: string;\n};\n`,
      );
      expect(aliasResult[2].name).toBe('Response');
      expect(aliasResult[2].model).toBe(
        `export type Response = Response${combinerName} ${operator} Response${combinerName}Two;\n`,
      );

      // Default behavior (aliasCombinedTypes defaults to false) - inlines everything
      const inlineResult = generateSchemasDefinition(schemas, context, '');
      expect(inlineResult).toHaveLength(1);
      expect(inlineResult[0].name).toBe('Response');
      expect(inlineResult[0].model).toBe(
        `export type Response = {\n  success?: boolean;\n} ${operator} {\n  error?: string;\n};\n`,
      );
    },
  );

  it('should order spread enum dependencies before the enum that uses them', () => {
    // Reproduces issue #1511: BlankEnum used before declaration
    // Input order is alphabetical (Aaa... before Zzz...) but ZzzFirst must come before AaaCombined
    const schemas: OpenApiSchemasObject = {
      AaaCombined: {
        allOf: [
          { $ref: '#/components/schemas/ZzzFirst' },
          { $ref: '#/components/schemas/ZzzSecond' },
        ],
      },
      ZzzFirst: {
        type: 'string',
        enum: ['a'],
      },
      ZzzSecond: {
        type: 'string',
        enum: ['b'],
      },
    };

    const specContext = withContext({
      override: { enumGenerationType: 'const' },
      spec: { components: { schemas } },
    });

    const result = generateSchemasDefinition(schemas, specContext, '');

    // Verify spread syntax is generated (the pattern that causes TS error if misordered)
    const combinedSchema = result.find((s) => s.name === 'AaaCombined');
    expect(combinedSchema?.model).toContain('...ZzzFirst');
    expect(combinedSchema?.model).toContain('...ZzzSecond');

    // Verify dependencies come before the schema that spreads them
    const order = result.map((schema) => schema.name);
    expect(order.indexOf('ZzzFirst')).toBeLessThan(
      order.indexOf('AaaCombined'),
    );
    expect(order.indexOf('ZzzSecond')).toBeLessThan(
      order.indexOf('AaaCombined'),
    );
  });

  it('should generate combined enum const for oneOf enum refs', () => {
    const schemas: OpenApiSchemasObject = {
      Enum1: {
        type: 'string',
        enum: ['value1', 'value2'],
      },
      Enum2: {
        type: 'string',
        enum: ['valueA', 'valueB'],
      },
      CombinedEnum: {
        oneOf: [
          { $ref: '#/components/schemas/Enum1' },
          { $ref: '#/components/schemas/Enum2' },
        ],
      },
    };

    const specContext = withContext({
      override: { enumGenerationType: 'const' },
      spec: { components: { schemas } },
    });

    const result = generateSchemasDefinition(schemas, specContext, '');
    const combinedSchema = result.find(
      (schema) => schema.name === 'CombinedEnum',
    );

    expect(combinedSchema).toBeDefined();
    expect(combinedSchema?.model).toContain('export const CombinedEnum');
    expect(combinedSchema?.model).toContain('...Enum1');
    expect(combinedSchema?.model).toContain('...Enum2');
    expect(combinedSchema?.model).toContain(
      'export type CombinedEnum = typeof CombinedEnum[keyof typeof CombinedEnum]',
    );
  });

  // Regression test for #3340: enum properties inside a *nullable* nested
  // object must still be extracted into named `as const` consts, exactly like
  // non-nullable nested objects and top-level properties. OAS 3.0's
  // `nullable: true` is upgraded to `type: ['object', 'null']` before
  // generation, so that is the shape exercised here.
  it('extracts named const enums from a nullable nested object (#3340)', () => {
    const schemas: OpenApiSchemasObject = {
      Test: {
        type: 'object',
        properties: {
          monthSelection: {
            type: ['object', 'null'],
            properties: {
              months: {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['JANUARY', 'FEBRUARY', 'MARCH'],
                },
              },
              months2: {
                type: 'string',
                enum: ['JANUARY', 'FEBRUARY', 'MARCH'],
              },
            },
          },
        },
      },
    };

    const specContext = withContext({
      override: {
        enumGenerationType: 'const',
        components: {
          schemas: { suffix: '', itemSuffix: 'Item' },
          responses: { suffix: '' },
          parameters: { suffix: '' },
          requestBodies: { suffix: 'RequestBody' },
        },
      },
      spec: { components: { schemas } },
    });

    const result = generateSchemasDefinition(schemas, specContext, '');

    // The nullable nested object references the named enum types instead of
    // inlining the union, and preserves its ` | null`.
    const monthSelection = result.find((s) => s.name === 'TestMonthSelection');
    expect(monthSelection).toBeDefined();
    expect(monthSelection?.model).not.toContain(`'JANUARY'`);
    expect(monthSelection?.model).toContain('TestMonthSelectionMonthsItem');
    expect(monthSelection?.model).toContain('TestMonthSelectionMonths2');
    expect(monthSelection?.model).toContain('| null');

    // Each nested enum is emitted as its own `as const` schema.
    expect(
      result.find((s) => s.name === 'TestMonthSelectionMonthsItem')?.model,
    ).toContain('as const');
    expect(
      result.find((s) => s.name === 'TestMonthSelectionMonths2')?.model,
    ).toContain('as const');
  });

  // Regression test for #3563 (follow-up to #3340): the explicit OAS 3.1
  // composition `anyOf: [{ object }, { type: 'null' }]` (and the analogous
  // `oneOf`) must extract nested-object enum properties into named `as const`
  // consts, exactly like the `type: ['object', 'null']` shape fixed in #3340.
  // This shape routes through `combineSchemas` rather than the type-array
  // branch, so it needs its own coverage.
  it.each(['anyOf', 'oneOf'] as const)(
    'extracts named const enums from a nullable object composition (%s, #3563)',
    (separator) => {
      const schemas: OpenApiSchemasObject = {
        Test: {
          type: 'object',
          properties: {
            monthSelection: {
              [separator]: [
                {
                  type: 'object',
                  properties: {
                    months: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: ['JANUARY', 'FEBRUARY', 'MARCH'],
                      },
                    },
                    months2: {
                      type: 'string',
                      enum: ['JANUARY', 'FEBRUARY', 'MARCH'],
                    },
                  },
                },
                { type: 'null' },
              ],
            },
          },
        },
      };

      const specContext = withContext({
        override: {
          enumGenerationType: 'const',
          components: {
            schemas: { suffix: '', itemSuffix: 'Item' },
            responses: { suffix: '' },
            parameters: { suffix: '' },
            requestBodies: { suffix: 'RequestBody' },
          },
        },
        spec: { components: { schemas } },
      });

      const result = generateSchemasDefinition(schemas, specContext, '');

      // The nullable object references the named enum types instead of inlining
      // the union, and preserves its ` | null`.
      const monthSelection = result.find(
        (s) => s.name === 'TestMonthSelection',
      );
      expect(monthSelection).toBeDefined();
      expect(monthSelection?.model).not.toContain(`'JANUARY'`);
      expect(monthSelection?.model).toContain('TestMonthSelectionMonthsItem');
      expect(monthSelection?.model).toContain('TestMonthSelectionMonths2');
      expect(monthSelection?.model).toContain('| null');

      // Each nested enum is emitted as its own `as const` schema.
      expect(
        result.find((s) => s.name === 'TestMonthSelectionMonthsItem')?.model,
      ).toContain('as const');
      expect(
        result.find((s) => s.name === 'TestMonthSelectionMonths2')?.model,
      ).toContain('as const');
    },
  );

  it('should avoid invalid spreads for nullable or boolean oneOf enums', () => {
    const schemas: OpenApiSchemasObject = {
      NumberEnum: {
        type: 'integer',
        enum: [1, 2, 3],
      },
      BooleanEnum: {
        type: 'boolean',
        enum: [true, false],
      },
      NumberEnumNullable: {
        type: ['number', 'null'],
        enum: [1.5, 2.5, 3.5, null],
      },
      NumberEnumNotNull: {
        type: 'number',
        enum: [100.1, 200.2],
      },
      MixedBooleanNumberEnum: {
        oneOf: [
          { $ref: '#/components/schemas/NumberEnum' },
          { $ref: '#/components/schemas/BooleanEnum' },
        ],
      },
      MixedNumberEnum: {
        oneOf: [
          { $ref: '#/components/schemas/NumberEnumNullable' },
          { $ref: '#/components/schemas/NumberEnumNotNull' },
        ],
      },
    };

    const specContext = withContext({
      override: { enumGenerationType: 'const' },
      spec: { components: { schemas } },
    });

    const result = generateSchemasDefinition(schemas, specContext, '');
    const mixedBooleanSchema = result.find(
      (schema) => schema.name === 'MixedBooleanNumberEnum',
    );
    const mixedNumberSchema = result.find(
      (schema) => schema.name === 'MixedNumberEnum',
    );

    expect(mixedBooleanSchema?.model).toContain(
      'export const MixedBooleanNumberEnum',
    );
    expect(mixedBooleanSchema?.model).not.toContain('...BooleanEnum');
    expect(mixedNumberSchema?.model).toContain('export const MixedNumberEnum');
    expect(mixedNumberSchema?.model).not.toContain(
      '...NumberEnumNullable | null',
    );
    expect(mixedNumberSchema?.model).toContain(
      'export type MixedNumberEnum = typeof MixedNumberEnum[keyof typeof MixedNumberEnum] | null;',
    );
  });

  describe('multipart request bodies aliased as shared schemas (#4177)', () => {
    const uploadSchema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        bar: { type: 'string' },
        report: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'string',
            contentMediaType: 'application/octet-stream',
          },
        },
      },
    };

    const buildContext = (contentType: string, encoding?: unknown) =>
      ({
        ...context,
        output: {
          ...context.output,
          override: {
            namingConvention: {},
            components: { schemas: {} },
          },
        },
        spec: {
          paths: {
            '/foo': {
              post: {
                requestBody: {
                  content: {
                    [contentType]: {
                      schema: { $ref: '#/components/schemas/upload' },
                      encoding,
                    },
                  },
                },
              },
            },
          },
          components: { schemas: { upload: uploadSchema } },
        },
      }) as unknown as ContextSpec;

    it('types binary fields as Blob | File when the schema is a multipart body', () => {
      const result = generateSchemasDefinition(
        { upload: uploadSchema },
        buildContext('multipart/form-data'),
        '',
      );

      expect(result[0].model).toContain('files?: (Blob | File)[]');
    });

    it('applies the media type encoding to the shared model', () => {
      const result = generateSchemasDefinition(
        { upload: uploadSchema },
        buildContext('multipart/form-data', {
          report: { contentType: 'text/csv' },
        }),
        '',
      );

      expect(result[0].model).toContain('report?: Blob | File | string');
    });

    it('rescans the document when it changes between runs', () => {
      const multipartContext = buildContext('multipart/form-data');

      expect(
        generateSchemasDefinition(
          { upload: uploadSchema },
          multipartContext,
          '',
        )[0].model,
      ).toContain('files?: (Blob | File)[]');

      // Same document object, different paths: the second run must describe
      // the spec as it is now, not as it was on the first call.
      (
        multipartContext.spec as unknown as { paths: Record<string, unknown> }
      ).paths = {};

      expect(
        generateSchemasDefinition(
          { upload: uploadSchema },
          multipartContext,
          '',
        )[0].model,
      ).toContain('files?: Blob[]');
    });

    it('leaves binary fields as Blob when the schema is a json body', () => {
      const result = generateSchemasDefinition(
        { upload: uploadSchema },
        buildContext('application/json'),
        '',
      );

      expect(result[0].model).toContain('files?: Blob[]');
    });

    it('types a binary scalar alias as Blob | File', () => {
      const fileSchema: OpenApiSchemaObject = {
        type: 'string',
        contentMediaType: 'application/octet-stream',
      };
      const specContext = {
        ...context,
        spec: {
          paths: {
            '/foo': {
              post: {
                requestBody: {
                  content: {
                    'multipart/form-data': {
                      schema: { $ref: '#/components/schemas/attachment' },
                    },
                  },
                },
              },
            },
          },
          components: { schemas: { attachment: fileSchema } },
        },
      } as unknown as ContextSpec;

      const result = generateSchemasDefinition(
        { attachment: fileSchema },
        specContext,
        '',
      );

      expect(result[0].model).toContain(
        'export type Attachment = Blob | File;',
      );
    });

    it('types binary fields in the extra allOf members of a bound alias', () => {
      const spec = {
        openapi: '3.1.0',
        info: { title: 'Test', version: '0.1.0' },
        paths: {
          '/foo': {
            post: {
              requestBody: {
                content: {
                  'multipart/form-data': {
                    schema: { $ref: '#/components/schemas/AliasedUpload' },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            Meta: { type: 'object', properties: { id: { type: 'string' } } },
            BaseTemplate: {
              $id: 'https://example.com/schemas/BaseTemplate',
              $defs: {
                itemType: { $dynamicAnchor: 'itemType', not: {} },
              },
              type: 'object',
              properties: { item: { $dynamicRef: '#itemType' } },
            },
            // The alias itself is an import, but the extra `allOf` member is
            // intersected into it — its properties are parts of this body.
            AliasedUpload: {
              allOf: [
                {
                  $ref: '#/components/schemas/BaseTemplate',
                  $defs: {
                    itemType: {
                      $dynamicAnchor: 'itemType',
                      $ref: '#/components/schemas/Meta',
                    },
                  },
                },
                {
                  type: 'object',
                  properties: {
                    avatar: { type: 'string', format: 'binary' },
                  },
                },
              ],
            },
          },
        },
      } as unknown as OpenApiDocument;

      const result = generateSchemasDefinition(
        spec.components?.schemas ?? {},
        createTestContextSpec({ spec }),
        '',
      );

      expect(
        result.find((schema) => schema.name === 'AliasedUpload')?.model,
      ).toContain('avatar?: Blob | File');
    });
  });

  describe('useBrandedTypes', () => {
    const generate = (
      schemas: OpenApiSchemasObject,
      override: CreateTestContextSpecOptions['override'] = {
        useBrandedTypes: true,
      },
    ) =>
      Object.fromEntries(
        generateSchemasDefinition(
          schemas,
          withContext({ override, spec: { components: { schemas } } }),
          '',
        ).map((schema) => [schema.name, schema.model]),
      );

    it('brands named schemas that resolve to a primitive', () => {
      const models = generate({
        UserId: { type: 'string', format: 'uuid' },
        Quantity: { type: 'integer' },
        Active: { type: 'boolean' },
      });

      expect(models.UserId).toBe(
        "export type UserId = string & { readonly __orvalBrand: 'UserId' };\n",
      );
      expect(models.Quantity).toBe(
        "export type Quantity = number & { readonly __orvalBrand: 'Quantity' };\n",
      );
      expect(models.Active).toBe(
        "export type Active = boolean & { readonly __orvalBrand: 'Active' };\n",
      );
    });

    it('keeps null outside the brand for nullable primitives', () => {
      const models = generate({ Nickname: { type: ['string', 'null'] } });

      expect(models.Nickname).toContain(
        "export type Nickname = (string & { readonly __orvalBrand: 'Nickname' }) | null;",
      );
    });

    it('brands Date and bigint substitutions', () => {
      const models = generate(
        {
          CreatedAt: { type: 'string', format: 'date-time' },
          Counter: { type: 'integer', format: 'int64' },
        },
        { useBrandedTypes: true, useDates: true, useBigInt: true },
      );

      expect(models.CreatedAt).toContain(
        "Date & { readonly __orvalBrand: 'CreatedAt' }",
      );
      expect(models.Counter).toContain(
        "bigint & { readonly __orvalBrand: 'Counter' }",
      );
    });

    it('leaves enums, binaries, aliases and objects untouched', () => {
      const models = generate({
        Status: { type: 'string', enum: ['active', 'inactive'] },
        Upload: { type: 'string', format: 'binary' },
        Alias: { $ref: '#/components/schemas/UserId' },
        UserId: { type: 'string' },
        User: { type: 'object', properties: { id: { type: 'string' } } },
      });

      expect(models.Status).not.toContain('__orvalBrand');
      expect(models.Upload).toBe('export type Upload = Blob;\n');
      expect(models.Alias).toBe('export type Alias = UserId;\n');
      expect(models.User).not.toContain('__orvalBrand');
    });

    it('is off by default', () => {
      const models = generate({ UserId: { type: 'string' } }, {});

      expect(models.UserId).toBe('export type UserId = string;\n');
    });
  });
});

describe('generateSchemasDefinition (single factory methods)', () => {
  it('makes a type import a value import when the factory calls it', () => {
    const schemas: OpenApiSchemasObject = {
      Product: {
        type: 'object',
        required: ['price'],
        properties: { price: { type: 'string', format: 'money' } },
      },
    };
    const big = { name: 'Big', importPath: 'big.js' };
    const context = createTestContextSpec({
      target: 'typescript',
      spec: { openapi: '3.1.0', components: { schemas } },
      output: {
        factoryMethods: {
          functionNamePrefix: 'create',
          mode: 'single',
          outputDirectory: '',
          includeOptionalProperty: false,
        },
      },
      override: {
        formatType: {
          money: {
            type: 'Big',
            import: big,
            decode: 'Big',
            decodeImport: big,
            factoryDefault: '0',
          },
        },
      },
    });

    const [product] = generateSchemasDefinition(schemas, context, '');

    expect(product.imports.filter((imp) => imp.name === 'Big')).toEqual([
      { ...big, values: true },
    ]);
  });
});
