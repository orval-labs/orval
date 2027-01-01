import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import type { OpenApiSchemaObject } from '../types';
import {
  getAxiosParamsMembers,
  getAxiosParamsProperty,
  getDateOnlyQueryParams,
  getDateOnlyQueryProperties,
} from './date-query-params';

type ContextOptions = Parameters<typeof createTestContextSpec>[0];

const date: OpenApiSchemaObject = { type: 'string', format: 'date' };
const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };

const getDateOnly = (
  schema: OpenApiSchemaObject,
  options: ContextOptions = { override: { useDates: true } },
) =>
  getDateOnlyQueryParams(
    [{ parameter: { name: 'since', in: 'query', schema }, imports: [] }],
    createTestContextSpec(options),
  );

describe('getDateOnlyQueryParams', () => {
  it.each<[string, OpenApiSchemaObject, { isDate: boolean; isArray: boolean }]>(
    [
      ['a date', date, { isDate: true, isArray: false }],
      [
        'a nullable date',
        { ...date, type: ['string', 'null'] },
        { isDate: true, isArray: false },
      ],
      [
        'an array of dates',
        { type: 'array', items: date },
        { isDate: false, isArray: true },
      ],
      [
        'a date or an array of dates',
        { oneOf: [date, { type: 'array', items: date }] },
        { isDate: true, isArray: true },
      ],
      [
        'a date or an array of dates in a type union',
        { type: ['string', 'array'], format: 'date', items: date },
        { isDate: true, isArray: true },
      ],
    ],
  )('finds %s', (_name, schema, expected) => {
    expect(getDateOnly(schema)).toEqual([{ name: 'since', ...expected }]);
  });

  it.each<[string, OpenApiSchemaObject]>([
    ['a date-time', dateTime],
    ['a date or a date-time', { oneOf: [date, dateTime] }],
    ['a string', { type: 'string' }],
    ['an object with a date', { type: 'object', properties: { from: date } }],
  ])('leaves out %s', (_name, schema) => {
    expect(getDateOnly(schema)).toEqual([]);
  });

  // `resolveRef` returns a new object for a reference with a sibling `type`.
  it('stops at a nullable reference to the schema itself', () => {
    const node = {
      type: 'array',
      items: { $ref: '#/components/schemas/Node', type: ['array', 'null'] },
    } as OpenApiSchemaObject;
    const spec = { components: { schemas: { Node: node } } };
    expect(getDateOnly(node, { spec, override: { useDates: true } })).toEqual(
      [],
    );
    expect(getDateOnly(node, { spec })).toEqual([]);
  });

  it('finds nothing without useDates', () => {
    expect(getDateOnly(date, {})).toEqual([]);
  });
});

describe('getAxiosParamsMembers', () => {
  const evaluate = (code: string, params: unknown): unknown =>
    runInNewContext(
      `(${code.replaceAll('(value: unknown)', '(value)').replaceAll(' as unknown)', ')')})`,
      {
        params,
        Date,
      },
    );
  const day = new Date('2024-05-06T07:08:09.000Z');
  const params = [
    { name: 'since', isDate: true, isArray: false },
    { name: 'days', isDate: false, isArray: true },
    { name: "it's", isDate: true, isArray: true },
  ];
  const members = `{${getAxiosParamsMembers(params)}}`;

  it('sends dates as YYYY-MM-DD and keeps the other values', () => {
    expect(
      evaluate(members, {
        since: day,
        days: [day, null],
        "it's": day,
        at: day,
      }),
    ).toEqual({
      since: '2024-05-06',
      days: ['2024-05-06', null],
      "it's": '2024-05-06',
      at: day,
    });
    expect(evaluate(members, { "it's": [day] })).toEqual({
      "it's": ['2024-05-06'],
    });
  });

  it('replaces a parameter named `__proto__`', () => {
    const proto = [{ name: '__proto__', isDate: true, isArray: false }];
    const sent = evaluate(
      `Object.entries({${getAxiosParamsMembers(proto)}})`,
      Object.fromEntries([['__proto__', day]]),
    );
    expect(sent).toEqual([['__proto__', '2024-05-06']]);
  });

  it('accepts array items of another type next to a date', () => {
    const either = getDateOnly({
      anyOf: [date, { type: 'array', items: { type: 'string' } }],
    });
    // TypeScript rejects `instanceof` on a `string`.
    expect(getAxiosParamsMembers(either)).toContain('.map((value: unknown) =>');
  });

  it('adds no key for an omitted or a null value', () => {
    expect(evaluate(members, undefined)).toEqual({});
    expect(evaluate(members, { since: null })).toEqual({ since: null });
  });

  it('changes nothing without date-only parameters', () => {
    expect(getAxiosParamsMembers()).toBe('...params');
    expect(getAxiosParamsProperty(undefined)).toBe('params');
  });

  it('passes on omitted params', () => {
    const property = `{${getAxiosParamsProperty(params)}}`;
    expect(evaluate(property, undefined)).toEqual({ params: undefined });
    expect(evaluate(property, { since: day })).toEqual({
      params: { since: '2024-05-06' },
    });
  });
});

describe('getDateOnlyQueryProperties', () => {
  const getProperties = (
    schema: OpenApiSchemaObject,
    {
      style = 'deepObject',
      options = { override: { useDates: true } },
    }: { style?: string; options?: ContextOptions } = {},
  ) =>
    getDateOnlyQueryProperties(
      [{ name: 'filter', in: 'query', style, schema }],
      style === 'form' ? [{ key: 'filter' }] : [],
      createTestContextSpec(options),
    );
  const object = (
    properties: Record<string, OpenApiSchemaObject>,
  ): OpenApiSchemaObject => ({ type: 'object', properties });
  const range = object({
    from: date,
    days: { type: 'array', items: date },
    at: dateTime,
    name: { type: 'string' },
  });

  it.each(['deepObject', 'form'])(
    'finds the date-only properties of a %s parameter',
    (style) => {
      expect(getProperties(range, { style })).toEqual([
        ['filter', ['from', 'days']],
      ]);
    },
  );

  it.each(['allOf', 'oneOf', 'anyOf'])('looks inside %s', (keyword) => {
    expect(getProperties({ [keyword]: [range] })).toEqual([
      ['filter', ['from', 'days']],
    ]);
  });

  it('leaves out a property that another member declares as a date-time', () => {
    expect(
      getProperties({
        oneOf: [object({ on: date }), object({ on: dateTime })],
      }),
    ).toEqual([]);
  });

  it('follows a `formatType` of Date and leaves one with `encode` alone', () => {
    expect(
      getProperties(range, {
        options: { override: { formatType: { date: { type: 'Date' } } } },
      }),
    ).toEqual([['filter', ['from', 'days']]]);
    expect(
      getProperties(range, {
        options: {
          override: {
            formatType: { date: { type: 'Date', encode: 'toDay' } },
          },
        },
      }),
    ).toEqual([]);
  });
});
