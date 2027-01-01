import { runInNewContext } from 'node:vm';

import type { ContextSpec, OpenApiSchemaObject } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';
import * as zod from 'zod';
import * as zodMini from 'zod/mini';
import * as zodV3 from 'zod/v3';

import { createTestContextSpec } from '../../core/src/test-utils';
import {
  dereference,
  generateFormDataZodSchema,
  parseZodValidationSchemaDefinition,
} from './index';

const TARGETS = {
  'zod 3': { isZodV4: false, variant: 'classic', library: zodV3 },
  'zod 4': { isZodV4: true, variant: 'classic', library: zod },
  'zod mini': { isZodV4: true, variant: 'mini', library: zodMini },
} as const;

const file = new Blob(['x']);
const image: OpenApiSchemaObject = {
  type: 'string',
  contentMediaType: 'image/png',
};

const build = (
  files: OpenApiSchemaObject,
  {
    target = 'zod 4',
    contentType,
    reusable = false,
    jsonInput,
    useDates = false,
    unsupported = 'warn',
  }: {
    target?: keyof typeof TARGETS;
    contentType?: string;
    reusable?: boolean;
    jsonInput?: ContextSpec['jsonInput'];
    useDates?: boolean;
    unsupported?: 'warn' | 'error';
  } = {},
) => {
  const { isZodV4, variant, library } = TARGETS[target];
  const context: ContextSpec = {
    ...createTestContextSpec({
      spec: {
        components: {
          schemas: { Images: { type: 'array', items: image }, Image: image },
        },
      },
      output: {
        packageJson: { dependencies: { zod: '^4.2.0' } },
        override: { useDates },
      },
    }),
    jsonInput,
  };
  context.output.override.zod = {
    ...context.output.override.zod,
    unsupported,
  };
  const body: OpenApiSchemaObject = { type: 'object', properties: { files } };
  const { zod: code, consts } = parseZodValidationSchemaDefinition(
    generateFormDataZodSchema(
      // As the caller does: only reusable schemas keep their references.
      reusable ? body : dereference(body, context),
      context,
      'body',
      false,
      isZodV4,
      contentType ? { files: { contentType } } : undefined,
      reusable,
    ),
    context,
    false,
    false,
    isZodV4,
    undefined,
    undefined,
    variant,
    false,
    isZodV4,
  );
  const schema = runInNewContext(
    `${consts.replaceAll('export const', 'const')}\n(${code})`,
    { zod: library, Blob, Date },
  ) as zod.ZodType;
  return {
    parse: (value: unknown) => schema.parse(value),
    accepts: (value: unknown) => schema.safeParse({ files: value }).success,
  };
};

describe('multipart array items that are files (#5158)', () => {
  describe.each(Object.keys(TARGETS) as (keyof typeof TARGETS)[])(
    '%s',
    (target) => {
      it('validates binary items as files', () => {
        const { accepts } = build({ type: 'array', items: image }, { target });
        expect(accepts([file])).toBe(true);
        expect(accepts(undefined)).toBe(true);
        expect(accepts(['text'])).toBe(false);
        expect(accepts([null])).toBe(false);
        expect(accepts(null)).toBe(false);
      });

      it('keeps the bounds and default of the array', () => {
        const { accepts, parse } = build(
          {
            type: 'array',
            minItems: 1,
            maxItems: 2,
            default: [],
            items: image,
          },
          { target },
        );
        expect(accepts([])).toBe(false);
        expect(accepts([file, file])).toBe(true);
        expect(accepts([file, file, file])).toBe(false);
        expect(
          build({ type: 'array', default: [], items: image }, { target }).parse(
            {},
          ),
        ).toEqual({ files: [] });
        expect(() => parse({ files: [] })).toThrow();
      });

      it('keeps item and array nullability apart', () => {
        const nullableItem = build(
          { type: 'array', items: { ...image, type: ['string', 'null'] } },
          { target },
        );
        expect(nullableItem.accepts([file, null])).toBe(true);
        expect(nullableItem.accepts(null)).toBe(false);

        const nullableArray = build(
          { type: ['array', 'null'], items: image },
          { target },
        );
        expect(nullableArray.accepts(null)).toBe(true);
        expect(nullableArray.accepts([file])).toBe(true);
        expect(nullableArray.accepts([null])).toBe(false);
      });

      it('keeps the constraints of the string a text item can be', () => {
        const { accepts } = build(
          {
            type: 'array',
            items: {
              type: ['string', 'null'],
              contentMediaType: 'text/plain',
              minLength: 3,
              pattern: '^abc',
            },
          },
          { target },
        );
        expect(accepts([file, 'abc', null])).toBe(true);
        expect(accepts([''])).toBe(false);
        expect(accepts(['xyz'])).toBe(false);
      });

      it.each(['image/png', 'text/plain'])(
        'keeps impossible and constant %s items',
        (contentMediaType) => {
          const item = { type: 'string', contentMediaType } as const;
          const never = build(
            { type: 'array', items: { ...item, not: {} } },
            { target },
          );
          expect(never.accepts([])).toBe(true);
          expect(never.accepts([file])).toBe(false);

          const constant = build(
            { type: 'array', items: { ...item, const: 'abc' } },
            { target },
          );
          expect(constant.accepts(['abc'])).toBe(true);
          expect(constant.accepts([file])).toBe(false);
        },
      );

      it('keeps items with a date format dates', () => {
        const { accepts } = build(
          { type: 'array', items: { ...image, format: 'date' } },
          { target, useDates: true },
        );
        expect(accepts([new Date()])).toBe(true);
        expect(accepts([file])).toBe(false);
      });

      it('drops a default with strings when the items are files', () => {
        expect(
          build(
            { type: 'array', default: ['aGk='], items: image },
            { target },
          ).parse({}),
        ).toEqual({});
        expect(
          build(
            {
              type: 'array',
              default: ['abc'],
              items: { type: 'string', contentMediaType: 'text/plain' },
            },
            { target },
          ).parse({}),
        ).toEqual({ files: ['abc'] });
      });

      it.each(['oneOf', 'anyOf'] as const)(
        'validates files that are %s members',
        (key) => {
          const { accepts } = build(
            {
              type: 'array',
              items: { [key]: [image, { type: 'integer' }] },
            },
            { target },
          );
          expect(accepts([file, 1])).toBe(true);
          expect(accepts(['text'])).toBe(false);
        },
      );
    },
  );

  it('accepts strings for text items, unless the format is binary', () => {
    const text = { type: 'string', contentMediaType: 'text/plain' } as const;
    expect(build({ type: 'array', items: text }).accepts([file, 'a'])).toBe(
      true,
    );
    const binary = build({
      type: 'array',
      items: { ...text, format: 'binary' },
    });
    expect(binary.accepts([file])).toBe(true);
    expect(binary.accepts(['a'])).toBe(false);
  });

  it('reads the content type of the part encoding', () => {
    const { accepts } = build(
      { type: 'array', items: { type: 'string' } },
      { contentType: 'image/png' },
    );
    expect(accepts([file])).toBe(true);
    expect(accepts(['text'])).toBe(false);
  });

  it.each([false, true])(
    'validates referenced arrays and items as files (reusable: %s)',
    (reusable) => {
      for (const schema of [
        { $ref: '#/components/schemas/Images' },
        { type: 'array', items: { $ref: '#/components/schemas/Image' } },
      ] as OpenApiSchemaObject[]) {
        const { accepts } = build(schema, { reusable });
        expect(accepts([file])).toBe(true);
        expect(accepts(['text'])).toBe(false);
      }
    },
  );

  it('decodes base64 items of an MCP tool input', () => {
    const { parse } = build(
      { type: 'array', items: image },
      { jsonInput: 'form' },
    );
    const { files } = parse({ files: ['aGk='] }) as { files: unknown[] };
    expect(files[0]).toBeInstanceOf(Blob);
  });

  it('takes text items of an MCP tool input as constrained strings', () => {
    const { accepts } = build(
      { type: 'array', items: { type: 'string', minLength: 3 } },
      { jsonInput: 'form', contentType: 'text/csv' },
    );
    expect(accepts(['a,b'])).toBe(true);
    expect(accepts([''])).toBe(false);
    expect(accepts([file])).toBe(false);
  });

  describe("`unsupported: 'error'`", () => {
    const text = { type: 'string', contentMediaType: 'text/plain' } as const;
    const not = { const: 'bad' };
    const strict = (items: OpenApiSchemaObject) =>
      build({ type: 'array', items }, { unsupported: 'error' });

    it.each([image, text])('reports the ignored keywords of %o', (item) => {
      expect(() => strict({ ...(item as object), not })).toThrow(
        '`not` is not validated. At body > files > items.',
      );
      expect(() =>
        strict({ oneOf: [{ ...(item as object), not }, { type: 'integer' }] }),
      ).toThrow('`not` is not validated. At body > files > items > oneOf[0].');
      expect(() => strict(item)).not.toThrow();
    });

    it('accepts a file next to members it cannot be confused with', () => {
      const { accepts } = strict({ oneOf: [text, { type: 'integer' }] });
      expect(accepts([file, 'a', 1])).toBe(true);
      expect(accepts([true])).toBe(false);
      expect(() => strict({ oneOf: [text, { type: 'string' }] })).toThrow(
        '`oneOf` is validated like `anyOf`',
      );
    });
  });
});
