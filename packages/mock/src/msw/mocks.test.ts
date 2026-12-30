import {
  EnumGeneration,
  type NormalizedOverrideOutput,
  type OpenApiDocument,
  type ResReqTypesValue,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestResReqTypesValue,
} from '../../../core/src/test-utils';
import { getMockWithoutFunc, getResponsesMockDefinition } from './mocks';

describe('getResponsesMockDefinition', () => {
  it('keeps native enum casts and imports for readonly inline array responses', () => {
    const result = getResponsesMockDefinition({
      operationId: 'getColors',
      tags: [],
      returnType: 'readonly GetColors200Item[]',
      responses: [
        createTestResReqTypesValue({
          value: 'readonly GetColors200Item[]',
          type: 'array',
          originalSchema: {
            type: 'array',
            items: { type: 'string', enum: ['red', 'blue'] },
          },
        }),
      ],
      mockOptionsWithoutFunc: {},
      context: createTestContextSpec({
        override: {
          useReadonlyArrays: true,
          enumGenerationType: EnumGeneration.ENUM,
        },
      }),
      splitMockImplementations: [],
    });

    expect(result.definitions[0]).toContain('as GetColors200Item[]');
    expect(result.imports).toContainEqual({ name: 'GetColors200Item' });
  });

  it.each(['number', 'string'])(
    'generates scalar array mocks for readonly %s[] responses',
    (type) => {
      const result = getResponsesMockDefinition({
        operationId: 'listValues',
        tags: [],
        returnType: `readonly ${type}[]`,
        responses: [
          createTestResReqTypesValue({
            value: `readonly ${type}[]`,
            originalSchema: undefined,
          }),
        ],
        mockOptionsWithoutFunc: { arrayMin: 1, arrayMax: 1 },
        context: createTestContextSpec({
          override: { useReadonlyArrays: true },
        }),
        splitMockImplementations: [],
      });

      expect(result.definitions).toHaveLength(1);
      expect(result.definitions[0]).toContain('Array.from(');
      expect(result.definitions[0]).not.toContain('undefined');
    },
  );

  it.each(['unknown[]', 'Array<unknown>'] as const)(
    'emits [] for %s response definitions so multi-content mocks typecheck (#4728)',
    (value) => {
      const response = createTestResReqTypesValue({
        value,
        originalSchema: { type: 'array', items: {} },
      });

      const result = getResponsesMockDefinition({
        operationId: 'getExportMulti',
        tags: [],
        returnType: 'unknown[]',
        responses: [
          { ...response, contentType: 'application/json' },
          { ...response, contentType: 'text/csv' },
        ],
        mockOptionsWithoutFunc: {},
        context: createTestContextSpec(),
        splitMockImplementations: [],
      });

      expect(result.definitions).toEqual(['[]', '[]']);
    },
  );

  it('aggregates imports when response.imports is undefined (#3590)', () => {
    const context = createTestContextSpec();

    const splitImplementation = [
      'export const getExampleResponsePointInFutureAbsoluteMock = (',
      '  overrideResponse: Partial<PointInFutureAbsolute> = {},',
      '): PointInFutureAbsolute => ({ kind: "absolute" });',
    ].join('\n');

    const result = getResponsesMockDefinition({
      operationId: 'getPetPhoto',
      tags: ['Pets'],
      returnType: 'Blob',
      responses: [
        createTestResReqTypesValue({
          key: '200',
          value: 'Blob',
          originalSchema: {
            type: 'string',
            contentMediaType: 'application/octet-stream',
          },
          contentType: 'application/octet-stream',
          imports: undefined,
          isRef: false,
          isEnum: false,
          hasReadonlyProps: false,
          type: 'string',
          schemas: [],
          dependencies: [],
        }),
      ],
      mockOptionsWithoutFunc: {},
      context,
      splitMockImplementations: [splitImplementation],
    });

    expect(result.definitions).toHaveLength(1);
    expect(result.definitions[0]).toContain('new Blob([');
    expect(result.imports).toEqual([
      { name: 'PointInFutureAbsolute', values: false },
    ]);
  });

  it('generates a Blob mock for a Blob-typed binary content-type response with a string schema (#5115)', () => {
    const result = getResponsesMockDefinition({
      operationId: 'getOctetString',
      tags: [],
      returnType: 'Blob',
      responses: [
        createTestResReqTypesValue({
          key: '200',
          value: 'Blob',
          contentType: 'application/octet-stream',
          originalSchema: { type: 'string' },
          isRef: false,
          type: 'string',
        }),
      ],
      mockOptionsWithoutFunc: {},
      context: createTestContextSpec(),
      splitMockImplementations: [],
    });

    expect(result.definitions).toHaveLength(1);
    expect(result.definitions[0]).toContain('new Blob([');
    expect(result.definitions[0]).not.toContain('faker.string.alpha');
  });

  it.each([
    {
      name: 'object',
      originalSchema: {
        type: 'object' as const,
        required: ['name'],
        properties: { name: { type: 'string' as const } },
      },
    },
    {
      name: 'composed',
      originalSchema: {
        allOf: [
          {
            type: 'object' as const,
            required: ['name'],
            properties: { name: { type: 'string' as const } },
          },
        ],
      },
    },
  ])(
    'keeps the fields of an inline $name schema under a binary content type (#5115)',
    ({ originalSchema }) => {
      const result = getResponsesMockDefinition({
        operationId: 'getOctetObject',
        tags: [],
        returnType: 'Blob',
        responses: [
          createTestResReqTypesValue({
            key: '200',
            value: 'Blob',
            contentType: 'application/octet-stream',
            originalSchema,
            isRef: false,
            type: 'object',
          }),
        ],
        mockOptionsWithoutFunc: {},
        context: createTestContextSpec(),
        splitMockImplementations: [],
      });

      expect(result.definitions).toHaveLength(1);
      expect(result.definitions[0]).toContain('name: faker.string');
      expect(result.definitions[0]).not.toContain('new Blob([');
    },
  );

  it('does not mutate the response imports it is given (#3931)', () => {
    // An array of objects whose property is a `const` enum: the array branch
    // resolves its items with the array it was handed, and the item's value
    // import is merged back into it.
    const context = createTestContextSpec({
      override: { enumGenerationType: EnumGeneration.CONST },
      spec: {
        components: {
          schemas: {
            Pets: {
              type: 'array',
              items: { $ref: '#/components/schemas/Pet' },
            },
            Pet: {
              type: 'object',
              required: ['countryCode'],
              properties: {
                countryCode: { $ref: '#/components/schemas/CountryCode' },
              },
            },
            CountryCode: { type: 'string', enum: ['CN', 'UY'] },
          },
        },
      },
    });
    // Core shares this array between every operation that resolves the same
    // schema, so it must come back untouched.
    const sharedImports = [{ name: 'Pets', schemaName: 'Pets' }];

    const result = getResponsesMockDefinition({
      operationId: 'listPets',
      tags: [],
      returnType: 'Pets',
      responses: [
        {
          key: '200',
          value: 'Pets',
          originalSchema: { $ref: '#/components/schemas/Pets' },
          contentType: 'application/json',
          imports: sharedImports,
          isRef: true,
          isEnum: false,
          hasReadonlyProps: false,
          type: 'array',
          schemas: [],
          dependencies: [],
        } satisfies ResReqTypesValue,
      ],
      mockOptionsWithoutFunc: {},
      context,
      splitMockImplementations: [],
    });

    expect(result.definitions[0]).toContain('Object.values(CountryCode)');
    // The mock needs `CountryCode` at runtime, so the value import is reported...
    expect(result.imports).toContainEqual({
      name: 'CountryCode',
      values: true,
    });
    // ...without being written back into the caller's array.
    expect(sharedImports).toEqual([{ name: 'Pets', schemaName: 'Pets' }]);
  });
});

describe('getResponsesMockDefinition (useExamples + transformer)', () => {
  const petResponse = {
    key: '200',
    value: 'Pet',
    contentType: 'application/json',
    originalSchema: {
      type: 'object',
      properties: {
        createdAt: { type: 'string', format: 'date-time' },
        birthDate: { type: 'string', format: 'date' },
      },
    },
    examples: {
      default: {
        value: {
          createdAt: '2023-12-31T06:46:39.477Z',
          birthDate: '2023-12-31',
        },
      },
    },
    imports: [],
    schemas: [],
    type: 'object',
    isEnum: false,
    isRef: false,
    hasReadonlyProps: false,
    dependencies: [],
  } satisfies ResReqTypesValue;

  const baseOptions = {
    operationId: 'getPet',
    tags: [],
    returnType: 'Pet',
    responses: [petResponse],
    mockOptionsWithoutFunc: {},
    context: createTestContextSpec({
      override: { useDates: true, mock: { useExamples: true } },
    }),
    splitMockImplementations: [],
  };

  it('formats date examples before passing them to transformer', () => {
    const { definitions } = getResponsesMockDefinition({
      ...baseOptions,
      transformer: (value) => `wrap(${String(value)})`,
    });

    expect(definitions[0]).toBe(
      'wrap({ createdAt: new Date("2023-12-31T06:46:39.477Z"), birthDate: new Date("2023-12-31") })',
    );
  });
});

describe('getResponsesMockDefinition (generator useExamples for property examples)', () => {
  const propertyExampleResponse = {
    key: '200',
    value: 'Patient',
    contentType: 'application/json',
    originalSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', example: 'abc-123' },
        category: { type: 'string', example: 'cardiology' },
      },
      required: ['id', 'category'],
    },
    imports: [],
    schemas: [],
    type: 'object',
    isEnum: false,
    isRef: false,
    hasReadonlyProps: false,
    dependencies: [],
  } satisfies ResReqTypesValue;

  const baseOptions = {
    operationId: 'getPatient',
    tags: [],
    returnType: 'Patient',
    responses: [propertyExampleResponse],
    mockOptionsWithoutFunc: {},
    context: createTestContextSpec(),
    splitMockImplementations: [],
  };

  it('uses property-level schema examples when generator useExamples is true', () => {
    const { definitions } = getResponsesMockDefinition({
      ...baseOptions,
      mockOptions: { type: 'msw', useExamples: true },
    });

    expect(definitions[0]).toContain('id: "abc-123"');
    expect(definitions[0]).toContain('category: "cardiology"');
  });

  it('keeps faker-generated values when generator useExamples is false', () => {
    const { definitions } = getResponsesMockDefinition({
      ...baseOptions,
      mockOptions: { type: 'msw', useExamples: false },
    });

    expect(definitions[0]).not.toContain('id: "abc-123"');
    expect(definitions[0]).not.toContain('category: "cardiology"');
    expect(definitions[0]).toContain('faker.string.alpha()');
  });
});

describe('getMockWithoutFunc (override.mock.schemas)', () => {
  const spec = {
    openapi: '3.1.0',
    info: { title: 'Test', version: '1.0.0' },
    paths: {},
  } satisfies OpenApiDocument;

  it('serializes function-valued schema-scoped overrides into IIFE strings', () => {
    const colorFn = () => 'faker.color.human()';
    const override = createTestContextSpec({
      override: {
        mock: { schemas: { Apple: { properties: { color: colorFn } } } },
      },
    }).output.override;

    const result = getMockWithoutFunc(spec, override);

    expect(result.schemas).toEqual({
      Apple: { properties: { color: `(${String(colorFn)})()` } },
    });
  });

  it('keeps non-function schema-scoped overrides as stringified values', () => {
    const override = createTestContextSpec({
      override: {
        mock: { schemas: { Car: { properties: { color: 'midnight black' } } } },
      },
    }).output.override;

    const result = getMockWithoutFunc(spec, override);

    expect(result.schemas?.Car.properties.color).toBe("'midnight black'");
  });

  it('omits schemas when no schema-scoped overrides are configured', () => {
    const result = getMockWithoutFunc(
      spec,
      createTestContextSpec().output.override,
    );
    expect(result.schemas).toBeUndefined();
  });
});

describe('getMockWithoutFunc (override.mock.exactOptional)', () => {
  it('passes exactOptional through to the mock options', () => {
    const override = {
      mock: { exactOptional: true },
    } as unknown as NormalizedOverrideOutput;

    const result = getMockWithoutFunc({} as OpenApiDocument, override);

    expect(result.exactOptional).toBe(true);
  });
});

describe('getResponsesMockDefinition (useBrandedTypes)', () => {
  const context = createTestContextSpec({
    spec: {
      components: {
        schemas: {
          UserId: { type: 'string', format: 'uuid' },
          Status: { type: 'string', enum: ['active'] },
        },
      },
    } as never,
    override: { useBrandedTypes: true },
  });
  const define = (
    response: Partial<ResReqTypesValue>,
    mockOptions?: Parameters<
      typeof getResponsesMockDefinition
    >[0]['mockOptions'],
  ) =>
    getResponsesMockDefinition({
      operationId: 'createUser',
      tags: [],
      returnType: response.value ?? '',
      responses: [createTestResReqTypesValue(response)],
      mockOptionsWithoutFunc: {},
      mockOptions,
      context,
      splitMockImplementations: [],
    }).definitions[0];

  it('casts a response that is a direct primitive $ref', () => {
    expect(
      define({
        value: 'UserId',
        originalSchema: { $ref: '#/components/schemas/UserId' },
        imports: [{ name: 'UserId' }],
        isRef: true,
        type: 'string',
      }),
    ).toBe('faker.string.uuid() as UserId');
  });

  it('casts the example literal as well', () => {
    expect(
      define(
        {
          value: 'UserId',
          originalSchema: { $ref: '#/components/schemas/UserId' },
          example: 'u_1',
          imports: [{ name: 'UserId' }],
          isRef: true,
          type: 'string',
        },
        { type: 'msw', useExamples: true },
      ),
    ).toBe('"u_1" as UserId');
  });

  it('leaves enum refs and inline primitives alone', () => {
    expect(
      define({
        value: 'Status',
        originalSchema: { $ref: '#/components/schemas/Status' },
        imports: [{ name: 'Status' }],
        isRef: true,
        isEnum: true,
        type: 'string',
      }),
    ).not.toContain(' as Status');
    expect(
      define({ value: 'string', originalSchema: { type: 'string' } }),
    ).not.toContain(' as ');
  });
});
