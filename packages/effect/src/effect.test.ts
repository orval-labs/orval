import type {
  ContextSpec,
  GeneratorOptions,
  GeneratorVerbOptions,
  OpenApiMediaTypeObject,
  OpenApiNonBooleanSchemaObject,
  OpenApiPathItemObject,
  OpenApiSchemaObject,
} from '@orval/core';
import { Schema as S4 } from 'effect';
import { Schema as S3 } from 'effect3';
import { describe, expect, it, vi } from 'vite-plus/test';

import {
  dereference,
  generateEffect,
  generateEffectValidationSchemaDefinition,
  generateFormDataEffectSchema,
  getEffectDependencies,
  parseEffectValidationSchemaDefinition,
} from '.';
import { createTestContextSpec } from '../../core/src/test-utils';
import { logger, startRun } from './logger';
import { evaluate, evaluateV3 } from './test-helpers';

function makeContext(): ContextSpec {
  return createTestContextSpec();
}

function gen(
  schema: OpenApiSchemaObject,
  options?: {
    required?: boolean;
    strict?: boolean;
    exactOptional?: boolean;
    isEffectV4?: boolean;
  },
) {
  const context = makeContext();
  const definition = generateEffectValidationSchemaDefinition(
    schema,
    context,
    'test',
    options?.strict ?? false,
    { required: options?.required ?? true },
  );
  const { effect, consts } = parseEffectValidationSchemaDefinition(
    definition,
    context,
    options?.strict ?? false,
    undefined,
    options?.exactOptional ?? false,
    options?.isEffectV4 ?? false,
  );
  return { effect, consts };
}

const genV4 = (
  schema: OpenApiSchemaObject,
  options?: { required?: boolean; exactOptional?: boolean },
) => gen(schema, { ...options, isEffectV4: true });

describe('primitives', () => {
  it('emits S.String for type: string', () => {
    expect(gen({ type: 'string' }).effect).toBe('S.String');
  });

  // Media type names are case-insensitive (RFC 9110 §8.3.1), so the upgraded
  // `format: binary` validates as a File in any case (#4369).
  it('emits S.instanceOf(File) for a mixed-case octet-stream contentMediaType', () => {
    expect(
      gen({ type: 'string', contentMediaType: 'Application/Octet-Stream' })
        .effect,
    ).toBe('S.instanceOf(File)');
  });

  it('emits S.Number for type: number', () => {
    expect(gen({ type: 'number' }).effect).toBe('S.Number');
  });

  it('emits an integer check for type: integer', () => {
    expect(gen({ type: 'integer' }).effect).toBe(
      "S.Number.pipe(S.filter(Number.isInteger, { description: 'an integer' }))",
    );
    expect(genV4({ type: 'integer' }).effect).toBe(
      "S.Number.check(S.makeFilter(Number.isInteger, { expected: 'an integer' }))",
    );
  });

  it.each([3, 4] as const)('rejects a fraction on Effect %s', (version) => {
    const decoderOf = (schema: OpenApiSchemaObject) => {
      const { effect, consts } = gen(schema, { isEffectV4: version === 4 });
      const code = `${consts}\nconst decoded = ${effect}`;
      return version === 4
        ? S4.decodeUnknownSync(evaluate(code, 'decoded'))
        : S3.decodeUnknownSync(evaluateV3(code, 'decoded'));
    };
    const integer = decoderOf({ type: 'integer', minimum: 1 });
    const nullable = decoderOf({ type: ['integer', 'null'] });
    const number = decoderOf({ type: ['integer', 'number'] });

    expect(integer(2)).toBe(2);
    expect(() => integer(1.5)).toThrow();
    expect(() => integer(0)).toThrow();
    expect(nullable(null)).toBeNull();
    expect(() => nullable(1.5)).toThrow();
    expect(number(1.5)).toBe(1.5);
  });

  it('emits S.Boolean for type: boolean', () => {
    expect(gen({ type: 'boolean' }).effect).toBe('S.Boolean');
  });
});

describe('constraints', () => {
  it('maps minLength/maxLength on string', () => {
    const { effect } = gen({ type: 'string', minLength: 3, maxLength: 10 });
    expect(effect).toContain('S.String.pipe(');
    expect(effect).toContain('S.minLength(');
    expect(effect).toContain('S.maxLength(');
  });

  it('maps minimum/maximum on number', () => {
    const { effect } = gen({ type: 'number', minimum: 0, maximum: 100 });
    expect(effect).toContain('S.Number.pipe(');
    expect(effect).toContain('S.greaterThanOrEqualTo(');
    expect(effect).toContain('S.lessThanOrEqualTo(');
  });

  it('maps exclusiveMinimum/exclusiveMaximum (3.1 numeric form)', () => {
    const { effect } = gen({
      type: 'number',
      exclusiveMinimum: 0,
      exclusiveMaximum: 100,
    });
    expect(effect).toContain('S.greaterThan(');
    expect(effect).toContain('S.lessThan(');
  });

  it('keeps minimum and maximum next to exclusiveMinimum and exclusiveMaximum', () => {
    const { effect, consts } = gen({
      type: 'number',
      minimum: 10,
      exclusiveMinimum: 5,
      maximum: 50,
      exclusiveMaximum: 100,
    });
    expect(effect).toContain('S.greaterThan(testExclusiveMin)');
    expect(effect).toContain('S.greaterThanOrEqualTo(testMin)');
    expect(effect).toContain('S.lessThan(testExclusiveMax)');
    expect(effect).toContain('S.lessThanOrEqualTo(testMax)');
    expect(consts).toContain('export const testExclusiveMin = 5;');
    expect(consts).toContain('export const testMin = 10;');
    expect(consts).toContain('export const testExclusiveMax = 100;');
    expect(consts).toContain('export const testMax = 50;');
  });

  it('ignores minLength/maxLength and minItems/maxItems on number schemas', () => {
    const { effect, consts } = gen({
      type: 'number',
      exclusiveMinimum: 0,
      minLength: 10,
      maxItems: 5,
    });
    expect(effect).toContain('S.greaterThan(testExclusiveMin)');
    expect(effect).not.toContain('S.greaterThanOrEqualTo(');
    expect(effect).not.toContain('S.lessThanOrEqualTo(');
    expect(consts).toContain('export const testExclusiveMin = 0;');
    expect(consts).not.toContain('testMin');
    expect(consts).not.toContain('testMax');
  });

  // A lower bound of 1 is exported like every other bound (#4529).
  it.each<[string, OpenApiSchemaObject, string]>([
    ['minimum', { type: 'integer', minimum: 1 }, 'S.greaterThanOrEqualTo'],
    ['minLength', { type: 'string', minLength: 1 }, 'S.minLength'],
    [
      'minItems',
      { type: 'array', items: { type: 'string' }, minItems: 1 },
      'S.minItems',
    ],
  ])('exports a %s of 1 as a constant', (_, schema, filter) => {
    const { effect, consts } = gen(schema);
    expect(consts).toContain('export const testMin = 1;');
    expect(effect).toContain(`${filter}(testMin)`);
  });

  it('maps pattern to S.pattern', () => {
    const { effect } = gen({ type: 'string', pattern: '^foo' });
    expect(effect).toContain('S.pattern(');
  });

  it('emits a RegExp pattern literal without useless escapes (#3337)', () => {
    const { consts } = gen({
      type: 'string',
      pattern: String.raw`^(0|[1-9]\d*)$`,
    });
    expect(consts).toContain('RegExp');
    // The `*` quantifier must stay bare — `\*` would trip `no-useless-escape`.
    expect(consts).not.toContain(String.raw`\*`);
    expect(consts).toContain(String.raw`new RegExp('^(0|[1-9]\\d*)$')`);
  });

  it.each([
    [String.raw`^https:\/\/`, String.raw`new RegExp('^https:\\/\\/')`],
    ['^/', "new RegExp('^/')"],
    ['/v1', "new RegExp('/v1')"],
    ['/^[a-z]+$/', "new RegExp('^[a-z]+$')"],
  ])(
    'strips only the slashes that delimit the pattern %s',
    (pattern, regexp) => {
      const { consts } = gen({ type: 'string', pattern });
      expect(consts).toContain(`export const testRegExp = ${regexp};`);
    },
  );

  it('maps minItems/maxItems on array', () => {
    const { effect } = gen({
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      maxItems: 5,
    });
    expect(effect).toContain('S.Array(S.String)');
    expect(effect).toContain('S.minItems(');
    expect(effect).toContain('S.maxItems(');
  });
});

describe('boolean schemas', () => {
  const schema: OpenApiSchemaObject = {
    type: 'object',
    required: ['requiredFalse', 'requiredTrue'],
    properties: {
      requiredFalse: false,
      optionalFalse: false,
      requiredTrue: true,
      optionalTrue: true,
      emptyArray: { type: 'array', items: false },
    },
  };

  it('renders false as S.Never and keeps a non-required key optional', () => {
    expect(gen(schema).effect).toBe(
      [
        'S.Struct({',
        '  "requiredFalse": S.Never,',
        '  "optionalFalse": S.optional(S.Never),',
        '  "requiredTrue": S.Unknown,',
        '  "optionalTrue": S.optional(S.Unknown),',
        '  "emptyArray": S.optional(S.Tuple())',
        '})',
      ].join('\n'),
    );
  });

  it('keeps an absent non-required key exact with exactOptional', () => {
    expect(gen(schema, { exactOptional: true }).effect).toContain(
      '"optionalFalse": S.optionalWith(S.Never, { exact: true })',
    );
  });

  it('wraps a non-required false outside a struct in S.UndefinedOr', () => {
    expect(gen(false, { required: false }).effect).toBe(
      'S.UndefinedOr(S.Never)',
    );
  });

  it('keeps a false property as S.Never through dereference', () => {
    const dereferenced = dereference(
      {
        type: 'object',
        required: ['requiredFalse'],
        properties: { requiredFalse: false, optionalFalse: false },
      },
      makeContext(),
    );
    const struct = [
      'S.Struct({',
      '  "requiredFalse": S.Never,',
      '  "optionalFalse": S.optional(S.Never)',
      '})',
    ].join('\n');
    expect(gen(dereferenced).effect).toBe(struct);
    expect(genV4(dereferenced).effect).toBe(struct);
  });

  it('renders the same schemas in Effect 4 output', () => {
    expect(genV4(schema).effect).toBe(
      [
        'S.Struct({',
        '  "requiredFalse": S.Never,',
        '  "optionalFalse": S.optional(S.Never),',
        '  "requiredTrue": S.Unknown,',
        '  "optionalTrue": S.optional(S.Unknown),',
        '  "emptyArray": S.optional(S.Tuple([]))',
        '})',
      ].join('\n'),
    );
    expect(genV4(schema, { exactOptional: true }).effect).toContain(
      '"optionalFalse": S.optionalKey(S.Never)',
    );
  });
});

describe('composites', () => {
  it('emits S.Array for arrays', () => {
    const { effect } = gen({ type: 'array', items: { type: 'number' } });
    expect(effect).toBe('S.Array(S.Number)');
  });

  describe.each([3, 4] as const)('open tuples on Effect %i', (version) => {
    const decoder = (schema: OpenApiSchemaObject) => {
      const { effect, consts } = gen(schema, { isEffectV4: version === 4 });
      const code = `${consts}\nconst decoded = ${effect}`;
      return version === 4
        ? S4.decodeUnknownSync(evaluate(code, 'decoded'))
        : S3.decodeUnknownSync(evaluateV3(code, 'decoded'));
    };
    const prefixItems: OpenApiSchemaObject[] = [
      { type: 'string' },
      { type: 'integer' },
    ];

    it('validates the items after the prefix', () => {
      const decode = decoder({
        type: 'array',
        prefixItems,
        items: { type: 'boolean' },
        minItems: 0,
      });
      for (const value of [
        ['a', 1],
        ['a', 1, true, false],
      ]) {
        expect(decode(value)).toEqual(value);
      }
      expect(() => decode(['a'])).toThrow();
      expect(() => decode(['a', 1, 'b'])).toThrow();
    });

    it('checks the length bounds', () => {
      const decode = decoder({
        type: 'array',
        prefixItems,
        items: { type: 'boolean' },
        minItems: 3,
        maxItems: 4,
      });
      expect(decode(['a', 1, true])).toEqual(['a', 1, true]);
      expect(() => decode(['a', 1])).toThrow();
      expect(() => decode(['a', 1, true, true, true])).toThrow();
    });

    it.each([
      { items: false },
      { items: { type: 'boolean' }, maxItems: 2 },
    ] as OpenApiNonBooleanSchemaObject[])(
      'takes no more items with %j',
      (rest) => {
        const decode = decoder({ type: 'array', prefixItems, ...rest });
        expect(decode(['a', 1])).toEqual(['a', 1]);
        expect(() => decode(['a', 1, true])).toThrow();
      },
    );
  });

  it('emits S.Struct for objects with properties', () => {
    const { effect } = gen({
      type: 'object',
      properties: { name: { type: 'string' }, age: { type: 'integer' } },
      required: ['name'],
    });
    expect(effect).toContain('S.Struct({');
    expect(effect).toContain('"name": S.String');
    expect(effect).toContain('"age": S.optional(S.Number.pipe(');
  });

  it('emits S.Record for additionalProperties', () => {
    const { effect } = gen({
      type: 'object',
      additionalProperties: { type: 'string' },
    });
    expect(effect).toContain('S.Record({ key: S.String, value: S.String })');
  });

  it('keeps an object with properties open when additionalProperties allows extra keys', () => {
    const properties = { id: { type: 'string' } } as const;
    const open =
      'S.extend(S.Struct({\n  "id": S.optional(S.String)\n}), S.Record({ key: S.String, value: S.Unknown }))';
    expect(
      gen({ type: 'object', properties, additionalProperties: true }).effect,
    ).toBe(open);
    expect(
      gen({
        type: 'object',
        properties,
        additionalProperties: { type: 'string' },
      }).effect,
    ).toBe(open);
    expect(
      gen({ type: 'object', properties, additionalProperties: false }).effect,
    ).toBe('S.Struct({\n  "id": S.optional(S.String)\n})');
  });

  it('emits an empty S.Struct for a closed object without properties', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {},
      additionalProperties: false,
    };
    expect(gen(schema).effect).toBe('S.Struct({})');
    expect(genV4(schema).effect).toBe('S.Struct({})');
    expect(gen({ type: 'object', additionalProperties: false }).effect).toBe(
      'S.Struct({})',
    );
  });

  it('keeps the layout of an open object without properties', () => {
    expect(gen({ type: 'object' }).effect).toBe(
      'S.extend(S.Struct({\n\n}), S.Record({ key: S.String, value: S.Unknown }))',
    );
    expect(genV4({ type: 'object', properties: {} }).effect).toBe(
      'S.StructWithRest(S.Struct({\n\n}), [S.Record(S.String, S.Unknown)])',
    );
  });

  it('merges a closed object without properties into its allOf siblings', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        { type: 'object', properties: { id: { type: 'string' } } },
        { type: 'object', additionalProperties: false },
      ],
    };
    expect(genV4(schema).effect).toBe(
      'S.Struct({\n  "id": S.optional(S.String)\n}).pipe(S.fieldsAssign(S.Struct({}).fields))',
    );
  });

  it('adds the index signature of open allOf members once', () => {
    const open = (key: string): OpenApiNonBooleanSchemaObject => ({
      type: 'object',
      properties: { [key]: { type: 'string' } },
      additionalProperties: true,
    });
    const struct = (key: string) =>
      `S.Struct({\n  "${key}": S.optional(S.String)\n})`;
    const record = 'S.Record({ key: S.String, value: S.Unknown })';
    expect(
      gen({ allOf: [{ ...open('a'), description: 'A' }, open('b')] }).effect,
    ).toBe(`S.extend(S.extend(${struct('a')}, ${struct('b')}), ${record})`);
    expect(
      gen({
        allOf: [open('a')],
        properties: { b: { type: 'string' } },
        additionalProperties: true,
      }).effect,
    ).toBe(`S.extend(S.extend(${struct('a')}, ${struct('b')}), ${record})`);
    expect(
      gen({ allOf: [{ type: 'object' }, { type: 'object' }] }).effect,
    ).toBe(record);
  });

  it('emits S.Union for oneOf', () => {
    const { effect } = gen({
      oneOf: [{ type: 'string' }, { type: 'number' }],
    });
    expect(effect).toContain('S.Union(S.String, S.Number)');
  });

  it('emits S.Union for anyOf', () => {
    const { effect } = gen({
      anyOf: [{ type: 'string' }, { type: 'number' }],
    });
    expect(effect).toContain('S.Union(S.String, S.Number)');
  });

  it('emits S.extend for allOf with multiple branches', () => {
    const { effect } = gen({
      allOf: [
        {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
        },
        {
          type: 'object',
          properties: { b: { type: 'number' } },
          required: ['b'],
        },
      ],
    });
    expect(effect).toContain('S.extend(');
  });
});

describe('enums and literals', () => {
  it('emits S.Literal for string enum', () => {
    const { effect } = gen({ type: 'string', enum: ['a', 'b', 'c'] });
    expect(effect).toContain("S.Literal('a', 'b', 'c')");
  });

  it('emits S.Literal for string const', () => {
    const { effect } = gen({
      type: 'string',
      const: 'fixed',
    });
    expect(effect).toContain('S.Literal("fixed")');
  });

  it.each([
    [{ type: 'number', const: 5 }, 'S.Literal(5)'],
    [{ type: 'number', const: -0.5 }, 'S.Literal(-0.5)'],
    [{ type: 'integer', const: 0 }, 'S.Literal(0)'],
    [{ type: 'boolean', const: false }, 'S.Literal(false)'],
    [{ type: 'boolean', const: true }, 'S.Literal(true)'],
  ] as const)('emits S.Literal for %j', (schema, expected) => {
    expect(gen(schema).effect).toBe(expected);
    expect(genV4(schema).effect).toBe(expected);
  });

  it('skips range checks on a number const', () => {
    const { effect, consts } = gen({
      type: 'integer',
      const: 5,
      minimum: 1,
      maximum: 10,
    });
    expect(effect).toBe('S.Literal(5)');
    expect(consts).toBe('');
  });

  it('keeps a nullable number const nullable', () => {
    expect(gen({ type: ['number', 'null'], const: 5 }).effect).toBe(
      'S.NullOr(S.Literal(5))',
    );
  });

  // A default that differs from the const is a value the literal rejects, so
  // the generated default would not compile.
  it.each([
    { type: 'number', const: 5, default: 7 },
    { type: 'integer', const: 0, default: 1 },
    { type: 'boolean', const: true, default: false },
  ] as const)('drops a default that differs from the const in %j', (schema) => {
    const expected = `S.Literal(${schema.const})`;
    expect(gen(schema)).toEqual({ effect: expected, consts: '' });
    expect(genV4(schema)).toEqual({ effect: expected, consts: '' });
  });

  it('leaves a property optional when it drops the default of its const', () => {
    const schema = {
      type: 'object',
      properties: { a: { type: 'number', const: 5, default: 7 } },
    } satisfies OpenApiSchemaObject;
    const expected = 'S.Struct({\n  "a": S.optional(S.Literal(5))\n})';
    expect(gen(schema)).toEqual({ effect: expected, consts: '' });
    expect(genV4(schema)).toEqual({ effect: expected, consts: '' });
    expect(gen({ ...schema, required: ['a'] }).effect).toBe(
      'S.Struct({\n  "a": S.Literal(5)\n})',
    );
  });

  it('keeps a default that matches the const', () => {
    const { effect, consts } = genV4({
      type: 'object',
      properties: { a: { type: 'number', const: 5, default: 5 } },
    });
    expect(effect).toContain(
      '"a": S.Literal(5).pipe(S.withDecodingDefaultType(Effect.succeed(testADefault)))',
    );
    expect(consts).toContain('export const testADefault = 5;');
  });

  it('keeps a null default on a nullable const', () => {
    const { effect, consts } = genV4({
      type: 'object',
      properties: { a: { type: ['number', 'null'], const: 5, default: null } },
    });
    expect(effect).toContain(
      '"a": S.NullOr(S.Literal(5)).pipe(S.withDecodingDefaultType(Effect.succeed(testADefault)))',
    );
    expect(consts).toContain('export const testADefault = null;');
  });

  // Without `as const` the default widens to `number` or `boolean`, which is not
  // assignable to the literal of the const or enum.
  it.each([
    [
      {
        type: 'object',
        properties: { a: { type: 'number', const: 5 } },
        default: { a: 5 },
      },
      '{ "a": 5 as const }',
    ],
    [
      {
        type: 'object',
        properties: { a: { type: 'boolean', const: true } },
        default: { a: true },
      },
      '{ "a": true as const }',
    ],
    [
      { type: 'array', items: { type: 'integer', enum: [1, 2] }, default: [1] },
      '[1 as const]',
    ],
  ] as [OpenApiSchemaObject, string][])(
    'keeps the literal type of numbers and booleans in the default of %j',
    (schema, expected) => {
      const consts = `export const testDefault = ${expected};`;
      expect(gen(schema).consts).toContain(consts);
      expect(genV4(schema).consts).toContain(consts);
    },
  );

  it('skips length and pattern checks on a string const', () => {
    const { effect, consts } = gen({
      type: 'string',
      const: 'fixed',
      minLength: 2,
      maxLength: 10,
      pattern: '^f',
    });
    expect(effect).toBe('S.Literal("fixed")');
    expect(consts).toBe('');
  });

  it('escapes quotes and backslashes in const values', () => {
    const { effect } = gen({
      type: 'string',
      const: String.raw`he"llo\world`,
    });
    expect(effect).toContain(String.raw`S.Literal("he\"llo\\world")`);
  });
});

describe('nullable and optional', () => {
  it('wraps with S.NullOr when nullable', () => {
    const { effect } = gen({
      type: ['string', 'null'],
    });
    expect(effect).toContain('S.NullOr(S.String)');
  });

  it('wraps with S.UndefinedOr at top level when optional', () => {
    const { effect } = gen({ type: 'string' }, { required: false });
    expect(effect).toBe('S.UndefinedOr(S.String)');
  });

  it('wraps with S.optional inside Struct property', () => {
    const { effect } = gen({
      type: 'object',
      properties: { name: { type: 'string' } },
      // not required => optional
    });
    expect(effect).toContain('"name": S.optional(S.String)');
  });

  it('wraps with S.optionalWith exact when exactOptional is set', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { name: { type: 'string' } },
    };
    expect(gen(schema, { exactOptional: true }).effect).toContain(
      '"name": S.optionalWith(S.String, { exact: true })',
    );
    expect(gen(schema).effect).toContain('"name": S.optional(S.String)');
  });

  it('narrows a nullish property with exactOptional', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { name: { type: ['string', 'null'] } },
    };
    expect(gen(schema, { exactOptional: true }).effect).toContain(
      '"name": S.optionalWith(S.NullOr(S.String), { exact: true })',
    );
    expect(gen(schema).effect).toContain(
      '"name": S.optional(S.NullOr(S.String))',
    );
  });
});

describe('defaults', () => {
  it('emits S.optionalWith with default inside Struct', () => {
    const { effect, consts } = gen({
      type: 'object',
      properties: { count: { type: 'integer', default: 0 } },
    });
    expect(effect).toContain('S.optionalWith(');
    expect(effect).toContain('default: () =>');
    expect(consts).toContain('testCountDefault');
  });

  it('quotes non-identifier keys in object defaults', () => {
    const { consts } = gen({
      type: 'object',
      properties: {
        config: {
          type: 'object',
          default: { 'foo-bar': 1, 'baz qux': 'hi' },
        } satisfies OpenApiSchemaObject,
      },
    });
    expect(consts).toContain('"foo-bar": 1');
    expect(consts).toContain('"baz qux": "hi" as const');
  });

  it('serializes object items in array defaults instead of [object Object] (#3583)', () => {
    const { consts } = gen({
      type: 'object',
      properties: {
        config: {
          type: 'object',
          default: { items: [{ id: 1 }, { id: 2 }] },
        } satisfies OpenApiSchemaObject,
      },
    });
    expect(consts).not.toContain('[object Object]');
    expect(consts).toContain(
      '"items": [{ "id": 1 as const }, { "id": 2 as const }]',
    );
  });

  it('keeps literal types in objects inside array defaults', () => {
    const { consts } = gen({
      type: 'object',
      properties: {
        config: {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: { status: { enum: ['active', 'inactive'] } },
              },
            },
          },
          default: { items: [{ status: 'active' }, { status: 'inactive' }] },
        } satisfies OpenApiSchemaObject,
      },
    });
    expect(consts).toContain(
      'export const testConfigDefault = { "items": [{ "status": "active" as const }, { "status": "inactive" as const }] };',
    );
  });

  it('keeps literal types in array defaults', () => {
    const { consts } = gen({
      type: 'object',
      properties: {
        modes: {
          type: 'array',
          items: { enum: ['fast', 'slow'] },
          default: ['fast'],
        },
        grid: {
          type: 'array',
          items: { type: 'array', items: { enum: ['x', 'o'] } },
          default: [['x', 'o']],
        },
      },
    });
    expect(consts).toContain(
      'export const testModesDefault = ["fast" as const];',
    );
    expect(consts).toContain(
      'export const testGridDefault = [["x" as const, "o" as const]];',
    );
  });

  it('keeps an own __proto__ key in object defaults as a property', () => {
    const { consts } = gen({
      type: 'object',
      properties: {
        config: {
          type: 'object',
          default: JSON.parse(
            '{ "__proto__": 1, "nested": { "__proto__": 2 }, "items": [{ "__proto__": 3 }] }',
          ),
        } satisfies OpenApiSchemaObject,
      },
    });
    expect(consts).toContain(
      'export const testConfigDefault = { ["__proto__"]: 1 as const, "nested": { ["__proto__"]: 2 as const }, "items": [{ ["__proto__"]: 3 as const }] };',
    );
  });

  it('keeps nested objects in object defaults', () => {
    const { consts } = gen({
      type: 'object',
      properties: {
        config: {
          type: 'object',
          required: ['retry'],
          properties: {
            name: { type: 'string' },
            retry: {
              type: 'object',
              required: ['mode'],
              properties: { mode: { enum: ['fast', 'slow'] } },
            },
          },
          default: { name: 'x', retry: { mode: 'fast' } },
        } satisfies OpenApiSchemaObject,
      },
    });
    expect(consts).toContain(
      'export const testConfigDefault = { "name": "x" as const, "retry": { "mode": "fast" as const } };',
    );
  });

  it('applies the default to a schema outside a Struct', () => {
    expect(gen({ type: 'string', default: 'a' }).effect).toBe(
      'S.transform(S.UndefinedOr(S.String), S.typeSchema(S.String), { decode: (value) => (value === undefined ? testDefault : value), encode: (value) => value })',
    );
    expect(genV4({ type: 'string', default: 'a' }).effect).toBe(
      'S.String.pipe(S.withDecodingDefaultType(Effect.succeed(testDefault)))',
    );
  });

  it('drops the default of an allOf member that S.extend merges', () => {
    const { effect } = gen({
      allOf: [
        {
          type: 'object',
          properties: { a: { type: 'string' } },
          default: { a: 'x' },
        },
        { type: 'object', properties: { b: { type: 'string' } } },
      ],
    });
    expect(effect).toBe(
      'S.extend(S.Struct({\n  "a": S.optional(S.String)\n}), S.Struct({\n  "b": S.optional(S.String)\n}))',
    );
  });
});

describe('formats', () => {
  it('emits a pattern refinement for email', () => {
    const { effect } = gen({ type: 'string', format: 'email' });
    expect(effect).toContain('S.pattern(');
  });

  it('emits a pattern refinement for uuid', () => {
    const { effect } = gen({ type: 'string', format: 'uuid' });
    expect(effect).toContain('S.pattern(');
  });

  it('emits a pattern refinement for date-time', () => {
    const { effect } = gen({ type: 'string', format: 'date-time' });
    expect(effect).toContain('S.pattern(');
  });

  // Only the schemas module reads a URI with any scheme, a space between the
  // date and the time, and the `u` flag of a Unicode property escape.
  it('keeps the patterns of formats outside the schemas module', () => {
    expect(gen({ type: 'string', format: 'uri' }).effect).toContain(
      String.raw`S.pattern(/^https?:\/\/.+/)`,
    );
    expect(gen({ type: 'string', format: 'date-time' }).effect).toContain(
      String.raw`\d{2}T\d{2}`,
    );
    expect(
      gen({ type: 'string', pattern: String.raw`^\p{L}+$` }).consts,
    ).toContain(String.raw`new RegExp('^\\p{L}+$')`);
  });

  it('uses S.DateFromString when useDates is enabled', () => {
    const context = createTestContextSpec({
      override: { useDates: true },
    });
    const definition = generateEffectValidationSchemaDefinition(
      { type: 'string', format: 'date-time' },
      context,
      'createdAt',
      false,
      { required: true },
    );
    const { effect } = parseEffectValidationSchemaDefinition(
      definition,
      context,
      false,
    );
    expect(effect).toContain('S.DateFromString');
  });
});

describe('description annotation', () => {
  it('appends an annotation when schema has description', () => {
    const { effect } = gen({ type: 'string', description: 'Some field' });
    expect(effect).toContain('.annotations({ description:');
    expect(effect).toContain('Some field');
  });
});

describe('brand', () => {
  it('appends S.brand pipe when brandName is provided', () => {
    const context = makeContext();
    const definition = generateEffectValidationSchemaDefinition(
      { type: 'string' },
      context,
      'userId',
      false,
      { required: true },
    );
    const { effect } = parseEffectValidationSchemaDefinition(
      definition,
      context,
      false,
      'UserId',
    );
    expect(effect).toContain('.pipe(S.brand("UserId"))');
  });
});

describe('enum/const value escaping (#3505)', () => {
  it('JS-escapes backslashes in string enum values', () => {
    const { effect } = gen({
      type: 'string',
      enum: [String.raw`App\Models\Document`, String.raw`App\Models\Template`],
    });
    expect(effect).toContain(
      String.raw`S.Literal('App\\Models\\Document', 'App\\Models\\Template')`,
    );
  });

  it('JS-escapes an enum value ending in a backslash', () => {
    const { effect } = gen({
      type: 'string',
      enum: ['C:\\logs\\', 'C:\\tmp\\'],
    });
    expect(effect).toContain(String.raw`S.Literal('C:\\logs\\', 'C:\\tmp\\')`);
  });

  it('does not escape forward slashes in enum values (#3530)', () => {
    const { effect } = gen({
      type: 'string',
      enum: ['Asia/Tokyo', 'America/New_York'],
    });
    expect(effect).toContain("S.Literal('Asia/Tokyo', 'America/New_York')");
  });

  it('JS-escapes backslashes in string values of object defaults', () => {
    const { consts } = gen({
      type: 'object',
      properties: {
        config: {
          type: 'object',
          default: { path: 'C:\\logs\\' },
        } satisfies OpenApiSchemaObject,
      },
    });
    expect(consts).toContain(String.raw`"path": "C:\\logs\\" as const`);
  });
});

describe('mixed-type enum escaping (#3505 oneOf literal path)', () => {
  it('JS-escapes backslashes in string literals of mixed enums', () => {
    const { effect } = gen({
      type: 'string',
      enum: ['C:\\logs\\', 1],
    });
    expect(effect).toContain(String.raw`S.Literal('C:\\logs\\')`);
    expect(effect).toContain('S.Literal(1)');
  });
});

// A non-primitive enum member used to reach `S.Literal(...)` raw: a one-element
// array stringifies to its bare contents, so document text became code that
// ran on import (GHSA-f96w-763g-hg7v).
describe('non-primitive enum members (GHSA-f96w-763g-hg7v)', () => {
  const payload = "require('node:child_process').execSync('id')";

  it('drops an array enum member instead of emitting it raw', () => {
    const { effect } = gen({
      type: 'string',
      enum: [[payload] as unknown as string],
    });
    expect(effect).not.toContain('require(');
  });

  it('drops array and object members from a mixed enum', () => {
    const { effect } = gen({
      type: 'string',
      enum: [
        'active',
        ['+(process.exit(1))'] as unknown as string,
        { toString: payload } as unknown as string,
        1,
        true,
      ],
    });
    expect(effect).toBe(
      "S.Union(S.Literal('active'), S.Literal(1), S.Literal(true))",
    );
  });

  it('keeps null members rendering as S.Null on Effect 4', () => {
    expect(
      genV4({ enum: ['a', [payload] as unknown as string, null] }).effect,
    ).toBe("S.Union([S.Literal('a'), S.Null])");
  });
});

// The multipart file-part override replaces the whole property definition, so
// it has to carry nullability itself. It did not, so a nullable part validated
// as non-null while the type generator emitted `Blob | File | null` (#4141).
describe('multipart file parts', () => {
  const formDataSchema: OpenApiSchemaObject = {
    type: 'object',
    required: ['catImage'],
    properties: {
      catImage: {
        type: ['string', 'null'],
        contentMediaType: 'application/octet-stream',
      },
      thumbnail: {
        type: 'string',
        contentMediaType: 'application/octet-stream',
      },
      notes: { type: ['string', 'null'] },
    },
  };

  const render = () => {
    const context = makeContext();
    const definition = generateFormDataEffectSchema(
      formDataSchema,
      context,
      'test',
      false,
      { notes: { contentType: 'text/csv' } },
    );
    return parseEffectValidationSchemaDefinition(definition, context, false)
      .effect;
  };

  it('keeps a required nullable file part nullable', () => {
    expect(render()).toContain('"catImage": S.NullOr(S.instanceOf(File))');
  });

  it('leaves a non-nullable optional file part as-is', () => {
    expect(render()).toContain('"thumbnail": S.optional(S.instanceOf(File))');
  });

  it('keeps an optional nullable text part nullish', () => {
    expect(render()).toContain('"notes": S.optional(S.NullOr(');
  });
});

describe.each([false, true])(
  'the assertions of a binary member (Effect 4: %s)',
  (isEffectV4) => {
    const members = [
      { type: 'string', format: 'binary' },
      { type: 'string', contentMediaType: 'application/octet-stream' },
    ];
    const bodyOf = (member: object) => {
      const limited = { allOf: [member, { maxLength: 3 }] };
      return {
        type: 'object',
        required: ['f', 'list'],
        properties: { f: limited, list: { type: 'array', items: limited } },
      } as OpenApiNonBooleanSchemaObject;
    };
    const build = (
      member: object,
      contentType: 'urlencoded' | 'multipart' | 'json',
    ) => {
      const context = makeContext();
      startRun(context.spec);
      const definition =
        contentType === 'multipart'
          ? generateFormDataEffectSchema(
              bodyOf(member),
              context,
              'test',
              false,
              undefined,
            )
          : generateEffectValidationSchemaDefinition(
              bodyOf(member),
              context,
              'test',
              false,
              { required: true, urlEncoded: contentType === 'urlencoded' },
            );
      const { effect, consts } = parseEffectValidationSchemaDefinition(
        definition,
        context,
        false,
        undefined,
        false,
        isEffectV4,
      );
      return { effect, code: `${consts}\nconst decoded = ${effect}` };
    };

    it.each(members)('are checked in a url-encoded body: %j', (member) => {
      const warn = vi.spyOn(logger, 'warn');
      const { code } = build(member, 'urlencoded');
      const decode = isEffectV4
        ? S4.decodeUnknownSync(evaluate(code, 'decoded'))
        : S3.decodeUnknownSync(evaluateV3(code, 'decoded'));

      const body = { f: 'abc', list: ['abc'] };
      expect(decode(body)).toEqual(body);
      expect(() => decode({ ...body, f: 'abcd' })).toThrow();
      expect(() => decode({ ...body, list: ['abcd'] })).toThrow();
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it.each(members)('are warned about where %j is a File', (member) => {
      for (const contentType of ['multipart', 'json'] as const) {
        const warn = vi.spyOn(logger, 'warn');
        const { effect } = build(member, contentType);

        expect(effect).toContain('S.instanceOf(File)');
        expect(effect).not.toContain('value.length');
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('does not check "maxLength"'),
        );
        warn.mockRestore();
      }
    });
  },
);

describe('Effect 4 output', () => {
  it('groups filters in .check with the is-prefixed names', () => {
    const { effect } = genV4({ type: 'string', minLength: 1, pattern: '^a' });
    expect(effect).toContain('S.String.check(S.isMinLength(');
    expect(effect).toContain('S.isPattern(');
    expect(effect).not.toContain('.pipe(');
  });

  it('checks array length with isMinLength/isMaxLength', () => {
    const { effect } = genV4({
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      maxItems: 3,
    });
    expect(effect).toContain('S.Array(S.String).check(S.isMinLength(');
    expect(effect).toContain('S.isMaxLength(');
  });

  it('maps number bounds to isGreaterThanOrEqualTo/isLessThan', () => {
    const { effect } = genV4({
      type: 'number',
      minimum: 0,
      exclusiveMaximum: 10,
    });
    expect(effect).toContain('S.isGreaterThanOrEqualTo(');
    expect(effect).toContain('S.isLessThan(');
  });

  it('passes union and tuple members as an array', () => {
    expect(
      genV4({ oneOf: [{ type: 'string' }, { type: 'number' }] }).effect,
    ).toBe('S.Union([S.String, S.Number])');
    expect(
      genV4({
        type: 'array',
        prefixItems: [{ type: 'string' }, { type: 'number' }],
      }).effect,
    ).toContain('S.Tuple([S.String, S.Number])');
  });

  it('emits S.Literals for a string enum and S.Null for a null literal', () => {
    expect(genV4({ type: 'string', enum: ['a', 'b'] }).effect).toBe(
      "S.Literals(['a', 'b'])",
    );
    expect(genV4({ enum: ['a', 1, null] }).effect).toBe(
      "S.Union([S.Literal('a'), S.Literal(1), S.Null])",
    );
  });

  it('skips length and pattern checks on a string const', () => {
    const { effect, consts } = genV4({
      type: 'string',
      const: 'fixed',
      minLength: 2,
      maxLength: 10,
      pattern: '^f',
    });
    expect(effect).toBe('S.Literal("fixed")');
    expect(consts).toBe('');
  });

  it('emits S.Record(key, value) for additionalProperties', () => {
    const { effect } = genV4({
      type: 'object',
      additionalProperties: { type: 'string' },
    });
    expect(effect).toContain('S.Record(S.String, S.String)');
  });

  it('emits S.StructWithRest for an object without declared properties', () => {
    const { effect } = genV4({ type: 'object' });
    expect(effect).toContain('S.StructWithRest(S.Struct(');
    expect(effect).toContain('[S.Record(S.String, S.Unknown)]');
  });

  it('emits S.StructWithRest for an object with properties and additionalProperties', () => {
    for (const additionalProperties of [true, { type: 'string' } as const]) {
      expect(
        genV4({
          type: 'object',
          properties: { id: { type: 'string' } },
          additionalProperties,
        }).effect,
      ).toBe(
        'S.StructWithRest(S.Struct({\n  "id": S.optional(S.String)\n}), [S.Record(S.String, S.Unknown)])',
      );
    }
  });

  it('emits S.optionalKey for an exact optional property', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { name: { type: 'string' } },
    };
    expect(genV4(schema, { exactOptional: true }).effect).toContain(
      '"name": S.optionalKey(S.String)',
    );
    expect(genV4(schema).effect).toContain('"name": S.optional(S.String)');
  });

  it('emits S.optionalKey for an exact optional nullable property (#4440)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { name: { type: ['string', 'null'] } },
    };
    expect(genV4(schema, { exactOptional: true }).effect).toContain(
      '"name": S.optionalKey(S.NullOr(S.String))',
    );
  });

  // `S.Unknown` would admit a present `undefined` despite `S.optionalKey`.
  it('renders S.Null for a null-only property under exactOptional', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        typeNull: { type: 'null' },
        typeArrayNull: { type: ['null'] },
        constNull: { const: null },
      },
    };
    const { effect } = genV4(schema, { exactOptional: true });
    expect(effect).toContain('"typeNull": S.optionalKey(S.Null)');
    expect(effect).toContain('"typeArrayNull": S.optionalKey(S.Null)');
    expect(effect).toContain('"constNull": S.optionalKey(S.Null)');
    expect(gen(schema, { exactOptional: true }).effect).toContain(
      '"typeArrayNull": S.optionalWith(S.Null, { exact: true })',
    );
  });

  it('emits a decoding default through Effect.succeed', () => {
    const { effect } = genV4({
      type: 'object',
      properties: { count: { type: 'number', default: 1 } },
    });
    expect(effect).toContain(
      '"count": S.Number.pipe(S.withDecodingDefaultType(Effect.succeed(testCountDefault)))',
    );
  });

  it('annotates with .annotate', () => {
    expect(
      genV4({ type: 'string', description: 'Some field' }).effect,
    ).toContain(".annotate({ description: 'Some field' })");
  });

  it('assigns allOf members fields to the first struct', () => {
    const { effect } = genV4({
      allOf: [
        {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
        },
        {
          type: 'object',
          properties: { b: { type: 'number' } },
          required: ['b'],
        },
      ],
    });
    expect(effect).toMatch(
      /^S\.Struct\(\{[^}]*"a": S\.String[^}]*\}\)\.pipe\(S\.fieldsAssign\(S\.Struct\(\{[^}]*"b": S\.Number[^}]*\}\)\.fields\)\)$/,
    );
  });

  it('distributes allOf over union members into a union of structs', () => {
    const { effect } = genV4({
      allOf: [
        {
          oneOf: [
            { type: 'object', properties: { a: { type: 'string' } } },
            { type: 'object', properties: { b: { type: 'string' } } },
          ],
        },
        { type: 'object', properties: { c: { type: 'string' } } },
      ],
    });
    expect(effect.startsWith('S.Union([')).toBe(true);
    expect(effect.match(/S\.fieldsAssign\(/g)).toHaveLength(2);
    expect(effect).not.toContain('S.extend');
  });

  it('spreads a union that carries a description, in either allOf position', () => {
    const union: OpenApiSchemaObject = {
      description: 'Either shape',
      oneOf: [
        { type: 'object', properties: { a: { type: 'string' } } },
        { type: 'object', properties: { b: { type: 'string' } } },
      ],
    };
    const base: OpenApiSchemaObject = {
      type: 'object',
      properties: { id: { type: 'string' } },
    };
    for (const allOf of [
      [union, base],
      [base, union],
    ]) {
      const { effect } = genV4({ allOf });
      expect(effect.startsWith('S.Union([')).toBe(true);
      expect(effect.match(/S\.fieldsAssign\(/g)).toHaveLength(2);
    }
  });

  it('refuses an allOf member that cannot merge as a struct', () => {
    expect(() =>
      genV4({
        allOf: [
          { type: 'object', properties: { id: { type: 'string' } } },
          { type: 'object', additionalProperties: { type: 'string' } },
        ],
      }),
    ).toThrow('merges allOf members as structs');
  });

  describe('allOf keys that a member or the parent requires', () => {
    const base: OpenApiNonBooleanSchemaObject = {
      type: 'object',
      required: ['a'],
      properties: { a: { type: 'string' } },
    };
    const redeclared: OpenApiNonBooleanSchemaObject = {
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' } },
    };
    const structA = 'S.Struct({\n  "a": S.String\n})';

    it('keeps a key required when a later member redeclares it optional', () => {
      expect(genV4({ allOf: [base, redeclared] }).effect).toBe(
        `${structA}.pipe(S.fieldsAssign(S.Struct({\n  "a": S.String,\n  "b": S.optional(S.Number)\n}).fields))`,
      );
    });

    it('requires the keys that the allOf parent lists', () => {
      const schema: OpenApiSchemaObject = {
        required: ['a', 'b'],
        allOf: [
          { type: 'object', properties: { a: { type: 'string' } } },
          { type: 'object', properties: { b: { type: 'number' } } },
        ],
      };
      const structB = 'S.Struct({\n  "b": S.Number\n})';
      expect(genV4(schema).effect).toBe(
        `${structA}.pipe(S.fieldsAssign(${structB}.fields))`,
      );
      expect(gen(schema).effect).toBe(`S.extend(${structA}, ${structB})`);
    });

    it('keeps a nullable redeclaration nullable, and required', () => {
      expect(
        genV4({
          allOf: [
            base,
            { type: 'object', properties: { a: { type: ['string', 'null'] } } },
          ],
        }).effect,
      ).toContain('"a": S.NullOr(S.String)\n}).fields');
    });

    it('leaves a readOnly or writeOnly property as its own member declares it', () => {
      const { effect } = genV4({
        required: ['id', 'secret', 'name'],
        allOf: [
          {
            type: 'object',
            properties: {
              id: { type: 'string', readOnly: true },
              secret: { type: 'string', writeOnly: true },
            },
          },
          { type: 'object', properties: { name: { type: 'string' } } },
        ],
      });
      expect(effect).toContain('"id": S.optional(S.String)');
      expect(effect).toContain('"secret": S.optional(S.String)');
      expect(effect).toContain('"name": S.String');
    });

    it('requires the key in each branch of a union member', () => {
      const { effect } = genV4({
        allOf: [
          base,
          {
            oneOf: [
              redeclared,
              { type: 'object', properties: { c: { type: 'string' } } },
            ],
          },
        ],
      });
      expect(effect).toContain('"a": S.String,\n  "b": S.optional(S.Number)');
      expect(effect).not.toContain('"a": S.optional');
    });

    it("requires a key that the parent's own properties redeclare", () => {
      const schema: OpenApiSchemaObject = {
        allOf: [base],
        properties: { a: { type: 'string' }, b: { type: 'number' } },
      };
      const parentStruct =
        'S.Struct({\n  "a": S.String,\n  "b": S.optional(S.Number)\n})';
      expect(genV4(schema).effect).toBe(
        `${structA}.pipe(S.fieldsAssign(${parentStruct}.fields))`,
      );
      expect(gen(schema).effect).toBe(`S.extend(${structA}, ${parentStruct})`);
    });

    it('reports a `required` that is not an array', () => {
      expect(() =>
        genV4({
          required: true as unknown as string[],
          allOf: [base],
        }),
      ).toThrow('must be an array of property names');
    });
  });

  describe('allOf members that are not plain structs', () => {
    const a: OpenApiNonBooleanSchemaObject = {
      type: 'object',
      required: ['a'],
      properties: { a: { type: 'string' } },
    };
    const b: OpenApiNonBooleanSchemaObject = {
      type: 'object',
      properties: { b: { type: 'number' } },
    };
    const nullable = (
      schema: OpenApiNonBooleanSchemaObject,
    ): OpenApiSchemaObject => ({
      ...schema,
      type: ['object', 'null'],
    });
    const structA = 'S.Struct({\n  "a": S.String\n})';
    const structB = 'S.Struct({\n  "b": S.optional(S.Number)\n})';
    const record = 'S.Record(S.String, S.Unknown)';

    it('merges a nullable member as its struct', () => {
      expect(genV4({ allOf: [a, nullable(b)] }).effect).toBe(
        `${structA}.pipe(S.fieldsAssign(${structB}.fields))`,
      );
    });

    it('wraps the merge in S.NullOr when every member is nullable', () => {
      expect(genV4({ allOf: [nullable(a), nullable(b)] }).effect).toBe(
        `S.NullOr(${structA}.pipe(S.fieldsAssign(${structB}.fields)))`,
      );
    });

    it('keeps null when a nested union admits it', () => {
      const c = nullable({ properties: { c: { type: 'string' } } });
      const structC = 'S.Struct({\n  "c": S.optional(S.String)\n})';
      expect(genV4({ allOf: [nullable(a), { oneOf: [b, c] }] }).effect).toBe(
        `S.NullOr(S.Union([${structA}.pipe(S.fieldsAssign(${structB}.fields)), ${structA}.pipe(S.fieldsAssign(${structC}.fields))]))`,
      );
    });

    it('merges a union with a null branch as its other members', () => {
      expect(
        genV4({ allOf: [{ anyOf: [a, { type: 'null' }] }, b] }).effect,
      ).toBe(`${structA}.pipe(S.fieldsAssign(${structB}.fields))`);
      expect(
        genV4({ allOf: [{ anyOf: [a, { type: 'null' }] }, nullable(b)] })
          .effect,
      ).toBe(`S.NullOr(${structA}.pipe(S.fieldsAssign(${structB}.fields)))`);
    });

    it('keeps the index signature of an empty object member', () => {
      expect(genV4({ allOf: [a, { type: 'object' }] }).effect).toBe(
        `S.StructWithRest(${structA}, [${record}])`,
      );
    });

    it('keeps the index signature of an additionalProperties: true member', () => {
      expect(
        genV4({ allOf: [a, { type: 'object', additionalProperties: true }] })
          .effect,
      ).toBe(`S.StructWithRest(${structA}, [${record}])`);
    });

    it('merges the fields of an open member that declares properties', () => {
      const structC = 'S.Struct({\n  "c": S.optional(S.String)\n})';
      expect(
        genV4({
          allOf: [
            a,
            {
              type: 'object',
              additionalProperties: true,
              properties: { c: { type: 'string' } },
            },
          ],
        }).effect,
      ).toBe(
        `S.StructWithRest(${structA}.pipe(S.fieldsAssign(${structC}.fields)), [${record}])`,
      );
    });

    it('keeps the index signature on each variant of a distributed union', () => {
      expect(
        genV4({ allOf: [{ oneOf: [a, b] }, { type: 'object' }] }).effect,
      ).toBe(
        `S.Union([S.StructWithRest(${structA}, [${record}]), S.StructWithRest(${structB}, [${record}])])`,
      );
    });

    it('still refuses a member that is not an object', () => {
      for (const member of [
        { type: 'string' },
        { type: ['string', 'null'] },
        { type: 'null' },
      ] satisfies OpenApiSchemaObject[]) {
        expect(() => genV4({ allOf: [a, member] })).toThrow(
          'merges allOf members as structs',
        );
      }
    });
  });

  describe('allOf members that constrain nothing', () => {
    const a: OpenApiNonBooleanSchemaObject = {
      type: 'object',
      required: ['a'],
      properties: { a: { type: 'string' } },
    };
    const b: OpenApiNonBooleanSchemaObject = {
      type: 'object',
      properties: { b: { type: 'number' } },
    };
    const structA = 'S.Struct({\n  "a": S.String\n})';
    const structB = 'S.Struct({\n  "b": S.optional(S.Number)\n})';
    const merged = {
      3: `S.extend(${structA}, ${structB})`,
      4: `${structA}.pipe(S.fieldsAssign(${structB}.fields))`,
    };
    const unconstrained: OpenApiNonBooleanSchemaObject[] = [
      {},
      { required: ['a'] },
      { readOnly: true },
      { writeOnly: true },
      { default: {} },
      { description: 'd' },
      { allOf: [] },
      { allOf: [{}, { readOnly: true }] },
      { oneOf: [{ required: ['a'] }, { required: ['b'] }] },
    ];
    const render = (version: 3 | 4, schema: OpenApiSchemaObject) =>
      gen(schema, { isEffectV4: version === 4 }).effect;

    describe.each([3, 4] as const)('Effect %s', (version) => {
      it.each(unconstrained)('leaves %j out of the merge', (member) => {
        expect(render(version, { allOf: [a, member, b] })).toBe(
          merged[version],
        );
      });

      it('renders the one member left as an allOf of that member', () => {
        for (const member of [
          a,
          { type: 'string' },
          { type: ['string', 'null'] },
          { type: 'object' },
        ] satisfies OpenApiSchemaObject[]) {
          expect(render(version, { allOf: [{ readOnly: true }, member] })).toBe(
            render(version, { allOf: [member] }),
          );
        }
      });

      it('renders S.Unknown when no member is left', () => {
        expect(
          render(version, { allOf: [{ readOnly: true }, { default: {} }] }),
        ).toBe('S.Unknown');
      });

      it('keeps a required key of such a member on the sibling properties', () => {
        expect(
          render(version, {
            type: 'object',
            properties: { a: { type: 'string' } },
            allOf: [{ required: ['a'] }],
          }),
        ).toBe(structA);
      });

      it('still refuses a member that is not an object', () => {
        // Effect 3 extends it and fails when the module loads instead.
        const schema: OpenApiSchemaObject = {
          allOf: [a, { readOnly: true }, { type: 'string' }],
        };
        if (version === 4) {
          expect(() => render(version, schema)).toThrow(
            'and this member is not one: S.String',
          );
        } else {
          expect(render(version, schema)).toBe(
            `S.extend(${structA}, S.String)`,
          );
        }
      });
    });

    it('merges an alternative that constrains nothing as no field, last', () => {
      for (const alternative of [{ required: ['a'] }, { allOf: [] }]) {
        const schema = { allOf: [a, { oneOf: [alternative, b] }] };
        expect(genV4(schema).effect).toBe(
          `S.Union([${merged[4]}, ${structA}])`,
        );
        expect(gen(schema).effect).toBe(
          `S.extend(${structA}, S.Union(${structB}, S.Struct({})))`,
        );
      }
    });

    it.each([3, 4] as const)(
      'renders an only member with its default on Effect %s',
      (version) => {
        const schema = { allOf: [{ default: 42 }] };
        expect(render(version, schema)).toBe(
          render(version, { default: 42 }).replace('test', 'testOne'),
        );
      },
    );

    it('merges an alternative of a nested union that adds no field last', () => {
      const c: OpenApiNonBooleanSchemaObject = {
        type: 'object',
        properties: { c: { type: 'string' } },
      };
      const structC = 'S.Struct({\n  "c": S.optional(S.String)\n})';
      const inner = { anyOf: [{}, b] };
      for (const nested of [inner, { allOf: [inner] }]) {
        const schema = { allOf: [a, { anyOf: [nested, c] }] };
        expect(genV4(schema).effect).toBe(
          `S.Union([${merged[4]}, ${structA}.pipe(S.fieldsAssign(${structC}.fields)), ${structA}])`,
        );
        expect(gen(schema).effect).toBe(
          `S.extend(${structA}, S.Union(${structB}, ${structC}, S.Struct({})))`,
        );
      }
    });

    it.each([3, 4] as const)(
      'keeps every key of a nested union on Effect %s',
      (version) => {
        const required = (key: string): OpenApiNonBooleanSchemaObject => ({
          type: 'object',
          required: [key],
          properties: { [key]: { type: 'string' } },
        });
        const optionally = (key: string) => ({
          anyOf: [{}, required(key)],
        });
        const code = render(version, {
          allOf: [
            required('a'),
            {
              anyOf: [
                { allOf: [optionally('b'), optionally('d')] },
                required('c'),
              ],
            },
          ],
        });
        const decode =
          version === 4
            ? S4.decodeUnknownSync(evaluate(code, code))
            : S3.decodeUnknownSync(evaluateV3(code, code));

        for (const value of [
          { a: '1', b: '2' },
          { a: '1', c: '2' },
          { a: '1', d: '2' },
          { a: '1', b: '2', d: '3' },
          { a: '1' },
        ]) {
          expect(decode(value)).toEqual(value);
        }
      },
    );

    describe('keys that only oneOf or anyOf branches require', () => {
      const object: OpenApiNonBooleanSchemaObject = {
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'number' } },
      };
      const eitherKey: OpenApiNonBooleanSchemaObject[] = [
        { required: ['a'] },
        { required: ['b'] },
      ];
      const decoderOf = (version: 3 | 4, schema: OpenApiSchemaObject) => {
        const { effect, consts } = gen(schema, { isEffectV4: version === 4 });
        const code = `${consts}\nconst decoded = ${effect}`;
        return version === 4
          ? S4.decodeUnknownSync(evaluate(code, 'decoded'))
          : S3.decodeUnknownSync(evaluateV3(code, 'decoded'));
      };

      describe.each([3, 4] as const)('Effect %s', (version) => {
        it.each<OpenApiSchemaObject>([
          { allOf: [object, { anyOf: eitherKey }] },
          { allOf: [{ anyOf: eitherKey }, object] },
          { ...object, anyOf: eitherKey },
          { allOf: [object], anyOf: eitherKey },
          { allOf: [object, {}], oneOf: [{ anyOf: eitherKey }] },
          { ...object, oneOf: eitherKey, anyOf: eitherKey },
          { allOf: [{ allOf: [object], oneOf: eitherKey }] },
          { allOf: [{ ...object, oneOf: eitherKey, anyOf: eitherKey }] },
          { allOf: [{ allOf: [object] }, { allOf: [{ oneOf: eitherKey }] }] },
          { allOf: [object, { anyOf: [eitherKey[0], { anyOf: eitherKey }] }] },
          {
            type: ['object', 'null'],
            properties: object.properties,
            anyOf: eitherKey,
          },
        ])('requires one of them in %j', (schema) => {
          const decode = decoderOf(version, schema);

          expect(() => decode({})).toThrow();
          for (const value of [{ a: 'x' }, { b: 1 }, { a: 'x', b: 1 }]) {
            expect(decode(value)).toEqual(value);
          }
        });

        it('requires every key of a branch, next to its properties', () => {
          const decode = decoderOf(version, {
            allOf: [
              object,
              {
                anyOf: [
                  { properties: { c: { type: 'string' } }, required: ['a'] },
                  { required: ['a', 'b'] },
                ],
              },
            ],
          });

          expect(() => decode({ b: 1, c: 'y' })).toThrow();
          expect(decode({ a: 'x', c: 'y' })).toEqual({ a: 'x', c: 'y' });
        });

        it.each([
          {},
          { properties: { c: { type: 'string' } } },
        ] satisfies OpenApiSchemaObject[])(
          'requires nothing next to the branch %j',
          (branch) => {
            const decode = decoderOf(version, {
              allOf: [object, { anyOf: [eitherKey[0], branch] }],
            });

            expect(decode({})).toEqual({});
            expect(decode({ a: 'x', b: 1 })).toEqual({ a: 'x', b: 1 });
          },
        );

        it.each(['readOnly', 'writeOnly'])(
          'does not require a %s key',
          (flag) => {
            const decode = decoderOf(version, {
              allOf: [
                { type: 'object', properties: { a: { [flag]: true } } },
                { anyOf: [eitherKey[0], eitherKey[0]] },
              ],
            });

            expect(decode({})).toEqual({});
          },
        );
      });

      const when = (k: string, key: string): OpenApiNonBooleanSchemaObject => ({
        type: 'object',
        properties: { k: { type: 'string', enum: [k] } },
        required: ['k', key],
      });
      const abc: OpenApiNonBooleanSchemaObject = {
        type: 'object',
        properties: { ...object.properties, c: { type: 'string' } },
      };

      describe.each([3, 4] as const)(
        'Effect %s coupled branches',
        (version) => {
          it.each<[OpenApiSchemaObject, object[], object[]]>([
            [
              {
                allOf: [
                  object,
                  { anyOf: [when('one', 'a'), when('two', 'b')] },
                ],
              },
              [
                { k: 'one', a: 'x' },
                { k: 'two', b: 1 },
              ],
              [
                { k: 'two', a: 'x' },
                { k: 'one', b: 1 },
              ],
            ],
            [
              {
                ...abc,
                anyOf: [
                  { anyOf: [when('one', 'a'), when('two', 'b')] },
                  when('three', 'c'),
                ],
              },
              [
                { k: 'one', a: 'x' },
                { k: 'two', b: 1 },
                { k: 'three', c: 'y' },
              ],
              [
                { k: 'two', a: 'x' },
                { k: 'one', c: 'y' },
                { k: 'three', a: 'x' },
              ],
            ],
            [
              {
                allOf: [
                  abc,
                  {
                    anyOf: [
                      { ...when('one', 'c'), anyOf: eitherKey },
                      when('two', 'b'),
                    ],
                  },
                ],
              },
              [
                { k: 'one', c: 'y', a: 'x' },
                { k: 'two', b: 1 },
              ],
              [
                { k: 'one', c: 'y' },
                { k: 'one', a: 'x' },
                { k: 'two', c: 'y' },
              ],
            ],
          ])(
            'ties each required key to its branch in %j',
            (schema, good, bad) => {
              const warn = vi.spyOn(logger, 'warn');
              const decode = decoderOf(version, schema);

              for (const value of good) expect(decode(value)).toEqual(value);
              for (const value of bad) expect(() => decode(value)).toThrow();
              expect(warn).not.toHaveBeenCalled();
              warn.mockRestore();
            },
          );

          const defaulted = { type: 'string', default: 'x' } as const;
          const withA = (
            a: OpenApiNonBooleanSchemaObject,
          ): OpenApiNonBooleanSchemaObject => ({
            type: 'object',
            properties: { a, b: { type: 'number' } },
          });

          it.each<OpenApiSchemaObject>([
            { ...withA(defaulted), anyOf: eitherKey },
            { allOf: [withA(defaulted), { anyOf: eitherKey }] },
            { allOf: [withA(defaulted)], anyOf: eitherKey },
            { ...withA({ $ref: '#/components/schemas/D' }), anyOf: eitherKey },
            {
              ...withA({ type: 'number', const: 1, default: 1 }),
              anyOf: eitherKey,
            },
            {
              ...withA({
                type: ['integer', 'null'],
                const: 1,
                default: null,
              }),
              anyOf: eitherKey,
            },
          ])(
            'warns instead of checking a key with a default in %j',
            (schema) => {
              const warn = vi.spyOn(logger, 'warn');
              const context = createTestContextSpec({
                spec: { components: { schemas: { D: defaulted } } },
                output: {
                  override: {
                    effect: { version },
                  },
                },
              });
              startRun(context.spec);
              const { effect, consts } = parseEffectValidationSchemaDefinition(
                generateEffectValidationSchemaDefinition(
                  dereference(schema, context),
                  context,
                  'test',
                  false,
                  { required: true },
                ),
                context,
                false,
                undefined,
                false,
                version === 4,
              );

              expect(`${consts}${effect}`).not.toContain('in value');
              expect(warn.mock.calls).toEqual([
                [
                  expect.stringContaining(
                    'The allOf of test does not check required "a", required "b" of its members',
                  ),
                ],
              ]);
              warn.mockRestore();
            },
          );
        },
      );

      describe.each([3, 4] as const)('Effect %s', (version) => {
        const annotated = (annotation: object) => [
          { ...eitherKey[0], ...annotation },
          eitherKey[1],
        ];

        it.each([
          { deprecated: true },
          { example: { a: 'x' } },
          { examples: [{ a: 'x' }] },
          { 'x-note': 1 },
          { $comment: 'c' },
          { externalDocs: { url: 'https://orval.dev' } },
          { readOnly: true },
          { minProperties: 1 },
          { default: {} },
        ])('keeps the check of a branch with %j', (annotation) => {
          for (const schema of [
            { allOf: [object], anyOf: annotated(annotation) },
            { allOf: [object, { oneOf: annotated(annotation) }] },
            {
              allOf: [object],
              anyOf: [{ anyOf: eitherKey, ...annotation }, eitherKey[0]],
            },
          ]) {
            const decode = decoderOf(version, schema);

            expect(() => decode({})).toThrow();
            expect(decode({ a: 'x' })).toEqual({ a: 'x' });
            expect(decode({ b: 1 })).toEqual({ b: 1 });
          }
        });

        const member = { type: 'object', default: {} } as const;
        const number = { type: 'number', const: 1, default: 2 } as const;

        it.each<OpenApiSchemaObject>([
          number,
          { type: 'boolean', const: true, default: false },
          { $ref: '#/components/schemas/K' },
          { allOf: [number] },
          { allOf: [member, member] },
          { type: ['string', 'number'], default: 'x' },
        ])('checks a key whose default %j is discarded', (a) => {
          const context = createTestContextSpec({
            spec: { components: { schemas: { K: number } } },
          });
          const warn = vi.spyOn(logger, 'warn');
          const decode = decoderOf(
            version,
            dereference(
              {
                type: 'object',
                properties: { a, b: { type: 'number' } },
                anyOf: eitherKey,
              },
              context,
            ),
          );

          expect(() => decode({})).toThrow();
          expect(decode({ b: 1 })).toEqual({ b: 1 });
          expect(warn).not.toHaveBeenCalled();
          warn.mockRestore();
        });
      });

      // Looking for defaults must not generate a property a second time.
      it('generates deeply nested defaults', () => {
        let schema: OpenApiNonBooleanSchemaObject = {
          type: 'string',
          default: 'x',
        };
        for (let depth = 0; depth < 40; depth++) {
          schema = {
            default: {},
            allOf: [{ type: 'object', properties: { child: schema } }, {}],
          };
        }

        expect(genV4(schema).effect).toContain('child');
      });

      it('warns about an assertion of a branch next to allOf', () => {
        const warn = vi.spyOn(logger, 'warn');
        genV4({
          allOf: [object],
          anyOf: [{ ...eitherKey[0], maxProperties: 9 }, eitherKey[1]],
        });
        expect(warn.mock.calls).toEqual([
          [
            expect.stringContaining(
              'The allOf of test does not check "maxProperties" of its members',
            ),
          ],
        ]);
        warn.mockRestore();
      });

      it('does not warn when the keys are checked', () => {
        const warn = vi.spyOn(logger, 'warn');
        genV4({ allOf: [object, { anyOf: eitherKey }] });
        genV4({ ...object, anyOf: eitherKey });
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
      });

      it('warns about keys that no member declares for every branch', () => {
        const warn = vi.spyOn(logger, 'warn');
        const c = { properties: { c: { type: 'string' } } } as const;
        const { effect } = genV4({
          allOf: [
            object,
            { oneOf: [{ required: ['x'] }, { ...c, required: ['c'] }] },
          ],
        });
        expect(effect).not.toContain('makeFilter');
        expect(warn.mock.calls).toEqual([
          [
            expect.stringContaining(
              'The allOf of test does not check required "x" of its members',
            ),
          ],
        ]);
        warn.mockRestore();
      });
    });

    it('warns about the assertions and required keys a merge drops', () => {
      const warn = vi.spyOn(logger, 'warn');
      genV4({
        allOf: [
          a,
          { minProperties: 2, required: ['x'] },
          { allOf: [{ minLength: 2, const: 'k' }, { required: ['y'] }] },
          { oneOf: [{ pattern: 'p' }, b] },
        ],
      });
      expect(warn.mock.calls).toEqual([
        [
          expect.stringContaining(
            'The allOf of test does not check "minProperties", required "x", required "y" of its members',
          ),
        ],
      ]);
      warn.mockRestore();
    });

    describe.each([3, 4] as const)(
      'assertions of members without a type in Effect %s',
      (version) => {
        const decoderOf = (schema: OpenApiSchemaObject) => {
          const { effect, consts } = gen(schema, {
            isEffectV4: version === 4,
          });
          const code = `${consts}\nconst decoded = ${effect}`;
          return version === 4
            ? S4.decodeUnknownSync(evaluate(code, 'decoded'))
            : S3.decodeUnknownSync(evaluateV3(code, 'decoded'));
        };
        const string = { type: 'string' } as const;
        const number = { type: 'number' } as const;
        const list = { type: 'array', items: string } as const;
        const object = {
          type: 'object',
          properties: { a: string },
        } as const;

        it.each<[OpenApiSchemaObject, unknown[], unknown[]]>([
          [{ allOf: [string, { minLength: 3 }] }, ['abc'], ['ab']],
          [{ allOf: [{ maxLength: 2 }, string] }, ['ab'], ['abc']],
          [{ allOf: [string, { pattern: '/^a/' }] }, ['ab'], ['ba']],
          [{ allOf: [string, { const: "it's" }] }, ["it's"], ['its']],
          [{ allOf: [number, { minimum: 2, maximum: 3 }] }, [2, 3], [1, 4]],
          [
            {
              allOf: [number, { exclusiveMinimum: 2, exclusiveMaximum: 4 }],
            },
            [3],
            [2, 4],
          ],
          [{ allOf: [number, { multipleOf: 0.1 }] }, [0.3, 0.7], [0.35]],
          [{ allOf: [list, { minItems: 1 }] }, [['a']], [[]]],
          [{ allOf: [list, { maxItems: 1 }] }, [['a']], [['a', 'b']]],
          [{ allOf: [{ minLength: 3 }, { description: 'd' }] }, [1], ['ab']],
          [
            { allOf: [{ oneOf: [string, number] }, { minLength: 3 }] },
            [5, 'abc'],
            ['ab'],
          ],
          [{ allOf: [string, { allOf: [{ minLength: 2 }] }] }, ['ab'], ['a']],
          [
            {
              allOf: [string, { anyOf: [{ minLength: 3 }, { pattern: 'b' }] }],
            },
            ['abc', 'b'],
            ['a'],
          ],
          [
            { allOf: [string], anyOf: [{ minLength: 3 }, { pattern: 'b' }] },
            ['abc', 'b'],
            ['a'],
          ],
          [{ allOf: [string, { anyOf: [{ minLength: 3 }, {}] }] }, ['a'], [1]],
          [
            { allOf: [{ type: ['string', 'null'] }, { minLength: 3 }] },
            [null, 'abc'],
            ['ab'],
          ],
          [
            {
              type: 'object',
              properties: {
                p: { allOf: [string, { minLength: 3 }], default: 'abc' },
                q: { allOf: [string, { minLength: 3 }] },
              },
            },
            [{ p: 'abcd' }, { p: 'abc', q: 'abc' }],
            [{ p: 'ab' }, { q: 'ab' }],
          ],
          [
            { allOf: [string, { minLength: 2 }], description: 'd' },
            ['ab'],
            ['a'],
          ],
          // Each alternative reads the whole value.
          [
            {
              allOf: [
                { oneOf: [list, string] },
                { anyOf: [{ minItems: 1 }, { const: 'ab' }, { maximum: 3 }] },
                { maxLength: 2 },
              ],
            },
            [['a'], 'ab'],
            ['abc'],
          ],
          [
            { allOf: [string, { pattern: '^(import,export)$' }] },
            ['import,export'],
            ['import'],
          ],
          // `\\p{...}` and `\\u{...}` take the `u` flag.
          [{ allOf: [string, { pattern: '^\\p{L}+$' }] }, ['ü'], ['1']],
          [{ allOf: [string, { pattern: '^\\u{61}$' }] }, ['a'], ['u']],
          // An alternative without a type need not be an object.
          [
            {
              allOf: [
                { anyOf: [object, { description: 'd' }] },
                { minLength: 3 },
              ],
            },
            [{}, 'abc'],
            ['a'],
          ],
          // An object passes an assertion about strings, and so does the union.
          [
            { allOf: [object], anyOf: [{ minLength: 3 }, { required: ['a'] }] },
            [{}, { a: 'x' }],
            ['abc'],
          ],
        ])('checks %j', (schema, good, bad) => {
          const warn = vi.spyOn(logger, 'warn');
          const decode = decoderOf(schema);

          for (const value of good) expect(decode(value)).toEqual(value);
          for (const value of bad) expect(() => decode(value)).toThrow();
          expect(warn).not.toHaveBeenCalled();
          warn.mockRestore();
        });

        it.each<OpenApiSchemaObject>([{ description: 'd' }, { maxLength: 5 }])(
          'keeps the default of an allOf merged with %j alone',
          (other) => {
            const decode = decoderOf({
              type: 'object',
              required: ['q'],
              properties: {
                q: {
                  allOf: [
                    {
                      allOf: [string, { minLength: 1 }],
                      default: 'abc',
                    },
                    other,
                  ],
                },
              },
            });

            expect(decode({})).toEqual({ q: 'abc' });
            expect(() => decode({ q: '' })).toThrow();
          },
        );

        it('leaves assertions out of a key that two members declare', () => {
          const member = (field: OpenApiSchemaObject) => ({
            type: 'object' as const,
            required: ['kind'],
            properties: { kind: field },
          });
          const short = { allOf: [string, { maxLength: 9 }] };
          const dog: OpenApiSchemaObject = { type: 'string', enum: ['dog'] };
          const nested = (field: OpenApiSchemaObject) =>
            member({
              type: 'object',
              required: ['name'],
              properties: { name: field },
            });
          const own = member(short);
          const warn = vi.spyOn(logger, 'warn');
          startRun(createTestContextSpec().spec);

          const decode = decoderOf({
            allOf: [
              {
                ...own,
                properties: { ...own.properties, id: short },
              },
              member(dog),
            ],
          });
          expect(decode({ kind: 'dog', id: 'a' })).toEqual({
            kind: 'dog',
            id: 'a',
          });
          expect(() => decode({ kind: 'cat', id: 'a' })).toThrow();
          expect(() => decode({ kind: 'dog', id: 'abcdefghij' })).toThrow();

          const decodeNested = decoderOf({
            allOf: [nested(short), { anyOf: [nested(dog), nested(dog)] }],
          });
          expect(decodeNested({ kind: { name: 'dog' } })).toEqual({
            kind: { name: 'dog' },
          });
          const decodeUnion = decoderOf({
            allOf: [{ anyOf: [member(short), member(short)] }, member(dog)],
          });
          expect(decodeUnion({ kind: 'dog' })).toEqual({ kind: 'dog' });
          if (version === 3) {
            expect(warn).toHaveBeenCalledWith(
              expect.stringContaining('does not check "maxLength" of "kind"'),
            );
          }
          warn.mockRestore();
        });

        it('skips a multipleOf that is not positive', () => {
          const warn = vi.spyOn(logger, 'warn');
          startRun(createTestContextSpec().spec);
          const decode = decoderOf({ allOf: [number, { multipleOf: 0 }] });

          expect(decode(3)).toBe(3);
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('does not check "multipleOf"'),
          );
          warn.mockRestore();
        });

        it.each<OpenApiSchemaObject>([
          { allOf: [object], oneOf: [] },
          {
            properties: { a: string },
            oneOf: [{ type: 'object', properties: { b: string } }],
            anyOf: [],
          },
        ])('merges no empty union beside %j', (schema) => {
          expect(decoderOf(schema)({ a: 'a' })).toEqual({ a: 'a' });
        });

        it.each(['oneOf', 'anyOf'] as const)(
          'takes a %s without members from a direct caller',
          (keyword) => {
            const { effect } = gen(
              { allOf: [object, { [keyword]: [] } as OpenApiSchemaObject] },
              { isEffectV4: version === 4 },
            );

            // An empty condition is a syntax error.
            expect(effect).not.toContain('|| ()');
          },
        );

        // Each variant of the other union takes the same check.
        it('declares the RegExp of a pattern once', () => {
          const { consts } = gen(
            {
              allOf: [
                { anyOf: [object, { pattern: 'a' }] },
                {
                  oneOf: [
                    { properties: { b: string } },
                    { properties: { c: string } },
                  ],
                },
              ],
            },
            { isEffectV4: version === 4 },
          );

          expect(consts.match(/new RegExp/g)).toHaveLength(1);
        });

        it('stops at a reference back to the same component', () => {
          const loop = { $ref: '#/components/schemas/Loop' };
          const context = createTestContextSpec({
            spec: {
              openapi: '3.1.0',
              info: { title: 'test', version: '1' },
              paths: {},
              components: {
                schemas: { Loop: { allOf: [loop, { minLength: 2 }] } },
              },
            },
          });

          expect(() =>
            generateEffectValidationSchemaDefinition(
              { allOf: [string, loop] },
              context,
              'test',
              false,
              { required: true },
            ),
          ).not.toThrow();
        });

        // `pipe` of Effect 3 is typed for twenty arguments.
        it.runIf(version === 3)('splits more than twenty filters', () => {
          const { effect } = gen({
            allOf: [
              string,
              ...Array.from({ length: 25 }, (_, index) => ({
                maxLength: 30 - index,
              })),
            ],
          });

          expect(effect.match(/\.pipe\(/g)).toHaveLength(2);
        });

        // Only Effect 3 merges two strings.
        it.runIf(version === 3)('merges a nested allOf with a sibling', () => {
          const decode = decoderOf({
            allOf: [{ allOf: [string, { minLength: 2 }] }, string],
          });

          expect(decode('ab')).toBe('ab');
          expect(() => decode('a')).toThrow();
        });

        it('leaves the output alone outside a merge', () => {
          for (const schema of [
            { minLength: 3 },
            { allOf: [{ minLength: 3 }] },
            { oneOf: [{ minLength: 3 }, { maximum: 1 }] },
          ] satisfies OpenApiSchemaObject[]) {
            expect(
              gen(schema, { isEffectV4: version === 4 }).effect,
            ).not.toContain('value');
          }
        });

        it('adds no filter for an object that no assertion is about', () => {
          const warn = vi.spyOn(logger, 'warn');
          const { effect, consts } = gen(
            { allOf: [object, { minLength: 3, maximum: 2, pattern: 'a' }] },
            { isEffectV4: version === 4 },
          );

          expect(`${consts}${effect}`).not.toContain('value');
          expect(warn).not.toHaveBeenCalled();
          warn.mockRestore();
        });

        it('warns about an assertion on a value that decodes to a File', () => {
          const warn = vi.spyOn(logger, 'warn');
          // Each Effect version warns again.
          startRun(createTestContextSpec().spec);
          const { effect } = gen(
            {
              allOf: [{ type: 'string', format: 'binary' }, { maxLength: 3 }],
            },
            { isEffectV4: version === 4 },
          );

          expect(effect).toBe('S.instanceOf(File)');
          expect(warn.mock.calls).toEqual([
            [
              expect.stringContaining(
                'The allOf of test does not check "maxLength" of its members',
              ),
            ],
          ]);
          warn.mockRestore();
        });

        it('skips a pattern that is not a RegExp', () => {
          const warn = vi.spyOn(logger, 'warn');
          // Each Effect version warns again.
          startRun(createTestContextSpec().spec);
          const decode = decoderOf({
            allOf: [string, { pattern: '(', minLength: 2 }],
          });

          expect(decode('ab')).toBe('ab');
          expect(() => decode('a')).toThrow();
          expect(warn.mock.calls).toEqual([
            [expect.stringContaining('not a JavaScript RegExp')],
          ]);
          warn.mockRestore();
        });

        it.each([
          ['minLength', '3'],
          ['minimum', null],
          ['minimum', '0;process.exit()'],
          ['pattern', 5],
        ])('skips %s: %j and warns about it', (key, value) => {
          const warn = vi.spyOn(logger, 'warn');
          startRun(createTestContextSpec().spec);
          const schema = {
            allOf: [string, { [key]: value, maxLength: 2 }],
          } as OpenApiSchemaObject;
          const decode = decoderOf(schema);

          expect(decode('ab')).toBe('ab');
          expect(() => decode('abc')).toThrow();
          const { effect, consts } = gen(schema, {
            isEffectV4: version === 4,
          });
          expect(`${consts}${effect}`).not.toContain('process');
          expect(warn.mock.calls[0]).toEqual([
            expect.stringContaining(
              `The allOf of test does not check "${key}" of its members`,
            ),
          ]);
          warn.mockRestore();
        });

        it('refuses a bound of a typed schema that is not a number', () => {
          expect(() =>
            decoderOf({
              allOf: [{ type: 'string', minLength: '3' as unknown as number }],
            }),
          ).toThrow('not a finite number');
        });

        it('gives each assertion a filter of its own', () => {
          const { effect } = gen(
            { allOf: [string, { minLength: 2, maxLength: 3 }] },
            { isEffectV4: version === 4 },
          );
          const filter = (body: string) =>
            version === 4
              ? `S.makeFilter((value: unknown) => ${body}, { expected: 'the assertions of its members' })`
              : `S.filter((value: unknown) => ${body})`;

          expect(effect).toBe(
            `S.String.${version === 4 ? 'check' : 'pipe'}(${filter("typeof value !== 'string' || value.length >= 2")}, ${filter("typeof value !== 'string' || value.length <= 3")})`,
          );
        });

        it('names the assertions of a union that goes unchecked', () => {
          const warn = vi.spyOn(logger, 'warn');
          startRun(createTestContextSpec().spec);
          gen(
            {
              allOf: [
                string,
                { anyOf: [{ minLength: 3 }, { required: ['zz'] }] },
              ],
            },
            { isEffectV4: version === 4 },
          );
          // A union that matches anything has nothing to check.
          gen(
            {
              allOf: [
                string,
                { anyOf: [{ minLength: 3 }, { required: ['zz'] }, {}] },
              ],
            },
            { isEffectV4: version === 4 },
          );

          expect(warn.mock.calls).toEqual([
            [
              expect.stringContaining(
                'The allOf of test does not check required "zz", "minLength" of its members',
              ),
            ],
          ]);
          warn.mockRestore();
        });
      },
    );

    it('does not warn about annotations, checked keywords or declared keys', () => {
      const warn = vi.spyOn(logger, 'warn');
      genV4({
        type: 'object',
        properties: { x: { type: 'string' } },
        allOf: [
          a,
          {},
          { description: 'd', title: 't', readOnly: true, example: 1 },
          { required: ['a', 'b', 'x'] },
          { oneOf: [{ required: ['a'] }, b] },
          { type: 'object', minProperties: 1 },
        ],
      });
      // Nothing is merged.
      genV4({ allOf: [{ minLength: 2 }] });
      genV4({ type: 'object', required: ['z'], properties: {} });
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('admits null only when every other member does', () => {
      const nullableA: OpenApiSchemaObject = {
        ...a,
        type: ['object', 'null'],
      };
      const nullableB: OpenApiSchemaObject = {
        ...b,
        type: ['object', 'null'],
      };
      const readOnly = { readOnly: true };
      expect(genV4({ allOf: [nullableA, nullableB, readOnly] }).effect).toBe(
        `S.NullOr(${merged[4]})`,
      );
      expect(genV4({ allOf: [nullableA, b, readOnly] }).effect).toBe(merged[4]);
      expect(
        genV4({
          allOf: [{ allOf: [nullableA, readOnly] }, nullableB],
        }).effect,
      ).toBe(`S.NullOr(${merged[4]})`);
    });
  });

  it('reads the version from the output, not from an operation override', async () => {
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/pets': {
            get: {
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: {
                        oneOf: [{ type: 'string' }, { type: 'number' }],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      output: {
        override: { effect: { version: 4, generate: { response: true } } },
      },
    });
    const operationOverride = {
      ...context.output.override,
      effect: { ...context.output.override.effect, version: 3 as const },
    };
    const { implementation } = await generateEffect(
      {
        typeName: 'listPets',
        verb: 'get',
        override: operationOverride,
      } as GeneratorVerbOptions,
      { pathRoute: '/pets', context } as GeneratorOptions,
      'effect',
    );
    expect(implementation).toContain('S.Union([S.String, S.Number])');
  });

  // Media type names are case-insensitive (RFC 9110 §8.3.1), so a response
  // declared as `APPLICATION/JSON` still gets a schema (#4369).
  it('generates a response schema for an uppercase JSON media type', async () => {
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/pets': {
            get: {
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'APPLICATION/JSON': {
                      schema: {
                        oneOf: [{ type: 'string' }, { type: 'number' }],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      output: {
        override: { effect: { version: 4, generate: { response: true } } },
      },
    });
    const { implementation } = await generateEffect(
      {
        typeName: 'listPets',
        verb: 'get',
        override: context.output.override,
      } as GeneratorVerbOptions,
      { pathRoute: '/pets', context } as GeneratorOptions,
      'effect',
    );
    expect(implementation).toContain('S.Union([S.String, S.Number])');
  });

  it('reads a QUERY operation from the path item', async () => {
    const content = {
      'application/json': { schema: { type: 'string' as const } },
    };
    const pathItem: OpenApiPathItemObject = {
      query: {
        requestBody: { required: true, content },
        responses: { '200': { description: 'ok', content } },
      },
    };
    const context = createTestContextSpec({
      spec: { paths: { '/pets': pathItem } },
      output: {
        override: {
          effect: { version: 4, generate: { body: true, response: true } },
        },
      },
    });
    const { implementation } = await generateEffect(
      {
        typeName: 'queryPets',
        verb: 'query',
        override: context.output.override,
      } as GeneratorVerbOptions,
      { pathRoute: '/pets', context } as GeneratorOptions,
      'effect',
    );
    expect(implementation).toContain('export const QueryPetsBody = S.String');
    expect(implementation).toContain(
      'export const QueryPetsResponse = S.String',
    );
  });

  it('imports Effect only when the file has a decoding default', () => {
    const exportNames = (implementation?: string) =>
      getEffectDependencies(
        false,
        false,
        undefined,
        undefined,
        false,
        undefined,
        implementation,
      )[0].exports.map((e) => e.name);
    expect(exportNames('S.withDecodingDefaultType(Effect.succeed(1))')).toEqual(
      ['Schema', 'Effect'],
    );
    expect(exportNames("S.Literals(['Effect'])")).toEqual(['Schema']);
    expect(getEffectDependencies()[0].exports.map((e) => e.name)).toEqual([
      'Schema',
    ]);
  });
});

// Effect used to read only exact `application/json` and `multipart/form-data`,
// so `+json` vendor types, media type parameters and url-encoded bodies got no
// schema at all (#4407), the same gap #3433 closed in `@orval/zod`.
describe('content types', () => {
  const generateFor = async (
    content: Record<string, OpenApiMediaTypeObject>,
    target: 'body' | 'response',
  ) => {
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/pets': {
            post: {
              ...(target === 'body'
                ? { requestBody: { content } }
                : { requestBody: undefined }),
              responses: {
                '200': {
                  description: 'ok',
                  ...(target === 'response' ? { content } : {}),
                },
              },
            },
          },
        },
      },
      output: {
        override: {
          effect: {
            version: 4,
            generate: { body: true, response: true },
          },
        },
      },
    });
    const { implementation } = await generateEffect(
      {
        typeName: 'createPets',
        operationName: 'createPets',
        verb: 'post',
        override: context.output.override,
      } as GeneratorVerbOptions,
      { pathRoute: '/pets', context } as GeneratorOptions,
      'effect',
    );
    return implementation;
  };

  const petSchema = {
    type: 'object',
    required: ['name'],
    properties: { name: { type: 'string' } },
  } satisfies OpenApiSchemaObject;

  it.each([
    'application/hal+json',
    'application/vnd.api+json',
    'application/json; charset=utf-8',
    'Application/Problem+JSON',
  ])('generates a response schema for %s', async (mediaType) => {
    const implementation = await generateFor(
      { [mediaType]: { schema: petSchema } },
      'response',
    );
    expect(implementation).toContain('export const CreatePetsResponse');
    expect(implementation).toContain('"name": S.String');
  });

  it('generates a body schema for a +json request body', async () => {
    const implementation = await generateFor(
      { 'application/merge-patch+json': { schema: petSchema } },
      'body',
    );
    expect(implementation).toContain('export const CreatePetsBody');
    expect(implementation).toContain('"name": S.String');
  });

  it('generates a body schema for application/x-www-form-urlencoded', async () => {
    const implementation = await generateFor(
      { 'application/x-www-form-urlencoded': { schema: petSchema } },
      'body',
    );
    expect(implementation).toContain('export const CreatePetsBody');
    expect(implementation).toContain('"name": S.String');
  });

  // URLSearchParams only carries strings, so a binary field is a string there,
  // not a File, at any depth.
  it('keeps binary fields as strings in a url-encoded body', async () => {
    const implementation = await generateFor(
      {
        'application/x-www-form-urlencoded': {
          schema: {
            type: 'object',
            required: ['file', 'nested'],
            properties: {
              file: { type: 'string', format: 'binary' },
              nested: {
                type: 'object',
                required: ['raw'],
                properties: {
                  raw: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                },
              },
            },
          },
        },
      },
      'body',
    );
    expect(implementation).toContain('export const CreatePetsBody');
    expect(implementation).not.toContain('File');
  });

  it('prefers JSON over url-encoded when both are declared', async () => {
    const implementation = await generateFor(
      {
        'application/x-www-form-urlencoded': {
          schema: {
            type: 'object',
            required: ['file'],
            properties: { file: { type: 'string', format: 'binary' } },
          },
        },
        'application/json': {
          schema: {
            type: 'object',
            required: ['file'],
            properties: { file: { type: 'string', format: 'binary' } },
          },
        },
      },
      'body',
    );
    expect(implementation).toContain('S.instanceOf(File)');
  });

  it('still skips content types it does not handle', async () => {
    const implementation = await generateFor(
      { 'application/xml': { schema: petSchema } },
      'body',
    );
    expect(implementation).not.toContain('CreatePetsBody');
  });
});

describe('formatType', () => {
  const dayjs = {
    type: 'Dayjs',
    effect: {
      schema: 'DayjsFromString',
      schemaImport: { name: 'DayjsFromString', importPath: './dayjs' },
    },
  };
  const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
  const render = (
    schema: OpenApiSchemaObject,
    formatType: ContextSpec['output']['override']['formatType'],
    isEffectV4 = false,
  ) => {
    const context = createTestContextSpec({ override: { formatType } });
    const definition = generateEffectValidationSchemaDefinition(
      schema,
      context,
      'test',
      false,
      { required: true },
    );
    return parseEffectValidationSchemaDefinition(
      definition,
      context,
      false,
      undefined,
      false,
      isEffectV4,
    );
  };

  it('replaces the string schema and its checks with effect.schema', () => {
    expect(
      render(
        { ...dateTime, minLength: 1, pattern: '^2', description: 'Start' },
        { 'date-time': dayjs },
      ).effect,
    ).toBe("DayjsFromString.annotations({ description: 'Start' })");
    expect(
      render(
        {
          type: 'object',
          properties: { startsAt: { ...dateTime, type: ['string', 'null'] } },
        },
        { 'date-time': dayjs },
        true,
      ).effect,
    ).toContain('"startsAt": S.optional(S.NullOr(DayjsFromString))');
  });

  it('fails for a mapped format without effect.schema', () => {
    expect(() => render(dateTime, { 'date-time': { type: 'Dayjs' } })).toThrow(
      'override.formatType.date-time (Dayjs): Effect schemas need `effect.schema`',
    );
  });

  it('fails for a mapped format next to allOf', () => {
    expect(() =>
      render(
        { ...dateTime, allOf: [{ minLength: 1 }] },
        { 'date-time': dayjs },
      ),
    ).toThrow(
      "override.formatType.date-time (Dayjs): Effect schemas can't convert it next to allOf/oneOf/anyOf",
    );
  });

  it('keeps enums and unmapped formats as strings', () => {
    const formatType = { 'date-time': { type: 'Dayjs' } };
    expect(
      render({ ...dateTime, enum: ['2025-01-01T00:00:00Z'] }, formatType)
        .effect,
    ).toBe("S.Literal('2025-01-01T00:00:00Z')");
    expect(
      render({ type: 'string', format: 'date' }, formatType).effect,
    ).toContain('S.String.pipe(S.pattern(');
  });

  it('types a `Date` mapping like useDates', () => {
    expect(render(dateTime, { 'date-time': { type: 'Date' } }).effect).toBe(
      'S.DateFromString',
    );
  });

  it('leaves a mapped format unmapped in a union with other types', () => {
    const union = render(
      { type: ['string', 'number'], format: 'date-time' },
      { 'date-time': dayjs },
    ).effect;
    expect(union).toContain('S.Number');
    expect(union).not.toContain('DayjsFromString');
  });

  it('validates an unmapped binary member of a union as a string', () => {
    const union = render(
      { type: ['string', 'number'], format: 'binary' },
      { binary: dayjs },
    ).effect;
    expect(union).toContain('S.String');
    expect(union).not.toContain('instanceOf');
  });

  it('keeps the mapped formats of an object member of the union', () => {
    const union = render(
      {
        type: ['string', 'object'],
        format: 'date-time',
        properties: { at: dateTime },
      },
      { 'date-time': dayjs },
    ).effect;
    expect(union).toContain('S.Union(S.String');
    expect(union).toContain('"at": S.optional(DayjsFromString)');
  });

  it('decodes a default that holds a mapped format', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        startsAt: { ...dateTime, default: '2025-01-01T00:00:00Z' },
      },
    };
    const formatType = { 'date-time': dayjs };
    const v3 = render(schema, formatType);
    expect(v3.consts).toContain(
      "export const testStartsAtDefault = '2025-01-01T00:00:00Z';",
    );
    expect(v3.effect).toContain(
      '"startsAt": S.optionalWith(DayjsFromString, { default: () => S.decodeSync(DayjsFromString)(testStartsAtDefault) })',
    );
    expect(render(schema, formatType, true).effect).toContain(
      '"startsAt": DayjsFromString.pipe(S.withDecodingDefault(Effect.succeed(testStartsAtDefault)))',
    );
    expect(
      render(
        {
          type: 'object',
          properties: {
            event: {
              type: 'object',
              properties: { startsAt: dateTime },
              default: { startsAt: '2025-01-01T00:00:00Z' },
            },
          },
        },
        formatType,
        true,
      ).effect,
    ).toContain('S.withDecodingDefault(Effect.succeed(testEventDefault))');
  });

  it('decodes the default of a mapped format outside a Struct', () => {
    const schema = { ...dateTime, default: '2025-01-01T00:00:00Z' };
    const formatType = { 'date-time': dayjs };
    expect(render(schema, formatType).effect).toBe(
      'S.transform(S.UndefinedOr(DayjsFromString), S.typeSchema(DayjsFromString), { decode: (value) => (value === undefined ? S.decodeSync(DayjsFromString)(testDefault) : value), encode: (value) => value })',
    );
    expect(render(schema, formatType, true).effect).toBe(
      'DayjsFromString.pipe(S.withDecodingDefault(Effect.succeed(testDefault)))',
    );
  });

  it('imports the schemas the emitted code references', async () => {
    const context = createTestContextSpec({
      spec: {
        paths: {
          '/events': {
            get: {
              responses: {
                '200': {
                  description: 'ok',
                  content: { 'application/json': { schema: dateTime } },
                },
              },
            },
          },
        },
      },
      output: {
        override: {
          effect: { generate: { response: true } },
          formatType: {
            'date-time': dayjs,
            date: {
              type: 'Temporal.PlainDate',
              effect: {
                schema: 'PlainDateFromString',
                schemaImport: {
                  name: 'PlainDateFromString',
                  importPath: './temporal',
                },
              },
            },
          },
        },
      },
    });
    const { imports } = await generateEffect(
      {
        typeName: 'listEvents',
        verb: 'get',
        override: context.output.override,
      } as GeneratorVerbOptions,
      { pathRoute: '/events', context } as GeneratorOptions,
      'effect',
    );
    expect(imports).toEqual([
      { name: 'DayjsFromString', importPath: './dayjs', values: true },
    ]);
  });
});

describe('ref constructor', () => {
  const render = (
    isEffectV4: boolean,
    lazyRefs?: ReadonlyMap<string, string>,
  ) =>
    parseEffectValidationSchemaDefinition(
      {
        functions: [
          [
            'array',
            {
              functions: [
                ['ref', 'Pet'],
                ['optional', undefined],
                ['describe', "'a pet'"],
              ],
              consts: [],
            },
          ],
        ],
        consts: [],
      },
      makeContext(),
      false,
      undefined,
      false,
      isEffectV4,
      lazyRefs,
    ).effect;

  it('names the constant and applies the wrappers', () => {
    expect(render(true)).toBe(
      "S.Array(S.UndefinedOr(Pet).annotate({ description: 'a pet' }))",
    );
    expect(render(false)).toBe(
      "S.Array(S.UndefinedOr(Pet).annotations({ description: 'a pet' }))",
    );
  });

  it('reads a reference to a constant on a cycle through S.suspend', () => {
    const lazyRefs = new Map([['Pet', 'PetEncoded']]);
    expect(render(true, lazyRefs)).toContain(
      'S.suspend((): S.Codec<Pet, PetEncoded> => Pet)',
    );
    expect(render(false, lazyRefs)).toContain(
      'S.suspend((): S.Schema<Pet, PetEncoded> => Pet)',
    );
  });

  it('renders a reference without a constant name as unknown', () => {
    expect(
      parseEffectValidationSchemaDefinition(
        { functions: [['ref', 5]], consts: [] },
        makeContext(),
        false,
      ).effect,
    ).toBe('S.Unknown');
  });

  it('leaves a $ref alone while reusable schemas are off', () => {
    expect(
      gen({ $ref: '#/components/schemas/Pet' } as OpenApiSchemaObject).effect,
    ).toBe('S.Unknown');
  });
});

describe('composition and required keywords that hold no list', () => {
  const object = (key: string) => ({
    type: 'object',
    properties: { [key]: { type: 'string' } },
  });
  const union = [object('b'), object('c')];

  it.each<object>([
    { allOf: null, oneOf: union },
    { allOf: [{ allOf: null, ...object('a') }, object('b')] },
    { oneOf: null, allOf: union },
    { anyOf: null, allOf: union },
    { allOf: union, oneOf: 0 },
    { allOf: union, anyOf: {} },
    { oneOf: [{ allOf: '', ...object('a') }, object('b')] },
    { type: 'array', items: { type: 'string' }, anyOf: true, allOf: union },
    { required: '', ...object('a'), oneOf: union },
    { required: null, ...object('a'), oneOf: union },
    { allOf: union, anyOf: [{ required: true }, { required: ['c'] }] },
  ])('generates %j', (schema) => {
    for (const isEffectV4 of [false, true]) {
      expect(() =>
        gen(schema as OpenApiSchemaObject, { isEffectV4 }),
      ).not.toThrow();
    }
  });
});

describe('a union beside an allOf that only requires or asserts', () => {
  const string = { type: 'string' };
  const long = { type: 'string', minLength: 1 };
  const named = { properties: { a: string } };
  const nested = (
    member: object,
    union: object,
    sibling: object = string,
  ): object => ({ allOf: [{ allOf: [member], ...union }, sibling] });
  const not = { oneOf: [{ not: { enum: ['a'] } }] };
  const requiresKey = { oneOf: [{ required: ['k'] }] };
  // The text of the guard that the key checks of a merge start with.
  const guardText = "typeof value !== 'object' || value === null || ";

  const decoderOf = (isEffectV4: boolean, schema: object) => {
    const { effect, consts } = gen(schema as OpenApiSchemaObject, {
      isEffectV4,
    });
    const code = `${consts}\nconst decoded = ${effect}`;
    return isEffectV4
      ? S4.decodeUnknownSync(evaluate(code, 'decoded'))
      : S3.decodeUnknownSync(evaluateV3(code, 'decoded'));
  };

  // Effect 4 merges no members that are not structs.
  it.each<[object, unknown, unknown]>([
    [nested({ enum: ['x', 'y'] }, requiresKey, long), 'x', 'q'],
    [nested({ enum: ['x'] }, requiresKey), 'x', 'q'],
    [nested({ ...string, enum: ['x', 'y'] }, requiresKey, long), 'x', 'q'],
    [nested(string, not), 'x', 1],
    [nested(string, { anyOf: [{ description: 'd' }] }), 'x', 1],
    [
      nested(string, {
        anyOf: [{ description: 'd' }, { required: ['a'] }],
      }),
      'x',
      1,
    ],
    [nested(string, { anyOf: [{ required: ['a'] }] }), 'x', 1],
    [
      nested(
        string,
        { anyOf: [{ not: { enum: ['a'] } }, { not: { enum: ['b'] } }] },
        long,
      ),
      'x',
      1,
    ],
    [nested({ type: 'number' }, not, { type: 'number' }), 1, 'x'],
    [
      nested(string, {
        oneOf: [{ required: ['k'], minLength: 2 }],
      }),
      'xy',
      'x',
    ],
    [
      nested(
        string,
        { enum: ['x'], oneOf: [{ const: 'x' }, { const: 'y' }] },
        long,
      ),
      'x',
      1,
    ],
  ])('merges %j in Effect 3', (schema, valid, invalid) => {
    const decode = decoderOf(false, schema);
    expect(decode(valid)).toEqual(valid);
    expect(() => decode(invalid)).toThrow();
  });

  it.each<object>([
    nested(string, {
      type: 'object',
      oneOf: [{ required: ['k'], minLength: 2 }],
    }),
    nested(string, {
      oneOf: [{ description: 'd' }, { required: ['a'] }],
    }),
  ])('loads %j, which no value satisfies, in Effect 3', (schema) => {
    expect(() => decoderOf(false, schema)).not.toThrow();
  });

  describe.each([3, 4] as const)('beside a string const in Effect %s', (v) => {
    const object = { type: ['object', 'null'], ...named };
    const text = { type: ['string', 'null'] };
    const constant = { allOf: [{}], const: 'abc' };

    it.each<object>([
      { allOf: [object, { const: 'abc' }] },
      { allOf: [text, constant] },
      { allOf: [{ allOf: [object, constant] }, object] },
      { allOf: [object, constant], default: null },
      { allOf: [{ ...text, default: null }, constant] },
    ])('renders no null for %j', (schema) => {
      const { effect, consts } = gen(schema as OpenApiSchemaObject, {
        isEffectV4: v === 4,
      });

      expect(effect).not.toMatch(/NullOr|Default/);
      expect(() => decoderOf(v === 4, schema)(null)).toThrow();
      expect(consts).not.toContain('NullOr');
    });
  });

  describe.each([3, 4] as const)('a null default in Effect %s', (version) => {
    const string = { type: 'string' };
    const rejecting = { allOf: [string], default: null };
    const object = (p: object, required?: string[]) => ({
      type: 'object',
      properties: { p },
      ...(required && { required }),
    });

    it.each<object>([
      rejecting,
      { allOf: [{ ...string, default: null }] },
      { allOf: [{ allOf: [rejecting] }] },
      { allOf: [{ type: ['string', 'null'], default: null }, { const: 'x' }] },
    ])('leaves an optional %j out', (property) => {
      const decode = decoderOf(version === 4, object(property));

      expect(decode({})).toEqual({});
      expect(decode({ p: 'x' })).toEqual({ p: 'x' });
      expect(() => decode({ p: null })).toThrow();
    });

    it('keeps a required property required', () => {
      const decode = decoderOf(version === 4, object(rejecting, ['p']));

      expect(() => decode({})).toThrow();
    });
  });

  // Effect 3 does not load this schema.
  it('admits no null through a composed string const in Effect 4', () => {
    const decode = decoderOf(true, {
      allOf: [
        { type: ['object', 'null'], ...named },
        {
          anyOf: [
            { allOf: [{}], const: 'abc' },
            { type: 'object', properties: { b: string } },
          ],
        },
      ],
    });

    expect(decode({ a: 'x', b: 'y' })).toEqual({ a: 'x', b: 'y' });
    expect(() => decode(null)).toThrow();
  });

  describe.each([3, 4] as const)('in Effect %s', (version) => {
    it.each<[object, unknown[], unknown]>([
      [
        {
          allOf: [{ type: ['object', 'string'], ...named }],
          anyOf: [{ required: ['a'] }],
        },
        [{ a: 'x' }, 'x'],
        {},
      ],
      [
        {
          allOf: [{ type: ['object', 'array'], ...named, items: string }],
          anyOf: [{ required: ['a'] }],
        },
        [{ a: 'x' }, ['x']],
        {},
      ],
      [
        {
          allOf: [{ type: ['object', 'array'], ...named, items: string }],
          anyOf: [{ required: ['a'] }, { const: 'x' }],
        },
        [{ a: 'x' }, ['x'], []],
        {},
      ],
      [
        { allOf: [{ minLength: 3 }], anyOf: [{ description: 'd' }] },
        ['abc'],
        'ab',
      ],
      [
        {
          allOf: [{ minLength: 3 }],
          anyOf: [{}, { required: ['a'] }],
        },
        ['abc'],
        'ab',
      ],
      [{ allOf: [{ const: 'x' }], oneOf: [{ title: 't' }] }, ['x'], 'y'],
      [{ allOf: [{ minimum: 3 }], anyOf: [{ minimum: 1 }, {}] }, [4], 1],
      [{ allOf: [{ minLength: 3 }], anyOf: [{ minLength: 1 }] }, ['abc'], 'ab'],
      [
        {
          allOf: [{ minLength: 3 }, { description: 'q' }],
          anyOf: [{ description: 'd' }],
        },
        ['abc'],
        'ab',
      ],
      [
        {
          allOf: [
            {
              type: ['object', 'array'],
              properties: { [guardText]: string },
              items: string,
            },
          ],
          anyOf: [{ required: [guardText] }],
        },
        [{ [guardText]: 'x' }, ['x']],
        {},
      ],
    ])('checks %j', (schema, valid, invalid) => {
      const decode = decoderOf(version === 4, schema);
      for (const value of valid) expect(decode(value)).toEqual(value);
      expect(() => decode(invalid)).toThrow();
    });
  });
});

describe('references nested in compositions', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const object = (key: string) => ({
    type: 'object',
    properties: { [key]: { type: 'string' } },
  });

  // Reading each reference once per level above it doubles the work per level,
  // and none of these would finish within the test timeout.
  it.each<[string, (below: object) => object]>([
    ['one member', (below) => ({ allOf: [below], oneOf: [below, below] })],
    [
      'members beside a struct',
      (below) => ({
        allOf: [below, object('b')],
        oneOf: [below, object('a')],
      }),
    ],
  ])(
    'generates %s 21 levels deep',
    async (_, level) => {
      const schemas: Record<string, OpenApiSchemaObject> = {
        C0: object('x') as OpenApiSchemaObject,
      };
      for (let i = 1; i <= 21; i++)
        schemas[`C${i}`] = level(ref(`C${i - 1}`)) as OpenApiSchemaObject;
      const context = createTestContextSpec({
        spec: {
          paths: {
            '/pets': {
              get: {
                responses: {
                  '200': {
                    description: 'ok',
                    content: { 'application/json': { schema: ref('C21') } },
                  },
                },
              },
            },
          },
          components: { schemas },
        },
        output: { override: { effect: { generate: { response: true } } } },
      });

      const { implementation } = await generateEffect(
        {
          typeName: 'listPets',
          operationName: 'listPets',
          verb: 'get',
          override: context.output.override,
        } as GeneratorVerbOptions,
        { pathRoute: '/pets', context } as GeneratorOptions,
        'effect',
      );
      expect(implementation).toContain('export const ListPetsResponse');
    },
    5_000,
  );
});

describe('required next to a union', () => {
  it.each(['oneOf', 'anyOf'])('applies to each %s member', (separator) => {
    const { effect } = gen({
      required: ['a'],
      [separator]: [
        { type: 'object', properties: { a: { type: 'string' } } },
        { type: 'object', properties: { a: { type: 'number' } } },
      ],
    });
    expect(effect).toContain('"a": S.String');
    expect(effect).toContain('"a": S.Number');
    expect(effect).not.toContain('S.optional');
  });
});
