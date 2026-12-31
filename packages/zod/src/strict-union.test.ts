import { runInNewContext } from 'node:vm';

import type {
  NamingConvention,
  OpenApiNonBooleanSchemaObject,
  OpenApiSchemaObject,
  SchemaExtension,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';
import * as zod from 'zod';
import * as zodMini from 'zod/mini';
import * as zodV3 from 'zod/v3';

import { createTestContextSpec } from '../../core/src/test-utils';
import {
  dereference,
  generateZodValidationSchemaDefinition,
  parseZodValidationSchemaDefinition,
} from './index';

const TARGETS = {
  'zod 3': { isZodV4: false, variant: 'classic', library: zodV3 },
  'zod 4': { isZodV4: true, variant: 'classic', library: zod },
  'zod mini': { isZodV4: true, variant: 'mini', library: zodMini },
} as const;

type Target = keyof typeof TARGETS;

interface Options {
  target?: Target;
  /** Named schemas, kept by name when `reusable` is set. */
  schemas?: Record<string, OpenApiSchemaObject>;
  reusable?: boolean;
  strict?: boolean;
  required?: boolean;
  schemaExtension?: SchemaExtension;
  namingConvention?: { properties?: NamingConvention };
  coerce?: {
    param?: ('string' | 'number' | 'boolean' | 'bigint' | 'date' | 'array')[];
    query?: ('string' | 'number' | 'boolean' | 'bigint' | 'date' | 'array')[];
    header?: ('string' | 'number' | 'boolean' | 'bigint' | 'date' | 'array')[];
    body?: ('string' | 'number' | 'boolean' | 'bigint' | 'date' | 'array')[];
    response?: (
      | 'string'
      | 'number'
      | 'boolean'
      | 'bigint'
      | 'date'
      | 'array'
    )[];
  };
  zodOptions?: {
    unsupported?: 'error';
    generateDiscriminatedUnion?: boolean;
    generateXor?: boolean;
  };
}

/** Generates the strict schema and runs it. */
const build = (
  schema: OpenApiSchemaObject,
  {
    target = 'zod 4',
    schemas = {},
    reusable = false,
    strict = true,
    required = true,
    schemaExtension,
    namingConvention,
    coerce,
    zodOptions,
  }: Options = {},
) => {
  const { isZodV4, variant, library } = TARGETS[target];
  const context = createTestContextSpec({
    spec: { components: { schemas } },
    output: {
      packageJson: { dependencies: { zod: '^4.2.0' } },
      ...(namingConvention && { override: { namingConvention } }),
    },
  });
  context.output.override.zod = {
    ...context.output.override.zod,
    ...(coerce && {
      coerce: { ...context.output.override.zod.coerce, ...coerce },
    }),
    ...zodOptions,
  };

  const render = (name: string, input: OpenApiSchemaObject) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        reusable ? input : dereference(input, context, name),
        context,
        name,
        strict,
        isZodV4,
        {
          required,
          useReusableSchemas: reusable,
          schemaExtension,
        },
      ),
      context,
      coerce?.response ?? false,
      strict,
      isZodV4,
      undefined,
      undefined,
      variant,
      false,
      isZodV4,
    );
  const run = (name: string, input: OpenApiSchemaObject): zod.ZodType => {
    const { zod: code, consts, usedRefs } = render(name, input);
    const refs = Object.fromEntries(
      [...usedRefs].map((ref) => [`__REF_${ref}__`, run(ref, schemas[ref])]),
    );
    return runInNewContext(
      `${consts.replaceAll('export const', 'const').replaceAll(' as const', '')}\n(${code})`,
      { zod: library, Blob, ...refs },
    ) as zod.ZodType;
  };

  const result = run('pet', schema);
  return {
    code: render('pet', schema).zod,
    parse: (value: unknown) => result.safeParse(value),
    accepts: (value: unknown) => result.safeParse(value).success,
  };
};

const variant = (
  key: string,
  value: string,
): OpenApiNonBooleanSchemaObject => ({
  type: 'object',
  required: ['type', key],
  properties: {
    type: { type: 'string', enum: [value] },
    [key]: { type: 'integer' },
  },
});

const SCHEMAS: Record<string, OpenApiSchemaObject> = {
  Cat: variant('lives', 'cat'),
  Labradoodle: {
    type: 'object',
    required: ['cuteness'],
    properties: { cuteness: { type: 'integer' } },
  },
  Dachshund: {
    type: 'object',
    required: ['length'],
    properties: { length: { type: 'integer' } },
  },
  Dog: {
    type: 'object',
    oneOf: [
      { $ref: '#/components/schemas/Labradoodle' },
      { $ref: '#/components/schemas/Dachshund' },
    ],
    required: ['type'],
    properties: { type: { type: 'string', enum: ['dog'] } },
  },
  Base: {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'integer' } },
  },
  Bird: {
    allOf: [{ $ref: '#/components/schemas/Base' }, variant('wings', 'bird')],
  },
  Animal: {
    oneOf: [
      { $ref: '#/components/schemas/Cat' },
      { $ref: '#/components/schemas/Dog' },
    ],
  },
};

const petOf = (separator: 'oneOf' | 'anyOf'): OpenApiSchemaObject => ({
  type: 'object',
  [separator]: [
    { $ref: '#/components/schemas/Cat' },
    { $ref: '#/components/schemas/Dog' },
    { $ref: '#/components/schemas/Bird' },
  ],
  required: ['id'],
  properties: { id: { type: 'integer' }, name: { type: 'string' } },
});

const targets = Object.keys(TARGETS) as Target[];

it.each(targets)(
  'defaults only the missing binary member in a union (%s)',
  (target) => {
    const { parse, accepts } = build(
      {
        anyOf: [
          { type: 'string', format: 'binary', default: 'sample' },
          { type: 'object', properties: { id: { type: 'string' } } },
        ],
      },
      { target },
    );
    const file = new Blob(['file']);
    expect(parse(file).data).toBe(file);
    expect(parse(undefined).data).toBe('sample');
    expect(accepts({ id: 'file' })).toBe(true);
    expect(accepts({ id: 1 })).toBe(false);
    expect(accepts('sample')).toBe(false);
  },
);

it.each(
  targets.flatMap((target) => [
    { target, keyword: 'oneOf' as const },
    { target, keyword: 'anyOf' as const },
  ]),
)(
  'defaults only missing input for binary + integer $keyword with string default ($target) (#5122)',
  ({ target, keyword }) => {
    const { parse, accepts, code } = build(
      {
        [keyword]: [{ type: 'string', format: 'binary' }, { type: 'integer' }],
        default: 'sample',
      },
      { target },
    );
    const file = new Blob(['file']);
    expect(code).toContain('transform(() =>');
    expect(code).not.toMatch(/\.default\(|zod\._default\(/);
    expect(parse(file).data).toBe(file);
    expect(parse(42).data).toBe(42);
    expect(parse(undefined).data).toBe('sample');
    expect(accepts('sample')).toBe(false);
  },
);

it.each(
  targets.flatMap((target) => [
    {
      target,
      label: 'a nullish union',
      required: false,
      schema: {
        type: ['string', 'integer', 'null'],
        format: 'binary',
        default: 'sample',
      } as OpenApiSchemaObject,
    },
    {
      target,
      label: 'a member with its own default',
      required: true,
      schema: {
        oneOf: [
          { type: 'string', format: 'binary' },
          { type: 'integer', default: 42 },
        ],
        default: 'sample',
      } as OpenApiSchemaObject,
    },
  ]),
)(
  'prefers the parent default over $label ($target) (#5122)',
  ({ target, schema, required }) => {
    const { parse, accepts } = build(schema, { target, required });
    const file = new Blob(['file']);
    expect(parse(undefined).data).toBe('sample');
    expect(parse(file).data).toBe(file);
    expect(parse(7).data).toBe(7);
    expect(accepts(null)).toBe(!required);
    expect(accepts('sample')).toBe(false);
  },
);

it.each(targets)(
  'keeps reference sentinels in inline array defaults literal (%s) (#5122)',
  (target) => {
    const value = [
      { name: '__REF_Foo__', __REF_Bar__: { list: ['__REF_Foo__'] } },
      '__REF_Foo__',
    ];
    const { parse, code } = build(
      {
        type: 'array',
        items: {
          anyOf: [
            { type: 'object', additionalProperties: true },
            { type: 'string' },
          ],
        },
        default: value,
      },
      { target, strict: false },
    );
    // The reusable schema rewrite replaces every sentinel left in the code.
    expect(code).not.toContain('__REF_');
    expect(parse(undefined).data).toEqual(value);
  },
);

it.each(targets)(
  'keeps string default on binary + string oneOf (%s) (#5122)',
  (target) => {
    const { parse, accepts, code } = build(
      {
        oneOf: [{ type: 'string', format: 'binary' }, { type: 'string' }],
        default: 'sample',
      },
      { target },
    );
    const file = new Blob(['file']);
    expect(code).toMatch(/\.default\(|zod\._default\(/);
    expect(code).not.toContain('transform(() =>');
    expect(parse(file).data).toBe(file);
    expect(parse('other').data).toBe('other');
    expect(parse(undefined).data).toBe('sample');
    expect(accepts('sample')).toBe(true);
  },
);

describe.each(
  targets.flatMap((target) => [
    { target, reusable: false },
    { target, reusable: true },
  ]),
)(
  'strict unions with sibling schemas ($target, reusable: $reusable)',
  (options) => {
    it.each(['oneOf', 'anyOf'] as const)(
      'accepts the keys of a %s member and the sibling properties',
      (separator) => {
        const { accepts } = build(petOf(separator), {
          ...options,
          schemas: SCHEMAS,
        });

        expect(accepts({ id: 1, name: 'Tom', type: 'cat', lives: 9 })).toBe(
          true,
        );
        expect(accepts({ id: 1, type: 'bird', wings: 2 })).toBe(true);
        // `Dog` is a union with its own properties.
        expect(accepts({ id: 1, type: 'dog', cuteness: 3 })).toBe(true);
        expect(accepts({ id: 1, type: 'dog', length: 3 })).toBe(true);

        expect(accepts({ id: 1, type: 'cat', lives: 9, extra: 1 })).toBe(false);
        expect(accepts({ id: 1, type: 'dog', length: 3, extra: 1 })).toBe(
          false,
        );
        expect(accepts({ id: 1, type: 'cat', wings: 2 })).toBe(false);
        expect(accepts({ type: 'cat', lives: 9 })).toBe(false);
        expect(accepts({ id: 1, name: 'Tom' })).toBe(false);
      },
    );

    it('accepts an allOf that holds a union', () => {
      const { accepts } = build(
        {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            { $ref: '#/components/schemas/Animal' },
          ],
        },
        { ...options, schemas: SCHEMAS },
      );

      expect(accepts({ id: 1, type: 'cat', lives: 9 })).toBe(true);
      expect(accepts({ id: 1, type: 'dog', length: 3 })).toBe(true);
      expect(accepts({ id: 1, type: 'cat', lives: 9, extra: 1 })).toBe(false);
      expect(accepts({ type: 'cat', lives: 9 })).toBe(false);
    });

    it('accepts an allOf that holds two unions', () => {
      const { accepts } = build(
        {
          allOf: [
            { $ref: '#/components/schemas/Animal' },
            {
              oneOf: [
                { $ref: '#/components/schemas/Base' },
                {
                  type: 'object',
                  required: ['slug'],
                  properties: { slug: { type: 'string' } },
                },
              ],
            },
          ],
        },
        { ...options, schemas: SCHEMAS },
      );

      expect(accepts({ id: 1, type: 'cat', lives: 9 })).toBe(true);
      expect(accepts({ slug: 'rex', type: 'dog', length: 3 })).toBe(true);
      expect(accepts({ id: 1, slug: 'a', type: 'cat', lives: 9 })).toBe(false);
    });
  },
);

describe.each(targets)('strict unions with shared keys (%s)', (target) => {
  it('keeps the narrower declaration and a required key', () => {
    const base: OpenApiSchemaObject = {
      type: 'object',
      required: ['type'],
      properties: { type: { type: 'string' }, id: { type: 'integer' } },
    };
    const member = (value: string): OpenApiSchemaObject => ({
      type: 'object',
      properties: { type: { type: 'string', enum: [value] } },
    });
    const { accepts } = build(
      { ...base, oneOf: [member('cat'), member('dog')] },
      { target },
    );

    expect(accepts({ id: 1, type: 'dog' })).toBe(true);
    expect(accepts({ id: 1, type: 'fish' })).toBe(false);
    expect(accepts({ id: 1 })).toBe(false);
  });

  it('keeps a narrower sibling declaration', () => {
    const { accepts } = build(
      {
        type: 'object',
        required: ['type'],
        oneOf: [
          {
            type: 'object',
            required: ['type', 'a'],
            properties: { type: { type: 'string' }, a: { type: 'integer' } },
          },
          {
            type: 'object',
            required: ['type', 'b'],
            properties: { type: { type: 'string' }, b: { type: 'integer' } },
          },
        ],
        properties: { type: { type: 'string', enum: ['cat'] } },
      },
      { target },
    );

    expect(accepts({ type: 'cat', a: 1 })).toBe(true);
    expect(accepts({ type: 'dog', a: 1 })).toBe(false);
  });

  it('declares the constants of a sibling property once', () => {
    const { accepts } = build(
      {
        ...(petOf('oneOf') as object),
        properties: {
          id: { type: 'integer' },
          name: { type: 'string', maxLength: 3, default: 'Tom' },
        },
      } as OpenApiSchemaObject,
      { target, schemas: SCHEMAS },
    );

    expect(accepts({ id: 1, type: 'cat', lives: 9 })).toBe(true);
    expect(accepts({ id: 1, name: 'Felix', type: 'cat', lives: 9 })).toBe(
      false,
    );
  });

  it('checks members that only require or forbid keys', () => {
    const { accepts } = build(
      {
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'string' } },
        anyOf: [
          { required: ['a'], not: { required: ['b'] } },
          { required: ['b'], not: { required: ['a'] } },
        ],
      },
      { target, zodOptions: { unsupported: 'error' } },
    );

    expect(accepts({ a: 'x' })).toBe(true);
    expect(accepts({ b: 'x' })).toBe(true);
    expect(accepts({ a: 'x', b: 'x' })).toBe(false);
    expect(accepts({})).toBe(false);
  });

  it('lets extra keys through when a member allows them', () => {
    const { accepts } = build(
      {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
        anyOf: [
          {
            type: 'object',
            required: ['open'],
            properties: { open: { type: 'boolean' } },
            additionalProperties: true,
          },
          variant('lives', 'cat'),
        ],
      },
      { target },
    );

    expect(accepts({ id: 1, open: true, extra: 1 })).toBe(true);
    expect(accepts({ id: 1, type: 'cat', lives: 9, extra: 1 })).toBe(false);
  });

  it('keeps a discriminated union', () => {
    const { code, accepts } = build(
      {
        type: 'object',
        required: ['id', 'type'],
        properties: { id: { type: 'integer' }, type: { type: 'string' } },
        oneOf: [variant('lives', 'cat'), variant('wings', 'bird')],
        discriminator: { propertyName: 'type' },
      },
      { target, zodOptions: { generateDiscriminatedUnion: true } },
    );

    expect(code).toContain("discriminatedUnion('type'");
    expect(accepts({ id: 1, type: 'bird', wings: 2 })).toBe(true);
    expect(accepts({ id: 1, type: 'bird', lives: 2 })).toBe(false);
    expect(accepts({ id: 1, type: 'bird', wings: 2, extra: 1 })).toBe(false);
  });

  it('renders a plain union when a discriminated member stays named', () => {
    const { accepts } = build(
      {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
        oneOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Hen' },
        ],
        discriminator: { propertyName: 'type' },
      },
      {
        target,
        reusable: true,
        schemas: { Cat: SCHEMAS.Cat, Hen: variant('eggs', 'hen') },
        zodOptions: { generateDiscriminatedUnion: true },
      },
    );

    expect(accepts({ id: 1, type: 'hen', eggs: 2 })).toBe(true);
    expect(accepts({ id: 1, type: 'hen', lives: 2 })).toBe(false);
  });
});

it('puts the sibling properties in each strict member', () => {
  const { code } = build({
    type: 'object',
    properties: { id: { type: 'integer' } },
    oneOf: [
      {
        type: 'object',
        description: 'First',
        properties: { a: { type: 'string' } },
      },
      { type: 'object', properties: { b: { type: 'string' } } },
    ],
  });

  expect(code).toBe(
    `zod.union([zod.strictObject({
  "id": zod.int().optional(),
  "a": zod.string().optional()
}).describe('First'),zod.strictObject({
  "id": zod.int().optional(),
  "b": zod.string().optional()
})])`,
  );
});

it('fails in error mode when a member declares a sibling property differently', () => {
  expect(() =>
    build(
      {
        type: 'object',
        properties: { id: { type: 'integer' } },
        anyOf: [
          { type: 'object', properties: { id: { type: 'string' } } },
          { type: 'object', properties: { b: { type: 'string' } } },
        ],
      },
      { zodOptions: { unsupported: 'error' } },
    ),
  ).toThrow(/`id` is declared differently/);
});

it('does not inline a recursive or mutually recursive reference forever', () => {
  const schemas: Record<string, OpenApiSchemaObject> = {
    Node: {
      type: 'object',
      properties: { id: { type: 'integer' } },
      oneOf: [
        { $ref: '#/components/schemas/Node' },
        { type: 'object', properties: { a: { type: 'string' } } },
      ],
    },
    A: {
      type: 'object',
      properties: { id: { type: 'integer' } },
      oneOf: [
        { $ref: '#/components/schemas/B' },
        { type: 'object', properties: { a: { type: 'string' } } },
      ],
    },
    B: {
      type: 'object',
      properties: { tag: { type: 'string' } },
      oneOf: [
        { $ref: '#/components/schemas/A' },
        { type: 'object', properties: { b: { type: 'integer' } } },
      ],
    },
  };
  const context = createTestContextSpec({ spec: { components: { schemas } } });

  for (const [name, schema] of [
    ['node', schemas.Node],
    ['a', schemas.A],
  ] as const) {
    const rendered = parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(schema, context, name, true, true, {
        required: true,
        useReusableSchemas: true,
      }),
      context,
      false,
      true,
      true,
      undefined,
      undefined,
      'classic',
      false,
      true,
    );
    expect(rendered.zod).toContain('zod.union(');
    expect(rendered.usedRefs.size).toBeGreaterThan(0);
  }
});

describe.each(targets)('review regression coverage (%s)', (target) => {
  it('rejects a value when an outer allOf requires a key forbidden by not.required', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        {
          type: 'object',
          required: ['b', 'id'],
          properties: { id: { type: 'integer' } },
        },
        {
          type: 'object',
          properties: { a: { type: 'string' }, b: { type: 'string' } },
          anyOf: [
            { required: ['a'], not: { required: ['b'] } },
            { required: ['b'], not: { required: ['a'] } },
          ],
        },
      ],
    };
    const { accepts } = build(schema, {
      target,
      zodOptions: { unsupported: 'error' },
    });

    expect(accepts({ id: 1, b: 'y' })).toBe(true);
    expect(accepts({ id: 1, a: 'x' })).toBe(false);
    expect(accepts({ id: 1, a: 'x', b: 'y' })).toBe(false);
  });

  it('inlines reusable refs to constraint-only unions and OpenAPI 3.1 multi-type object unions', () => {
    const exclusive = build(
      {
        allOf: [
          { $ref: '#/components/schemas/ExclusivePair' },
          {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'integer' } },
          },
        ],
      },
      {
        target,
        reusable: true,
        schemas: {
          ExclusivePair: {
            type: 'object',
            properties: { a: { type: 'string' }, b: { type: 'string' } },
            anyOf: [
              { required: ['a'], not: { required: ['b'] } },
              { required: ['b'], not: { required: ['a'] } },
            ],
          },
        },
      },
    );
    expect(exclusive.accepts({ id: 1, a: 'x' })).toBe(true);
    expect(exclusive.accepts({ id: 1, b: 'y' })).toBe(true);
    expect(exclusive.accepts({ id: 1, a: 'x', b: 'y' })).toBe(false);
    expect(exclusive.accepts({ id: 1, a: 'x', extra: 1 })).toBe(false);

    const multiType = build(
      {
        allOf: [
          { $ref: '#/components/schemas/ObjOrStr' },
          {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'integer' } },
          },
        ],
      },
      {
        target,
        reusable: true,
        schemas: {
          ObjOrStr: {
            type: ['object', 'string'],
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
        },
      },
    );
    expect(multiType.accepts({ id: 1, a: 'x' })).toBe(true);
    expect(multiType.accepts({ id: 1, a: 'x', extra: 1 })).toBe(false);
  });

  it('distributes nested unions and allOf members with schemaExtension refinements', () => {
    const schemaExtension: SchemaExtension = [
      {
        type: 'object',
        format: 'checked',
        validatorsGenerator: () => ({
          callable: (value: Record<string, unknown>) => value.cuteness !== 0,
          bindings: null,
        }),
      },
      {
        type: 'object',
        format: 'birdChecked',
        validatorsGenerator: () => ({
          callable: (value: Record<string, unknown>) => value.wings !== 0,
          bindings: null,
        }),
      },
    ];
    const { accepts } = build(
      {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
        oneOf: [
          variant('lives', 'cat'),
          {
            type: 'object',
            format: 'checked',
            required: ['type'],
            properties: { type: { type: 'string', enum: ['dog'] } },
            oneOf: [
              {
                type: 'object',
                required: ['cuteness'],
                properties: { cuteness: { type: 'integer' } },
              },
              {
                type: 'object',
                required: ['length'],
                properties: { length: { type: 'integer' } },
              },
            ],
          },
          {
            type: 'object',
            format: 'birdChecked',
            allOf: [
              {
                type: 'object',
                required: ['id'],
                properties: { id: { type: 'integer' } },
              },
              variant('wings', 'bird'),
            ],
          },
        ],
      },
      { target, schemaExtension },
    );

    expect(accepts({ id: 1, type: 'dog', cuteness: 3 })).toBe(true);
    expect(accepts({ id: 1, type: 'dog', cuteness: 0 })).toBe(false);
    expect(accepts({ id: 1, type: 'dog', cuteness: 3, extra: 1 })).toBe(false);
    expect(accepts({ id: 1, type: 'bird', wings: 2 })).toBe(true);
    expect(accepts({ id: 1, type: 'bird', wings: 0 })).toBe(false);
  });

  it('preserves nullable when every allOf member accepts null', () => {
    const { accepts } = build(
      {
        allOf: [
          {
            type: ['object', 'null'],
            oneOf: [
              {
                type: 'object',
                required: ['a'],
                properties: { a: { type: 'string' } },
              },
              {
                type: 'object',
                required: ['b'],
                properties: { b: { type: 'integer' } },
              },
            ],
          },
          {
            type: ['object', 'null'],
            required: ['id'],
            properties: { id: { type: 'integer' } },
          },
        ],
      },
      { target },
    );

    expect(accepts(null)).toBe(true);
    expect(accepts({ id: 1, a: 'x' })).toBe(true);
    expect(accepts({ id: 1, b: 2 })).toBe(true);
    expect(accepts({ id: 1, a: 'x', extra: 1 })).toBe(false);

    const nonNullable = build(
      {
        allOf: [
          {
            type: ['object', 'null'],
            oneOf: [
              {
                type: 'object',
                required: ['a'],
                properties: { a: { type: 'string' } },
              },
              {
                type: 'object',
                required: ['b'],
                properties: { b: { type: 'integer' } },
              },
            ],
          },
          {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'integer' } },
          },
        ],
      },
      { target },
    );
    expect(nonNullable.accepts(null)).toBe(false);
  });

  it('inlines reusable $dynamicRef with strict siblings', () => {
    const { accepts } = build(
      {
        allOf: [
          { $dynamicRef: '#Animal' },
          {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'integer' } },
          },
        ],
      },
      {
        target,
        reusable: true,
        schemas: {
          Animal: {
            $dynamicAnchor: 'Animal',
            oneOf: [
              {
                type: 'object',
                required: ['lives'],
                properties: { lives: { type: 'integer' } },
              },
              {
                type: 'object',
                required: ['barks'],
                properties: { barks: { type: 'integer' } },
              },
            ],
          },
        },
      },
    );

    expect(accepts({ id: 1, lives: 9 })).toBe(true);
    expect(accepts({ id: 1, barks: 3 })).toBe(true);
    expect(accepts({ id: 1, lives: 9, extra: 1 })).toBe(false);
  });

  it('inlines reusable empty closed objects (additionalProperties: false)', () => {
    const { accepts } = build(
      {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
        oneOf: [
          { $ref: '#/components/schemas/EmptyClosed' },
          { $ref: '#/components/schemas/WithA' },
        ],
      },
      {
        target,
        reusable: true,
        schemas: {
          EmptyClosed: { type: 'object', additionalProperties: false },
          WithA: {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
        },
      },
    );

    expect(accepts({ id: 1 })).toBe(true);
    expect(accepts({ id: 1, a: 'x' })).toBe(true);
    expect(accepts({ id: 1, extra: 1 })).toBe(false);
  });

  it('preserves descriptions on merged discriminated union members and avoids duplicate describe on unmerged refs', () => {
    const disc = build(
      {
        type: 'object',
        required: ['id', 'type'],
        properties: { id: { type: 'integer' }, type: { type: 'string' } },
        oneOf: [
          { ...variant('lives', 'cat'), description: 'A cat' },
          { ...variant('wings', 'bird'), description: 'A bird' },
        ],
        discriminator: { propertyName: 'type' },
      },
      { target, zodOptions: { generateDiscriminatedUnion: true } },
    );

    expect(disc.code).toContain("describe('A cat')");
    expect(disc.code).toContain("describe('A bird')");
    expect(disc.accepts({ id: 1, type: 'cat', lives: 9 })).toBe(true);

    const refDesc = build(
      {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
        oneOf: [
          { $ref: '#/components/schemas/Cat', description: 'A cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
      },
      {
        target,
        reusable: true,
        schemas: {
          Cat: variant('lives', 'cat'),
          Dog: variant('barks', 'dog'),
        },
      },
    );
    expect(refDesc.code.match(/describe\('A cat'\)/g)).toHaveLength(1);
  });

  it('renames properties across reusable strict union members when namingConvention.properties is set', () => {
    const { parse } = build(
      {
        type: 'object',
        required: ['pet_id'],
        properties: { pet_id: { type: 'integer' } },
        oneOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
      },
      {
        target,
        reusable: true,
        namingConvention: { properties: 'camelCase' },
        schemas: {
          Cat: {
            type: 'object',
            required: ['cat_lives'],
            properties: { cat_lives: { type: 'integer' } },
          },
          Dog: {
            type: 'object',
            required: ['dog_barks'],
            properties: { dog_barks: { type: 'integer' } },
          },
        },
      },
    );

    const parsed = parse({ pet_id: 1, cat_lives: 9 });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({ petId: 1, catLives: 9 });
    }
    expect(parse({ pet_id: 1, cat_lives: 9, extra: 1 }).success).toBe(false);
  });

  it.each([true, false])(
    'renames allOf keys with an open additionalProperties part without properties (strict: %s)',
    (strict) => {
      const schema: OpenApiSchemaObject = {
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { type: 'object', additionalProperties: {} },
        ],
      };
      const schemas = {
        Base: {
          type: 'object' as const,
          properties: { pet_name: { type: 'string' as const } },
        },
      };
      const { parse } = build(schema, {
        target,
        strict,
        schemas,
        namingConvention: { properties: 'camelCase' },
      });

      const withExtra = parse({ pet_name: 'a', extra: 'b' });
      expect(withExtra.success).toBe(true);
      if (withExtra.success) {
        expect(withExtra.data).toEqual({ petName: 'a', extra: 'b' });
      }
      const withoutExtra = parse({ pet_name: 'a' });
      expect(withoutExtra.success).toBe(true);
      if (withoutExtra.success) {
        expect(withoutExtra.data).toEqual({ petName: 'a' });
      }

      const unchanged = build(schema, { target, strict, schemas });
      expect(unchanged.code).toContain(
        target === 'zod mini' ? 'zod.intersection(' : '.and(',
      );
    },
  );

  it.each([true, false])(
    'renames allOf keys with an open additionalProperties part with properties (strict: %s)',
    (strict) => {
      const schema: OpenApiSchemaObject = {
        allOf: [
          { $ref: '#/components/schemas/Base' },
          {
            type: 'object',
            additionalProperties: {},
            properties: { owner_id: { type: 'string' } },
          },
        ],
      };
      const schemas = {
        Base: {
          type: 'object' as const,
          properties: { pet_name: { type: 'string' as const } },
        },
      };
      const { parse } = build(schema, {
        target,
        strict,
        schemas,
        namingConvention: { properties: 'camelCase' },
      });

      const parsed = parse({ pet_name: 'a', owner_id: 'o1', extra: 'b' });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual({
          petName: 'a',
          ownerId: 'o1',
          extra: 'b',
        });
      }
    },
  );

  it.each<[string, OpenApiSchemaObject]>([
    ['bare object', { type: 'object' }],
    ['bare nullable object', { type: ['object', 'null'] }],
    ['$ref open part', { $ref: '#/components/schemas/FreeForm' }],
    [
      'described open part',
      {
        type: 'object',
        additionalProperties: {},
        description: 'extras',
      },
    ],
    [
      'nullable open part',
      { type: ['object', 'null'], additionalProperties: {} },
    ],
    [
      'defaulted open part',
      { type: 'object', additionalProperties: {}, default: {} },
    ],
  ])(
    'renames allOf keys with a %s in strict/non-strict and reusable/inline mode',
    (_label, openPart) => {
      const schema: OpenApiSchemaObject = {
        allOf: [{ $ref: '#/components/schemas/Base' }, openPart],
      };
      const schemas: Record<string, OpenApiSchemaObject> = {
        Base: {
          type: 'object',
          properties: { pet_name: { type: 'string' } },
        },
        FreeForm: {
          type: 'object',
          additionalProperties: {},
        },
      };
      for (const strict of [true, false]) {
        for (const reusable of [true, false]) {
          const { parse } = build(schema, {
            target,
            strict,
            reusable,
            schemas,
            namingConvention: { properties: 'camelCase' },
          });
          const parsed = parse({ pet_name: 'a', extra: 'b' });
          expect(parsed.success).toBe(true);
          if (parsed.success) {
            expect(parsed.data).toEqual({ petName: 'a', extra: 'b' });
          }
        }
      }
    },
  );

  it.each([true, false])(
    'renames allOf keys with a reusable $ref open part that has properties (strict: %s)',
    (strict) => {
      const schema: OpenApiSchemaObject = {
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { $ref: '#/components/schemas/OpenWithProps' },
        ],
      };
      const schemas: Record<string, OpenApiSchemaObject> = {
        Base: {
          type: 'object',
          properties: { pet_name: { type: 'string' } },
        },
        OpenWithProps: {
          type: 'object',
          additionalProperties: {},
          properties: { owner_id: { type: 'string' } },
        },
      };
      const { parse } = build(schema, {
        target,
        strict,
        reusable: true,
        schemas,
        namingConvention: { properties: 'camelCase' },
      });
      const parsed = parse({ pet_name: 'a', owner_id: 'o1', extra: 'b' });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual({
          petName: 'a',
          ownerId: 'o1',
          extra: 'b',
        });
      }
    },
  );

  it('renames allOf keys when the composing schema itself is open with properties', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      allOf: [{ $ref: '#/components/schemas/Base' }],
      properties: { owner_id: { type: 'string' } },
      additionalProperties: {},
    };
    const schemas: Record<string, OpenApiSchemaObject> = {
      Base: {
        type: 'object',
        properties: { pet_name: { type: 'string' } },
      },
    };
    for (const strict of [true, false]) {
      const { parse } = build(schema, {
        target,
        strict,
        reusable: true,
        schemas,
        namingConvention: { properties: 'camelCase' },
      });
      const parsed = parse({ pet_name: 'a', owner_id: 'o1', extra: 'b' });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual({
          petName: 'a',
          ownerId: 'o1',
          extra: 'b',
        });
      }
    }
  });

  it('preserves typed additionalProperties when absorbing a bare open part', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        {
          type: 'object',
          properties: { owner_id: { type: 'string' } },
          additionalProperties: { type: 'string' },
        },
        { type: 'object' },
      ],
    };
    for (const strict of [true, false]) {
      const { parse } = build(schema, {
        target,
        strict,
        namingConvention: { properties: 'camelCase' },
      });
      expect(parse({ owner_id: 'o1', extra: 1 }).success).toBe(false);
      const ok = parse({ owner_id: 'o1', extra: 'ok' });
      expect(ok.success).toBe(true);
      if (ok.success) {
        expect(ok.data).toEqual({ ownerId: 'o1', extra: 'ok' });
      }
    }
  });

  it('preserves explicit additionalProperties: false when absorbing a bare open part', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        {
          type: 'object',
          properties: { pet_name: { type: 'string' } },
          additionalProperties: false,
        },
        { type: 'object' },
      ],
    };
    for (const strict of [true, false]) {
      const { parse } = build(schema, {
        target,
        strict,
        namingConvention: { properties: 'camelCase' },
      });
      expect(parse({ pet_name: 'a', extra: 1 }).success).toBe(false);
      const ok = parse({ pet_name: 'a' });
      expect(ok.success).toBe(true);
      if (ok.success) {
        expect(ok.data).toEqual({ petName: 'a' });
      }
    }
  });

  it('does not weaken conflicting property constraints in non-strict renamed allOf', () => {
    const { parse } = build(
      {
        allOf: [
          {
            type: 'object',
            properties: { pet_name: { type: 'string', minLength: 5 } },
          },
          {
            type: 'object',
            properties: { pet_name: { type: 'string' } },
          },
        ],
      },
      {
        target,
        strict: false,
        namingConvention: { properties: 'camelCase' },
      },
    );
    expect(parse({ pet_name: 'a' }).success).toBe(false);
    expect(parse({ pet_name: 'abcdef' }).success).toBe(true);
  });

  it('renames keys when a closed member merges with an open member with properties (strict: false)', () => {
    const { parse } = build(
      {
        allOf: [
          {
            type: 'object',
            properties: { pet_name: { type: 'string' } },
            additionalProperties: false,
          },
          {
            type: 'object',
            properties: { owner_id: { type: 'string' } },
            additionalProperties: true,
          },
        ],
      },
      {
        target,
        strict: false,
        namingConvention: { properties: 'camelCase' },
      },
    );
    const parsed = parse({ pet_name: 'a', owner_id: 'o1', extra: 'x' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        petName: 'a',
        ownerId: 'o1',
        extra: 'x',
      });
    }
  });

  it('checks dependentRequired on wire keys before renaming in merged allOf', () => {
    const { parse } = build(
      {
        allOf: [
          {
            type: 'object',
            properties: {
              pet_name: { type: 'string' },
              tag: { type: 'string' },
            },
            dependentRequired: { pet_name: ['tag'] },
          } as OpenApiSchemaObject,
          { type: 'object', additionalProperties: {} },
        ],
      },
      {
        target,
        strict: false,
        namingConvention: { properties: 'camelCase' },
      },
    );
    expect(parse({ pet_name: 'a' }).success).toBe(false);
    const ok = parse({ pet_name: 'a', tag: 't1' });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data).toEqual({ petName: 'a', tag: 't1' });
    }
  });

  it('checks dependentRequired from a part without renameKeys before merged rename', () => {
    const { parse } = build(
      {
        allOf: [
          {
            type: 'object',
            properties: { pet_name: { type: 'string' } },
          },
          {
            type: 'object',
            properties: { tag: { type: 'string' } },
            additionalProperties: true,
            dependentRequired: { tag: ['pet_name'] },
          } as OpenApiSchemaObject,
        ],
      },
      {
        target,
        strict: false,
        namingConvention: { properties: 'camelCase' },
      },
    );
    expect(parse({ tag: 't' }).success).toBe(false);
    const ok = parse({ pet_name: 'a', tag: 't' });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data).toEqual({ petName: 'a', tag: 't' });
    }
  });

  it('keeps nested composition refinements after the merged rename', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        {
          type: 'object',
          format: 'tested',
          allOf: [
            { type: 'object', properties: { pet_name: { type: 'string' } } },
            { type: 'object', properties: { tag: { type: 'string' } } },
          ],
        },
        { type: 'object', additionalProperties: {} },
      ],
    };
    const schemaExtension: SchemaExtension = [
      {
        type: 'object',
        format: 'tested',
        validatorsGenerator: () => ({
          callable: (value: Record<string, unknown>) => value.petName !== 'bad',
          bindings: null,
        }),
      },
    ];
    for (const strict of [true, false]) {
      const { parse } = build(schema, {
        target,
        strict,
        namingConvention: { properties: 'camelCase' },
        schemaExtension,
      });
      expect(parse({ pet_name: 'bad', tag: 't' }).success).toBe(false);
      const ok = parse({ pet_name: 'good', tag: 't' });
      expect(ok.success).toBe(true);
      if (ok.success) {
        expect(ok.data).toEqual({ petName: 'good', tag: 't' });
      }
    }
  });

  it('preserves array coercion when merging renamed allOf with an open part', () => {
    const { parse } = build(
      {
        allOf: [
          {
            type: 'object',
            properties: {
              pet_names: { type: 'array', items: { type: 'string' } },
            },
          },
          { type: 'object', additionalProperties: {} },
        ],
      },
      {
        target,
        strict: false,
        namingConvention: { properties: 'camelCase' },
        coerce: { response: ['array'] },
      },
    );
    const parsed = parse({ pet_names: 'Milo' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({ petNames: ['Milo'] });
    }
  });

  it('keeps non-strict output un-distributed', () => {
    const { code } = build(
      {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
        oneOf: [
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'integer' } },
          },
        ],
      },
      { target, strict: false },
    );

    expect(code).not.toContain('strictObject');
    expect(code).toMatch(/\.and\(|zod\.intersection\(/);
  });
});

describe.each(['zod 4', 'zod mini'] as const)(
  'strict unions with generateXor (%s)',
  (target) => {
    it.each([false, true])(
      'emits zod.xor and rejects overlapping branches (reusable: %s)',
      (reusable) => {
        const { code, accepts } = build(
          {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'integer' } },
            oneOf: [
              { $ref: '#/components/schemas/OptA' },
              { $ref: '#/components/schemas/OptB' },
            ],
          },
          {
            target,
            reusable,
            schemas: {
              OptA: {
                type: 'object',
                properties: { a: { type: 'string' } },
              },
              OptB: {
                type: 'object',
                properties: { b: { type: 'integer' } },
              },
            },
            zodOptions: { generateXor: true },
          },
        );

        expect(code).toContain('zod.xor(');
        expect(accepts({ id: 1, a: 'x' })).toBe(true);
        expect(accepts({ id: 1, b: 2 })).toBe(true);
        // Matches both optional branches, so xor rejects it.
        expect(accepts({ id: 1 })).toBe(false);
        expect(accepts({ id: 1, a: 'x', extra: 1 })).toBe(false);
      },
    );
  },
);

describe('unsupported: error checks for strict unions', () => {
  it('fails when additionalProperties: false on a union member is opened by a sibling', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { id: { type: 'integer' } },
      additionalProperties: true,
      anyOf: [
        {
          type: 'object',
          required: ['a'],
          properties: { a: { type: 'string' } },
          additionalProperties: false,
        },
        {
          type: 'object',
          required: ['b'],
          properties: { b: { type: 'string' } },
        },
      ],
    };
    expect(() =>
      build(schema, { zodOptions: { unsupported: 'error' } }),
    ).toThrow(/additionalProperties: false/);

    expect(() =>
      build(
        {
          allOf: [
            {
              type: 'object',
              properties: { id: { type: 'integer' } },
              additionalProperties: true,
            },
            {
              anyOf: [
                {
                  type: 'object',
                  required: ['a'],
                  properties: { a: { type: 'string' } },
                  additionalProperties: false,
                },
                {
                  type: 'object',
                  required: ['b'],
                  properties: { b: { type: 'string' } },
                },
              ],
            },
          ],
        },
        { zodOptions: { unsupported: 'error' } },
      ),
    ).toThrow(/additionalProperties: false/);
  });

  it('allows one branch to be closed and a different branch to be open when sibling is neutral', () => {
    const { accepts } = build(
      {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
        anyOf: [
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
            additionalProperties: false,
          },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'string' } },
            additionalProperties: true,
          },
        ],
      },
      { zodOptions: { unsupported: 'error' } },
    );
    expect(accepts({ id: 1, a: 'x' })).toBe(true);
    expect(accepts({ id: 1, a: 'x', extra: 1 })).toBe(false);
    expect(accepts({ id: 1, b: 'y', extra: 1 })).toBe(true);
  });

  it('fails when int32 ranges conflict across a sibling property and a union member', () => {
    expect(() =>
      build(
        {
          type: 'object',
          properties: {
            nested: {
              type: 'object',
              properties: {
                x: { type: 'integer', format: 'int32' },
                y: { type: 'integer' },
              },
            },
          },
          anyOf: [
            {
              type: 'object',
              properties: {
                nested: {
                  type: 'object',
                  properties: {
                    x: { type: 'integer' },
                    y: { type: 'integer', format: 'int32' },
                  },
                },
              },
            },
            {
              type: 'object',
              properties: { other: { type: 'string' } },
            },
          ],
        },
        { zodOptions: { unsupported: 'error' } },
      ),
    ).toThrow(/int32 range/);
  });
});

it('caps Cartesian blow-up when an allOf combines many unions', () => {
  const unions: OpenApiSchemaObject[] = Array.from({ length: 12 }, (_, i) => ({
    anyOf: [
      {
        type: 'object',
        required: [`a${i}`],
        properties: { [`a${i}`]: { type: 'string' } },
      },
      {
        type: 'object',
        required: [`b${i}`],
        properties: { [`b${i}`]: { type: 'integer' } },
      },
    ],
  }));

  const { code } = build({ allOf: unions });
  // 2^12 = 4096 alternatives would blow up; capping keeps output linear.
  expect(code.length).toBeLessThan(10_000);

  // Crossing the cap (2^7 = 128 > 64) reports an error in unsupported: 'error' mode.
  expect(() =>
    build(
      { allOf: unions.slice(0, 7) },
      { zodOptions: { unsupported: 'error' } },
    ),
  ).toThrow(/more than 64 union alternatives/);
});

describe.each(targets)('second review regression coverage (%s)', (target) => {
  const obj = (...keys: string[]): OpenApiNonBooleanSchemaObject => ({
    type: 'object',
    required: keys,
    properties: Object.fromEntries(
      keys.map((key) => [key, { type: 'string' }]),
    ),
  });
  const nullable = (
    schema: OpenApiNonBooleanSchemaObject,
  ): OpenApiNonBooleanSchemaObject => ({
    ...schema,
    type: ['object', 'null'],
  });

  it.each([false, true])(
    'falls back from discriminatedUnion when allOf branches are nullable (strict: %s)',
    (strict) => {
      const schema: OpenApiSchemaObject = {
        anyOf: [
          {
            allOf: [
              nullable({
                type: 'object',
                required: ['kind'],
                properties: { kind: { type: 'string', const: 'c' } },
              }),
              nullable(obj('c')),
            ],
          },
          {
            allOf: [
              nullable({
                type: 'object',
                required: ['kind'],
                properties: { kind: { type: 'string', const: 'd' } },
              }),
              nullable(obj('d')),
            ],
          },
        ],
        discriminator: { propertyName: 'kind' },
      };

      const { code, accepts } = build(schema, {
        target,
        strict,
        zodOptions: { generateDiscriminatedUnion: true },
      });

      expect(code).not.toContain('discriminatedUnion');
      expect(accepts({ kind: 'c', c: 'x' })).toBe(true);
      expect(accepts({ kind: 'd', d: 'y' })).toBe(true);
      expect(accepts(null)).toBe(true);
    },
  );

  it('keeps an allOf refinement outside nullable when flattening nullable inner allOf members', () => {
    const schemaExtension: SchemaExtension = [
      {
        type: 'object',
        format: 'tested',
        validatorsGenerator: () => ({
          callable: (value: unknown) => value !== null,
          bindings: null,
        }),
      },
    ];
    const schema: OpenApiSchemaObject = {
      allOf: [
        {
          type: 'object',
          format: 'tested',
          allOf: [nullable(obj('a')), nullable(obj('b'))],
        },
        nullable(obj('c')),
      ],
    };

    const { accepts } = build(schema, { target, schemaExtension });
    expect(accepts(null)).toBe(false);
    expect(accepts({ a: 'x', b: 'y', c: 'z' })).toBe(true);
    expect(accepts({ a: 'x', b: 'y', c: 'z', extra: 'bad' })).toBe(false);
  });

  it('preserves combined defaults when distributing an allOf whose parts all have defaults', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        {
          anyOf: [obj('a'), obj('b')],
          default: { a: 'x' },
        },
        {
          ...obj('c'),
          default: { c: 'x' },
        },
      ],
    };

    const { parse } = build(schema, { target });
    const defaulted = parse(undefined);
    expect(defaulted.success).toBe(true);
    if (defaulted.success) {
      expect(defaulted.data).toEqual({ a: 'x', c: 'x' });
    }
    expect(parse({ a: '1', c: '2' }).success).toBe(true);
    expect(parse({ a: '1', c: '2', extra: '3' }).success).toBe(false);
  });

  it('flattens nested nullable unions inside an allOf', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        nullable({
          ...obj('id'),
          anyOf: [obj('a'), obj('b')],
        }),
        nullable(obj('extra')),
      ],
    };

    const { accepts } = build(schema, { target });
    expect(accepts(null)).toBe(true);
    expect(accepts({ id: '1', a: 'x', extra: 'x' })).toBe(true);
    expect(accepts({ id: '1', b: 'y', extra: 'x' })).toBe(true);
    expect(accepts({ id: '1', a: 'x', extra: 'x', bad: '1' })).toBe(false);
  });

  it('catches explicit additionalProperties: false on an allOf wrapper inside a union in error mode', () => {
    const schema: OpenApiSchemaObject = {
      ...obj('id'),
      additionalProperties: true,
      anyOf: [
        {
          allOf: [obj('a')],
          additionalProperties: false,
        },
        obj('b'),
      ],
    };

    expect(() =>
      build(schema, { target, zodOptions: { unsupported: 'error' } }),
    ).toThrow(/additionalProperties: false/);
  });

  it('inlines reusable $dynamicRef when a sibling allOf member requires an optional property', () => {
    const { accepts } = build(
      {
        allOf: [
          { $dynamicRef: '#Animal' },
          { type: 'object', required: ['name'] },
        ],
      },
      {
        target,
        reusable: true,
        schemas: {
          Animal: {
            $dynamicAnchor: 'Animal',
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        },
      },
    );

    expect(accepts({})).toBe(false);
    expect(accepts({ name: 'Rex' })).toBe(true);
  });

  it('merges compatible strict object parts alongside a typed dictionary in an allOf', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        { type: 'object', additionalProperties: { type: 'string' } },
        { anyOf: [obj('a'), obj('b')] },
        obj('id'),
      ],
    };

    const { accepts } = build(schema, { target });
    expect(accepts({ a: 'x', id: '1' })).toBe(true);
    expect(accepts({ b: 'y', id: '1' })).toBe(true);
    expect(accepts({ a: 'x', id: '1', extra: 123 })).toBe(false);
    expect(accepts({ id: '1' })).toBe(false);
  });
});

describe.each(targets)('third review regression coverage (%s)', (target) => {
  const obj = (
    key: string,
    extra: OpenApiNonBooleanSchemaObject = {},
  ): OpenApiNonBooleanSchemaObject => ({
    type: 'object',
    required: [key],
    properties: { [key]: { type: 'string', ...extra } },
  });

  it('declares each constant once when every allOf member has a default', () => {
    const { parse } = build(
      {
        allOf: [
          { ...obj('a', { minLength: 1 }), default: { a: 'x' } },
          { ...obj('b', { minLength: 1 }), default: { b: 'y' } },
        ],
      },
      { target },
    );
    expect(parse(undefined)).toMatchObject({
      success: true,
      data: { a: 'x', b: 'y' },
    });
    expect(parse({ a: '1', b: '2' }).success).toBe(true);
    expect(parse({ a: '1', b: '2', extra: '3' }).success).toBe(false);
  });

  it.each(['oneOf', 'anyOf'] as const)(
    'accepts null through a nullable allOf wrapper and an explicit null in %s',
    (separator) => {
      const wrapper: OpenApiSchemaObject = {
        type: ['object', 'null'],
        allOf: [obj('a'), obj('b')],
      };
      const { accepts } = build(
        {
          allOf: [wrapper, { [separator]: [{ type: 'null' }, obj('c')] }],
        },
        { target },
      );
      expect(accepts(null)).toBe(true);
      expect(accepts({ a: '1', b: '2', c: '3' })).toBe(true);
      expect(accepts({ a: '1', b: '2' })).toBe(false);
      expect(accepts({ a: '1', b: '2', c: '3', extra: '4' })).toBe(false);
    },
  );

  it.each([1, 2])(
    'keeps the refinement of a union with a null member on null (%s unions)',
    (count) => {
      const schemaExtension: SchemaExtension = [
        {
          type: 'object',
          format: 'tested',
          validatorsGenerator: () => ({
            callable: (value: unknown) => value !== null,
            bindings: null,
          }),
        },
      ];
      const nullableUnion = (key: string): OpenApiNonBooleanSchemaObject => ({
        anyOf: [{ type: 'null' }, obj(key)],
      });
      const { accepts } = build(
        {
          allOf: [
            { ...obj('a'), type: ['object', 'null'] },
            ...(count === 2 ? [nullableUnion('b')] : []),
            { ...nullableUnion('c'), type: 'object', format: 'tested' },
          ],
        },
        { target, schemaExtension },
      );
      expect(accepts(null)).toBe(false);
      expect(accepts({ a: '1', c: '3', ...(count === 2 && { b: '2' }) })).toBe(
        true,
      );
    },
  );

  it('keeps the refinement of a null member', () => {
    const { accepts } = build(
      {
        allOf: [
          { ...obj('a'), type: ['object', 'null'] },
          { anyOf: [{ type: 'null', format: 'tested' }, obj('c')] },
        ],
      },
      {
        target,
        schemaExtension: [
          {
            type: 'null',
            format: 'tested',
            validatorsGenerator: () => ({
              callable: () => false,
              bindings: null,
            }),
          },
        ] as unknown as SchemaExtension,
      },
    );
    expect(accepts(null)).toBe(false);
    expect(accepts({ a: '1', c: '3' })).toBe(true);
  });

  it.each([
    ['const null', { const: null }],
    ['an unconstrained schema', {}],
  ] as [string, OpenApiSchemaObject][])(
    'accepts null through %s in a union',
    (_, alternative) => {
      const { accepts } = build(
        {
          allOf: [
            { type: ['object', 'null'], allOf: [obj('a'), obj('b')] },
            { anyOf: [alternative, obj('c')] },
          ],
        },
        { target },
      );
      expect(accepts(null)).toBe(true);
      expect(accepts({ a: '1', b: '2', c: '3' })).toBe(true);
      expect(accepts({ a: '1', c: '3' })).toBe(false);
    },
  );

  // Zod 3 has no `xor`.
  it.runIf(target !== 'zod 3').each([
    ['const null', { const: null }],
    ['type null', { type: 'null' }],
  ] as [string, OpenApiSchemaObject][])(
    'rejects null when two alternatives of an exclusive union accept it (%s)',
    (_, alternative) => {
      const nullable = (key: string): OpenApiNonBooleanSchemaObject => ({
        ...obj(key),
        type: ['object', 'null'],
      });
      const { code, accepts } = build(
        {
          allOf: [nullable('a'), { oneOf: [alternative, nullable('b')] }],
        },
        { target, zodOptions: { generateXor: true } },
      );
      expect(code).toContain('zod.xor');
      expect(accepts(null)).toBe(false);
      expect(accepts({ a: '1', b: '2' })).toBe(true);
    },
  );

  const rejects = (type: string, callable: string): SchemaExtension =>
    [
      {
        type,
        format: 'tested',
        validatorsGenerator: () => ({
          callable:
            callable === 'null'
              ? (value: unknown) => value !== null
              : () => false,
          bindings: null,
        }),
      },
    ] as unknown as SchemaExtension;

  it('lets null skip a refinement that precedes an outer nullable', () => {
    const { accepts } = build(
      {
        allOf: [
          {
            type: ['object', 'null'],
            format: 'tested',
            allOf: [
              { ...obj('a'), type: ['object', 'null'] },
              { ...obj('b'), type: ['object', 'null'] },
            ],
          },
          { type: ['object', 'null'], anyOf: [obj('c'), obj('d')] },
        ],
      },
      { target, schemaExtension: rejects('object', 'null') },
    );
    expect(accepts(null)).toBe(true);
    expect(accepts({ a: '1', b: '2', c: '3' })).toBe(true);
  });

  describe.each([
    ['first', (a: OpenApiSchemaObject, b: OpenApiSchemaObject) => [a, b]],
    ['last', (a: OpenApiSchemaObject, b: OpenApiSchemaObject) => [b, a]],
  ] as const)('a nullable union listed %s', (_, order) => {
    const nullableUnion: OpenApiSchemaObject = {
      type: ['object', 'null'],
      anyOf: [obj('a'), obj('b')],
    };

    it('accepts null next to a union with a null member', () => {
      const { accepts } = build(
        {
          allOf: order(nullableUnion, {
            anyOf: [{ type: 'null' }, obj('c')],
          }),
        },
        { target },
      );
      expect(accepts(null)).toBe(true);
      expect(accepts({ a: '1', c: '3' })).toBe(true);
      expect(accepts({ b: '1', c: '3' })).toBe(true);
      expect(accepts({ a: '1' })).toBe(false);
      expect(accepts({ a: '1', c: '3', extra: '4' })).toBe(false);
    });

    it('keeps the refinement of the null member', () => {
      const { accepts } = build(
        {
          allOf: order(nullableUnion, {
            anyOf: [{ type: 'null', format: 'tested' }, obj('c')],
          }),
        },
        { target, schemaExtension: rejects('null', 'all') },
      );
      expect(accepts(null)).toBe(false);
      expect(accepts({ a: '1', c: '3' })).toBe(true);
    });

    it('rejects null next to a union that does not accept it', () => {
      const { accepts } = build(
        { allOf: order(nullableUnion, { anyOf: [obj('c'), obj('d')] }) },
        { target },
      );
      expect(accepts(null)).toBe(false);
      expect(accepts({ a: '1', c: '3' })).toBe(true);
    });

    it.runIf(target !== 'zod 3')('keeps exclusive union checks on null', () => {
      const { accepts } = build(
        {
          allOf: order(nullableUnion, {
            oneOf: [
              { type: 'null' },
              { ...obj('c'), type: ['object', 'null'] },
            ],
          }),
        },
        { target, zodOptions: { generateXor: true } },
      );
      expect(accepts(null)).toBe(false);
      expect(accepts({ a: '1', c: '3' })).toBe(true);
    });

    it('accepts null through several unions', () => {
      const { accepts } = build(
        {
          allOf: [
            ...order(nullableUnion, { anyOf: [{ const: null }, obj('c')] }),
            { type: ['object', 'null'], anyOf: [obj('d'), obj('e')] },
          ],
        },
        { target },
      );
      expect(accepts(null)).toBe(true);
      expect(accepts({ a: '1', c: '3', d: '4' })).toBe(true);
      expect(accepts({ a: '1', c: '3' })).toBe(false);
    });
  });

  it('rejects null when another allOf member does not accept it', () => {
    const { accepts } = build(
      { allOf: [obj('a'), { anyOf: [{ type: 'null' }, obj('c')] }] },
      { target },
    );
    expect(accepts(null)).toBe(false);
    expect(accepts({ a: '1', c: '3' })).toBe(true);
  });

  const member = (kind: string): OpenApiNonBooleanSchemaObject => ({
    type: 'object',
    required: ['kind'],
    properties: { kind: { type: 'string', enum: [kind] } },
  });
  const value = { kind: 'a' };
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

  it.each(
    [
      {
        place: 'on the member',
        first: { ...member('a'), default: value },
        schemas: {},
      },
      {
        place: 'on the $ref target',
        first: ref('A'),
        schemas: { A: { ...member('a'), default: value } },
      },
      {
        place: 'beside the $ref',
        first: { ...ref('A'), default: value },
        schemas: { A: member('a') },
      },
      {
        place: 'on an alias between',
        first: ref('Alias'),
        schemas: {
          Alias: { ...ref('A'), default: value },
          A: member('a'),
        },
      },
    ].flatMap((item) => [
      // Inlining an alias drops its default, so nothing wraps the object.
      ...(item.place === 'on an alias between'
        ? []
        : [{ ...item, reusable: false }]),
      { ...item, reusable: true },
    ]),
  )(
    'renders a plain union when a discriminated member has a default $place (reusable: $reusable)',
    ({ first, schemas, reusable }) => {
      const { code, accepts } = build(
        {
          oneOf: [first, { $ref: '#/components/schemas/B' }],
          discriminator: { propertyName: 'kind' },
        } as OpenApiSchemaObject,
        {
          target,
          reusable,
          strict: false,
          schemas: {
            ...schemas,
            B: member('b'),
          } as Record<string, OpenApiSchemaObject>,
          zodOptions: { generateDiscriminatedUnion: true },
        },
      );
      expect(code).not.toContain('discriminatedUnion');
      expect(accepts({ kind: 'a' })).toBe(true);
      expect(accepts({ kind: 'b' })).toBe(true);
      expect(accepts({ kind: 'c' })).toBe(false);
    },
  );
});

describe.each(targets)('fourth review regression coverage (%s)', (target) => {
  const obj = (key: string, type = 'string'): OpenApiNonBooleanSchemaObject =>
    ({
      type: 'object',
      required: [key],
      properties: { [key]: { type } },
    }) as OpenApiNonBooleanSchemaObject;
  const nullable = (
    schema: OpenApiNonBooleanSchemaObject,
  ): OpenApiNonBooleanSchemaObject => ({ ...schema, type: ['object', 'null'] });
  const refined = (
    schema: OpenApiNonBooleanSchemaObject,
  ): OpenApiNonBooleanSchemaObject => ({
    ...schema,
    type: 'object',
    format: 'tested',
  });
  const refineWith = (
    callable: (value: unknown) => boolean,
  ): SchemaExtension => [
    {
      type: 'object',
      format: 'tested',
      validatorsGenerator: () => ({ callable, bindings: null }),
    },
  ];
  const notNull = refineWith((value) => value !== null);

  it.each([
    { wrapper: 'nullable', acceptsNull: true },
    { wrapper: 'plain', acceptsNull: false },
  ])(
    'runs the refinement of a nested nullable allOf on null only without an outer nullable ($wrapper)',
    ({ wrapper, acceptsNull }) => {
      const inner = { allOf: [refined({ allOf: [nullable(obj('a'))] })] };
      const { accepts } = build(
        {
          allOf: [
            wrapper === 'nullable' ? nullable(inner) : inner,
            nullable(obj('b')),
          ],
        },
        { target, schemaExtension: notNull },
      );
      expect(accepts(null)).toBe(acceptsNull);
      expect(accepts({ a: '1', b: '2' })).toBe(true);
      expect(accepts({ a: '1', b: '2', extra: '3' })).toBe(false);
    },
  );

  it('keeps a refinement on objects when an outer nullable lets null skip it', () => {
    const { accepts } = build(
      {
        allOf: [
          nullable({ allOf: [refined({ allOf: [nullable(obj('a'))] })] }),
          nullable(obj('b')),
        ],
      },
      {
        target,
        schemaExtension: refineWith(
          (value) => (value as { a: string }).a !== 'bad',
        ),
      },
    );
    expect(accepts(null)).toBe(true);
    expect(accepts({ a: '1', b: '2' })).toBe(true);
    expect(accepts({ a: 'bad', b: '2' })).toBe(false);
  });

  it.each([
    { name: 'an empty schema', first: {} },
    {
      name: 'a union with null',
      first: { anyOf: [{ type: 'null' }, obj('b')] },
    },
  ] as { name: string; first: OpenApiNonBooleanSchemaObject }[])(
    'keeps a refinement on null next to $name',
    ({ first }) => {
      const schema = (wrap: typeof refined): OpenApiNonBooleanSchemaObject => ({
        allOf: [
          wrap({ allOf: [first, nullable(obj('a'))] }),
          nullable({ anyOf: [obj('c'), obj('d')] }),
        ],
      });
      const options = { target, schemaExtension: notNull };
      expect(build(schema(refined), options).accepts(null)).toBe(false);
      expect(
        build(
          schema((inner) => nullable(refined(inner))),
          options,
        ).accepts(null),
      ).toBe(true);
    },
  );

  it.each([
    { name: 'conflicting', type: 'integer', kept: false },
    { name: 'matching', type: 'string', kept: true },
  ])(
    'handles a combined default for a property with $name declarations',
    ({ type, kept }) => {
      const plain: OpenApiNonBooleanSchemaObject = {
        ...obj('a', type),
        required: [],
        default: {},
      };
      const union: OpenApiNonBooleanSchemaObject = {
        anyOf: [obj('a', type), { ...obj('a', type), required: [] }],
        default: {},
      };
      for (const other of [plain, union]) {
        const { code, parse } = build(
          { allOf: [{ ...obj('a'), default: { a: 'x' } }, other] },
          { target },
        );
        expect(code.includes('efault(')).toBe(kept);
        expect(parse(undefined).success).toBe(kept);
      }
    },
  );

  it('keeps a combined default that does not set the conflicting property', () => {
    const { parse } = build(
      {
        allOf: [
          {
            type: 'object',
            properties: { a: { type: 'string' }, b: { type: 'string' } },
            default: { b: 'x' },
          },
          {
            type: 'object',
            properties: { a: { type: 'integer' } },
            default: {},
          },
        ],
      },
      { target },
    );
    expect(parse(undefined)).toMatchObject({ success: true, data: { b: 'x' } });
  });

  it('ignores a nested key of a default when its declarations conflict', () => {
    const { parse } = build(
      {
        allOf: [
          {
            type: 'object',
            properties: { a: { type: 'string' }, nested: obj('a') },
            default: { nested: { a: 'x' } },
          },
          {
            type: 'object',
            properties: { a: { type: 'integer' } },
            default: {},
          },
        ],
      },
      { target },
    );
    expect(parse(undefined)).toMatchObject({
      success: true,
      data: { nested: { a: 'x' } },
    });
  });

  it.each([
    {
      name: 'no members agree',
      own: [],
      members: [obj('x', 'integer')],
      kept: false,
    },
    {
      name: 'the members that agree reject its value',
      own: [obj('x', 'integer')],
      members: [obj('x', 'integer')],
      kept: false,
    },
    {
      name: 'one pair of members agrees',
      own: [obj('x', 'integer')],
      members: [obj('x', 'integer'), obj('x')],
      kept: true,
    },
  ])(
    'handles a combined default across two unions when $name',
    ({ own, members, kept }) => {
      const { code, parse } = build(
        {
          allOf: [
            {
              anyOf: [obj('x'), ...own],
              default: { x: 'a' },
            },
            { anyOf: [...members, obj('x', 'boolean')], default: {} },
          ],
        },
        { target },
      );
      expect(code.includes('efault(')).toBe(kept);
      expect(parse(undefined).success).toBe(kept);
    },
  );

  it('keeps a combined default that picks a member of a discriminated union', () => {
    const { parse } = build(
      {
        allOf: [
          {
            oneOf: [variant('lives', 'cat'), variant('wings', 'bird')],
            default: { type: 'bird', wings: 2 },
          },
          { ...obj('id', 'integer'), default: { id: 1 } },
        ],
      },
      { target },
    );
    expect(parse(undefined)).toMatchObject({
      success: true,
      data: { type: 'bird', wings: 2, id: 1 },
    });
  });

  it('does not run a refinement for objects on a valid null', () => {
    const readsKey = refineWith(
      (value) => Object.keys(value as object)[0] > '',
    );
    const { accepts } = build(
      {
        allOf: [
          nullable({
            allOf: [
              {
                anyOf: [nullable(obj('a'))],
                type: ['object', 'null'],
                format: 'tested',
              },
              obj('b'),
            ],
          }),
          {},
        ],
      },
      { target, schemaExtension: readsKey },
    );
    expect(accepts(null)).toBe(true);
    expect(accepts({ a: '1', b: '2' })).toBe(true);
  });

  it('rejects other values before a refinement for objects runs', () => {
    const { accepts } = build(
      {
        allOf: [
          nullable(obj('b')),
          refined({ allOf: [refined({ allOf: [refined(obj('a')), {}] }), {}] }),
        ],
      },
      {
        target,
        schemaExtension: refineWith((value) => !('bad' in (value as object))),
      },
    );
    expect(accepts(null)).toBe(false);
    expect(accepts(5)).toBe(false);
    expect(accepts({ a: '1', b: '2' })).toBe(true);
  });

  it('keeps the refinement of a nullable $ref on null next to a nullable union', () => {
    const { accepts } = build(
      {
        allOf: [
          nullable({ anyOf: [obj('a'), obj('b')] }),
          refined({ allOf: [{ $ref: '#/components/schemas/Named' }] }),
          nullable(obj('c')),
        ],
      },
      {
        target,
        reusable: true,
        schemas: { Named: nullable(obj('d')) },
        schemaExtension: notNull,
      },
    );
    expect(accepts(null)).toBe(false);
    expect(accepts({ a: '1', c: '2', d: '3' })).toBe(true);
  });
});
