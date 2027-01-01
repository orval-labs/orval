import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import * as formatType from './generated/fetch/date-parameters-format-type/endpoints';
import * as shared from './generated/fetch/date-parameters-shared/endpoints';
import * as inline from './generated/fetch/date-parameters/endpoints';
import * as mcp from './generated/mcp/date-parameters/http-client';
import { DateParameters as solidStart } from './generated/solid-start/date-parameters/endpoints';

// The router's `query` caches per request, which needs a Solid context.
vi.mock('@solidjs/router', () => ({
  query: (fn: unknown) => fn,
  action: (fn: unknown) => fn,
}));

const date = new Date('2024-05-06T15:20:30.123Z');
const DAY = '2024-05-06';
const INSTANT = '2024-05-06T15:20:30.123Z';
const range = { from: date, at: date, days: [date, date] };

const mockFetch = () => {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(new Response(null, { status: 204 })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['fetch', inline],
  ['fetch with the shared runtime', shared],
  ['fetch with formatType', formatType],
  ['solid-start', solidStart],
  ['mcp', mcp],
])('date query parameters of %s', (_, client) => {
  const deepRange = `range[from]=${DAY}&range[at]=${INSTANT}&range[days]=${DAY},${DAY}`;

  test.each([
    [
      'scalars',
      () => client.getScalar({ day: date, at: date }),
      `/scalar?day=${DAY}&at=${INSTANT}`,
    ],
    [
      'an exploded array',
      () => client.getExploded({ days: [date, date] }),
      `/exploded?days=${DAY}&days=${DAY}`,
    ],
    [
      'an array of days with explode: false',
      () => client.getJoinedDays({ days: [date, date] }),
      `/joined-days?days=${DAY},${DAY}`,
    ],
    [
      'an array of instants with explode: false',
      () => client.getJoinedInstants({ ats: [date, date] }),
      `/joined-instants?ats=${INSTANT},${INSTANT}`,
    ],
    [
      'a date beside a string array',
      () => client.getJoinedBesideScalar({ day: date, tags: ['a', 'b'] }),
      `/joined-beside-scalar?day=${DAY}&tags=a,b`,
    ],
    ['a tuple', () => client.getTuple({ at: [date] }), `/tuple?at=${INSTANT}`],
    [
      'a date or a string array',
      () => client.getDayOrStrings({ value: date }),
      `/day-or-strings?value=${DAY}`,
    ],
    [
      'the strings of a date or a string array',
      () => client.getDayOrStrings({ value: ['a', 'b'] }),
      `/day-or-strings?value=a&value=b`,
    ],
    [
      'the days of a date or a date array',
      () => client.getDayOrDays({ value: [date, date] }),
      `/day-or-days?value=${DAY},${DAY}`,
    ],
    [
      'an object beside a path parameter named like the generated map',
      () => client.getNamed('a', { range: { from: date } }),
      `/named/a?from=${DAY}`,
    ],
    [
      'a form object',
      () => client.getFormObject({ range }),
      `/form-object?from=${DAY}&at=${INSTANT}&days=${DAY}&days=${DAY}`,
    ],
    [
      'a form object with explode: false',
      () => client.getFormObjectJoined({ range }),
      `/form-object-joined?range=from,${DAY},at,${INSTANT},days,${DAY},${DAY}`,
    ],
    [
      'a deepObject',
      () => client.getDeepObject({ range }),
      `/deep-object?${deepRange}`,
    ],
    [
      'a deepObject with allOf',
      () => client.getDeepObjectAllOf({ range }),
      `/deep-object-all-of?${deepRange}`,
    ],
    [
      'a deepObject with oneOf',
      () => client.getDeepObjectOneOf({ range }),
      `/deep-object-one-of?${deepRange}`,
    ],
  ])('sends %s', async (_name, request, expected) => {
    const fetchMock = mockFetch();
    await request();
    expect(decodeURIComponent(fetchMock.mock.calls[0][0])).toBe(expected);
  });
});

test('mcp sends the days of a JSON body with useDatesTransform', async () => {
  const fetchMock = mockFetch();
  await mcp.postRange(range);
  expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
    from: DAY,
    at: INSTANT,
    days: [DAY, DAY],
  });
});
