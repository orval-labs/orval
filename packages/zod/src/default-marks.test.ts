/**
 * Regression tests for default marks kept when IR entries are rebuilt: the
 * object value that `agreeOnDefault` checks and the Zod 3 unparsed-default mark.
 */
import { type OpenApiSchemaObject, OutputClient } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
  type TestOverride,
} from '../../core/src/test-utils';
import {
  generateZodSections,
  generateZodValidationSchemaDefinition,
  parseZodValidationSchemaDefinition,
} from './index';

const text = (extra: { minLength?: number } = {}) =>
  ({
    type: 'object',
    properties: { x: { type: 'string', ...extra } },
  }) satisfies OpenApiSchemaObject;

// A strict `allOf` of two arrays. The items of the first one merge two parts
// with an object default each, and the dates of the second one need a decoder.
const bodyWithItems = (items: OpenApiSchemaObject[]) =>
  ({
    allOf: [
      { type: 'array', items: { allOf: items } },
      {
        type: 'array',
        items: {
          type: 'object',
          properties: { at: { type: 'string', format: 'date-time' } },
        },
      },
    ],
  }) satisfies OpenApiSchemaObject;

const generateRequestBody = (
  variant: 'classic' | 'mini',
  schema: OpenApiSchemaObject,
) => {
  const override = {
    useDates: true,
    zod: {
      version: 4,
      variant,
      strict: { body: true },
      generate: { body: true },
    },
  } satisfies TestOverride;
  return generateZodSections(
    createTestGeneratorVerbOptions({
      operationName: 'save',
      typeName: 'save',
      verb: 'post',
      pathRoute: '/save',
      override,
    }),
    createTestGeneratorOptions({
      pathRoute: '/save',
      override,
      context: {
        override,
        output: { client: OutputClient.MCP },
        spec: {
          openapi: '3.1.0',
          paths: {
            '/save': {
              post: {
                operationId: 'save',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': { schema },
                  },
                },
                responses: {},
              },
            },
          },
        },
      },
    }),
  );
};

const generateBody = (
  variant: 'classic' | 'mini',
  items: OpenApiSchemaObject[],
) => generateRequestBody(variant, bodyWithItems(items));

const VARIANTS = ['classic', 'mini'] as const;

// `x` has a `minLength` in one part only.
const declaredTwoWays = (second: Exclude<OpenApiSchemaObject, boolean>) => [
  { ...text({ minLength: 2 }), default: {} },
  { ...second, default: { x: 'a' } },
];

describe('defaults in the parts of a rebuilt `allOf`', () => {
  it.each(VARIANTS)(
    'should not merge defaults for a property declared two ways, %s',
    async (variant) => {
      const { request } = await generateBody(variant, declaredTwoWays(text()));

      expect(request).toContain('__orvalDecodeAllOf');
      // `.default(` in Classic and `zod._default(` in Mini.
      expect(request).not.toContain('default(');
    },
  );

  it.each(VARIANTS)(
    'should drop the outer prefault and keep the field default, %s',
    async (variant) => {
      const second = text();
      const { request } = await generateBody(
        variant,
        declaredTwoWays({
          ...second,
          properties: {
            ...second.properties,
            label: { type: 'string', default: 'hi' },
          },
        }),
      );

      // `.prefault(` in Classic and `zod.prefault(` in Mini.
      expect(request).not.toContain('prefault(');
      expect(request).toContain(
        variant === 'classic'
          ? '.default(saveBodyOneItemTwoLabelDefault)'
          : 'zod._default(/*#__PURE__*/ zod.string(), saveBodyOneItemTwoLabelDefault)',
      );
    },
  );

  it.each(VARIANTS)(
    'should merge defaults for a property declared one way, %s',
    async (variant) => {
      const { request } = await generateBody(variant, [
        { ...text(), default: {} },
        { ...text(), default: { x: 'a' } },
      ]);

      expect(request).toContain(
        '{ ...saveBodyOneItemOneDefault, ...saveBodyOneItemTwoDefault }',
      );
    },
  );

  it.each(VARIANTS)(
    'should not crash when an object default contains a property named toString, %s',
    async (variant) => {
      const { request } = await generateRequestBody(variant, {
        allOf: [
          {
            type: 'object',
            properties: {
              x: {
                type: 'object',
                properties: { toString: { type: 'string' as const } },
              },
            },
            default: { x: { toString: 'ok' } },
          },
          {
            type: 'object',
            properties: { y: { type: 'string' } },
            default: {},
          },
          {
            type: 'object',
            additionalProperties: { type: 'string', format: 'date-time' },
          },
        ],
      });

      expect(request).toContain('__orvalDecodeAllOf');
      expect(request).toContain('"toString": "ok"');
    },
  );
});

// The Zod 3 schema of `tree` as the opened part of an `allOf` renders it.
const renderOpen = (tree: OpenApiSchemaObject) => {
  const context = createTestContextSpec({
    spec: { components: { schemas: { Tree: tree } } },
  });
  const definition = generateZodValidationSchemaDefinition(
    tree,
    context,
    'tree',
    false,
    false,
    { required: true },
  );
  const { zod } = parseZodValidationSchemaDefinition(
    definition,
    context,
    false,
    false,
    false,
    undefined,
    undefined,
    'classic',
    false,
    false,
    undefined,
    'open',
  );

  return zod;
};

const recursiveConfig = {
  type: 'object',
  default: { next: {} },
  properties: { next: { $ref: '#/components/schemas/Tree' } },
} satisfies OpenApiSchemaObject;

const recursiveTree = {
  type: 'object',
  properties: { config: recursiveConfig },
} satisfies OpenApiSchemaObject;

describe('a default that never ends in an open part', () => {
  it('should still be set without parsing it under Zod 3', () => {
    expect(renderOpen(recursiveTree)).toContain(
      '.optional().transform((value = ',
    );
  });

  it('should mark an array default, which has no object value', () => {
    const tree = {
      type: 'object',
      properties: {
        children: {
          type: 'array',
          default: [{}],
          items: { $ref: '#/components/schemas/Tree' },
        },
      },
    } satisfies OpenApiSchemaObject;

    expect(renderOpen(tree)).toContain('.optional().transform((value = [{}])');
  });

  it('should keep the unparsed mark when mergedDefinition copies later annotations', () => {
    const mergedSchema = {
      allOf: [
        {
          type: 'object',
          properties: {
            p: {
              type: 'object',
              properties: {
                count: { type: 'integer', format: 'int32' },
                config: recursiveConfig,
              },
            },
          },
        },
        {
          type: 'object',
          properties: {
            p: {
              type: 'object',
              properties: {
                count: { type: 'integer', description: 'Total count' },
                config: recursiveConfig,
              },
            },
          },
        },
      ],
    } satisfies OpenApiSchemaObject;

    const context = createTestContextSpec({
      override: { zod: { unsupported: 'error' } },
      spec: { components: { schemas: { Tree: recursiveTree } } },
    });
    const definition = generateZodValidationSchemaDefinition(
      mergedSchema,
      context,
      'merged',
      true,
      false,
      { required: true },
    );
    const { zod } = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      true,
      false,
    );

    expect(zod).toContain('.min(-2147483648).max(2147483647)');
    expect(zod).toContain("describe('Total count')");
    expect(zod).toContain('.optional().transform((value = ');
    expect(zod).not.toContain('.default(');
  });
});
