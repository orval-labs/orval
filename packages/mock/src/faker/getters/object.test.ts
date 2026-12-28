import { EnumGeneration } from '@orval/core';
import type {
  ContextSpec,
  MockOptions,
  OpenApiNonBooleanSchemaObject,
  OpenApiSchemaObject,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../../../../core/src/test-utils';
import type { MockSchemaObject } from '../../types';
import { getMockObject } from './object';

function mockObjectItem(
  item: Record<string, unknown> & { name: string },
): MockSchemaObject {
  return item as MockSchemaObject;
}

function getObject(
  args: Omit<Parameters<typeof getMockObject>[0], 'item'> & {
    item: Record<string, unknown> & { name: string };
  },
) {
  return getMockObject({ ...args, item: mockObjectItem(args.item) });
}

const petSchema = mockObjectItem({
  name: 'Pet',
  type: 'object',
  required: ['id', 'name'],
  properties: {
    id: { type: 'integer', format: 'int64' },
    name: { type: 'string' },
    birthDate: {
      type: ['string', 'null'],
      format: 'date-time',
    },
    tag: { type: ['string', 'null'] },
    photoUrls: {
      type: ['array', 'null'],
      items: { type: 'string' },
    },
  },
});

describe('getMockObject', () => {
  const context: ContextSpec = createTestContextSpec();

  const getObjectMock = (
    item: Record<string, unknown> & { name: string },
    mockOptions?: MockOptions,
    contextSpec = context,
  ) =>
    getObject({
      item: mockObjectItem(item),
      operationId: 'getPetById',
      tags: [],
      context: contextSpec,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      mockOptions,
    });

  it.each([false, true])(
    'keeps one property present in a closed nonempty object (exactOptional=%s)',
    (exactOptional) => {
      const { value } = getObjectMock(
        {
          name: 'Filter',
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            rejected: false,
            negated: { not: {} },
            color: { type: 'string' },
            tag: { type: 'string' },
          },
        },
        { exactOptional },
      );

      expect(value).toBe(
        exactOptional
          ? '{color: faker.string.alpha(), ...(faker.datatype.boolean() ? {tag: faker.string.alpha()} : {})}'
          : '{color: faker.string.alpha(), tag: faker.helpers.arrayElement([faker.string.alpha(), undefined])}',
      );
    },
  );

  it.each([
    [
      undefined,
      '{id: faker.string.alpha(), rejected: undefined, negated: undefined, referenced: undefined}',
    ],
    [
      { required: true },
      '{id: faker.string.alpha(), rejected: undefined, negated: undefined, referenced: undefined}',
    ],
    [{ exactOptional: true }, '{id: faker.string.alpha()}'],
  ])(
    'mocks optional properties that accept no value as absent (%j)',
    (mockOptions, expected) => {
      const { value } = getObjectMock(
        {
          name: 'Filter',
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string' },
            rejected: false,
            negated: { not: {} },
            referenced: { $ref: '#/components/schemas/Never' },
          },
        },
        mockOptions,
        createTestContextSpec({
          spec: { components: { schemas: { Never: false } } },
        }),
      );

      expect(value).toBe(expected);
    },
  );

  it.each([
    [undefined, 'faker.helpers.arrayElement([{card: undefined},])'],
    [{ exactOptional: true }, 'faker.helpers.arrayElement([{},])'],
  ])(
    'keeps a oneOf variant whose only property accepts no value (%j)',
    (mockOptions, expected) => {
      const { value } = getObjectMock(
        {
          name: 'Payment',
          oneOf: [{ type: 'object', properties: { card: false } }],
        },
        mockOptions,
      );

      expect(value).toBe(expected);
    },
  );

  it('keeps the mock override of a property that accepts no value', () => {
    const { value } = getObjectMock(
      { name: 'Filter', type: 'object', properties: { rejected: false } },
      { properties: { rejected: 'custom()' } },
    );

    expect(value).toBe('{rejected: custom()}');
  });

  describe('dictionary bounds', () => {
    const dictionary = (bounds: Record<string, number>) =>
      getObjectMock({
        name: 'Labels',
        type: 'object',
        additionalProperties: { type: 'string' },
        ...bounds,
      }).value;

    it('keeps one generated entry without bounds', () => {
      expect(dictionary({})).toBe(
        `{
        [faker.string.alphanumeric(5)]: faker.string.alpha()
      }`,
      );
    });

    it.each([
      [{ minProperties: 3, maxProperties: 5 }, 'min: 3, max: 5'],
      [{ minProperties: 2 }, 'min: 2, max: 2'],
      [{ maxProperties: 4 }, 'min: 1, max: 4'],
      [{ maxProperties: 0 }, 'min: 0, max: 0'],
    ])('generates a key count within %o', (bounds, range) => {
      expect(dictionary(bounds)).toBe(
        `{...Object.fromEntries(Array.from({ length: faker.number.int({${range}}) }, (_, i) => [\`\${faker.string.alphanumeric(5)}\${i}\`, faker.string.alpha()]))}`,
      );
    });
  });

  it('generates a bounded key count for additionalProperties: true', () => {
    expect(
      getObjectMock({
        name: 'Labels',
        type: 'object',
        additionalProperties: true,
        minProperties: 2,
      }).value,
    ).toBe(
      `{...Object.fromEntries(Array.from({ length: faker.number.int({min: 2, max: 2}) }, (_, i) => [\`\${faker.string.alphanumeric(5)}\${i}\`, {}]))}`,
    );
  });

  it.each([[{}], [{ maxProperties: 1 }]])(
    'keeps an empty mock for additionalProperties: true with %o',
    (bounds) => {
      expect(
        getObjectMock({
          name: 'Labels',
          type: 'object',
          additionalProperties: true,
          ...bounds,
        }).value,
      ).toBe('{}');
    },
  );

  it('keeps the existing mock for a required-only anyOf', () => {
    const item = {
      name: 'Filter',
      type: 'object',
      additionalProperties: false,
      properties: { color: { type: 'string' }, tag: { type: 'string' } },
      anyOf: [{ required: ['color'] }, { required: ['tag'] }],
    };

    expect(getObjectMock({ ...item, minProperties: 1 }).value).toBe(
      getObjectMock(item).value,
    );
  });

  it('generates object properties for nullable object type arrays (OpenAPI 3.1)', () => {
    const result = getObject({
      item: {
        name: 'nullableObject',
        type: ['object', 'null'],
        properties: {
          id: {
            type: 'string',
          },
        },
      },
      operationId: 'getNullableObject',
      tags: [],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement([{id: faker.helpers.arrayElement([faker.string.alpha(), undefined])},null,])',
    );
  });

  it('generates object properties for nullable object with required fields (OpenAPI 3.1)', () => {
    const result = getObject({
      item: {
        name: 'nullableObject',
        type: ['object', 'null'],
        properties: {
          id: {
            type: 'string',
          },
          name: {
            type: 'string',
          },
        },
        required: ['id'],
      },
      operationId: 'getNullableObject',
      tags: [],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement([{id: faker.string.alpha(), name: faker.helpers.arrayElement([faker.string.alpha(), undefined])},null,])',
    );
  });

  it('returns empty object variant when nullable object has no properties (OpenAPI 3.1)', () => {
    const result = getObject({
      item: {
        name: 'nullableObject',
        type: ['object', 'null'],
      },
      operationId: 'getNullableObject',
      tags: [],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe('faker.helpers.arrayElement([{}, null])');
  });

  it('does not emit null for nullable object schemas when nonNullable is true', () => {
    const result = getObjectMock(
      {
        name: 'nullableWidget',
        type: ['object', 'null'],
        properties: {
          id: { type: 'string' },
        },
      },
      { nonNullable: true },
    );

    expect(result.value).not.toContain('null');
    expect(result.value).toContain('id:');
  });

  it('wraps nullable object schemas with null when nonNullable is false', () => {
    const result = getObjectMock({
      name: 'nullableWidget',
      type: ['object', 'null'],
      properties: {
        id: { type: 'string' },
      },
    });

    // A 3.1 type union is rendered by `combineSchemasMock` as an `anyOf`, so
    // the null arrives as its own branch of the union rather than as a
    // `getNullable` wrapper placed around the finished object.
    expect(result.value).toBe(
      'faker.helpers.arrayElement([{id: faker.helpers.arrayElement([faker.string.alpha(), undefined])},null,])',
    );
    expect(result.value).toMatch(/^faker\.helpers\.arrayElement\(\[\{/);
    // The branch reports the null it rendered, so a caller holding this value
    // -- the object property loop -- knows not to wrap it a second time. The
    // 3.0 path reports the same thing from `wrapRootNullableObjectValue`.
    expect(result.nullWrapped).toBe(true);
  });

  it('wraps nullable object schemas without properties at the root', () => {
    const result = getObjectMock({
      name: 'nullableWidget',
      type: ['object', 'null'],
    });

    expect(result.value).toBe('faker.helpers.arrayElement([{}, null])');
    // Same as above for the propertyless early return.
    expect(result.nullWrapped).toBe(true);
  });

  it('wraps optional nullable properties with null by default', () => {
    const result = getObjectMock(petSchema);

    expect(result.value).toContain(', null]');
    expect(result.value).toMatch(/birthDate: faker\.helpers\.arrayElement\(/);
    expect(result.value).toMatch(/tag: faker\.helpers\.arrayElement\(/);
  });

  it('does not emit null branches when nonNullable is true', () => {
    const result = getObjectMock(petSchema, {
      nonNullable: true,
    });

    expect(result.value).not.toContain(', null]');
    expect(result.value).toMatch(
      /birthDate: faker\.helpers\.arrayElement\(\[faker\.date\.past\(\)/,
    );
    expect(result.value).toMatch(
      /tag: faker\.helpers\.arrayElement\(\[faker\.string\.alpha/,
    );
  });

  it('includes all keys with no null randomization when required and nonNullable are true', () => {
    const result = getObjectMock(petSchema, {
      required: true,
      nonNullable: true,
    });

    expect(result.value).not.toContain(', null]');
    expect(result.value).toContain('id:');
    expect(result.value).toContain('name:');
    expect(result.value).toContain('birthDate:');
    expect(result.value).toContain('tag:');
    expect(result.value).toContain('photoUrls:');
    expect(result.value).not.toMatch(
      /birthDate: faker\.helpers\.arrayElement\(\[[^,]+, undefined\]\)/,
    );
    expect(result.value).toMatch(/birthDate: faker\.date\.past\(\)/);
    expect(result.value).toMatch(/tag: faker\.string\.alpha/);
  });

  // An optional nullable property used to fall back to `undefined` through a
  // `hasNullable` check that only knew the 3.0 keyword, and since
  // `getMockScalar` had already wrapped the value for the type-union spelling,
  // the result nested one `arrayElement` inside another. (#4141)
  it('mocks an optional nullable field as a single null union', () => {
    const result = getObjectMock({
      name: 'Pet',
      type: 'object' as const,
      properties: {
        tag: { type: ['string', 'null'] },
      },
    });

    expect(result.value).toBe(
      '{tag: faker.helpers.arrayElement([faker.string.alpha(), null])}',
    );
  });

  it('does not double-wrap an optional OpenAPI 3.1 nullable field', () => {
    const result = getObjectMock({
      name: 'Pet',
      type: 'object' as const,
      properties: {
        tag: { type: ['string', 'null'] },
      },
    });

    expect(result.value).not.toMatch(
      /faker\.helpers\.arrayElement\(\[faker\.helpers\.arrayElement/,
    );
  });

  // The type-union branches of `getMockObject` build their own `[..., null]`
  // union but returned no `nullWrapped`, so the `!resolvedValue.nullWrapped`
  // guard in the property loop could not see it and added a second wrapper.
  it('does not double-wrap a required OpenAPI 3.1 nullable object property', () => {
    const result = getObjectMock({
      name: 'Parent',
      type: 'object' as const,
      required: ['child'],
      properties: {
        child: {
          type: ['object', 'null'],
          properties: { id: { type: 'string' } },
        },
      },
    });

    expect(result.value).not.toMatch(
      /faker\.helpers\.arrayElement\(\[faker\.helpers\.arrayElement/,
    );
    expect(result.value).toContain('null');
  });

  // A `{ type: 'null' }` branch of a `oneOf`/`anyOf` is the third 3.1 spelling
  // of nullability. `combineSchemasMock` renders it as a union member but did
  // not report `nullWrapped`, so the property loop wrapped it again.
  it('does not double-wrap an optional property nulled through anyOf', () => {
    const result = getObjectMock({
      name: 'Pet',
      type: 'object' as const,
      properties: {
        age: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
      },
    });

    expect(result.value).not.toMatch(
      /faker\.helpers\.arrayElement\(\[faker\.helpers\.arrayElement/,
    );
    expect(result.value).toContain('null');
  });

  it('does not double-wrap an optional property nulled through oneOf', () => {
    const result = getObjectMock({
      name: 'Pet',
      type: 'object' as const,
      properties: {
        address: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      },
    });

    expect(result.value).not.toMatch(
      /faker\.helpers\.arrayElement\(\[faker\.helpers\.arrayElement/,
    );
  });

  it('still omits with undefined for an optional non-nullable field', () => {
    const result = getObjectMock({
      name: 'Pet',
      type: 'object' as const,
      properties: {
        tag: { type: 'string' },
      },
    });

    expect(result.value).toBe(
      '{tag: faker.helpers.arrayElement([faker.string.alpha(), undefined])}',
    );
  });

  // Under `exactOptionalPropertyTypes` a present key may not hold `undefined`,
  // so absence has to be expressed by leaving the key out (#3912).
  describe('exactOptional', () => {
    const optionalTag = (tag: OpenApiSchemaObject) => ({
      name: 'Pet',
      type: 'object' as const,
      properties: { tag },
    });

    it('omits an optional field by spreading it in conditionally', () => {
      const result = getObjectMock(optionalTag({ type: 'string' }), {
        exactOptional: true,
      });

      expect(result.value).toBe(
        '{...(faker.datatype.boolean() ? {tag: faker.string.alpha()} : {})}',
      );
    });

    it('quotes a key that is not a valid identifier', () => {
      const result = getObjectMock(
        {
          name: 'Pet',
          type: 'object' as const,
          properties: { 'pet-tag': { type: 'string' } },
        },
        { exactOptional: true },
      );

      expect(result.value).toBe(
        "{...(faker.datatype.boolean() ? {'pet-tag': faker.string.alpha()} : {})}",
      );
    });

    it('keeps null as the omission value for an optional nullable field', () => {
      const result = getObjectMock(optionalTag({ type: ['string', 'null'] }), {
        exactOptional: true,
      });

      expect(result.value).toBe(
        '{tag: faker.helpers.arrayElement([faker.string.alpha(), null])}',
      );
    });

    it('spreads an optional nullable field once nonNullable drops the null', () => {
      const result = getObjectMock(optionalTag({ type: ['string', 'null'] }), {
        exactOptional: true,
        nonNullable: true,
      });

      expect(result.value).toBe(
        '{...(faker.datatype.boolean() ? {tag: faker.string.alpha()} : {})}',
      );
    });

    it('leaves required fields as plain entries', () => {
      const result = getObjectMock(petSchema, { exactOptional: true });

      expect(result.value).toMatch(/^\{id: faker\.number\.int\(/);
      expect(result.value).toContain(', name: faker.string.alpha(');
      expect(result.value).not.toContain('undefined');
    });

    it('has nothing to spread when required is set', () => {
      const result = getObjectMock(optionalTag({ type: 'string' }), {
        exactOptional: true,
        required: true,
      });

      expect(result.value).toBe('{tag: faker.string.alpha()}');
    });
  });

  it('randomizes OpenAPI 3.1 nullable array items to null by default', () => {
    const result = getObjectMock({
      name: 'Pet',
      type: 'object' as const,
      properties: {
        names: {
          type: 'array',
          items: { type: ['string', 'null'] },
        },
      },
    });

    expect(result.value).toMatch(
      /\.map\(\(\) => \(faker\.helpers\.arrayElement\(\[faker\.string\.alpha\(\), null\]\)\)\)/,
    );
  });

  it('does not randomize OpenAPI 3.1 nullable array items to null when nonNullable is true', () => {
    const result = getObjectMock(
      {
        name: 'Pet',
        type: 'object' as const,
        properties: {
          names: {
            type: 'array',
            items: { type: ['string', 'null'] },
          },
        },
      },
      { nonNullable: true },
    );

    expect(result.value).toMatch(
      /\.map\(\(\) => \(faker\.string\.alpha\(\)\)\)/,
    );
    expect(result.value).not.toMatch(
      /\.map\(\(\) => \(faker\.helpers\.arrayElement/,
    );
  });

  it('does not duplicate imports when resolving many delegated schema refs (#3590)', () => {
    const childSchemas = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `Child${i}`,
        {
          type: 'object',
          properties: { id: { type: 'integer' } },
        } satisfies OpenApiSchemaObject,
      ]),
    ) as Record<string, OpenApiSchemaObject>;
    const delegationContext: ContextSpec = createTestContextSpec({
      spec: {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
        components: { schemas: childSchemas },
      },
      output: {
        mock: {
          indexMockFiles: false,
          inline: false,
          generators: [{ type: 'faker', schemas: true }],
        },
      },
      override: {
        mock: { required: true, nonNullable: true },
      },
    });

    const properties = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `prop${i}`,
        { $ref: `#/components/schemas/Child${i}` },
      ]),
    );

    expect(() =>
      getObject({
        item: {
          name: 'Parent',
          type: 'object',
          properties,
          required: ['prop0'],
        },
        operationId: 'Parent',
        tags: [],
        context: delegationContext,
        imports: [],
        existingReferencedProperties: ['Parent'],
        existingReferencedAllOfRefs: ['Parent'],
        splitMockImplementations: [],
        mockOptions: { required: true, nonNullable: true },
        allowOverride: true,
      }),
    ).not.toThrow();

    const result = getObject({
      item: {
        name: 'Parent',
        type: 'object',
        properties,
        required: ['prop0'],
      },
      operationId: 'Parent',
      tags: [],
      context: delegationContext,
      imports: [],
      existingReferencedProperties: ['Parent'],
      existingReferencedAllOfRefs: ['Parent'],
      splitMockImplementations: [],
      mockOptions: { required: true, nonNullable: true },
      allowOverride: true,
    });

    // Two imports per delegated ref (factory + strict mock type), not exponential.
    expect(result.imports.length).toBeLessThan(200);
  });
});

describe('getMockObject closed empty objects', () => {
  const context: ContextSpec = createTestContextSpec();
  const build = (item: Record<string, unknown> & { name: string }) =>
    getObject({
      item,
      operationId: 'deleteItem',
      tags: [],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
      allowOverride: true,
    });

  it('does not spread the override into a closed empty object (#4473)', () => {
    const result = build({
      name: 'DeleteResponse',
      type: 'object',
      properties: {},
      additionalProperties: false,
    });

    expect(result.value).toBe('{}');
  });

  it('still spreads the override into an open empty object', () => {
    const result = build({
      name: 'OpenResponse',
      type: 'object',
      properties: {},
    });

    expect(result.value).toContain('...overrideResponse');
  });
});

describe('getMockObject recursive reference terminators', () => {
  const nodeSchema = {
    type: 'object',
    required: ['next'],
    properties: { next: { $ref: '#/components/schemas/Node' } },
  } satisfies OpenApiSchemaObject;

  const buildNode = (
    schema: OpenApiNonBooleanSchemaObject,
    mockOptions?: MockOptions,
  ) => {
    const context = createTestContextSpec({
      spec: { components: { schemas: { Node: schema } } },
    });
    return getObject({
      item: {
        name: 'Node',
        ...schema,
      },
      operationId: 'Node',
      tags: [],
      context,
      imports: [],
      existingReferencedProperties: ['Node'],
      splitMockImplementations: [],
      mockOptions,
    });
  };

  it('casts a required non-nullable recursive $ref that cannot be stubbed', () => {
    const result = buildNode(nodeSchema);

    expect(result.value).toBe('{next: {} as unknown as Node}');
    expect(result.imports).toContainEqual(
      expect.objectContaining({ name: 'Node' }),
    );
  });

  it('keeps null when the recursive $ref targets a nullable schema', () => {
    const result = buildNode({
      ...nodeSchema,
      type: ['object', 'null'],
    });

    expect(result.value).toContain('next: null');
  });

  it('casts instead of null when nonNullable is set', () => {
    const result = buildNode(
      { ...nodeSchema, type: ['object', 'null'] },
      { nonNullable: true },
    );

    expect(result.value).not.toContain('next: null');
    expect(result.value).toContain('as unknown as Node');
  });

  it('omits an optional recursive $ref', () => {
    const result = buildNode({ ...nodeSchema, required: [] });

    expect(result.value).toBe('{}');
  });
});

// A value that is literally `null` already satisfies both "nullable" and
// "omitted", so wrapping it produced `arrayElement([null, null])` — a random
// choice between null and null. (#4141)
describe('getMockObject (degenerate null values)', () => {
  const context: ContextSpec = createTestContextSpec();

  it('does not randomize a property whose mock is already null', () => {
    const result = getObject({
      item: {
        name: 'Container',
        type: 'object' as const,
        properties: { timeStep: { type: 'null' } },
      },
      operationId: 'getContainer',
      tags: [],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe('{timeStep: null}');
  });
});

// `allOf: [$ref, {type: 'object', description}]` (no-ref-siblings idiom)
// wrapping an enum: the optional omission branch must wrap the scalar value,
// not an invalid object-literal shorthand.
describe('getMockObject (allOf-wrapped enum properties)', () => {
  it('renders an optional allOf-wrapped enum property as a scalar in the omission branch', () => {
    const context: ContextSpec = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            OperationRef: {
              type: 'string',
              enum: ['form', 'function', 'question'],
            },
          },
        },
      },
      override: { enumGenerationType: EnumGeneration.ENUM },
    });

    const result = getObject({
      item: {
        name: 'TemplateModel',
        type: 'object',
        properties: {
          operationRef: {
            allOf: [
              { $ref: '#/components/schemas/OperationRef' },
              { description: 'Reference to the operation' },
            ],
          },
        },
      },
      operationId: 'getTemplates',
      tags: [],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      '{operationRef: faker.helpers.arrayElement([faker.helpers.arrayElement(Object.values(OperationRef)), undefined])}',
    );
  });
});
