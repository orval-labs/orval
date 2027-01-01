import type { GeneratorImport, OpenApiSchemaObject } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../../../core/src/test-utils/context';
import { formatSchemaExampleValue } from './format-example-value';

const dateContext = createTestContextSpec({ override: { useDates: true } });
const plainContext = createTestContextSpec({ override: { useDates: false } });

describe('formatSchemaExampleValue', () => {
  it('converts nested response examples using schema property formats', () => {
    const value = formatSchemaExampleValue(
      {
        id: 1,
        createdAt: '2023-12-31T06:46:39.477Z',
        birthDate: '2023-12-31',
      },
      {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          createdAt: { type: 'string', format: 'date-time' },
          birthDate: { type: 'string', format: 'date' },
        },
      },
      dateContext,
    );

    expect(value).toBe(
      '{ id: 1, createdAt: new Date("2023-12-31T06:46:39.477Z"), birthDate: new Date("2023-12-31") }',
    );
  });

  it.each([
    { type: 'string', format: 'date', enum: ['2026-01-01'] },
    { type: 'string', format: 'date', const: '2026-01-01' },
    { anyOf: [{ type: 'string', format: 'date', enum: ['2026-01-01'] }] },
  ] as OpenApiSchemaObject[])('keeps a literal example a string: %j', (day) => {
    expect(formatSchemaExampleValue('2026-01-01', day, dateContext)).toBe(
      '"2026-01-01"',
    );
    expect(
      formatSchemaExampleValue(
        { day: '2026-01-01' },
        { type: 'object', properties: { day } },
        dateContext,
      ),
    ).toBe('{ day: "2026-01-01" }');
  });

  it('only decodes an example that is not a literal of another variant', () => {
    const context = createTestContextSpec({
      override: {
        useDates: true,
        formatType: { money: { type: 'bigint', decode: 'BigInt' } },
      },
    });
    const schema = {
      type: 'string',
      anyOf: [
        { type: 'string', format: 'date', enum: ['2026-01-01'] },
        { type: 'string', format: 'money', pattern: '^[0-9]+$' },
      ],
    } as OpenApiSchemaObject;

    expect(formatSchemaExampleValue('2026-01-01', schema, context)).toBe(
      '"2026-01-01"',
    );
    expect(formatSchemaExampleValue('12', schema, context)).toBe(
      'BigInt("12")',
    );
  });

  it('converts date fields inside array response examples', () => {
    const value = formatSchemaExampleValue(
      [{ createdAt: '2023-12-31T06:46:39.477Z' }],
      {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
      },
      dateContext,
    );

    expect(value).toBe('[{ createdAt: new Date("2023-12-31T06:46:39.477Z") }]');
  });

  it('falls back to JSON.stringify when useDates is disabled', () => {
    const example = { createdAt: '2023-12-31T06:46:39.477Z' };

    expect(
      formatSchemaExampleValue(
        example,
        {
          type: 'object',
          properties: {
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        plainContext,
      ),
    ).toBe(JSON.stringify(example));
  });

  it('converts date fields inside oneOf array item examples', () => {
    const value = formatSchemaExampleValue(
      [
        {
          id: 'f118c334-d987-47f2-980b-34c0755b9676',
          createdAt: '2021-01-01T00:00:00Z',
          fileType: 'file',
        },
      ],
      {
        type: 'array',
        items: {
          oneOf: [
            {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                createdAt: { type: 'string', format: 'date-time' },
                fileType: { type: 'string', enum: ['file'] },
              },
            },
            {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                createdAt: { type: 'string', format: 'date-time' },
                fileType: { type: 'string', enum: ['folder'] },
              },
            },
          ],
        },
      },
      dateContext,
    );

    expect(value).toBe(
      '[{ id: "f118c334-d987-47f2-980b-34c0755b9676", createdAt: new Date("2021-01-01T00:00:00Z"), fileType: "file" }]',
    );
  });

  it('converts nested dates inside allOf property examples', () => {
    const value = formatSchemaExampleValue(
      {
        createdAt: '2023-12-31T15:43:32.883Z',
        documents: [
          {
            createdAt: '2023-12-31T18:51:18.320Z',
            id: '9c7e0421-f759-4068-b753-708465856b87',
          },
        ],
      },
      {
        type: 'object',
        allOf: [
          {
            type: 'object',
            properties: {
              createdAt: { type: 'string', format: 'date-time' },
              documents: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    createdAt: { type: 'string', format: 'date-time' },
                    id: { type: 'string', format: 'uuid' },
                  },
                },
              },
            },
          },
        ],
      },
      dateContext,
    );

    expect(value).toBe(
      '{ createdAt: new Date("2023-12-31T15:43:32.883Z"), documents: [{ createdAt: new Date("2023-12-31T18:51:18.320Z"), id: "9c7e0421-f759-4068-b753-708465856b87" }] }',
    );
  });

  it('wraps scalar oneOf date-time examples in new Date()', () => {
    const value = formatSchemaExampleValue(
      '2023-12-31T06:46:39.477Z',
      {
        oneOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
      },
      dateContext,
    );

    expect(value).toBe('new Date("2023-12-31T06:46:39.477Z")');
  });

  it('does not overflow on cyclic compositor traversal', () => {
    const context = createTestContextSpec({
      override: { useDates: true },
      spec: {
        components: {
          schemas: {
            Node: {
              type: 'object',
              properties: {
                createdAt: { type: 'string', format: 'date-time' },
              },
              allOf: [{ $ref: '#/components/schemas/Node' }],
            },
          },
        },
      },
    });

    expect(() =>
      formatSchemaExampleValue(
        { createdAt: '2023-12-31T06:46:39.477Z' },
        { $ref: '#/components/schemas/Node' },
        context,
      ),
    ).not.toThrow();

    expect(
      formatSchemaExampleValue(
        { createdAt: '2023-12-31T06:46:39.477Z' },
        { $ref: '#/components/schemas/Node' },
        context,
      ),
    ).toBe('{ createdAt: new Date("2023-12-31T06:46:39.477Z") }');
  });
});

describe('formatSchemaExampleValue (formatType)', () => {
  const schema = {
    type: 'object',
    properties: { startsAt: { type: 'string', format: 'date-time' } },
  } as const;

  it('decodes examples of a mapped format and imports decode', () => {
    const imports: GeneratorImport[] = [];
    const value = formatSchemaExampleValue(
      { startsAt: '2023-12-31T06:46:39.477Z' },
      schema,
      createTestContextSpec({
        override: {
          formatType: {
            'date-time': {
              type: 'Dayjs',
              decode: 'dayjs',
              decodeImport: { name: 'dayjs', importPath: 'dayjs' },
              mock: 'dayjs()',
            },
          },
        },
      }),
      imports,
    );

    expect(value).toBe('{ startsAt: dayjs("2023-12-31T06:46:39.477Z") }');
    expect(imports).toEqual([
      { name: 'dayjs', importPath: 'dayjs', values: true },
    ]);
  });

  it('falls back to the mock without decode', () => {
    const value = formatSchemaExampleValue(
      { startsAt: '2023-12-31T06:46:39.477Z' },
      schema,
      createTestContextSpec({
        override: {
          formatType: { 'date-time': { type: 'Dayjs', mock: 'dayjs()' } },
        },
      }),
    );

    expect(value).toBe('{ startsAt: dayjs() }');
  });

  it('keeps a plain string mapping as a string literal without requiring decode or mock', () => {
    const dateSchema = {
      type: 'object',
      properties: { birthday: { type: 'string', format: 'date' } },
    } as const;
    const plain = formatSchemaExampleValue(
      { birthday: '2023-12-31' },
      dateSchema,
      createTestContextSpec({
        override: {
          useDates: true,
          formatType: { date: { type: 'string' } },
        },
      }),
    );
    expect(plain).toBe('{ birthday: "2023-12-31" }');

    const withDecode = formatSchemaExampleValue(
      { birthday: '2023-12-31' },
      dateSchema,
      createTestContextSpec({
        override: {
          useDates: true,
          formatType: { date: { type: 'string', decode: 'normalizeDate' } },
        },
      }),
    );
    expect(withDecode).toBe('{ birthday: normalizeDate("2023-12-31") }');
  });

  it('fails without decode or mock', () => {
    expect(() =>
      formatSchemaExampleValue(
        { startsAt: '2023-12-31T06:46:39.477Z' },
        schema,
        createTestContextSpec({
          override: { formatType: { 'date-time': { type: 'Dayjs' } } },
        }),
      ),
    ).toThrow(
      'override.formatType.date-time (Dayjs): examples need `decode` or `mock`',
    );
  });
});
