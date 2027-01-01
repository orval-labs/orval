import { runInNewContext } from 'node:vm';

import { faker } from '@faker-js/faker';
import type { ContextSpec, OpenApiPrimitiveSchemaType } from '@orval/core';
import { EnumGeneration, getKey } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../../../../core/src/test-utils';
import {
  parseTypeScript,
  toScript,
} from '../../../../core/src/test-utils/typescript';
import type { MockSchemaObject } from '../../types';
import { getMockScalar } from './scalar';

function mockItem(
  item: Record<string, unknown> & { name: string },
): MockSchemaObject {
  return item as MockSchemaObject;
}

function getScalar(
  args: Omit<Parameters<typeof getMockScalar>[0], 'item'> & {
    item: Record<string, unknown> & { name: string };
  },
) {
  return getMockScalar({ ...args, item: mockItem(args.item) });
}

const scalarContext = (
  override: Partial<ContextSpec['output']['override']> = {},
  output?: Partial<ContextSpec['output']>,
) => createTestContextSpec({ override, output });

describe('getMockScalar (int64 format handling)', () => {
  const baseArg = {
    item: {
      type: 'integer',
      format: 'int64',
      minimum: 1,
      maximum: 100,
      name: 'test-item',
    },
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  it('should return faker.number.bigInt() when format is int64, useBigInt is true, and mockOptions.format.int64 is NOT specified', () => {
    const result = getScalar({
      ...baseArg,
      context: scalarContext({ useBigInt: true }),
    });

    expect(result.value).toBe('faker.number.bigInt({min: 1, max: 100})');
  });

  it('should return faker.number.int() when format is int64, useBigInt is false, and mockOptions.format.int64 is NOT specified', () => {
    const result = getScalar({
      ...baseArg,
      context: scalarContext({ useBigInt: false }),
    });

    expect(result.value).toBe('faker.number.int({min: 1, max: 100})');
  });

  it('should return custom mockOptions.format.int64 when format is int64 and mockOptions.format.int64 IS specified', () => {
    const specified = 'faker.number.int({ min: 0, max: 200 }).toString()';

    const result = getScalar({
      ...baseArg,
      mockOptions: {
        format: {
          int64: specified,
        },
      },
      context: scalarContext({ useBigInt: true }),
    });

    expect(result.value).toBe(specified);
  });
});

describe('getMockScalar (uint64 format handling)', () => {
  const baseArg = {
    item: {
      type: 'integer',
      format: 'uint64',
      minimum: 1,
      maximum: 100,
      name: 'test-item',
    },
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  it('should return faker.number.bigInt() when format is uint64, useBigInt is true, and mockOptions.format.uint64 is NOT specified', () => {
    const result = getScalar({
      ...baseArg,
      context: scalarContext({ useBigInt: true }),
    });

    expect(result.value).toBe('faker.number.bigInt({min: 1, max: 100})');
  });

  it('should return faker.number.int() when format is uint64, useBigInt is false, and mockOptions.format.uint64 is NOT specified', () => {
    const result = getScalar({
      ...baseArg,
      context: scalarContext({ useBigInt: false }),
    });

    expect(result.value).toBe('faker.number.int({min: 1, max: 100})');
  });

  it('should return custom mockOptions.format.uint64 when format is uint64 and mockOptions.format.uint64 IS specified', () => {
    const specified = 'faker.number.int({ min: 0, max: 200 }).toString()';

    const result = getScalar({
      ...baseArg,
      mockOptions: {
        format: {
          uint64: specified,
        },
      },
      context: scalarContext({ useBigInt: true }),
    });

    expect(result.value).toBe(specified);
  });
});

describe('getMockScalar null-only enum branch', () => {
  it('emits null instead of an empty Faker dataset', () => {
    const result = getMockScalar({
      item: { enum: [null], name: 'nullBranch' },
      imports: [],
      operationId: 'getTags',
      tags: [],
      context: scalarContext(),
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe('null');
  });

  it('emits null when a declared type allows only null', () => {
    const result = getMockScalar({
      item: {
        type: ['string', 'null'] as OpenApiPrimitiveSchemaType[],
        enum: [null],
        name: 'typedNullBranch',
      },
      imports: [],
      operationId: 'getTags',
      tags: [],
      context: scalarContext(),
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe('null');
  });

  it('emits null instead of a formatted value', () => {
    const result = getMockScalar({
      item: { enum: [null], format: 'date', name: 'formattedNullBranch' },
      imports: [],
      operationId: 'getTags',
      tags: [],
      context: scalarContext(),
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe('null');
  });
});

// An untyped `const` has no `type` to switch on, so it used to fall through
// to the object mock and emit `{}` (#4204).
describe('getMockScalar untyped const', () => {
  const mockConst = (value: unknown, format?: string) =>
    getMockScalar({
      item: { const: value, format, name: 'constValue' },
      imports: [],
      operationId: 'getThing',
      tags: [],
      context: scalarContext(),
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

  it('emits null for const: null and flags it as null-wrapped', () => {
    const result = mockConst(null);

    expect(result.value).toBe('null');
    expect(result.nullWrapped).toBe(true);
  });

  it.each([
    ['a string', 'x', `'x'`],
    ['a number', 5, '5'],
    ['a boolean', false, 'false'],
  ])('emits the literal for %s', (_, value, expected) => {
    expect(mockConst(value).value).toBe(expected);
  });

  it('emits the literal instead of a format mock', () => {
    expect(mockConst('2026-01-01', 'date').value).toBe(`'2026-01-01'`);
  });
});

describe('getMockScalar (example handling with falsy values)', () => {
  const baseArg = {
    item: {
      name: 'test-item',
      example: false,
      type: 'boolean' as const,
    },
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
    mockOptions: { useExamples: true },
    context: scalarContext(),
  };

  it('should return the example value when it is a false value', () => {
    const result = getScalar({
      ...baseArg,
      item: { ...baseArg.item, example: false },
    });

    expect(result.value).toBe('false');
  });

  it('should return the example value when it is a null value', () => {
    const result = getScalar({
      ...baseArg,
      item: { ...baseArg.item, example: null },
    });

    expect(result.value).toBe('null');
  });

  it('should return a faker invocation when the example is undefined', () => {
    const result = getScalar({
      ...baseArg,
      item: { ...baseArg.item, example: undefined },
    });

    expect(result.value).toBe('faker.datatype.boolean()');
  });
});

describe('getMockScalar (multipleOf handling)', () => {
  const createContext = (
    packageJsonDeps?: Record<string, string>,
  ): ContextSpec =>
    scalarContext(
      {},
      packageJsonDeps
        ? { packageJson: { dependencies: packageJsonDeps } }
        : undefined,
    );

  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  it('should include multipleOf when defined for integer type with Faker v9', () => {
    const integerType = 'integer';
    const result = getScalar({
      ...baseArg,
      item: {
        type: integerType,
        minimum: 0,
        maximum: 100,
        multipleOf: 5,
        name: 'test-item',
      },
      context: createContext({ '@faker-js/faker': '^9.0.0' }),
    });

    expect(result.value).toBe(
      'faker.number.int({min: 0, max: 100, multipleOf: 5})',
    );
  });

  it('should not include multipleOf when undefined for integer type with Faker v9', () => {
    const integerType = 'integer';
    const result = getScalar({
      ...baseArg,
      item: {
        type: integerType,
        minimum: 0,
        maximum: 100,
        multipleOf: undefined,
        name: 'test-item',
      },
      context: createContext({ '@faker-js/faker': '^9.0.0' }),
    });

    expect(result.value).toBe('faker.number.int({min: 0, max: 100})');
  });

  it('should not include multipleOf for integer type with Faker v8', () => {
    const integerType = 'integer';
    const result = getScalar({
      ...baseArg,
      item: {
        type: integerType,
        minimum: 0,
        maximum: 100,
        multipleOf: 5,
        name: 'test-item',
      },
      context: createContext({ '@faker-js/faker': '^8.0.0' }),
    });

    expect(result.value).toBe('faker.number.int({min: 0, max: 100})');
  });

  it('should include multipleOf for number type with Faker v9', () => {
    const numberType = 'number';
    const result = getScalar({
      ...baseArg,
      item: {
        type: numberType,
        minimum: 0,
        maximum: 100,
        multipleOf: 0.5,
        name: 'test-item',
      },
      context: createContext({ '@faker-js/faker': '^9.0.0' }),
    });

    expect(result.value).toBe(
      'faker.number.float({min: 0, max: 100, multipleOf: 0.5})',
    );
  });

  it('should keep a multipleOf number inside exclusive bounds with Faker v9', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'number' as const,
        exclusiveMinimum: 0,
        exclusiveMaximum: 10,
        multipleOf: 5,
        name: 'test-item',
      },
      context: createContext({ '@faker-js/faker': '^9.0.0' }),
    });

    expect(result.value).toBe(
      'faker.number.float({min: 0.01, max: 9.99, multipleOf: 5})',
    );
  });

  it('should not include multipleOf when undefined for number type with Faker v9', () => {
    const numberType = 'number';
    const result = getScalar({
      ...baseArg,
      item: {
        type: numberType,
        minimum: 0,
        maximum: 100,
        multipleOf: undefined,
        name: 'test-item',
      },
      mockOptions: { fractionDigits: 2 },
      context: createContext({ '@faker-js/faker': '^9.0.0' }),
    });

    expect(result.value).toBe(
      'faker.number.float({min: 0, max: 100, fractionDigits: 2})',
    );
  });

  it('should not include multipleOf for number type with Faker v8', () => {
    const numberType = 'number';
    const result = getScalar({
      ...baseArg,
      item: {
        type: numberType,
        minimum: 0,
        maximum: 100,
        multipleOf: 0.5,
        name: 'test-item',
      },
      mockOptions: { fractionDigits: 2 },
      context: createContext({ '@faker-js/faker': '^8.0.0' }),
    });

    expect(result.value).toBe(
      'faker.number.float({min: 0, max: 100, fractionDigits: 2})',
    );
  });

  it('should use fractionDigits when multipleOf is undefined for number type', () => {
    const numberType = 'number';
    const result = getScalar({
      ...baseArg,
      item: {
        type: numberType,
        minimum: 0,
        maximum: 100,
        name: 'test-item',
      },
      mockOptions: { fractionDigits: 2 },
      context: createContext(),
    });

    expect(result.value).toBe(
      'faker.number.float({min: 0, max: 100, fractionDigits: 2})',
    );
  });
});

describe('getMockScalar (nested arrays handling)', () => {
  it('should generate valid syntax for nested arrays (array of arrays)', () => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'coordinates',
        items: {
          type: 'array',
          items: { type: 'integer' },
        },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
      combine: { separator: 'anyOf' as const, includedProperties: [] },
    });
    // Should avoid putting Array.from in an object {
    // Should NOT include min: undefined or max: undefined
    expect(result.value).toBe(
      'Array.from({ length: faker.number.int() }, (_, i) => i + 1).map(() => (Array.from({ length: faker.number.int() }, (_, i) => i + 1).map(() => (faker.number.int()))))',
    );
  });

  it('should include min/max when arrayMin/arrayMax are provided', () => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'coordinates',
        items: { type: 'integer' },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
      mockOptions: { arrayMin: 1, arrayMax: 5 },
    });

    expect(result.value).toContain('faker.number.int({min: 1, max: 5})');
  });

  it('picks a single value per enum member of anyOf array items', () => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'permissions',
        items: {
          anyOf: [
            { $ref: '#/components/schemas/Permission' },
            { type: 'string', enum: ['horizon:view'] },
          ],
        },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: createTestContextSpec({
        spec: {
          components: {
            schemas: {
              Permission: { type: 'string', enum: ['read', 'write'] },
            },
          },
        },
      }),
    });

    expect(result.value).toBe(
      "Array.from({ length: faker.number.int() }, (_, i) => i + 1).map(() => (faker.helpers.arrayElement([faker.helpers.arrayElement(['read','write'] as const),faker.helpers.arrayElement(['horizon:view'] as const),])))",
    );
  });

  it('keeps picking a subset for an enum array inside a combined schema', () => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'permissions',
        items: { type: 'string', enum: ['read', 'write'] },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
      combine: { separator: 'anyOf' as const, includedProperties: [] },
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElements(['read','write'] as const)",
    );
  });

  it.each([
    [{ maxItems: 1 }, '{ min: 1, max: 1 }'],
    [{ minItems: 3 }, '{ min: 3, max: 3 }'],
    [{ minItems: 1, maxItems: 2 }, '{ min: 1, max: 2 }'],
    [{ maxItems: 10 }, '{ min: 1, max: 3 }'],
  ])('bounds the subset of an enum array by %o', (bounds, count) => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'roles',
        items: { type: 'string', enum: ['admin', 'user', 'guest'] },
        ...bounds,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toBe(
      `faker.helpers.arrayElements(['admin','user','guest'] as const, ${count})`,
    );
  });

  it.each([
    [
      { minItems: 2 },
      "faker.helpers.multiple(() => faker.helpers.arrayElement(['2026-01-01'] as const), { count: { min: 2, max: 2 } })",
    ],
    [
      { minItems: 2, maxItems: 4 },
      "faker.helpers.multiple(() => faker.helpers.arrayElement(['2026-01-01'] as const), { count: { min: 2, max: 4 } })",
    ],
    [
      { minItems: 2, uniqueItems: true },
      "faker.helpers.arrayElements(['2026-01-01'] as const, { min: 1, max: 1 })",
    ],
  ])('repeats enum values only when %o needs it', (bounds, expected) => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'days',
        items: { type: 'string', format: 'date', enum: ['2026-01-01'] },
        ...bounds,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext({ useDates: true }),
    });

    expect(result.value).toBe(expected);
  });

  it.each([
    [undefined, "['2026-01-01',null] as const, { min: 2, max: 2 }"],
    [{ nonNullable: true }, "['2026-01-01'] as const, { min: 1, max: 1 }"],
  ])('counts a null enum item with options %o', (mockOptions, args) => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'days',
        minItems: 2,
        maxItems: 2,
        uniqueItems: true,
        items: {
          type: ['string', 'null'],
          format: 'date',
          enum: ['2026-01-01', null],
        },
      },
      mockOptions,
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext({ useDates: true }),
    });

    expect(result.value).toBe(`faker.helpers.arrayElements(${args})`);
  });

  it('does not wrap non-object items of a combined array in braces', () => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'labels',
        items: { type: 'string', const: 'x' },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
      combine: { separator: 'anyOf' as const, includedProperties: [] },
    });

    expect(result.value).toBe(
      'Array.from({ length: faker.number.int() }, (_, i) => i + 1).map(() => ("x"))',
    );
  });

  it('keeps object items of an allOf member array as object literals', () => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'children',
        items: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', const: 'a' } },
        },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
      combine: { separator: 'allOf' as const, includedProperties: ['id'] },
    });

    expect(result.value).toBe(
      'Array.from({ length: faker.number.int() }, (_, i) => i + 1).map(() => ({id: "a"}))',
    );
  });

  it('keeps object prefix items of an allOf member tuple as object literals', () => {
    const result = getScalar({
      item: {
        type: 'array' as const,
        name: 'pair',
        prefixItems: [
          {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string', const: 'a' } },
          },
        ],
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
      combine: { separator: 'allOf' as const, includedProperties: [] },
    });

    expect(result.value).toBe('[{id: "a"}]');
  });
});

describe('getMockScalar (tuple minimum length)', () => {
  it.each([
    [1, '["header"]'],
    [3, '["header", true, true]'],
  ])('generates enough items for minItems: %i', (minItems, expected) => {
    const result = getScalar({
      item: {
        type: 'array',
        name: 'tuple',
        prefixItems: [{ type: 'string', const: 'header' }],
        items: { type: 'boolean', const: true },
        minItems,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toBe(expected);
  });

  it('fills the minimum length when items is true', () => {
    const result = getScalar({
      item: {
        type: 'array',
        name: 'tuple',
        prefixItems: [{ type: 'string', const: 'header' }],
        items: true,
        minItems: 3,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toBe('["header", 0, 1]');
  });

  it('keeps unconstrained rest items distinct from numeric prefix items', () => {
    const result = getScalar({
      item: {
        type: 'array',
        name: 'tuple',
        prefixItems: [
          { type: 'integer', const: 0 },
          { type: 'integer', const: 2 },
        ],
        items: true,
        minItems: 4,
        uniqueItems: true,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    const value: unknown = runInNewContext(toScript(`(${result.value})`));

    expect(value).toEqual([0, 2, 1, 3]);

    // Globals an imported schema could shadow must not change the result.
    const shadowed: unknown = runInNewContext(
      toScript(
        `const Set = {}; const Array = {}; const globalThis = () => 0; (${result.value})`,
      ),
    );
    expect(shadowed).toEqual([0, 2, 1, 3]);
  });

  it('treats Unicode-escaped prefix identifiers as helper name uses', () => {
    const result = getScalar({
      item: {
        type: 'array',
        name: 'tuple',
        prefixItems: [
          { type: 'string', const: String.raw`\u0073eenTupleItems` },
          { type: 'string', const: String.raw`\u{6E}extTupleItem` },
        ],
        items: true,
        minItems: 3,
        uniqueItems: true,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toMatch(/const seenTupleItems1\b/);
    expect(result.value).toMatch(/let nextTupleItem1\b/);
    expect(result.value).toMatch(/const rememberTupleItem\b/);
  });

  it('keeps tuple helper locals from shadowing names in prefix expressions', () => {
    const helperNames = [
      'seenTupleItems',
      'rememberTupleItem',
      'nextTupleItem',
      'takeTupleItem',
    ];
    const result = getScalar({
      item: {
        type: 'array',
        name: 'tuple',
        prefixItems: helperNames.map((name) => ({
          type: 'string',
          const: name,
        })),
        items: true,
        minItems: 6,
        uniqueItems: true,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    for (const name of helperNames) {
      expect(result.value).not.toMatch(
        new RegExp(String.raw`(const|let) ${name}\b`),
      );
      expect(result.value).toMatch(
        new RegExp(String.raw`(const|let) ${name}1\b`),
      );
    }
    const value: unknown = runInNewContext(toScript(`(${result.value})`));
    expect(value).toEqual([...helperNames, 0, 1]);
  });

  it('types inline enum rest values after the tuple prefix', () => {
    const result = getScalar({
      item: {
        type: 'array',
        name: 'activity',
        parentName: 'Response',
        prefixItems: [{ type: 'boolean', const: true }],
        items: { type: 'string', enum: ['start', 'end'] },
        minItems: 2,
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: ['Response'],
      splitMockImplementations: [],
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe(
      "[true, faker.helpers.arrayElement(['start','end'] as NonNullable<Response['activity']>[1][])]",
    );
  });
});

describe('getMockScalar (undefined filtering)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
    context: scalarContext(),
  };

  it('should not include min/max when they are undefined for integer type', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'integer' as const,
        name: 'test-item',
      },
    });

    expect(result.value).toBe('faker.number.int()');
    expect(result.value).not.toContain('undefined');
  });

  it('should include only min when max is undefined for integer type', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'integer' as const,
        minimum: 0,
        name: 'test-item',
      },
    });

    expect(result.value).toBe('faker.number.int({min: 0})');
  });

  it('should not include min/max when they are undefined for number/float type', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'number' as const,
        name: 'test-item',
      },
    });

    expect(result.value).toBe('faker.number.float()');
    expect(result.value).not.toContain('undefined');
  });

  it('should not include fractionDigits when it is undefined for number/float type', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'number' as const,
        minimum: 0,
        maximum: 100,
        name: 'test-item',
      },
    });

    expect(result.value).toBe('faker.number.float({min: 0, max: 100})');
    expect(result.value).not.toContain('fractionDigits');
    expect(result.value).not.toContain('undefined');
  });

  it('should not include min/max in string length when they are undefined', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        name: 'test-item',
      },
    });

    expect(result.value).toBe('faker.string.alpha()');
    expect(result.value).not.toContain('undefined');
  });

  it('should include string length constraints when provided', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        minLength: 5,
        maxLength: 20,
        name: 'test-item',
      },
    });

    expect(result.value).toBe(
      'faker.string.alpha({length: {min: 5, max: 20}})',
    );
  });

  it('should clamp min to maxLength when only maxLength is specified and no global stringMin is set', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        maxLength: 5,
        name: 'test-item',
      },
    });

    // faker.string.alpha's `length: { min, max }` requires both bounds, so we
    // collapse to the explicit value rather than inventing a missing one.
    expect(result.value).toBe('faker.string.alpha({length: {min: 5, max: 5}})');
  });

  it('should clamp max to minLength when only minLength is specified and no global stringMax is set', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        minLength: 30,
        name: 'test-item',
      },
    });

    expect(result.value).toBe(
      'faker.string.alpha({length: {min: 30, max: 30}})',
    );
  });

  it('should use global stringMin when only maxLength is specified and global stringMin does not exceed maxLength', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        maxLength: 50,
        name: 'test-item',
      },
      mockOptions: { stringMin: 10, stringMax: 20 },
    });

    expect(result.value).toBe(
      'faker.string.alpha({length: {min: 10, max: 50}})',
    );
  });

  it('should clamp min to maxLength when global stringMin would exceed maxLength', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        maxLength: 5,
        name: 'test-item',
      },
      mockOptions: { stringMin: 10, stringMax: 20 },
    });

    expect(result.value).toBe('faker.string.alpha({length: {min: 5, max: 5}})');
  });

  it('should use global stringMax when only minLength is specified and global stringMax is not below minLength', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        minLength: 5,
        name: 'test-item',
      },
      mockOptions: { stringMin: 10, stringMax: 20 },
    });

    expect(result.value).toBe(
      'faker.string.alpha({length: {min: 5, max: 20}})',
    );
  });

  it('should clamp max to minLength when global stringMax would be below minLength', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        minLength: 30,
        name: 'test-item',
      },
      mockOptions: { stringMin: 10, stringMax: 20 },
    });

    expect(result.value).toBe(
      'faker.string.alpha({length: {min: 30, max: 30}})',
    );
  });

  it('should clamp both bounds to 0 when maxLength is 0 (avoids invalid faker range)', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        maxLength: 0,
        name: 'test-item',
      },
      mockOptions: { stringMin: 10, stringMax: 20 },
    });

    expect(result.value).toBe('faker.string.alpha({length: {min: 0, max: 0}})');
  });

  it('keeps the items of a uniqueItems array distinct', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        uniqueItems: true,
        minItems: 3,
        maxItems: 3,
        name: 'test-item',
        items: { type: 'integer', minimum: 1, maximum: 4 },
      },
    });

    expect(result.value).toBe(
      '(<T,>(length: number, next: () => T) => { const values = new Set<T>(); for (let attempt = 0; values.size < length && attempt < length * 10; attempt++) { values.add(next()); } return Array.from(values); })(faker.number.int({min: 3, max: 3}), () => (faker.number.int({min: 1, max: 4})))',
    );
  });

  it('keeps the map for an array without uniqueItems', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        uniqueItems: false,
        minItems: 3,
        maxItems: 3,
        name: 'test-item',
        items: { type: 'integer', minimum: 1, maximum: 4 },
      },
    });

    expect(result.value).toContain('.map(() => (');
  });

  it('should clamp min to maxItems when only maxItems is specified and no global arrayMin is set', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        maxItems: 5,
        name: 'test-item',
        items: { type: 'string' },
      },
    });

    // Without a global arrayMin to fall back to, reuse maxItems so the
    // generated faker.number.int always has a bounded upper range.
    expect(result.value).toContain('faker.number.int({min: 5, max: 5})');
  });

  it('should clamp max to minItems when only minItems is specified and no global arrayMax is set', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        minItems: 3,
        name: 'test-item',
        items: { type: 'string' },
      },
    });

    // Avoid relying on faker's internal default max which can produce
    // huge arrays; reuse minItems instead.
    expect(result.value).toContain('faker.number.int({min: 3, max: 3})');
  });

  it('should use global arrayMax when only minItems is specified and global arrayMax is not below minItems', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        minItems: 3,
        name: 'test-item',
        items: { type: 'string' },
      },
      mockOptions: { arrayMin: 1, arrayMax: 10 },
    });

    expect(result.value).toContain('faker.number.int({min: 3, max: 10})');
  });

  it('should clamp max to minItems when global arrayMax would be below minItems', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        minItems: 100,
        name: 'test-item',
        items: { type: 'string' },
      },
      mockOptions: { arrayMin: 1, arrayMax: 10 },
    });

    expect(result.value).toContain('faker.number.int({min: 100, max: 100})');
  });

  it('should use global arrayMin when only maxItems is specified and global arrayMin does not exceed maxItems', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        maxItems: 5,
        name: 'test-item',
        items: { type: 'string' },
      },
      mockOptions: { arrayMin: 1, arrayMax: 10 },
    });

    expect(result.value).toContain('faker.number.int({min: 1, max: 5})');
  });

  it('should omit length entirely when only one global string bound is configured and no schema bound is set', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        name: 'test-item',
      },
      mockOptions: { stringMin: 10 },
    });

    // faker.string.alpha's `length: { min, max }` requires both bounds. With
    // only one global side configured we cannot build a valid pair, so fall
    // back to faker's default length rather than emitting a one-sided object.
    expect(result.value).toBe('faker.string.alpha()');
  });
});

describe('getMockScalar (exclusiveMinimum/exclusiveMaximum handling)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
    context: scalarContext(),
  };

  describe('OpenAPI 3.0 (boolean exclusiveMinimum/exclusiveMaximum)', () => {
    it('should omit min when exclusiveMinimum is true but minimum is absent', () => {
      const result = getScalar({
        ...baseArg,
        item: mockItem({
          type: 'integer',
          exclusiveMinimum: true,
          name: 'test-item',
        }),
      });

      expect(result.value).toBe('faker.number.int()');
      expect(result.value).not.toContain('true');
    });

    it('should use minimum when exclusiveMinimum is true for integer type', () => {
      const result = getScalar({
        ...baseArg,
        item: mockItem({
          type: 'integer',
          minimum: 0,
          exclusiveMinimum: true,
          name: 'test-item',
        }),
      });

      expect(result.value).toBe('faker.number.int({min: 0})');
      expect(result.value).not.toContain('true');
    });

    it('should use maximum when exclusiveMaximum is true for integer type', () => {
      const result = getScalar({
        ...baseArg,
        item: mockItem({
          type: 'integer',
          maximum: 100,
          exclusiveMaximum: true,
          name: 'test-item',
        }),
      });

      expect(result.value).toBe('faker.number.int({max: 100})');
      expect(result.value).not.toContain('true');
    });

    it('should use minimum and maximum when both exclusive flags are true for number type', () => {
      const result = getScalar({
        ...baseArg,
        item: mockItem({
          type: 'number',
          minimum: 0,
          maximum: 100,
          exclusiveMinimum: true,
          exclusiveMaximum: true,
          name: 'test-item',
        }),
      });

      expect(result.value).toBe('faker.number.float({min: 0, max: 100})');
      expect(result.value).not.toContain('true');
    });
  });

  describe('OpenAPI 3.1 (numeric exclusiveMinimum/exclusiveMaximum)', () => {
    it('should start an integer past exclusiveMinimum', () => {
      const result = getScalar({
        ...baseArg,
        item: {
          type: 'integer' as const,
          exclusiveMinimum: 5,
          name: 'test-item',
        },
      });

      expect(result.value).toBe('faker.number.int({min: 6})');
    });

    it('should end an integer before exclusiveMaximum', () => {
      const result = getScalar({
        ...baseArg,
        item: {
          type: 'integer' as const,
          exclusiveMaximum: 100,
          name: 'test-item',
        },
      });

      expect(result.value).toBe('faker.number.int({max: 99})');
    });

    it('should keep an integer inside fractional exclusive bounds', () => {
      const result = getScalar({
        ...baseArg,
        item: {
          type: 'integer' as const,
          exclusiveMinimum: 0.5,
          exclusiveMaximum: 3.5,
          name: 'test-item',
        },
      });

      expect(result.value).toBe('faker.number.int({min: 1, max: 3})');
    });

    it.each([
      [
        { exclusiveMinimum: 0, exclusiveMaximum: 1 },
        'faker.number.float({min: 0.01, max: 0.99, fractionDigits: 2})',
      ],
      [
        { exclusiveMinimum: 0 },
        'faker.number.float({min: 0.01, fractionDigits: 2})',
      ],
      [
        { minimum: 0, exclusiveMaximum: 1 },
        'faker.number.float({min: 0, max: 0.99, fractionDigits: 2})',
      ],
      [
        { exclusiveMinimum: 0.5, exclusiveMaximum: 0.6 },
        'faker.number.float({min: 0.51, max: 0.59, fractionDigits: 2})',
      ],
      [
        { exclusiveMinimum: 100, exclusiveMaximum: 100.01 },
        'faker.number.float({min: 100.001, max: 100.009, fractionDigits: 3})',
      ],
    ])(
      'should keep a number inside exclusive bounds when faker rounds to fractionDigits (%j)',
      (bounds, expected) => {
        const result = getScalar({
          ...baseArg,
          item: { type: 'number' as const, ...bounds, name: 'test-item' },
          mockOptions: { fractionDigits: 2 },
        });

        expect(result.value).toBe(expected);
      },
    );

    it('should use exclusiveMinimum and exclusiveMaximum values directly for number type', () => {
      const result = getScalar({
        ...baseArg,
        item: {
          type: 'number' as const,
          exclusiveMinimum: 0,
          exclusiveMaximum: 100,
          name: 'test-item',
        },
      });

      expect(result.value).toBe('faker.number.float({min: 0, max: 100})');
    });

    it.each([
      ['integer', 'faker.number.int({min: 10, max: 50})'],
      ['number', 'faker.number.float({min: 10, max: 50})'],
    ] as const)(
      'should keep a tighter minimum and maximum next to exclusive bounds (%s)',
      (type, expected) => {
        const result = getScalar({
          ...baseArg,
          item: {
            type,
            minimum: 10,
            exclusiveMinimum: 5,
            maximum: 50,
            exclusiveMaximum: 100,
            name: 'test-item',
          },
        });

        expect(result.value).toBe(expected);
      },
    );

    it.each([
      ['integer', 'faker.number.int({min: 6, max: 49})'],
      ['number', 'faker.number.float({min: 5, max: 50})'],
    ] as const)(
      'should use exclusive bounds that are tighter than or equal to minimum and maximum (%s)',
      (type, expected) => {
        const result = getScalar({
          ...baseArg,
          item: {
            type,
            minimum: 5,
            exclusiveMinimum: 5,
            maximum: 100,
            exclusiveMaximum: 50,
            name: 'test-item',
          },
        });

        expect(result.value).toBe(expected);
      },
    );

    it('should check a global numberMax against the tighter minimum', () => {
      const result = getScalar({
        ...baseArg,
        mockOptions: { numberMax: 10 },
        item: {
          type: 'integer' as const,
          minimum: 10,
          exclusiveMinimum: 5,
          name: 'test-item',
        },
      });

      expect(result.value).toBe('faker.number.int({min: 10, max: 10})');
    });

    // faker rounds `int` bounds inward and throws when no integer is left, so
    // a global bound is checked against the integers the schema allows.
    it.each([
      [
        { minimum: 10.2, exclusiveMinimum: 5 },
        { numberMax: 10.5 },
        'faker.number.int({min: 11})',
      ],
      [
        { maximum: 10.8, exclusiveMaximum: 15 },
        { numberMin: 10.5 },
        'faker.number.int({max: 10})',
      ],
    ] as const)(
      'should drop a global bound that leaves no integer in %j',
      (bounds, mockOptions, expected) => {
        const result = getScalar({
          ...baseArg,
          mockOptions,
          item: { type: 'integer', ...bounds, name: 'test-item' },
        });

        expect(result.value).toBe(expected);
      },
    );

    it('should keep a global bound inside a fractional range of a number', () => {
      const result = getScalar({
        ...baseArg,
        mockOptions: { numberMax: 10.5 },
        item: {
          type: 'number',
          minimum: 10.2,
          exclusiveMinimum: 5,
          name: 'test-item',
        },
      });

      expect(result.value).toBe('faker.number.float({min: 10.2, max: 10.5})');
    });

    // `faker.number.bigInt` passes its bounds to `BigInt()`, which throws on a
    // fraction.
    it('should round fractional inclusive bounds of a bigint inward', () => {
      const result = getScalar({
        ...baseArg,
        context: scalarContext({ useBigInt: true }),
        item: {
          type: 'integer',
          format: 'int64',
          minimum: 10.2,
          exclusiveMinimum: 5,
          maximum: 20.8,
          exclusiveMaximum: 25,
          name: 'test-item',
        },
      });

      expect(result.value).toBe('faker.number.bigInt({min: 11, max: 20})');
    });
  });
});

describe('getMockScalar (@-prefixed property names)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
    context: scalarContext(),
  };

  it('should preserve @type as a quoted property key in mock objects', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        name: 'MyResource',
        properties: {
          '@type': { type: 'string' },
          id: { type: 'integer' },
        },
        required: ['@type', 'id'],
      },
    });

    // Property key should be quoted as '@type', not sanitized to '_type' or 'type'
    expect(result.value).toContain("'@type'");
    expect(result.value).not.toContain('_type');
  });
});

describe('getMockScalar (pattern-backed string escaping)', () => {
  it('escapes regex patterns when generating faker.helpers.fromRegExp()', () => {
    const result = getScalar({
      item: {
        type: 'string' as const,
        pattern: String.raw`^\+?[1-9]\d{1,14}$`,
        name: 'phone',
      },
      imports: [],
      operationId: 'test-operation',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toBe(
      String.raw`faker.helpers.fromRegExp("^\\+?[1-9]\\d{1,14}$")`,
    );
  });

  it('preserves single quotes in regex patterns when stringifying them', () => {
    const result = getScalar({
      item: {
        type: 'string' as const,
        pattern: String.raw`^[a-zA-Z0-9']*$`,
        name: 'username',
      },
      imports: [],
      operationId: 'test-operation',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toBe(
      String.raw`faker.helpers.fromRegExp("^[a-zA-Z0-9']*$")`,
    );
  });
});

describe('getMockScalar (post-upgrader OAS 3.0 example handling)', () => {
  // OAS 3.0 inputs go through @scalar/openapi-parser's upgrade(), which
  // rewrites property-level `example: <value>` into `examples: [<value>]`
  // and deletes the singular field. The scalar getter must read the array
  // form so that useExamples keeps working for OAS 3.0 specs.
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
    mockOptions: { useExamples: true },
    context: scalarContext(),
  };

  it('uses examples[0] for a string property when useExamples is true', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        name: 'slug',
        examples: ['relaxation'],
      },
    });

    expect(result.value).toBe('"relaxation"');
  });
});

describe('getMockScalar (useDates + useExamples)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
    mockOptions: { useExamples: true },
    context: scalarContext({ useDates: true }),
  };

  it('wraps property-level date-time examples in new Date()', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        format: 'date-time',
        name: 'createdAt',
        example: '2023-12-31T06:46:39.477Z',
      },
    });

    expect(result.value).toBe('new Date("2023-12-31T06:46:39.477Z")');
  });

  it('wraps property-level date examples in new Date()', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string' as const,
        format: 'date',
        name: 'birthDate',
        example: '2023-12-31',
      },
    });

    expect(result.value).toBe('new Date("2023-12-31")');
  });

  it('wraps nested date fields inside property-level array examples', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        name: 'documents',
        items: {
          type: 'object',
          properties: {
            createdAt: { type: 'string', format: 'date-time' },
            id: { type: 'string', format: 'uuid' },
          },
        },
        example: [
          {
            createdAt: '2023-12-31T23:34:12.969Z',
            id: 'd8895621-ee99-4f57-87d2-c288217fa0bf',
          },
        ],
      },
    });

    expect(result.value).toBe(
      '[{ createdAt: new Date("2023-12-31T23:34:12.969Z"), id: "d8895621-ee99-4f57-87d2-c288217fa0bf" }]',
    );
  });
});

describe('getMockScalar (array items $ref extraction and recursion guard)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    splitMockImplementations: [],
    existingReferencedProperties: ['Foo'],
    context: scalarContext(),
  };

  it('returns [] when items.$ref is a circular reference', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        name: 'test-item',
        items: { $ref: '#/components/schemas/Foo' },
      },
    });

    expect(result.value).toBe('[]');
  });

  it('returns [] when items is allOf with a single circular $ref', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        name: 'test-item',
        items: { allOf: [{ $ref: '#/components/schemas/Foo' }] },
      },
    });

    expect(result.value).toBe('[]');
  });

  it('returns [] when items is oneOf with a single circular $ref', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        name: 'test-item',
        items: { oneOf: [{ $ref: '#/components/schemas/Foo' }] },
      },
    });

    expect(result.value).toBe('[]');
  });

  it('returns [] when items is anyOf with a single circular $ref', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        name: 'test-item',
        items: { anyOf: [{ $ref: '#/components/schemas/Foo' }] },
      },
    });

    expect(result.value).toBe('[]');
  });

  it('does not short-circuit for multi-element allOf even if one matches a visited ref', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'array' as const,
        name: 'test-item',
        items: {
          allOf: [
            { $ref: '#/components/schemas/Foo' },
            { $ref: '#/components/schemas/Bar' },
          ],
        },
      },
    });

    expect(result.value).not.toBe('[]');
  });
});

describe('getMockScalar (enum value escaping #3505)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  it('JS-escapes backslashes in string enum values', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: [
          String.raw`App\Models\Document`,
          String.raw`App\Models\Template`,
        ],
        name: 'visitableType',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe(
      String.raw`faker.helpers.arrayElement(['App\\Models\\Document','App\\Models\\Template'] as const)`,
    );
  });

  it('JS-escapes an enum value ending in a backslash', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['C:\\logs\\'],
        name: 'directoryPrefix',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe(
      String.raw`faker.helpers.arrayElement(['C:\\logs\\'] as const)`,
    );
  });

  it('does not escape forward slashes in enum values (#3530)', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['Asia/Tokyo', 'America/New_York'],
        name: 'timezone',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['Asia/Tokyo','America/New_York'] as const)",
    );
  });
});

describe('getMockScalar (schema-scoped overrides)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  const colorItem = (parentName: string) => ({
    type: 'string',
    name: 'color',
    parentName,
  });

  it('applies a schema-scoped override only inside the matching schema', () => {
    const mockOptions = {
      schemas: {
        Apple: { properties: { color: "'red'" } },
        Car: { properties: { color: "'midnight black'" } },
      },
    };

    const apple = getScalar({
      ...baseArg,
      item: colorItem('Apple'),
      mockOptions,
      context: scalarContext(),
    });
    expect(apple.value).toBe("'red'");
    expect(apple.overrided).toBe(true);

    const car = getScalar({
      ...baseArg,
      item: colorItem('Car'),
      mockOptions,
      context: scalarContext(),
    });
    expect(car.value).toBe("'midnight black'");
  });

  it('falls through to the default mock when the schema name does not match', () => {
    const result = getScalar({
      ...baseArg,
      item: colorItem('Banana'),
      mockOptions: { schemas: { Apple: { properties: { color: "'red'" } } } },
      context: scalarContext(),
    });

    expect(result.value).not.toBe("'red'");
    expect(result.value).toContain('faker.string.alpha');
  });

  it('does not apply a schema-scoped override when the item has no parentName', () => {
    const result = getScalar({
      ...baseArg,
      item: { type: 'string', name: 'color' },
      mockOptions: { schemas: { Apple: { properties: { color: "'red'" } } } },
      context: scalarContext(),
    });

    expect(result.value).toContain('faker.string.alpha');
  });

  it('prefers an operation-scoped override over a schema-scoped one', () => {
    const result = getScalar({
      ...baseArg,
      item: colorItem('Apple'),
      mockOptions: {
        operations: {
          'test-operation': { properties: { color: "'op-color'" } },
        },
        schemas: { Apple: { properties: { color: "'red'" } } },
      },
      context: scalarContext(),
    });

    expect(result.value).toBe("'op-color'");
  });

  it('prefers a schema-scoped override over a global property override', () => {
    const result = getScalar({
      ...baseArg,
      item: colorItem('Apple'),
      mockOptions: {
        properties: { color: "'global-color'" },
        schemas: { Apple: { properties: { color: "'red'" } } },
      },
      context: scalarContext(),
    });

    expect(result.value).toBe("'red'");
  });
});

describe('getMockScalar (referenced string enum by enumGenerationType #3690)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  const enumRefItem = {
    type: 'string',
    enum: ['ONE', 'TWO', 'THREE'],
    name: 'MyEnum',
    isRef: true,
  };

  it('inlines the enum values for `union` (a union type has no runtime value)', () => {
    const result = getScalar({
      ...baseArg,
      item: { ...enumRefItem },
      context: scalarContext({ enumGenerationType: EnumGeneration.UNION }),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['ONE','TWO','THREE'] as const)",
    );
    // No value import: the union type must not be referenced as a value.
    expect(result.imports).not.toContainEqual(
      expect.objectContaining({ name: 'MyEnum', values: true }),
    );
  });

  it('uses Object.values for `enum` (a native enum is a runtime object)', () => {
    const result = getScalar({
      ...baseArg,
      item: { ...enumRefItem },
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement(Object.values(MyEnum))',
    );
    expect(result.imports).toContainEqual(
      expect.objectContaining({ name: 'MyEnum', values: true }),
    );
  });

  it('uses Object.values for `const` (a const object is a runtime value)', () => {
    const result = getScalar({
      ...baseArg,
      item: { ...enumRefItem },
      context: scalarContext({ enumGenerationType: EnumGeneration.CONST }),
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement(Object.values(MyEnum))',
    );
    expect(result.imports).toContainEqual(
      expect.objectContaining({ name: 'MyEnum', values: true }),
    );
  });

  it.each(['zod', 'valibot'] as const)(
    'inlines the enum values when `schemas.type` is %s (#4535)',
    (schemaType) => {
      const result = getScalar({
        ...baseArg,
        item: { ...enumRefItem },
        context: scalarContext(
          { enumGenerationType: EnumGeneration.CONST },
          {
            schemas: {
              type: schemaType,
              path: './schemas',
              splitByTags: false,
            },
          },
        ),
      });

      expect(result.value).toBe(
        "faker.helpers.arrayElement(['ONE','TWO','THREE'] as const)",
      );
      expect(result.imports).not.toContainEqual(
        expect.objectContaining({ name: 'MyEnum', values: true }),
      );
    },
  );

  it('inlines a referenced enum whose members are not actually strings', () => {
    // Numeric members emit a numeric TS enum, and those compile to a two-way
    // map (`{1: 'NUMBER_1', NUMBER_1: 1}`). `Object.values` would then also
    // yield 'NUMBER_1'/'NUMBER_2', letting the mock return a value the schema
    // never declared, so these have to stay inlined.
    const result = getScalar({
      ...baseArg,
      item: mockItem({
        ...enumRefItem,
        enum: [1, 2],
      }),
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).not.toContain('Object.values');
    expect(result.value).toBe('faker.helpers.arrayElement([1,2] as MyEnum[])');
    expect(result.imports).not.toContainEqual(
      expect.objectContaining({ name: 'MyEnum', values: true }),
    );
  });
});

// An inline enum is cast through its parent, and `Pet['status']` on an
// optional key includes `undefined`. Once `exactOptional` spreads the key in
// instead of offering `undefined`, that `undefined` has to be cast out (#3912).
describe('getMockScalar (inline enum cast under exactOptional)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: ['Pet'],
    splitMockImplementations: [],
    context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
  };

  const statusItem = {
    type: 'string' as OpenApiPrimitiveSchemaType,
    enum: ['DRAFT', 'PUBLISHED'],
    name: 'status',
    parentName: 'Pet',
  };

  it('keeps the plain indexed-access cast by default', () => {
    const result = getMockScalar({ ...baseArg, item: statusItem });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['DRAFT','PUBLISHED'] as Pet['status'][])",
    );
  });

  it('excludes undefined from the indexed-access cast', () => {
    const result = getMockScalar({
      ...baseArg,
      item: statusItem,
      mockOptions: { exactOptional: true },
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['DRAFT','PUBLISHED'] as Exclude<Pet['status'], undefined>[])",
    );
  });

  it('excludes undefined from an array property cast', () => {
    const result = getMockScalar({
      ...baseArg,
      item: { ...statusItem, name: 'tags', path: '#.tags.[]' },
      mockOptions: { exactOptional: true },
      isArrayItems: true,
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElements(['DRAFT','PUBLISHED'] as NonNullable<Pet['tags']>)",
    );
  });
});

describe('getMockScalar (inline enum array cast)', () => {
  it.each([
    ['#.days.[].[]', "NonNullable<Out['days.[]']>"],
    ['#.days.[].[].[]', "NonNullable<NonNullable<Out['days.[]']>[number]>"],
  ])('reads a name like a position as a name: %s', (path, type) => {
    const result = getMockScalar({
      item: {
        type: 'string',
        enum: ['2026-01-01'],
        name: 'days.[]',
        path,
        parentName: 'Out',
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: ['Out'],
      splitMockImplementations: [],
      isArrayItems: true,
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe(
      `faker.helpers.arrayElements(['2026-01-01'] as ${type})`,
    );
  });

  it('casts nested items to the inner array', () => {
    const result = getScalar({
      item: {
        type: 'array',
        name: 'days',
        path: '#.days',
        items: {
          type: 'array',
          items: { type: 'string', format: 'date', enum: ['2026-01-01'] },
        },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: ['Out'],
      splitMockImplementations: [],
      context: scalarContext({
        useDates: true,
        enumGenerationType: EnumGeneration.ENUM,
      }),
    });

    expect(result.value).toContain(
      "faker.helpers.arrayElements(['2026-01-01'] as NonNullable<NonNullable<Out['days']>[number]>)",
    );
  });

  it('casts to the array without the undefined of an optional key', () => {
    const result = getScalar({
      item: {
        type: 'array',
        name: 'days',
        path: '#.days',
        items: { type: 'string', format: 'date', enum: ['2026-01-01'] },
      },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: ['Out'],
      splitMockImplementations: [],
      context: scalarContext({
        useDates: true,
        enumGenerationType: EnumGeneration.ENUM,
      }),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElements(['2026-01-01'] as NonNullable<Out['days']>)",
    );
  });
});

describe('getMockScalar (enum member type confusion)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  // The declared `type` and the members both come from the document and need
  // not agree. Quoting keyed off the declared type let a string member under a
  // numeric/boolean type through as a live expression.
  it('quotes a string member declared under type: integer', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'integer',
        enum: ['(globalThis.pwned=1)'],
        name: 'numEnum',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['(globalThis.pwned=1)'] as const)",
    );
  });

  it('quotes a string member declared under type: boolean', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'boolean',
        enum: ['(globalThis.pwned=1)'],
        name: 'boolEnum',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['(globalThis.pwned=1)'] as const)",
    );
  });

  it('escapes a quote in a string member declared under type: integer', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'integer',
        enum: ["a',(globalThis.pwned=1),'b"],
        name: 'numEnum',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe(
      String.raw`faker.helpers.arrayElement(['a\',(globalThis.pwned=1),\'b'] as const)`,
    );
  });

  it('emits a numeric member declared under type: string without crashing', () => {
    const result = getScalar({
      ...baseArg,
      item: mockItem({
        type: 'string',
        enum: [1, 2],
        name: 'strEnum',
      }),
      context: scalarContext(),
    });

    expect(result.value).toBe('faker.helpers.arrayElement([1,2] as const)');
  });

  it('serializes an object member instead of emitting [object Object]', () => {
    const result = getScalar({
      ...baseArg,
      item: mockItem({
        type: 'integer',
        enum: [{ a: 1 }],
        name: 'objEnum',
      }),
      context: scalarContext(),
    });

    expect(result.value).toBe('faker.helpers.arrayElement([{"a":1}] as const)');
    expect(result.value).not.toContain('[object Object]');
  });

  it('leaves genuine numeric and boolean members unquoted', () => {
    expect(
      getScalar({
        ...baseArg,
        item: mockItem({
          type: 'integer',
          enum: [1, 2],
          name: 'numEnum',
        }),
        context: scalarContext(),
      }).value,
    ).toBe('faker.helpers.arrayElement([1,2] as const)');

    expect(
      getScalar({
        ...baseArg,
        item: mockItem({
          type: 'boolean',
          enum: [true, false],
          name: 'boolEnum',
        }),
        context: scalarContext(),
      }).value,
    ).toBe('faker.helpers.arrayElement([true,false] as const)');
  });
});

describe('getMockScalar (numeric constraint safety)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  const payload = '0, x:(globalThis.pwned=1)';

  // These land inside faker call arguments as bare expressions
  // (`faker.number.int({min: ${numMin}})`), so a non-numeric value would be
  // spliced in as live code that runs when the mock factory is called.
  it.each([
    ['minimum', { type: 'integer', minimum: payload }],
    ['maximum', { type: 'integer', maximum: payload }],
    ['multipleOf', { type: 'integer', multipleOf: payload }],
    ['minLength', { type: 'string', minLength: payload }],
    ['maxLength', { type: 'string', maxLength: payload }],
    [
      'minItems',
      { type: 'array', minItems: payload, items: { type: 'string' } },
    ],
    [
      'maxItems',
      { type: 'array', maxItems: payload, items: { type: 'string' } },
    ],
  ])('rejects a non-numeric %s', (label, schema) => {
    expect(() =>
      getScalar({
        ...baseArg,
        item: mockItem({
          ...schema,
          name: 'field',
        }),
        // Faker v9: `multipleOf` is only emitted on that version, so the
        // constraint is only reachable there.
        context: scalarContext(
          {},
          { packageJson: { dependencies: { '@faker-js/faker': '^9.0.0' } } },
        ),
      }),
    ).toThrow(new RegExp(`"${label}" constraint is not a finite number`));
  });

  it('still emits genuine numeric bounds', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'integer',
        minimum: 3,
        maximum: 42,
        name: 'count',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe('faker.number.int({min: 3, max: 42})');
  });
});

describe('getMockScalar (non-finite numeric constraints)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  // A YAML document can express `.nan` / `.inf`, which are numbers and so pass
  // a `typeof` check, but would emit `min: NaN` / `max: Infinity` into the
  // generated mock.
  it.each<[string, Record<string, unknown>]>([
    ['exclusiveMinimum NaN', { exclusiveMinimum: Number.NaN }],
    ['exclusiveMaximum NaN', { exclusiveMaximum: Number.NaN }],
    [
      'exclusiveMinimum -Infinity',
      { exclusiveMinimum: Number.NEGATIVE_INFINITY },
    ],
    [
      'exclusiveMaximum Infinity',
      { exclusiveMaximum: Number.POSITIVE_INFINITY },
    ],
    ['minimum Infinity', { minimum: Number.POSITIVE_INFINITY }],
    ['maximum NaN', { maximum: Number.NaN }],
  ])('rejects %s', (_label, constraint) => {
    expect(() =>
      getScalar({
        ...baseArg,
        item: {
          type: 'number',
          ...constraint,
          name: 'field',
        } as never,
        context: scalarContext(),
      }),
    ).toThrow(/constraint is not a finite number/);
  });

  it('still emits finite exclusive bounds', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'integer',
        exclusiveMinimum: 1,
        exclusiveMaximum: 9,
        name: 'field',
      } as never,
      context: scalarContext(),
    });

    expect(result.value).toBe('faker.number.int({min: 2, max: 8})');
  });
});

describe('getMockScalar (enum type-cast name injection)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    splitMockImplementations: [],
  };

  /**
   * The enum expression is emitted at the *value* side of a generated
   * object-literal entry. Rebuild that entry and count what the TypeScript
   * parser actually sees: one property means the value stayed contained, more
   * than one means the name broke out of the cast and the enclosing call and
   * introduced siblings — which is the whole exploit.
   */
  function propertyCount(key: string, value: string): number {
    const { program, errors } = parseTypeScript(
      `const m = { ${getKey(key)}: ${value} };`,
    );
    // A payload that breaks out of the literal either fails to parse or
    // leaves extra statements or properties behind.
    if (errors.length > 0 || program.body.length !== 1) return -1;
    const [statement] = program.body;
    const init =
      statement.type === 'VariableDeclaration'
        ? statement.declarations[0]?.init
        : undefined;
    return init?.type === 'ObjectExpression' ? init.properties.length : -1;
  }

  // Regression for GHSA-w68h-2r38-4cqq. Under `enumGenerationType: 'enum'` the
  // property name was spliced raw into the cast annotating the enum expression.
  // `getKey` escapes the key side of the object-literal entry; the value side
  // is this cast, and it was quoting the name by hand. A quote in the name
  // closed the cast, then the call, and the remainder became sibling
  // properties whose initializers run when the mock is constructed at test
  // time.
  const PAYLOAD =
    "k'][]), __pwned: (globalThis.__x = 1), z: (0 as unknown as Parent['k";

  it('escapes the property name in the parent indexed-access cast', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['A', 'B'],
        name: PAYLOAD,
        parentName: 'Parent',
      } as never,
      existingReferencedProperties: ['Parent'],
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe(
      String.raw`faker.helpers.arrayElement(['A','B'] as Parent['k\'][]), __pwned: (globalThis.__x = 1), z: (0 as unknown as Parent[\'k'][])`,
    );
    expect(propertyCount(PAYLOAD, result.value)).toBe(1);
  });

  it('leaves an ordinary property name byte-identical', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['A', 'B'],
        name: 'status',
        parentName: 'Parent',
      } as never,
      existingReferencedProperties: ['Parent'],
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['A','B'] as Parent['status'][])",
    );
  });

  // The other sink: with no enclosing `$ref` the name goes into identifier
  // position, where there is no quote to escape and nothing to escape it with.
  // A name that is not a type reference names no importable type either, so
  // the cast is dropped for the `as const` the other generation types emit.
  const ROOT_PAYLOAD =
    'Evil[]), __pwned: (globalThis.__y = 1), z: (0 as unknown as Evil';

  it('does not emit a non-identifier schema name bare in the type cast', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['A', 'B'],
        name: ROOT_PAYLOAD,
      } as never,
      existingReferencedProperties: [],
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe("faker.helpers.arrayElement(['A','B'] as const)");
    expect(propertyCount(ROOT_PAYLOAD, result.value)).toBe(1);
    // No phantom import either — there is no type by that name to import.
    expect(result.imports).not.toContainEqual(
      expect.objectContaining({ name: ROOT_PAYLOAD }),
    );
  });

  it('still casts to a valid identifier schema name', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['A', 'B'],
        name: 'MyEnum',
      } as never,
      existingReferencedProperties: [],
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['A','B'] as MyEnum[])",
    );
    expect(result.imports).toContainEqual(
      expect.objectContaining({ name: 'MyEnum' }),
    );
  });

  it('keeps casting a name that already carries an array suffix', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['A', 'B'],
        name: 'MyEnum[]',
      } as never,
      existingReferencedProperties: [],
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement(['A','B'] as MyEnum[])",
    );
    // The imported type is `MyEnum`. `MyEnum[]` is an array of it, not a name
    // anything exports, so importing that would leave the cast unresolved.
    expect(result.imports).toContainEqual(
      expect.objectContaining({ name: 'MyEnum' }),
    );
  });

  // `parentReference` comes from resolved `$ref` names, which core sanitizes
  // in `getRefInfo`, so this is defense in depth rather than a demonstrated
  // exploit — but it sits in the same identifier position as the sink above.
  it('drops the cast when the parent reference is not an identifier', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        enum: ['A', 'B'],
        name: 'status',
        parentName: 'x',
      } as never,
      existingReferencedProperties: [
        "P'], __pwned: (globalThis.__z = 1), q: ['",
      ],
      context: scalarContext({ enumGenerationType: EnumGeneration.ENUM }),
    });

    expect(result.value).toBe("faker.helpers.arrayElement(['A','B'] as const)");
  });
});

describe('getMockScalar (format lookup is own-property only)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  // `format` is a free-form annotation that no upstream validator constrains,
  // so an inherited key must not resolve: the lookup used to return the
  // prototype member itself, which is a truthy non-string and reaches the
  // generated file as `function Object() { [native code] }`.
  it.each([
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    '__proto__',
  ])('falls back to the type mock for the inherited format %s', (format) => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        format,
        name: 'foo',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe('faker.string.alpha()');
  });

  it('still resolves an own format key', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        format: 'email',
        name: 'foo',
      },
      context: scalarContext(),
    });

    expect(result.value).toBe('faker.internet.email()');
  });

  // A user override named after a prototype member is an own property of
  // ALL_FORMAT, so the guard must let it through rather than treat the name
  // itself as suspect.
  it('resolves a user format override that shadows a prototype member', () => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'string',
        format: 'constructor',
        name: 'foo',
      },
      mockOptions: { format: { constructor: 'faker.lorem.word()' } },
      context: scalarContext(),
    });

    expect(result.value).toBe('faker.lorem.word()');
  });
});

describe('getMockScalar (enum and const next to a format)', () => {
  const getValue = (item: Record<string, unknown>, useDates = false) =>
    getScalar({
      item: { type: 'string', name: 'value', ...item },
      imports: [],
      operationId: 'getItem',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext({ useDates }),
    }).value;

  it.each([
    ['uri', 'https://a.example'],
    ['uuid', '7f2c3b0e-8b1f-4c56-9d0a-1f2e3d4c5b6a'],
    ['email', 'a@example.com'],
    ['date', '2026-01-01'],
    ['date-time', '2026-01-01T00:00:00Z'],
  ])('only picks the listed values of a %s', (format, value) => {
    expect(getValue({ format, enum: [value] })).toBe(
      `faker.helpers.arrayElement(['${value}'] as const)`,
    );
    expect(getValue({ format, const: value })).toBe(`"${value}"`);
  });

  it('only uses the const or enum values of a date with useDates', () => {
    expect(getValue({ format: 'date', const: '2026-01-01' }, true)).toBe(
      '"2026-01-01"',
    );
    expect(getValue({ format: 'date', enum: ['2026-01-01'] }, true)).toBe(
      "faker.helpers.arrayElement(['2026-01-01'] as const)",
    );
  });

  it.each([true, false])(
    'does not replace an array of nullable enum items with null, useDates %s',
    (useDates) => {
      expect(
        getValue(
          {
            type: 'array',
            items: {
              type: ['string', 'null'],
              format: 'date',
              enum: ['2026-01-01', null],
            },
          },
          useDates,
        ),
      ).toBe("faker.helpers.arrayElements(['2026-01-01',null] as const)");
    },
  );

  it('keeps the format mock without an enum or const', () => {
    expect(getValue({ format: 'uri' })).toBe('faker.internet.url()');
  });
});

describe('getMockScalar (formatType)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };
  const dateTime = { type: 'string', format: 'date-time', name: 'startsAt' };
  const dayjsImport = { name: 'dayjs', importPath: 'dayjs', default: true };

  it('uses the mapped mock and its import', () => {
    const result = getScalar({
      ...baseArg,
      item: dateTime,
      context: scalarContext({
        formatType: {
          'date-time': {
            type: 'Dayjs',
            mock: 'dayjs(faker.date.past())',
            mockImport: dayjsImport,
            decode: 'dayjs',
            decodeImport: dayjsImport,
          },
        },
      }),
    });

    expect(result.value).toBe('dayjs(faker.date.past())');
    expect(result.imports).toEqual([{ ...dayjsImport, values: true }]);
  });

  it('decodes the faker string without a mock', () => {
    const result = getScalar({
      ...baseArg,
      item: dateTime,
      context: scalarContext({
        formatType: {
          'date-time': {
            type: 'Dayjs',
            decode: 'dayjs',
            decodeImport: dayjsImport,
          },
        },
      }),
    });

    expect(result.value).toBe(
      "dayjs(faker.date.past().toISOString().slice(0, 19) + 'Z')",
    );
    expect(result.imports).toEqual([{ ...dayjsImport, values: true }]);
  });

  it('mocks a mapped format faker has no generator for', () => {
    const item = {
      type: 'string',
      format: 'money',
      pattern: '^[0-9]+$',
      name: 'price',
    };
    const mock = (formatType: {
      type: string;
      mock?: string;
      decode?: string;
    }) =>
      getScalar({
        ...baseArg,
        item,
        context: scalarContext({ formatType: { money: formatType } }),
      }).value;

    expect(mock({ type: 'Big', mock: 'Big(1)', decode: 'Big' })).toBe('Big(1)');
    expect(mock({ type: 'Big', decode: 'Big' })).toBe(
      'Big(faker.helpers.fromRegExp("^[0-9]+$"))',
    );
  });

  it('keeps the enum mock of a mapped format', () => {
    const result = getScalar({
      ...baseArg,
      item: { ...dateTime, enum: ['2024-01-01T00:00:00Z'] },
      context: scalarContext({
        formatType: { 'date-time': { type: 'Dayjs' } },
      }),
    });

    expect(result.value).not.toContain('dayjs');
  });

  it('treats a Date mapping like useDates', () => {
    const result = getScalar({
      ...baseArg,
      item: dateTime,
      context: scalarContext({
        formatType: { 'date-time': { type: 'Date' } },
      }),
    });

    expect(result.value).toBe(
      "new Date(faker.date.past().toISOString().slice(0, 19) + 'Z')",
    );
  });

  it('treats a plain string mapping as a string mock without requiring mock or decode', () => {
    const dateItem = {
      type: 'string',
      format: 'date',
      name: 'birthday',
    } as MockSchemaObject;
    const plain = getScalar({
      ...baseArg,
      item: dateItem,
      context: scalarContext({
        useDates: true,
        formatType: { date: { type: 'string' } },
      }),
    });
    expect(plain.value).toBe('faker.date.past().toISOString().slice(0, 10)');

    const customMock = getScalar({
      ...baseArg,
      item: dateItem,
      context: scalarContext({
        useDates: true,
        formatType: { date: { type: 'string', mock: "'2026-01-01'" } },
      }),
    });
    expect(customMock.value).toBe("'2026-01-01'");

    const binaryItem = {
      type: 'string',
      format: 'binary',
      name: 'payload',
    } as MockSchemaObject;
    const plainBinary = getScalar({
      ...baseArg,
      item: binaryItem,
      context: scalarContext({
        formatType: { binary: { type: 'string' } },
      }),
    });
    expect(plainBinary.value).toBe('faker.string.alpha()');

    const decodedBinary = getScalar({
      ...baseArg,
      item: binaryItem,
      context: scalarContext({
        formatType: { binary: { type: 'string', decode: 'toHex' } },
      }),
    });
    expect(decodedBinary.value).toBe('toHex(faker.string.alpha())');

    const overriddenBinary = getScalar({
      ...baseArg,
      item: binaryItem,
      mockOptions: { format: { binary: "'wire-value'" } },
      context: scalarContext({
        formatType: { binary: { type: 'string' } },
      }),
    });
    expect(overriddenBinary.value).toBe("'wire-value'");

    const overriddenDecodedBinary = getScalar({
      ...baseArg,
      item: binaryItem,
      mockOptions: { format: { binary: "'wire-value'" } },
      context: scalarContext({
        formatType: { binary: { type: 'string', decode: 'toHex' } },
      }),
    });
    expect(overriddenDecodedBinary.value).toBe("toHex('wire-value')");
  });

  it('fails without mock or decode', () => {
    expect(() =>
      getScalar({
        ...baseArg,
        item: dateTime,
        context: scalarContext({
          formatType: { 'date-time': { type: 'Dayjs' } },
        }),
      }),
    ).toThrow(
      'override.formatType.date-time (Dayjs): mocks need `mock` or `decode`',
    );
  });
});

describe('getMockScalar (single numeric bound)', () => {
  // faker defaults the missing bound (`min: 0`, and `max: 1` for floats)
  // and throws when it ends up on the wrong side of the spec's bound.
  it.each([
    [{ type: 'number', minimum: 5 }, 'faker.number.float({min: 5, max: 105})'],
    [
      { type: 'number', exclusiveMinimum: 5 },
      'faker.number.float({min: 5, max: 105})',
    ],
    [
      { type: 'number', maximum: -5 },
      'faker.number.float({min: -105, max: -5})',
    ],
    [{ type: 'number', minimum: 0.5 }, 'faker.number.float({min: 0.5})'],
    [
      { type: 'integer', maximum: -5 },
      'faker.number.int({min: -105, max: -5})',
    ],
    [
      { type: 'integer', exclusiveMaximum: 0 },
      'faker.number.int({min: -101, max: -1})',
    ],
  ])('derives the missing bound for %j', (item, expected) => {
    const result = getScalar({
      item: { name: 'test-item', ...item },
      imports: [],
      operationId: 'test',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toBe(expected);
  });
});

describe('getMockScalar (global numberMin/numberMax)', () => {
  it.each([
    [{ type: 'integer', minimum: 1000 }, 'faker.number.int({min: 1000})'],
    [
      { type: 'integer', exclusiveMinimum: 100 },
      'faker.number.int({min: 101})',
    ],
    [
      { type: 'integer', maximum: -5 },
      'faker.number.int({min: -105, max: -5})',
    ],
    [
      { type: 'number', minimum: 1000 },
      'faker.number.float({min: 1000, max: 1100})',
    ],
    [{ type: 'integer', minimum: 50 }, 'faker.number.int({min: 50, max: 100})'],
    [{ type: 'integer', maximum: 50 }, 'faker.number.int({min: 0, max: 50})'],
    // A global bound that equals an inclusive schema bound is a valid
    // single-value range, so it is kept.
    [
      { type: 'integer', minimum: 100 },
      'faker.number.int({min: 100, max: 100})',
    ],
    [{ type: 'integer', maximum: 0 }, 'faker.number.int({min: 0, max: 0})'],
    [
      { type: 'number', minimum: 100 },
      'faker.number.float({min: 100, max: 100})',
    ],
    [{ type: 'number', maximum: 0 }, 'faker.number.float({min: 0, max: 0})'],
    // ...but not one that equals an exclusive bound, which leaves no value.
    [
      { type: 'integer', exclusiveMaximum: 0 },
      'faker.number.int({min: -101, max: -1})',
    ],
  ])(
    'does not put a global bound past the schema bound for %j',
    (item, expected) => {
      const result = getScalar({
        item: { name: 'test-item', ...item },
        imports: [],
        operationId: 'test',
        tags: [],
        existingReferencedProperties: [],
        splitMockImplementations: [],
        mockOptions: { numberMin: 0, numberMax: 100 },
        context: scalarContext(),
      });

      expect(result.value).toBe(expected);
    },
  );
});

describe('getMockScalar (exclusive bounds with real faker)', () => {
  const baseArg = {
    imports: [],
    operationId: 'test-operation',
    tags: [],
    existingReferencedProperties: [],
    splitMockImplementations: [],
  };

  const generate = (
    bounds: {
      exclusiveMinimum?: number;
      exclusiveMaximum?: number;
      minimum?: number;
      maximum?: number;
    },
    multipleOf?: number,
  ) => {
    const result = getScalar({
      ...baseArg,
      item: {
        type: 'number' as const,
        ...bounds,
        ...(multipleOf === undefined ? {} : { multipleOf }),
        name: 'test-item',
      },
      mockOptions: { fractionDigits: 2 },
      context: scalarContext(
        {},
        { packageJson: { dependencies: { '@faker-js/faker': '^9.0.0' } } },
      ),
    });
    return () => runInNewContext(`(${result.value})`, { faker }) as number;
  };

  it.each([
    [0.06, 0.08],
    [0.28, 0.3],
    [0.56, 0.58],
    [1.09, 1.11],
    [0, 1],
    [100, 100.01],
  ])('keeps the value of (%d, %d) inside the bounds', (min, max) => {
    const mock = generate({ exclusiveMinimum: min, exclusiveMaximum: max });

    for (let i = 0; i < 200; i++) {
      const value = mock();
      expect(value).toBeGreaterThan(min);
      expect(value).toBeLessThan(max);
    }
  });

  it('keeps the only multiple inside the bounds', () => {
    const mock = generate(
      { exclusiveMinimum: 0.12, exclusiveMaximum: 0.15 },
      0.125,
    );

    expect(mock()).toBe(0.125);
  });

  it('keeps a huge number with a one-step range below its exclusive maximum', () => {
    const mock = generate({
      minimum: 2000000000,
      exclusiveMaximum: 2000000000.0000002,
    });

    for (let i = 0; i < 200; i++) {
      expect(mock()).toBeLessThan(2000000000.0000002);
    }
  });

  it('keeps a range of one floating point step inside the bounds without raising the precision', () => {
    const mock = generate({
      minimum: -300000,
      exclusiveMaximum: -299999.9999999998,
    });

    for (let i = 0; i < 200; i++) {
      expect(mock()).toBeLessThan(-299999.9999999998);
    }
  });

  it('does not throw when the exclusive range is almost closed', () => {
    const mock = generate({
      exclusiveMinimum: 0.12,
      maximum: 0.12000999999999999,
    });

    for (let i = 0; i < 200; i++) {
      const value = mock();
      expect(value).toBeGreaterThan(0.12);
      expect(value).toBeLessThanOrEqual(0.12000999999999999);
    }
  });

  it.each([
    [{ exclusiveMinimum: 0 }, 5],
    [{ exclusiveMaximum: 0 }, 1000],
  ])(
    'does not throw for one exclusive bound %j with multipleOf %d',
    (bounds, multipleOf) => {
      const mock = generate(bounds, multipleOf);

      for (let i = 0; i < 50; i++) {
        expect(Number.isFinite(mock())).toBe(true);
      }
    },
  );
});

describe('getMockScalar (contentMediaType and contentEncoding)', () => {
  it('mocks base64-encoded octet-stream strings as strings instead of Blob (#5115)', () => {
    const result = getScalar({
      item: {
        name: 'enc',
        type: 'string',
        contentMediaType: 'application/octet-stream',
        contentEncoding: 'base64',
      },
      imports: [],
      operationId: 'getEncoded',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).not.toContain('new Blob([');
    expect(result.value).toContain('faker.string.');
  });

  it('still mocks octet-stream without contentEncoding as Blob (#5115)', () => {
    const result = getScalar({
      item: {
        name: 'raw',
        type: 'string',
        contentMediaType: 'application/octet-stream',
      },
      imports: [],
      operationId: 'getRaw',
      tags: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      context: scalarContext(),
    });

    expect(result.value).toContain('new Blob([');
  });
});
