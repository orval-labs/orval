/**
 * Regression coverage for #5203: a map's string `propertyNames` renders as the
 * `zod.record` key schema across Zod 3, Zod 4 and Zod Mini, while other
 * `propertyNames` shapes stay reported as unsupported.
 */
import { runInNewContext } from 'node:vm';

import { NamingConvention, type OpenApiSchemaObject } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';
import * as zod from 'zod';
import * as zodMini from 'zod/mini';
import * as zodV3 from 'zod/v3';

import { createTestContextSpec } from '../../core/src/test-utils';
import {
  generateZodValidationSchemaDefinition,
  parseZodValidationSchemaDefinition,
} from './index';

const TARGETS = [
  { name: 'Zod 3', isZodV4: false, variant: 'classic', library: zodV3 },
  { name: 'Zod 4', isZodV4: true, variant: 'classic', library: zod },
  { name: 'Zod Mini', isZodV4: true, variant: 'mini', library: zodMini },
] as const;

interface Validator {
  safeParse(value: unknown): { success: boolean; data?: unknown };
}

const render = (
  schema: OpenApiSchemaObject,
  target: (typeof TARGETS)[number],
  unsupported: 'warn' | 'error' = 'error',
  namingConvention: { properties?: NamingConvention } = {},
) => {
  const context = createTestContextSpec({
    output: {
      packageJson: {
        dependencies: { zod: target.isZodV4 ? '^4.2.0' : '^3.24.0' },
      },
    },
  });
  context.output.override.zod = {
    ...context.output.override.zod,
    unsupported,
  };
  context.output.override.namingConvention = namingConvention;
  const definition = generateZodValidationSchemaDefinition(
    schema,
    context,
    'getLabelsResponse',
    false,
    target.isZodV4,
    { required: true },
  );
  const parsed = parseZodValidationSchemaDefinition(
    definition,
    context,
    false,
    false,
    target.isZodV4,
    undefined,
    undefined,
    target.variant,
  );
  const validator = runInNewContext(
    `${parsed.consts.replaceAll('export const ', 'const ')}\n(${parsed.zod})`,
    { zod: target.library },
  ) as Validator;
  return { ...parsed, validator };
};

const labelsSchema: OpenApiSchemaObject = {
  type: 'object',
  propertyNames: {
    pattern: '^[a-z][a-z0-9-]*$',
    maxLength: 63,
  },
  additionalProperties: { type: 'string' },
};

describe.each(TARGETS)('propertyNames record key schema ($name)', (target) => {
  it('writes string propertyNames as the zod.record key schema (#5203)', () => {
    const { zod: expression, consts, validator } = render(labelsSchema, target);

    expect(consts).toContain(
      'export const getLabelsResponsePropertyNamesMax = 63;',
    );
    expect(consts).toContain(
      "export const getLabelsResponsePropertyNamesRegExp = new RegExp('^[a-z][a-z0-9-]*$');",
    );
    if (target.variant === 'mini') {
      expect(expression).toContain('zod.record(');
      expect(expression).toContain(
        'zod.maxLength(getLabelsResponsePropertyNamesMax)',
      );
      expect(expression).toContain(
        'zod.regex(getLabelsResponsePropertyNamesRegExp)',
      );
    } else {
      expect(expression).toBe(
        'zod.record(zod.string().max(getLabelsResponsePropertyNamesMax).regex(getLabelsResponsePropertyNamesRegExp), zod.string())',
      );
    }

    expect(validator.safeParse({ 'abc-1': 'label' }).success).toBe(true);
    expect(validator.safeParse({ ABC: 'label' }).success).toBe(false);
    expect(
      validator.safeParse({ [`a${'b'.repeat(63)}`]: 'label' }).success,
    ).toBe(false);
    expect(validator.safeParse({ 'abc-1': 1 }).success).toBe(false);
  });

  it('accepts an explicit string type, minLength and annotations on propertyNames', () => {
    const { zod: expression, validator } = render(
      {
        type: 'object',
        propertyNames: {
          type: 'string',
          minLength: 2,
          maxLength: 4,
          title: 'Label name',
          description: 'A label key',
          $comment: 'Keys are short',
        },
        additionalProperties: true,
      },
      target,
    );

    if (target.variant === 'mini') {
      expect(expression).toContain('zod.minLength(');
      expect(expression).toContain('zod.maxLength(');
    } else {
      expect(expression).toContain('.min(');
      expect(expression).toContain('.max(');
    }
    expect(validator.safeParse({ ab: 1 }).success).toBe(true);
    expect(validator.safeParse({ a: 1 }).success).toBe(false);
    expect(validator.safeParse({ abcde: 1 }).success).toBe(false);
  });

  const renamedAllOf = (
    propertyNames: OpenApiSchemaObject,
  ): OpenApiSchemaObject => ({
    allOf: [
      {
        type: 'object',
        properties: { foo_bar: { type: 'string' } },
        required: ['foo_bar'],
      },
      { type: 'object', additionalProperties: true, propertyNames },
    ],
  });

  it.each<[string, OpenApiSchemaObject]>([
    ['empty', {}],
    ['type-only', { type: 'string' }],
    ['annotation-only', { description: 'A key' }],
  ])(
    'merges a map with %s propertyNames into a renamed allOf',
    (_name, propertyNames) => {
      const { validator } = render(
        renamedAllOf(propertyNames),
        target,
        'error',
        { properties: NamingConvention.CAMEL_CASE },
      );

      expect(validator.safeParse({ foo_bar: 'a', extra: 1 })).toMatchObject({
        success: true,
        data: { fooBar: 'a', extra: 1 },
      });
      expect(validator.safeParse({ foo_bar: 'a' }).data).not.toHaveProperty(
        'foo_bar',
      );
    },
  );

  it('keeps checking constrained propertyNames in a renamed allOf', () => {
    const { validator } = render(
      renamedAllOf({ pattern: '^[a-z_]+$' }),
      target,
      'error',
      { properties: NamingConvention.CAMEL_CASE },
    );

    const result = validator.safeParse({ foo_bar: 'a', extra: 1 });
    expect(result).toMatchObject({
      success: true,
      data: { fooBar: 'a', extra: 1 },
    });
    expect(result.data).not.toHaveProperty('foo_bar');
    expect(validator.safeParse({ foo_bar: 'a', EXTRA: 1 }).success).toBe(false);
  });

  it('checks declared wire keys against constrained propertyNames before renaming', () => {
    const { validator } = render(
      renamedAllOf({ pattern: '^[a-zA-Z]+$' }),
      target,
      'error',
      { properties: NamingConvention.CAMEL_CASE },
    );

    expect(validator.safeParse({ foo_bar: 'a' }).success).toBe(false);
  });

  it('does not check a key that only a default adds in a renamed allOf', () => {
    const { validator } = render(
      {
        allOf: [
          {
            type: 'object',
            properties: { foo_bar: { type: 'string', default: 'a' } },
          },
          {
            type: 'object',
            additionalProperties: true,
            propertyNames: { pattern: '^[a-zA-Z]+$' },
          },
        ],
      },
      target,
      'error',
      { properties: NamingConvention.CAMEL_CASE },
    );

    const result = validator.safeParse({});
    expect(result).toMatchObject({ success: true, data: { fooBar: 'a' } });
    expect(result.data).not.toHaveProperty('foo_bar');
    expect(validator.safeParse({ foo_bar: 'b' }).success).toBe(false);
  });

  it('still rejects undeclared keys when a renamed allOf is closed', () => {
    const { validator } = render(
      {
        allOf: [
          {
            type: 'object',
            properties: { foo_bar: { type: 'string' } },
            additionalProperties: false,
          },
          {
            type: 'object',
            additionalProperties: true,
            propertyNames: { pattern: '^[a-z_]+$' },
          },
        ],
      },
      target,
      'warn',
      { properties: NamingConvention.CAMEL_CASE },
    );

    expect(validator.safeParse({ foo_bar: 'a' })).toMatchObject({
      success: true,
      data: { fooBar: 'a' },
    });
    expect(validator.safeParse({ foo_bar: 'a', extra: 1 }).success).toBe(false);
  });
});

describe('propertyNames unsupported reporting (#5203)', () => {
  const target = TARGETS[1];

  it('accepts a renderable map propertyNames in error mode', () => {
    expect(() => render(labelsSchema, target)).not.toThrow();
  });

  it('counts a renderable map propertyNames as faithfully rendered for xor', () => {
    const context = createTestContextSpec({
      output: { packageJson: { dependencies: { zod: '^4.2.0' } } },
    });
    context.output.override.zod = {
      ...context.output.override.zod,
      unsupported: 'error',
      generateXor: true,
    };
    const definition = generateZodValidationSchemaDefinition(
      {
        oneOf: [labelsSchema, { type: 'array', items: { type: 'string' } }],
      },
      context,
      'labelsOrList',
      false,
      true,
      { required: true },
    );
    const parsed = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      false,
      true,
      undefined,
      undefined,
      'classic',
      false,
      true,
    );

    expect(parsed.zod).toContain('zod.xor([');
    expect(parsed.zod).toContain(
      'zod.record(zod.string().max(labelsOrListOnePropertyNamesMax).regex(labelsOrListOnePropertyNamesRegExp), zod.string())',
    );
  });

  it.each<[string, OpenApiSchemaObject]>([
    [
      'an enum key schema',
      {
        type: 'object',
        propertyNames: { type: 'string', enum: ['a', 'b'] },
        additionalProperties: { type: 'string' },
      },
    ],
    [
      'a keyword outside the string constraints',
      {
        type: 'object',
        propertyNames: { pattern: '^a', format: 'email' },
        additionalProperties: { type: 'string' },
      },
    ],
    [
      'a non-string key type',
      {
        type: 'object',
        propertyNames: { type: 'number' },
        additionalProperties: { type: 'string' },
      },
    ],
    [
      'declared properties next to the map',
      {
        type: 'object',
        properties: { id: { type: 'string' } },
        propertyNames: { pattern: '^a' },
        additionalProperties: { type: 'string' },
      },
    ],
    [
      'a parent without type object',
      {
        propertyNames: { pattern: '^a' },
        additionalProperties: { type: 'string' },
      },
    ],
    [
      'a parent with a composition',
      {
        type: 'object',
        propertyNames: { pattern: '^a' },
        additionalProperties: { type: 'string' },
        allOf: [{ type: 'object' }],
      },
    ],
    [
      'a parent with enum',
      {
        type: 'object',
        propertyNames: { pattern: '^a' },
        additionalProperties: { type: 'string' },
        enum: [{ a: 'x' }],
      },
    ],
    [
      'no additionalProperties',
      {
        type: 'object',
        propertyNames: { pattern: '^a' },
      },
    ],
  ])('keeps reporting %s as unsupported', (_name, schema) => {
    expect(() => render(schema, target)).toThrow('`propertyNames`');
    expect(() => render(schema, target, 'warn')).not.toThrow();
  });
});
