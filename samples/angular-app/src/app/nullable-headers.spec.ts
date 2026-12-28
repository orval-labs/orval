import type { HttpRequest } from '@angular/common/http';
import { HttpHeaders, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import {
  listItemsResource,
  listReviewsResource,
} from '../api/nullable-headers/items.resource';
import { NullableHeaderParametersService } from '../api/nullable-headers/items';
import type { ListItemsHeaders } from '../api/nullable-headers/model';

const readHeaders = ({ headers }: HttpRequest<unknown>) =>
  Object.fromEntries(headers.keys().map((name) => [name, headers.getAll(name)]));

describe('nullable header parameters', () => {
  let httpMock: HttpTestingController;
  let service: NullableHeaderParametersService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    service = TestBed.inject(NullableHeaderParametersService);
  });

  afterEach(() => {
    httpMock.verify();
  });

  const clients: [
    name: string,
    send: (headers: ListItemsHeaders) => void,
    extraHeaders: object,
    emptyTags: object,
  ][] = [
    [
      'HttpClient service',
      (headers) => service.listItems(headers).subscribe(),
      {},
      {},
    ],
    [
      'HttpClient service with HttpHeaders in the options',
      (headers) =>
        service
          .listItems(headers, { headers: new HttpHeaders({ 'X-Extra': 'e' }) })
          .subscribe(),
      { 'X-Extra': ['e'] },
      {},
    ],
    [
      'httpResource',
      (headers) => {
        TestBed.runInInjectionContext(() => listItemsResource(() => headers));
        TestBed.tick();
      },
      {},
      {},
    ],
    [
      'custom mutator',
      (headers) => service.createItem({ name: 'a' }, headers).subscribe(),
      { 'Content-Type': ['application/json'] },
      // The mutator gets the empty array and decides what to do with it.
      { 'X-Tags': [] },
    ],
  ];

  describe.each(clients)('%s', (_name, send, extraHeaders, emptyTags) => {
    const sentHeaders = (headers: ListItemsHeaders) => {
      send(headers);
      const testRequest = httpMock.expectOne('/items');
      const sent = readHeaders(testRequest.request);
      testRequest.flush([]);
      return sent;
    };

    it('omits null and undefined', () => {
      expect(
        sentHeaders({
          'X-Tenant': 'a',
          'X-Note': null,
          'X-Tags': null,
          'X-Since': undefined,
          'X-Limit': null,
        }),
      ).toEqual({ ...extraHeaders, 'X-Tenant': ['a'] });
    });

    it('sends the text null, an empty string and zero', () => {
      expect(
        sentHeaders({ 'X-Tenant': '', 'X-Note': 'null', 'X-Limit': 0 }),
      ).toEqual({
        ...extraHeaders,
        'X-Tenant': [''],
        'X-Note': ['null'],
        'X-Limit': ['0'],
      });
    });

    it('omits the missing items of an array', () => {
      // The generated type has no `undefined` items, but callers can have them.
      const tags = ['a', null, undefined] as (string | null)[];

      expect(sentHeaders({ 'X-Tenant': 'a', 'X-Tags': tags })).toEqual({
        ...extraHeaders,
        'X-Tenant': ['a'],
        'X-Tags': ['a'],
      });
    });

    it.each([[[]], [[null]]])('sends no items for the array %j', (tags) => {
      expect(sentHeaders({ 'X-Tenant': 'a', 'X-Tags': tags })).toEqual({
        ...extraHeaders,
        'X-Tenant': ['a'],
        ...emptyTags,
      });
    });

    it('sends a Date as ISO text', () => {
      expect(
        sentHeaders({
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

  it.each([
    [
      'HttpClient service',
      () => {
        service.listReviews({ 'X-Reviewer': null, 'X-Note': null }).subscribe();
      },
    ],
    [
      'httpResource',
      () => {
        TestBed.runInInjectionContext(() =>
          listReviewsResource(() => ({ 'X-Reviewer': null, 'X-Note': null })),
        );
        TestBed.tick();
      },
    ],
  ])('%s: still sends null for a required header as text', (_name, send) => {
    send();
    const testRequest = httpMock.expectOne('/reviews');
    expect(readHeaders(testRequest.request)).toEqual({ 'X-Reviewer': ['null'] });
    testRequest.flush([]);
  });

  it.each([
    ['its default headers for an omitted argument', undefined, { 'X-Default': ['yes'] }],
    ['no headers for an empty object', {}, {}],
    ['no headers for a null header', { 'X-Note': null }, {}],
  ])('the mutator sends %s', (_name, headers, sent) => {
    service.deleteItems(headers).subscribe();
    const testRequest = httpMock.expectOne('/items');
    expect(readHeaders(testRequest.request)).toEqual(sent);
    testRequest.flush([]);
  });
});
