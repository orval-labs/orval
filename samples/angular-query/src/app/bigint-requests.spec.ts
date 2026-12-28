import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import {
  createItem,
  createItemWithMutator,
  deleteItems,
  exportItems,
  listItems,
  listItemsSerialized,
  patchLatestItem,
  queryItems,
  replaceItem,
  searchItemsByDay,
  searchItemsByInstant,
  searchScheduledItems,
  searchTypedItems,
} from '../api/endpoints-bigint-requests/items';
import type { ListItemsParams } from '../api/model-bigint-requests';

const LARGE = 9007199254740993n;

// The request functions are called without a query, whose key cannot hold a
// `bigint`.
describe('useBigInt', () => {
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

  /** What Angular sends: its backends set the detected type on top. */
  const sentRequest = async (send: () => Promise<unknown>) => {
    const response = send();
    const testRequest = httpMock.expectOne(() => true);
    const { request } = testRequest;
    testRequest.flush(null);
    await response;
    return {
      url: decodeURIComponent(request.urlWithParams),
      body: request.serializeBody(),
      contentType:
        request.headers.get('Content-Type') ?? request.detectContentTypeHeader(),
    };
  };

  it.each<[name: string, params: ListItemsParams, url: string]>([
    ['a value', { id: LARGE }, '/items?id=9007199254740993'],
    ['an array', { ids: [1n, LARGE] }, '/items?ids=1&ids=9007199254740993'],
    [
      'a deepObject parameter',
      { filter: { min: LARGE, ids: [1n, LARGE] } },
      '/items?filter[min]=9007199254740993&filter[ids]=1&filter[ids]=9007199254740993',
    ],
    [
      'a comma-separated object parameter',
      { range: { min: LARGE, ids: [1n, LARGE] } },
      '/items?range=min,9007199254740993,ids,1,9007199254740993',
    ],
    [
      'a JSON parameter',
      { json: { min: LARGE } },
      '/items?json={"min":9007199254740993}',
    ],
  ])('sends every digit in %s', async (_name, params, url) => {
    const request = await sentRequest(() => listItems(http, params));
    expect(request.url).toBe(url);
  });

  it('passes a bigint to a paramsSerializer as it is', async () => {
    const request = await sentRequest(() =>
      listItemsSerialized(http, { id: LARGE }),
    );
    expect(request.url).toBe(
      '/items/serialized?serialized={"id":"9007199254740993n"}',
    );
  });

  const jsonRequests: [name: string, send: () => Promise<unknown>][] = [
    ['POST', () => createItem(http, { id: LARGE })],
    ['DELETE', () => deleteItems(http, { id: LARGE })],
    ['QUERY', () => queryItems(http, { id: LARGE })],
    ['POST with an optional body', () => exportItems(http, { id: LARGE })],
    [
      'PUT with a header parameter',
      () => replaceItem(http, 1n, 2n, { id: LARGE }, { 'X-Trace': 'a' }),
    ],
  ];

  it.each(jsonRequests)(
    '%s sends every digit in a JSON body',
    async (_name, send) => {
      expect(await sentRequest(send)).toMatchObject({
        body: '{"id":9007199254740993}',
        contentType: 'application/json',
      });
    },
  );

  it.each(jsonRequests)(
    '%s rounds in a runtime without JSON.rawJSON',
    async (_name, send) => {
      const { rawJSON } = JSON as { rawJSON?: unknown };
      Reflect.deleteProperty(JSON, 'rawJSON');
      try {
        expect((await sentRequest(send)).body).toBe('{"id":9007199254740992}');
      } finally {
        Reflect.defineProperty(JSON, 'rawJSON', {
          value: rawJSON,
          configurable: true,
          writable: true,
        });
      }
    },
  );

  // Without `useBigInt`, Angular sends the same text.
  it.each<[name: string, send: () => Promise<unknown>, body: string]>([
    [
      'a date body',
      () => searchItemsByDay(http, new Date(Date.UTC(2024, 0, 31))),
      '"2024-01-31"',
    ],
    [
      'a date-time body',
      () => searchItemsByInstant(http, new Date('2024-01-31T10:00:00Z')),
      '"2024-01-31T10:00:00.000Z"',
    ],
    [
      'a date field',
      () => searchScheduledItems(http, { id: LARGE, day: new Date(Date.UTC(2024, 0, 31)) }),
      '{"id":9007199254740993,"day":"2024-01-31"}',
    ],
  ])('encodes %s once', async (_name, send, body) => {
    expect(await sentRequest(send)).toMatchObject({
      body,
      contentType: 'application/json',
    });
  });

  it.each<[value: string | undefined, contentType: string]>([
    ['application/x-declared', 'application/x-declared'],
    [undefined, 'application/json'],
  ])('sends a content-type parameter of %s as %s', async (value, contentType) => {
    const request = await sentRequest(() =>
      searchTypedItems(http, { id: 1n }, { 'content-type': value }),
    );
    expect(request.contentType).toBe(contentType);
  });

  it('sends no body and no Content-Type for an omitted body', async () => {
    expect(await sentRequest(() => patchLatestItem(http))).toMatchObject({
      body: null,
      contentType: null,
    });
  });

  it('passes the body to a mutator as it is, and the params as text', async () => {
    expect(
      await sentRequest(() =>
        createItemWithMutator({ id: LARGE }, { id: LARGE }, http),
      ),
    ).toEqual({
      url: '/items/mutator?id=9007199254740993',
      body: '{"id":"9007199254740993"}',
      contentType: 'application/json',
    });
  });
});
