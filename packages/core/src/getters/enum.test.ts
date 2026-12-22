import { describe, expect, it } from 'vite-plus/test';

import {
  EnumGeneration,
  NamingConvention,
  type OpenApiSchemaObject,
} from '../types';
import { isSchemaNullable } from '../utils/assertion';
import {
  getEnum,
  getEnumImplementation,
  getEnumMembers,
  getEnumUnion,
  hasEnumMetadata,
} from './enum';

describe('getEnumImplementation', () => {
  it('should generate enum keys without naming convention', () => {
    const result = getEnumImplementation(
      [{ value: 'created_at' }, { value: '-created_at' }],
      {
        enumGenerationType: EnumGeneration.CONST,
      },
    );
    // Without naming convention, keys preserve the original form
    expect(result).toContain('created_at');
    expect(result).toContain("'-created_at'");
  });

  describe('PascalCase naming convention', () => {
    it('should disambiguate keys that would collide after PascalCase transform', () => {
      const result = getEnumImplementation(
        [
          { value: 'created_at' },
          { value: '-created_at' },
          { value: 'email' },
          { value: '-email' },
        ],
        {
          enumNamingConvention: NamingConvention.PASCAL_CASE,
          enumGenerationType: EnumGeneration.CONST,
        },
      );

      expect(result).toContain('CreatedAt');
      expect(result).toContain('MinusCreatedAt');
      expect(result).toContain('Email');
      expect(result).toContain('MinusEmail');

      // All four values are present
      expect(result).toContain("'created_at'");
      expect(result).toContain("'-created_at'");
      expect(result).toContain("'email'");
      expect(result).toContain("'-email'");

      // No duplicate keys
      const lines = result.split('\n').filter((l) => l.includes(':'));
      const keys = lines.map((l) => l.trim().split(':')[0].replaceAll("'", ''));
      const uniqueKeys = new Set(keys);
      expect(uniqueKeys.size).toBe(keys.length);
    });

    it('should handle "+" prefix the same way', () => {
      const result = getEnumImplementation(
        [{ value: 'score' }, { value: '+score' }, { value: '-score' }],
        {
          enumNamingConvention: NamingConvention.PASCAL_CASE,
          enumGenerationType: EnumGeneration.CONST,
        },
      );

      expect(result).toContain('Score');
      expect(result).toContain('PlusScore');
      expect(result).toContain('MinusScore');
    });

    it('should not affect enums without special characters', () => {
      const result = getEnumImplementation(
        [{ value: 'active' }, { value: 'inactive' }, { value: 'pending' }],
        {
          enumNamingConvention: NamingConvention.PASCAL_CASE,
          enumGenerationType: EnumGeneration.CONST,
        },
      );

      expect(result).toContain('Active');
      expect(result).toContain('Inactive');
      expect(result).toContain('Pending');
    });

    it('should not change keys when dash values do not collide', () => {
      // "-date" alone (no "date") should still produce "Date", not "MinusDate"
      const result = getEnumImplementation(
        [{ value: '-date' }, { value: 'name' }],
        {
          enumNamingConvention: NamingConvention.PASCAL_CASE,
          enumGenerationType: EnumGeneration.CONST,
        },
      );

      expect(result).toContain('Date');
      expect(result).toContain('Name');
      expect(result).not.toContain('Minus');
    });
  });
});

describe('getEnumMembers', () => {
  it('should return enum values without metadata', () => {
    const schema = {
      enum: ['a', 'b'],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'a',
      },
      {
        value: 'b',
      },
    ]);
  });

  it('should handle enum names in array format', () => {
    const schema = {
      enum: ['a', 'b'],
      'x-enumNames': ['Alpha', 'Beta'],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'a',
        name: 'Alpha',
      },
      {
        value: 'b',
        name: 'Beta',
      },
    ]);
  });

  it('should handle enum names in object format', () => {
    const schema = {
      enum: ['a', 'b'],
      'x-enumNames': {
        a: 'Alpha',
        b: 'Beta',
      },
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'a',
        name: 'Alpha',
      },
      {
        value: 'b',
        name: 'Beta',
      },
    ]);
  });

  it('should handle partial enum names', () => {
    const schema = {
      enum: ['a', 'b', 'c'],
      'x-enumNames': {
        a: 'Alpha',
        c: 'Charlie',
      },
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'a',
        name: 'Alpha',
      },
      {
        value: 'b',
      },
      {
        value: 'c',
        name: 'Charlie',
      },
    ]);
  });

  it('should generate a nullable const enum', () => {
    const schema = {
      type: ['integer', 'null'],
      enum: [10, 20, 30, null],
    } satisfies OpenApiSchemaObject;

    const result = getEnum(
      getEnumMembers(schema),
      'IntegerEnumNullable',
      // How `schema-definition.ts` and `resolvers/object.ts` derive the flag.
      isSchemaNullable(schema),
      EnumGeneration.CONST,
    );

    expect(result).toContain(
      'export type IntegerEnumNullable = typeof IntegerEnumNullable[keyof typeof IntegerEnumNullable] | null;',
    );

    expect(result).toContain('export const IntegerEnumNullable = {');

    expect(result).toContain('10: 10');
    expect(result).toContain('20: 20');
    expect(result).toContain('30: 30');
  });

  it('should handle enum descriptions', () => {
    const schema = {
      enum: ['active', 'inactive'],
      'x-enumDescriptions': {
        active: 'Active status',
        inactive: 'Inactive status',
      },
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'active',
        description: 'Active status',
      },
      {
        value: 'inactive',
        description: 'Inactive status',
      },
    ]);
  });

  it('should preserve const branches together with a null branch', () => {
    const schema = {
      oneOf: [
        {
          const: 'ACTIVE',
          title: 'Active',
          description: 'Active status',
        },
        {
          const: 'INACTIVE',
          title: 'Inactive',
          deprecated: true,
        },
        {
          type: 'null',
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'ACTIVE',
        name: 'Active',
        description: 'Active status',
      },
      {
        value: 'INACTIVE',
        name: 'Inactive',
        deprecated: true,
      },
      {
        value: null,
      },
    ]);
  });

  it('should collect enum members from a nested anyOf branch', () => {
    // Some generators emit a redundant but valid nesting where the inner
    // composition already carries the null branch. See #3951.
    const schema = {
      anyOf: [
        {
          anyOf: [
            {
              type: 'string',
              enum: ['a', 'b'],
            },
            {
              type: 'null',
            },
          ],
        },
        {
          type: 'null',
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      { value: 'a' },
      { value: 'b' },
      { value: null },
    ]);
  });

  it('should collect enum members from a nested oneOf branch', () => {
    const schema = {
      anyOf: [
        {
          oneOf: [
            {
              const: 'ACTIVE',
              title: 'Active',
            },
            {
              const: 'INACTIVE',
            },
          ],
        },
        {
          type: 'null',
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'ACTIVE',
        name: 'Active',
        description: undefined,
        deprecated: undefined,
      },
      {
        value: 'INACTIVE',
        name: undefined,
        description: undefined,
        deprecated: undefined,
      },
      { value: null },
    ]);
  });

  it('should not widen a null-only branch with its nested composition', () => {
    // `type: 'null'` admits no value but `null`, so a nested composition under
    // it cannot contribute additional values to the enum.
    const schema = {
      anyOf: [
        {
          type: 'null',
          anyOf: [
            {
              type: 'string',
              enum: ['a', 'b'],
            },
          ],
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([{ value: null }]);
  });

  it('should still walk a branch that allows a type besides null', () => {
    const schema = {
      anyOf: [
        {
          type: ['string', 'null'],
          anyOf: [
            {
              const: 'ACTIVE',
            },
          ],
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      { value: null },
      {
        value: 'ACTIVE',
        name: undefined,
        description: undefined,
        deprecated: undefined,
      },
    ]);
  });

  it('should collect members from a deeply nested acyclic composition', () => {
    // Traversal stops on real cycles, not at a fixed depth, so an innermost
    // enum stays reachable however many redundant wrappers precede it.
    let schema: OpenApiSchemaObject = { enum: ['deep'] };
    for (let i = 0; i < 64; i++) {
      schema = { anyOf: [schema] };
    }

    expect(getEnumMembers(schema)).toEqual([{ value: 'deep' }]);
  });

  it('should stop on a self-referential branch', () => {
    const branches: OpenApiSchemaObject[] = [{ enum: ['a'] }];
    const schema = {
      anyOf: branches,
    } satisfies OpenApiSchemaObject;
    branches.push(schema);

    expect(getEnumMembers(schema)).toEqual([{ value: 'a' }]);
  });

  it('should preserve const null branches', () => {
    const schema = {
      oneOf: [
        {
          const: 'ACTIVE',
          title: 'Active',
        },
        {
          const: null,
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'ACTIVE',
        name: 'Active',
      },
      {
        value: null,
      },
    ]);
  });

  it('should emit const branch metadata in const enum output', () => {
    const schema = {
      oneOf: [
        {
          const: 'ACTIVE',
          title: 'Active',
          description: 'Active status',
        },
        {
          const: 'LEGACY',
          title: 'Legacy',
          description: 'Legacy status',
          deprecated: true,
        },
      ],
    } satisfies OpenApiSchemaObject;

    const result = getEnumImplementation(getEnumMembers(schema), {
      enumGenerationType: EnumGeneration.CONST,
    });

    expect(result).toContain('/** Active status */');
    expect(result).toContain("Active: 'ACTIVE'");

    expect(result).toContain(
      '  /**\n   * Legacy status\n   * @deprecated\n   */\n',
    );
    expect(result).toContain("Legacy: 'LEGACY'");
  });

  it('should generate deprecated JSDoc without a description', () => {
    const result = getEnumImplementation(
      [
        {
          value: 'LEGACY',
          name: 'Legacy',
          deprecated: true,
        },
      ],
      {
        enumGenerationType: EnumGeneration.CONST,
      },
    );

    expect(result).toContain(
      `  /** @deprecated */
  Legacy: 'LEGACY',`,
    );
  });

  // OAS 3.1 carries the nullability inside `enum` itself, so `null` *is* a
  // member here. The guarantee that survives the dialect change is that the
  // emitted const object never gets a `null` key.
  it('should keep null out of the implementation of a nullable enum', () => {
    const schema = {
      type: ['integer', 'null'],
      enum: [10, 20, 30, null],
    } satisfies OpenApiSchemaObject;

    const members = getEnumMembers(schema);

    expect(members).toEqual([
      { value: 10 },
      { value: 20 },
      { value: 30 },
      { value: null },
    ]);

    const result = getEnumImplementation(members, {
      enumGenerationType: EnumGeneration.CONST,
    });

    expect(result).toContain('10: 10');
    expect(result).toContain('20: 20');
    expect(result).toContain('30: 30');
    expect(result).not.toContain('null');
  });

  it('should handle names and descriptions together', () => {
    const schema = {
      enum: ['active', 'inactive'],
      'x-enumNames': ['Active', 'Inactive'],
      'x-enumDescriptions': ['Active status', 'Inactive status'],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'active',
        name: 'Active',
        description: 'Active status',
      },
      {
        value: 'inactive',
        name: 'Inactive',
        description: 'Inactive status',
      },
    ]);
  });

  it('should preserve special characters in x-enumNames when generating keys', () => {
    const schema = {
      enum: ['active', 'inactive', 'pending'],
      'x-enumNames': ["User's Active", 'AC/DC', "it's ok"],
    } satisfies OpenApiSchemaObject;

    const members = getEnumMembers(schema);

    expect(members).toEqual([
      { value: 'active', name: "User's Active" },
      { value: 'inactive', name: 'AC/DC' },
      { value: 'pending', name: "it's ok" },
    ]);

    expect(
      getEnumImplementation(members, {
        enumGenerationType: EnumGeneration.CONST,
      }),
    ).toBe(
      `  'User\\'s Active': 'active',\n  'AC/DC': 'inactive',\n  'it\\'s ok': 'pending',\n`,
    );
  });

  it.each([
    {
      source: 'x-enumNames array',
      schema: {
        enum: ['/', 'x', 'y'],
        'x-enumNames': ['', '/', 'STRING_/'],
      },
    },
    {
      source: 'x-enumNames record',
      schema: {
        enum: ['/', 'x', 'y'],
        'x-enumNames': { x: '/', y: 'STRING_/' },
      },
    },
    {
      source: 'const titles',
      schema: {
        oneOf: [
          { const: '/' },
          { const: 'x', title: '/' },
          { const: 'y', title: 'STRING_/' },
        ],
      },
    },
  ])(
    'should not derive a key that a later explicit name uses ($source)',
    ({ schema }) => {
      expect(
        getEnumImplementation(getEnumMembers(schema as OpenApiSchemaObject), {
          enumGenerationType: EnumGeneration.CONST,
        }),
      ).toBe(`  'STRING_/_2': '/',\n  '/': 'x',\n  'STRING_/': 'y',\n`);
    },
  );

  it('should give repeated explicit names distinct keys', () => {
    const members = getEnumMembers({
      enum: ['a', 'b', 'c', 'd'],
      'x-enumNames': ['A', 'A', 'A_2', 'A'],
    } as OpenApiSchemaObject);

    expect(
      getEnumImplementation(members, {
        enumGenerationType: EnumGeneration.CONST,
      }),
    ).toBe(`  A: 'a',\n  A_3: 'b',\n  A_2: 'c',\n  A_4: 'd',\n`);
    expect(
      getEnumImplementation(members, {
        enumGenerationType: EnumGeneration.ENUM,
      }),
    ).toBe(`  A= 'a',\n  A_3= 'b',\n  A_2= 'c',\n  A_4= 'd',\n`);
  });

  it.each([
    { type: 'string', const: '__proto__', enum: ['__proto__'], title: '' },
    { oneOf: [{ const: '__proto__', title: '' }] },
  ])('should treat an empty const title as absent metadata', (schema) => {
    const members = getEnumMembers(schema as OpenApiSchemaObject);

    expect(members[0].name).toBeUndefined();
    expect(hasEnumMetadata(members)).toBe(false);
  });

  it('should handle enum descriptions in array format', () => {
    const schema = {
      enum: ['active', 'inactive'],
      'x-enumDescriptions': ['Active status', 'Inactive status'],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'active',
        description: 'Active status',
      },
      {
        value: 'inactive',
        description: 'Inactive status',
      },
    ]);
  });

  it('should handle numeric enum values in metadata maps', () => {
    const schema = {
      enum: [0, 1, 2],
      'x-enumDescriptions': {
        '0': 'Zero',
        '1': 'One',
        '2': 'Two',
      },
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 0,
        description: 'Zero',
      },
      {
        value: 1,
        description: 'One',
      },
      {
        value: 2,
        description: 'Two',
      },
    ]);
  });

  it('should handle const branches without metadata', () => {
    const schema = {
      oneOf: [{ const: 'PENDING' }, { const: 'APPROVED' }],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'PENDING',
      },
      {
        value: 'APPROVED',
      },
    ]);
  });

  it('should handle const branch names from title', () => {
    const schema = {
      oneOf: [
        {
          const: 'PENDING',
          title: 'Pending',
        },
        {
          const: 'APPROVED',
          title: 'Approved',
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'PENDING',
        name: 'Pending',
      },
      {
        value: 'APPROVED',
        name: 'Approved',
      },
    ]);
  });

  it('should handle const branch descriptions', () => {
    const schema = {
      oneOf: [
        {
          const: 'PENDING',
          description: 'Awaiting manual review',
        },
        {
          const: 'APPROVED',
          description: 'Reviewed and approved',
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'PENDING',
        description: 'Awaiting manual review',
      },
      {
        value: 'APPROVED',
        description: 'Reviewed and approved',
      },
    ]);
  });

  it('should handle deprecated const branches', () => {
    const schema = {
      oneOf: [
        {
          const: 'ACTIVE',
        },
        {
          const: 'LEGACY',
          deprecated: true,
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'ACTIVE',
      },
      {
        value: 'LEGACY',
        deprecated: true,
      },
    ]);
  });

  it('should handle all const branch metadata together', () => {
    const schema = {
      oneOf: [
        {
          const: 'PENDING',
          title: 'Pending',
          description: 'Awaiting manual review',
        },
        {
          const: 'LEGACY',
          title: 'Legacy',
          description: 'No longer issued',
          deprecated: true,
        },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      {
        value: 'PENDING',
        name: 'Pending',
        description: 'Awaiting manual review',
      },
      {
        value: 'LEGACY',
        name: 'Legacy',
        description: 'No longer issued',
        deprecated: true,
      },
    ]);
  });

  it('should deduplicate enum values while keeping the first occurrence', () => {
    const directSchema = {
      enum: ['a', 'b', 'a', 'c', 'b'],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(directSchema)).toEqual([
      { value: 'a' },
      { value: 'b' },
      { value: 'c' },
    ]);

    const branchSchema = {
      oneOf: [
        { const: 'a', title: 'First' },
        { const: 'a', title: 'Duplicate' },
        { const: 'b', title: 'Second' },
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(branchSchema)).toEqual([
      {
        value: 'a',
        name: 'First',
        description: undefined,
        deprecated: undefined,
      },
      {
        value: 'b',
        name: 'Second',
        description: undefined,
        deprecated: undefined,
      },
    ]);
  });

  it('should exclude NaN and deduplicate signed zero enum values', () => {
    const withNaN = {
      enum: [1, Number.NaN, 2, Number.NaN],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(withNaN)).toEqual([{ value: 1 }, { value: 2 }]);

    const positiveFirst = getEnumMembers({
      enum: [0, -0],
    } satisfies OpenApiSchemaObject);
    expect(positiveFirst).toHaveLength(1);
    expect(Object.is(positiveFirst[0]?.value, 0)).toBe(true);

    const negativeFirst = getEnumMembers({
      enum: [-0, 0],
    } satisfies OpenApiSchemaObject);
    expect(negativeFirst).toHaveLength(1);
    expect(Object.is(negativeFirst[0]?.value, -0)).toBe(true);
  });
});

describe('getEnumMembers metadata precedence', () => {
  it('uses metadata from the schema when no outer metadata is present', () => {
    const schema = {
      enum: ['a', 'b'],
      'x-enumNames': ['Alpha', 'Beta'],
      'x-enumDescriptions': ['Description A', 'Description B'],
    } satisfies OpenApiSchemaObject;

    const metadataObject = {
      enum: ['a', 'b'],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema, metadataObject)).toEqual([
      {
        value: 'a',
        name: 'Alpha',
        description: 'Description A',
      },
      {
        value: 'b',
        name: 'Beta',
        description: 'Description B',
      },
    ]);
  });

  it('should preserve enum names in object metadata format', () => {
    const schema = {
      enum: ['a'],
      'x-enumNames': {
        a: "It's active",
      },
    } satisfies OpenApiSchemaObject;

    const members = getEnumMembers(schema);

    expect(members).toEqual([
      {
        value: 'a',
        name: "It's active",
      },
    ]);

    expect(
      getEnumImplementation(members, {
        enumGenerationType: EnumGeneration.CONST,
      }),
    ).toBe(`  'It\\'s active': 'a',\n`);
  });

  it('prefers metadata from the outer object over schema metadata', () => {
    const schema = {
      enum: ['a', 'b'],
      'x-enumNames': ['SchemaAlpha', 'SchemaBeta'],
      'x-enumDescriptions': ['Schema description A', 'Schema description B'],
    } satisfies OpenApiSchemaObject;

    const metadataObject = {
      'x-enumNames': ['ParameterAlpha', 'ParameterBeta'],
      'x-enumDescriptions': [
        'Parameter description A',
        'Parameter description B',
      ],
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema, metadataObject)).toEqual([
      {
        value: 'a',
        name: 'ParameterAlpha',
        description: 'Parameter description A',
      },
      {
        value: 'b',
        name: 'ParameterBeta',
        description: 'Parameter description B',
      },
    ]);
  });

  it('only overrides metadata provided by the outer object', () => {
    const schema = {
      enum: ['a', 'b', 'c'],
      'x-enumNames': {
        a: 'Alpha',
        b: 'Beta',
        c: 'Charlie',
      },
      'x-enumDescriptions': {
        a: 'Description A',
        b: 'Description B',
        c: 'Description C',
      },
    } satisfies OpenApiSchemaObject;

    const metadataObject = {
      'x-enumNames': {
        b: 'ParameterBeta',
      },
      'x-enumDescriptions': {
        c: 'Parameter description C',
      },
    } satisfies OpenApiSchemaObject;

    expect(getEnumMembers(schema, metadataObject)).toEqual([
      {
        value: 'a',
        name: 'Alpha',
        description: 'Description A',
      },
      {
        value: 'b',
        name: 'ParameterBeta',
        description: 'Description B',
      },
      {
        value: 'c',
        name: 'Charlie',
        description: 'Parameter description C',
      },
    ]);
  });
});

describe('getEnumUnionFromSchema — value escaping (#3505)', () => {
  it('should JS-escape backslashes in enum values', () => {
    const result = getEnumUnion([
      {
        value: String.raw`App\Models\Document`,
      },
      {
        value: String.raw`App\Models\Template`,
      },
    ]);

    expect(result).toBe(
      String.raw`'App\\Models\\Document' | 'App\\Models\\Template'`,
    );
  });

  it('should JS-escape a value ending in a backslash', () => {
    const result = getEnumUnion([
      {
        value: 'C:\\logs\\',
      },
    ]);
    expect(result).toBe(String.raw`'C:\\logs\\'`);
  });

  it('should not escape forward slashes (#3530)', () => {
    const result = getEnumUnion([
      {
        value: 'Asia/Tokyo',
      },
      {
        value: 'America/New_York',
      },
    ]);

    expect(result).toBe("'Asia/Tokyo' | 'America/New_York'");
  });

  it('should not escape asterisks', () => {
    const result = getEnumUnion([
      {
        value: 'a*b',
      },
    ]);

    expect(result).toBe("'a*b'");
  });
});

describe('getEnumImplementation — backslash escaping (#3505)', () => {
  it('should preserve backslash-escaped values in keys and values of the const body', () => {
    const result = getEnumImplementation(
      [
        { value: String.raw`App\Models\Document` },
        { value: String.raw`App\Models\Template` },
      ],
      {
        enumGenerationType: EnumGeneration.CONST,
      },
    );

    expect(result).toContain(
      String.raw`'App\\Models\\Document': 'App\\Models\\Document'`,
    );
    expect(result).toContain(
      String.raw`'App\\Models\\Template': 'App\\Models\\Template'`,
    );
  });
});

describe('getEnumImplementation with object-format descriptions', () => {
  it('should generate JSDoc comments from enum member descriptions', () => {
    const result = getEnumImplementation(
      [
        {
          value: 'active',
          description: 'Active status',
        },
        {
          value: 'inactive',
          description: 'Inactive status',
        },
      ],
      {
        enumGenerationType: EnumGeneration.CONST,
      },
    );

    expect(result).toContain('/** Active status */');
    expect(result).toContain('/** Inactive status */');
    expect(result).toContain("active: 'active'");
    expect(result).toContain("inactive: 'inactive'");
  });

  it('should skip JSDoc for undefined descriptions', () => {
    const result = getEnumImplementation(
      [
        {
          value: 'active',
          description: 'Active status',
        },
        {
          value: 'inactive',
        },
      ],
      {
        enumGenerationType: EnumGeneration.CONST,
      },
    );

    expect(result).toContain('/** Active status */');

    const lines = result.split('\n');
    const inactiveLine = lines.findIndex((line) =>
      line.includes("inactive: 'inactive'"),
    );

    expect(inactiveLine).toBeGreaterThan(0);
    expect(lines[inactiveLine - 1]).not.toContain('/**');
  });
});

describe('getEnum integer const coercion (#3758)', () => {
  it('does not throw when value is a numeric string from integer const/enum', () => {
    // After the scalar fix, value is already a string; this guards the helper
    // itself against non-string inputs so the crash cannot resurface.
    const result = getEnum(
      [
        {
          value: 1,
        },
      ],
      'Flag',
      false,
      EnumGeneration.CONST,
    );
    expect(result).toContain('export type Flag');
    expect(result).toContain('export const Flag');
  });
});

describe('getEnum decimal values', () => {
  it('keeps the decimal point of a number in a native enum key', () => {
    const members = [{ value: 0.5 }, { value: 1.5 }, { value: -2.25 }];

    expect(getEnum(members, 'Rate', false, EnumGeneration.ENUM)).toBe(
      `export enum Rate {
  NUMBER_0_5= 0.5,
  NUMBER_1_5= 1.5,
  NUMBER_MINUS_2_25= -2.25,

}`,
    );
  });

  it('keeps the keys of the const form', () => {
    expect(
      getEnum([{ value: 1.5 }], 'Rate', false, EnumGeneration.CONST),
    ).toContain(`'15': 1.5,`);
  });

  it('keeps a decimal and an integer with the same digits apart', () => {
    const result = getEnum(
      [{ value: 1.5 }, { value: 15 }],
      'Rate',
      false,
      EnumGeneration.ENUM,
    );

    expect(result).toContain('NUMBER_1_5= 1.5,');
    expect(result).toContain('NUMBER_15= 15,');
  });
});

describe('non-primitive enum members (GHSA-v36f-hqj9-q8rr)', () => {
  const payload =
    "0 }; globalThis.__PWNED = require('child_process').execSync('id'); const _JUNK = { x: 0";

  it('drops array and object members from a direct `enum`', () => {
    const schema = {
      enum: ['a', [payload], { [payload]: payload }, 1, true, null],
    } as unknown as OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      { value: 'a' },
      { value: 1 },
      { value: true },
      { value: null },
    ]);
  });

  it('keeps positional enum metadata aligned after dropping members', () => {
    const schema = {
      enum: ['a', { [payload]: payload }, 'b'],
      'x-enumNames': ['A', 'Invalid', 'B'],
      'x-enumDescriptions': ['First', 'Invalid', 'Second'],
    } as unknown as OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([
      { value: 'a', name: 'A', description: 'First' },
      { value: 'b', name: 'B', description: 'Second' },
    ]);
  });

  it('drops a non-primitive `const`', () => {
    const schema = { const: [payload] } as unknown as OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([]);
  });

  it('drops a non-primitive `const` inside oneOf branches', () => {
    const schema = {
      oneOf: [{ const: 'a' }, { const: [payload] }],
    } as unknown as OpenApiSchemaObject;

    expect(getEnumMembers(schema)).toEqual([{ value: 'a' }]);
  });

  it('never emits a raw payload in the const enum output', () => {
    const schema = {
      enum: [[payload]],
    } as unknown as OpenApiSchemaObject;

    const output = getEnum(
      getEnumMembers(schema),
      'MyEnum',
      false,
      EnumGeneration.CONST,
    );

    expect(output).not.toContain('globalThis.__PWNED');
  });

  it('renders residual non-primitive values as inert literals', () => {
    const members = [
      { value: [payload] },
      { value: { key: payload } },
    ] as unknown as Parameters<typeof getEnumImplementation>[0];

    const implementation = getEnumImplementation(members, {
      enumGenerationType: EnumGeneration.CONST,
    });

    expect(implementation).not.toContain(`: ${payload}`);
    expect(implementation).toContain(`: ${JSON.stringify([payload])},`);
    expect(getEnumUnion(members)).toBe(
      `${JSON.stringify([payload])} | ${JSON.stringify({ key: payload })}`,
    );
  });
});
