import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import {
  createItem,
  deleteItems,
  listItems,
  listReviews,
} from '../api/endpoints-nullable-headers/items';
import type { ListItemsHeaders } from '../api/model-nullable-headers';

describe('nullable header parameters', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  const readRequest = async (response: Promise<string[]>, url: string) => {
    const testRequest = httpMock.expectOne(url);
    const { headers } = testRequest.request;
    const sent = Object.fromEntries(
      headers.keys().map((name) => [name, headers.getAll(name)]),
    );
    testRequest.flush([]);
    await response;
    return sent;
  };

  const clients: [
    name: string,
    send: (headers: ListItemsHeaders) => Promise<string[]>,
    extraHeaders: object,
    emptyTags: object,
  ][] = [
    ['request function', (headers) => listItems(http, headers), {}, {}],
    [
      'custom mutator',
      (headers) => createItem({ name: 'a' }, headers, http),
      { 'Content-Type': ['application/json'] },
      // The mutator gets the empty array and decides what to do with it.
      { 'X-Tags': [] },
    ],
  ];

  describe.each(clients)('%s', (_name, send, extraHeaders, emptyTags) => {
    const sentHeaders = (headers: ListItemsHeaders) =>
      readRequest(send(headers), '/items');

    it('omits null and undefined', async () => {
      expect(
        await sentHeaders({
          'X-Tenant': 'a',
          'X-Note': null,
          'X-Tags': null,
          'X-Since': undefined,
          'X-Limit': null,
        }),
      ).toEqual({ ...extraHeaders, 'X-Tenant': ['a'] });
    });

    it('sends the text null, an empty string and zero', async () => {
      expect(
        await sentHeaders({ 'X-Tenant': '', 'X-Note': 'null', 'X-Limit': 0 }),
      ).toEqual({
        ...extraHeaders,
        'X-Tenant': [''],
        'X-Note': ['null'],
        'X-Limit': ['0'],
      });
    });

    it('omits the missing items of an array', async () => {
      // The generated type has no `undefined` items, but callers can have them.
      const tags = ['a', null, undefined] as (string | null)[];

      expect(await sentHeaders({ 'X-Tenant': 'a', 'X-Tags': tags })).toEqual({
        ...extraHeaders,
        'X-Tenant': ['a'],
        'X-Tags': ['a'],
      });
    });

    it.each([[[]], [[null]]])('sends no items for the array %j', async (tags) => {
      expect(await sentHeaders({ 'X-Tenant': 'a', 'X-Tags': tags })).toEqual({
        ...extraHeaders,
        'X-Tenant': ['a'],
        ...emptyTags,
      });
    });

    it('sends a Date as ISO text', async () => {
      expect(
        await sentHeaders({
          'X-Tenant': 'a',
          'X-Since': new Date('2026-01-02T03:04:05Z'),
        }),
      ).toEqual({
        ...extraHeaders,
        'X-Tenant': ['a'],
        'X-Since': ['2026-01-02T03:04:05.000Z'],
      });
    });
  });

  it('still sends null for a required header as text', async () => {
    expect(
      await readRequest(
        listReviews(http, { 'X-Reviewer': null, 'X-Note': null }),
        '/reviews',
      ),
    ).toEqual({ 'X-Reviewer': ['null'] });
  });

  it.each([
    ['its default headers for an omitted argument', undefined, { 'X-Default': ['yes'] }],
    ['no headers for an empty object', {}, {}],
    ['no headers for a null header', { 'X-Note': null }, {}],
  ])('the mutator sends %s', async (_name, headers, sent) => {
    expect(await readRequest(deleteItems(headers, http), '/items')).toEqual(
      sent,
    );
  });
});
