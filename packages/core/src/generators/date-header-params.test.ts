import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import type { OpenApiSchemaObject } from '../types';
import { getDateHeaderMembers } from './date-header-params';

const date: OpenApiSchemaObject = { type: 'string', format: 'date' };
const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
const day = new Date('2024-05-06T07:08:09.000Z');

const getMembers = (
  headers: Record<string, OpenApiSchemaObject>,
  options: Parameters<typeof createTestContextSpec>[0] = {
    override: { useDates: true },
  },
) =>
  getDateHeaderMembers(
    Object.entries(headers).map(([name, schema]) => ({
      name,
      in: 'header' as const,
      schema,
    })),
    createTestContextSpec(options),
  );

/** The entries of the headers literal that a client sends. */
const send = (
  members: string[],
  headers: unknown,
  defaults = '',
): [string, unknown][] => {
  const script = members
    .join(', ')
    .replaceAll(/\((\w+): unknown\)/g, '($1)')
    .replaceAll(' as unknown)', ')')
    .replaceAll(/\) as (?:string|\{[^}]*\})/g, ')');
  return runInNewContext(
    `Object.entries({ ${defaults} ...headers, ${script} })`,
    { headers, Date },
  ) as [string, unknown][];
};

describe('getDateHeaderMembers', () => {
  it('sends dates as text and keeps the other values', () => {
    const members = getMembers({
      'X-Day': date,
      'X-At': dateTime,
      'X-Days': { type: 'array', items: date },
      'X-Either': { oneOf: [date, { type: 'array', items: date }] },
    });
    expect(
      send(members, {
        'X-Day': day,
        'X-At': day,
        'X-Days': [day, 'today'],
        'X-Either': [day],
        'X-Id': 1,
      }),
    ).toEqual([
      ['X-Day', '2024-05-06'],
      ['X-At', '2024-05-06T07:08:09.000Z'],
      ['X-Days', ['2024-05-06', 'today']],
      ['X-Either', ['2024-05-06']],
      ['X-Id', 1],
    ]);
    expect(send(members, { 'X-Either': day, 'X-Day': 'today' })).toEqual([
      ['X-Either', '2024-05-06'],
      ['X-Day', 'today'],
    ]);
  });

  it('sends an invalid date as Invalid Date', () => {
    expect(
      send(getMembers({ 'X-Day': date }), { 'X-Day': new Date(Number.NaN) }),
    ).toEqual([['X-Day', 'Invalid Date']]);
  });

  it('leaves a static header alone when the parameter is omitted', () => {
    const members = getMembers({ 'X-Day': date });
    const defaults = "'X-Day': 'static',";
    expect(send(members, {}, defaults)).toEqual([['X-Day', 'static']]);
    expect(send(members, undefined, defaults)).toEqual([['X-Day', 'static']]);
  });

  it('does not read inherited names', () => {
    const members = getMembers({
      toString: date,
      ['__proto__']: date,
    });
    expect(send(members, {})).toEqual([]);
    expect(send(members, Object.fromEntries([['__proto__', day]]))).toEqual([
      ['__proto__', '2024-05-06'],
    ]);
  });

  it('uses the configured encoder', () => {
    expect(
      getMembers(
        { 'X-Day': date },
        {
          override: {
            useDates: true,
            formatType: { date: { type: 'Date', encode: 'formatDay' } },
          },
        },
      ).join(''),
    ).toContain('formatDay(value)');
  });

  it('is empty without dates', () => {
    expect(getMembers({ 'X-Day': date }, {})).toEqual([]);
    expect(getMembers({ 'X-Id': { type: 'string' } })).toEqual([]);
  });
});
