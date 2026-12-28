import { HttpHeaders, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { BigIntRequestsService } from '../api/bigint-requests/items';
import {
  listItemsResource,
  listItemsSerializedResource,
  queryItemsResource,
  searchItemsResource,
} from '../api/bigint-requests/items.resource';
import type { ListItemsParams } from '../api/bigint-requests/model';

const LARGE = 9007199254740993n;

describe('useBigInt', () => {
  let httpMock: HttpTestingController;
  let service: BigIntRequestsService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    service = TestBed.inject(BigIntRequestsService);
  });

  afterEach(() => {
    httpMock.verify();
  });

  const createResource = (create: () => unknown) => {
    TestBed.runInInjectionContext(create);
    TestBed.tick();
  };

  /** What Angular sends: its backends set the detected type on top. */
  const sentRequest = (send: () => void) => {
    send();
    const testRequest = httpMock.expectOne(() => true);
    const { request } = testRequest;
    testRequest.flush(null);
    return {
      url: decodeURIComponent(request.urlWithParams),
      body: request.serializeBody(),
      contentType:
        request.headers.get('Content-Type') ?? request.detectContentTypeHeader(),
    };
  };

  describe.each<[name: string, send: (params: ListItemsParams) => void]>([
    ['HttpClient service', (params) => service.listItems(params).subscribe()],
    [
      'httpResource',
      (params) => {
        createResource(() => listItemsResource(() => params));
      },
    ],
  ])('query parameters of the %s', (_name, send) => {
    it.each<[name: string, params: ListItemsParams, url: string]>([
      ['a value', { id: LARGE }, '/items?id=9007199254740993'],
      [
        'an array',
        { ids: [1n, LARGE] },
        '/items?ids=1&ids=9007199254740993',
      ],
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
    ])('sends every digit in %s', (_case, params, url) => {
      expect(sentRequest(() => { send(params); }).url).toBe(url);
    });
  });

  it.each<[name: string, send: () => void]>([
    [
      'HttpClient service',
      () => service.listItemsSerialized({ id: LARGE, ids: [1n] }).subscribe(),
    ],
    [
      'httpResource',
      () => {
        createResource(() =>
          listItemsSerializedResource(() => ({ id: LARGE, ids: [1n] })),
        );
      },
    ],
  ])('%s passes the digits to a paramsSerializer', (_name, send) => {
    expect(sentRequest(send).url).toBe(
      '/items/serialized?id=9007199254740993&ids=1',
    );
  });

  const jsonRequests: [name: string, send: () => void][] = [
    ['service POST', () => service.createItem({ id: LARGE }).subscribe()],
    ['service DELETE', () => service.deleteItems({ id: LARGE }).subscribe()],
    ['service QUERY', () => service.queryItems({ id: LARGE }).subscribe()],
    [
      'service PUT with a header parameter',
      () =>
        service
          .replaceItem(1n, 2n, { id: LARGE }, { 'X-Trace': 'a' })
          .subscribe(),
    ],
    [
      'service POST with several response media types',
      () => service.exportItems({ id: LARGE }).subscribe(),
    ],
    [
      'httpResource POST',
      () => {
        createResource(() =>
          searchItemsResource(
            () => ({ id: LARGE }),
            () => ({ 'X-Trace': 'a' }),
          ),
        );
      },
    ],
    [
      'httpResource QUERY',
      () => {
        createResource(() => queryItemsResource(() => ({ id: LARGE })));
      },
    ],
  ];

  it.each(jsonRequests)('%s sends every digit in a JSON body', (_name, send) => {
    expect(sentRequest(send)).toMatchObject({
      body: '{"id":9007199254740993}',
      contentType: 'application/json',
    });
  });

  it.each(jsonRequests)(
    '%s rounds in a runtime without JSON.rawJSON',
    (_name, send) => {
      const { rawJSON } = JSON as { rawJSON?: unknown };
      Reflect.deleteProperty(JSON, 'rawJSON');
      try {
        expect(sentRequest(send).body).toBe('{"id":9007199254740992}');
      } finally {
        Reflect.defineProperty(JSON, 'rawJSON', {
          value: rawJSON,
          configurable: true,
          writable: true,
        });
      }
    },
  );

  it.each([
    ['HttpHeaders', new HttpHeaders({ 'content-type': 'application/x-a' })],
    ['a plain object', { 'content-type': 'application/x-a' }],
  ])('keeps the Content-Type of the caller in %s', (_name, headers) => {
    const item = { id: 1n };
    const contentTypes = [
      () => service.createItem(item, { headers }).subscribe(),
      () => service.replaceItem(1n, 2n, item, {}, { headers }).subscribe(),
      () =>
        service.exportItems(item, 'application/json', { headers }).subscribe(),
      () => {
        createResource(() => searchItemsResource(() => item, undefined, { headers }));
      },
    ].map((send) => sentRequest(send).contentType);

    expect(contentTypes).toEqual(contentTypes.map(() => 'application/x-a'));
  });

  it.each([
    ['HttpHeaders', new HttpHeaders({ 'X-Extra': 'e' })],
    ['a plain object', { 'X-Extra': 'e' }],
  ])('adds the Content-Type to %s', (_name, headers) => {
    service
      .replaceItem(1n, 2n, { id: 1n }, { 'X-Trace': 'a' }, { headers })
      .subscribe();
    service.patchLatestItem({ id: 1n }, { headers }).subscribe();

    const put = httpMock.expectOne('/items/1/2').request.headers;
    expect(put.get('Content-Type')).toBe('application/json');
    expect(put.get('X-Trace')).toBe('a');
    expect(put.get('X-Extra')).toBe('e');
    const patch = httpMock.expectOne('/items/latest').request.headers;
    expect(patch.get('Content-Type')).toBe('application/merge-patch+json');
    expect(patch.get('X-Extra')).toBe('e');
  });

  it.each<[name: string, send: () => void]>([
    ['service', () => service.patchLatestItem().subscribe()],
    [
      'service with HttpHeaders',
      () =>
        service
          .patchLatestItem(undefined, { headers: new HttpHeaders() })
          .subscribe(),
    ],
    [
      'service with several response media types',
      () => service.exportItems().subscribe(),
    ],
  ])('%s sends no body and no Content-Type for an omitted body', (_, send) => {
    expect(sentRequest(send)).toMatchObject({ body: null, contentType: null });
  });

  it('passes the body to a mutator as it is, and the params as text', () => {
    expect(
      sentRequest(() =>
        service.createItemWithMutator({ id: LARGE }, { id: LARGE }).subscribe(),
      ),
    ).toEqual({
      url: '/items/mutator?id=9007199254740993',
      body: '{"id":"9007199254740993"}',
      contentType: 'application/json',
    });
  });
});
