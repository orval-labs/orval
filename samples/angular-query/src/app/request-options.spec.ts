import {
  HttpClient,
  HttpHeaders,
  HttpParams,
  type HttpRequest,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  MutationObserver,
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query';
import type { Observable } from 'rxjs';

import {
  getCreateItemMutationOptions,
  getDeleteItemMutationOptions,
  getGetHealthQueryOptions,
  getGetLockedQueryOptions,
  getGetLockedReportQueryOptions,
  getGetLockedTextReportQueryOptions,
  getGetNotesQueryOptions,
  getGetOnlyJsonReportQueryOptions,
  getGetOtherReportQueryOptions,
  getGetReportQueryOptions,
  getGetStaticReportQueryOptions,
  getGetTextReportQueryOptions,
  getGetWithHttpHeadersQueryOptions,
  getGetWithThreeArgumentsQueryOptions,
  getGetWithTwoArgumentsQueryOptions,
  getHealth,
  getListItemsQueryKey,
  getListItemsQueryOptions,
  getListSerializedQueryOptions,
  getPostWithThreeArgumentsMutationOptions,
  listFiltered,
  listItems,
} from '../api/endpoints-request-options/items';
import { RequestOptionsService } from '../api/endpoints-request-options-service/items';

interface Options {
  headers?: HttpHeaders | Record<string, string>;
  params?: HttpParams | Record<string, string>;
  timeout?: number;
  withCredentials?: boolean;
}

describe('request options of angular-query', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let queryClient: QueryClient;
  let service: RequestOptionsService;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTanStackQuery(() => queryClient),
      ],
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    service = TestBed.inject(RequestOptionsService);
  });

  afterEach(() => {
    queryClient.clear();
    httpMock.verify();
  });

  /** Header names in lower case, because HTTP ignores their case. */
  const describeRequest = (request: HttpRequest<unknown>) => ({
    method: request.method,
    url: request.urlWithParams,
    body: request.body,
    responseType: request.responseType,
    withCredentials: request.withCredentials,
    timeout: request.timeout,
    headers: Object.fromEntries(
      request.headers
        .keys()
        .map((key) => [key.toLowerCase(), request.headers.getAll(key)]),
    ),
  });

  /** The one request that the call sends, answered with an empty body. */
  const sentBy = async (send: () => Promise<unknown>) => {
    const result = send();
    const testRequest = await vi.waitFor(() => httpMock.expectOne(() => true));
    testRequest.flush(null);
    await result;
    return describeRequest(testRequest.request);
  };

  const sentByService = (call: Observable<unknown>) => {
    call.subscribe();
    const testRequest = httpMock.expectOne(() => true);
    testRequest.flush(null);
    return describeRequest(testRequest.request);
  };

  // `queryFn` and not `fetchQuery`, which rejects an empty response.
  const query = (options: { queryFn?: unknown }) => () =>
    (options.queryFn as (context: { signal: AbortSignal }) => Promise<unknown>)(
      { signal: new AbortController().signal },
    );

  const tenant = { 'X-Tenant': 'declared' };

  const operations: {
    name: string;
    hook: (http_: Options | undefined) => () => Promise<unknown>;
    method: (options: Options | undefined) => Observable<unknown>;
  }[] = [
    {
      name: 'a query without arguments',
      hook: (options) =>
        query(
          getListItemsQueryOptions(http, undefined, undefined, {
            http: options,
          }),
        ),
      method: (options) => service.listItems(undefined, undefined, options),
    },
    {
      name: 'a query with parameters',
      hook: (options) =>
        query(
          getListItemsQueryOptions(http, { page: 2 }, tenant, {
            http: options,
          }),
        ),
      method: (options) => service.listItems({ page: 2 }, tenant, options),
    },
    {
      name: 'a mutation with a body',
      hook: (options) => () =>
        new MutationObserver(
          queryClient,
          getCreateItemMutationOptions(http, { http: options }),
        ).mutate({ data: { name: 'a' }, headers: tenant }),
      method: (options) => service.createItem({ name: 'a' }, tenant, options),
    },
    {
      name: 'a mutation without a body',
      hook: (options) => () =>
        new MutationObserver(
          queryClient,
          getDeleteItemMutationOptions(http, { http: options }),
        ).mutate({ id: '1' }),
      method: (options) => service.deleteItem('1', options),
    },
    {
      name: 'a query with two response media types and tag options',
      hook: (options) =>
        query(
          getGetReportQueryOptions(
            http,
            { page: 2 },
            { http: options, accept: 'text/plain' },
          ),
        ),
      method: (options) =>
        service.getReport('text/plain', { page: 2 }, options),
    },
    {
      name: 'a query with a text response and tag options',
      hook: (options) =>
        query(getGetNotesQueryOptions(http, { http: options })),
      method: (options) => service.getNotes(options),
    },
  ];

  const callerOptions: [name: string, options: Options | undefined][] = [
    ['no options', undefined],
    ['a plain object of headers', { headers: { 'X-Extra': 'caller' } }],
    ['HttpHeaders', { headers: new HttpHeaders({ 'x-tenant': 'caller' }) }],
    ['a plain object of params', { params: { page: '3', extra: 'caller' } }],
    ['HttpParams', { params: new HttpParams({ fromString: 'a=1&a=2' }) }],
    ['other options', { timeout: 100, withCredentials: false }],
  ];

  describe.each(operations)('$name', ({ hook, method }) => {
    it.each(callerOptions)(
      'sends what the service sends for %s',
      async (_name, options) => {
        expect(await sentBy(hook(options))).toEqual(
          sentByService(method(options)),
        );
      },
    );
  });

  it('keeps cancellation and negotiation out of HttpClient options', async () => {
    const request = vi.spyOn(http, 'request');
    const sent = await sentBy(query(getGetReportQueryOptions(http, { page: 2 }, {
      accept: 'text/plain',
      http: { headers: { 'x-APP': 'caller', ACCEPT: 'application/json' } },
    })));
    const options = request.mock.calls[0][2];
    expect(options).not.toHaveProperty('signal');
    expect(options).not.toHaveProperty('accept');
    expect(sent.url).toBe('/report?format=full&page=2');
    expect(sent.headers).toEqual({
      'x-app': ['caller'],
      'x-tenant': ['static'],
      accept: ['text/plain'],
    });
    request.mockRestore();
  });

  it('sends the static options, which one call can replace', async () => {
    const staticOptions = {
      withCredentials: true,
      timeout: 5000,
      url: '/items?format=full&page=2',
      headers: { 'x-tenant': ['declared'], 'x-app': ['orval'] },
    };
    expect(
      await sentBy(query(getListItemsQueryOptions(http, { page: 2 }, tenant))),
    ).toMatchObject(staticOptions);

    const sent = await sentBy(
      query(
        getListItemsQueryOptions(http, { page: 2 }, tenant, {
          http: {
            timeout: 100,
            withCredentials: false,
            headers: { 'x-tenant': 'caller' },
            params: { page: 3 },
          },
        }),
      ),
    );
    expect(sent).toMatchObject({
      withCredentials: false,
      timeout: 100,
      url: '/items?format=full&page=3',
    });
    expect(sent.headers).toEqual({ 'x-tenant': ['caller'], 'x-app': ['orval'] });
  });

  it('sends no static options with requestOptions: false', async () => {
    expect(await sentBy(query(getGetHealthQueryOptions(http)))).toEqual(
      sentByService(service.getHealth()),
    );
  });

  it('does not let a call replace the locked options', async () => {
    const options = { headers: { 'x-tenant': 'caller', 'X-Extra': 'caller' } };
    const unlocked = { ...options, withCredentials: true };

    for (const { withCredentials, headers } of [
      await sentBy(
        // The type omits `withCredentials`, which a variable can still hold.
        query(getGetLockedQueryOptions(http, tenant, { http: unlocked })),
      ),
      await sentBy(() =>
        new MutationObserver(
          queryClient,
          getPostWithThreeArgumentsMutationOptions(http, { request: unlocked }),
        ).mutate({ data: 'a' }),
      ),
    ]) {
      expect(withCredentials).toBe(false);
      expect(headers).toMatchObject({
        'x-tenant': ['locked'],
        'x-extra': ['caller'],
      });
    }
  });

  it.each(callerOptions)(
    'sends what the service sends for locked options and %s',
    async (_name, options) => {
      // The service has no locked options, so it gets the resulting ones.
      const headers = new HttpHeaders(
        options?.headers instanceof HttpHeaders
          ? Object.fromEntries(
              options.headers
                .keys()
                .map((key) => [
                  key,
                  options.headers instanceof HttpHeaders
                    ? (options.headers.getAll(key) ?? [])
                    : [],
                ]),
            )
          : (options?.headers ?? { 'X-App': 'orval' }),
      ).set('X-Tenant', 'locked');

      expect(
        await sentBy(
          query(getGetLockedQueryOptions(http, tenant, { http: options })),
        ),
      ).toEqual(
        sentByService(
          service.getLocked(tenant, {
            ...options,
            headers,
            withCredentials: false,
          }),
        ),
      );
    },
  );

  it('serializes the same defaults and caller params as the service without operation params', async () => {
    const options = { params: { extra: 'caller' } };

    const sent = await sentBy(
      query(getListSerializedQueryOptions(http, undefined, { http: options })),
    );
    expect(
      new URL(sent.url, 'http://localhost').searchParams.get('serialized'),
    ).toBe(JSON.stringify({ format: 'full', extra: 'caller' }));

    expect(sentByService(service.listSerialized(undefined, options)).url).toBe(
      sent.url,
    );
  });

  it.each([
    ['none', undefined, 'none'],
    ['HttpHeaders', new HttpHeaders({ 'X-Extra': 'caller' }), 'caller'],
  ])(
    'gives a mutator that reads HttpHeaders the locked headers next to %s',
    async (_name, headers, extra) => {
      const sent = await sentBy(
        query(
          getGetWithHttpHeadersQueryOptions(http, {
            request: headers && { headers },
          }),
        ),
      );
      expect(sent.headers).toEqual({
        'x-seen-tenant': ['locked'],
        'x-seen-extra': [extra],
      });
    },
  );

  it('keeps an HttpHeaders instance next to the locked headers of a mutator', async () => {
    const { headers } = await sentBy(() =>
      new MutationObserver(
        queryClient,
        getPostWithThreeArgumentsMutationOptions(http, {
          request: { headers: new HttpHeaders({ 'X-Extra': ['a', 'b'] }) },
        }),
      ).mutate({ data: 'a' }),
    );
    expect(headers).toEqual({
      'content-type': ['application/json'],
      'x-app': ['orval'],
      'x-tenant': ['locked'],
      'x-extra': ['a', 'b'],
    });
  });

  it('passes the static and per-call options to a mutator with three arguments', async () => {
    const sent = await sentBy(
      query(
        getGetWithThreeArgumentsQueryOptions(http, { page: 2 }, tenant, {
          request: { timeout: 100, headers: { 'X-APP': 'caller' } },
        }),
      ),
    );
    expect(sent).toMatchObject({
      withCredentials: true,
      timeout: 100,
      url: '/mutator/three?format=full&page=2',
      headers: { 'x-app': ['caller'], 'x-tenant': ['declared'] },
    });
  });

  it('accepts no request option for a mutator with two arguments', async () => {
    const sent = await sentBy(
      query(
        getGetWithTwoArgumentsQueryOptions(http, {
          // @ts-expect-error The mutator takes only the config and the HttpClient.
          request: http,
        }),
      ),
    );
    expect(sent.url).toBe('/mutator/two');
  });

  it('accepts no fetch option and no signal', () => {
    // @ts-expect-error `http` replaced `fetch`.
    getListItemsQueryOptions(http, undefined, undefined, { fetch: {} });
    getListItemsQueryOptions(http, undefined, undefined, {
      // @ts-expect-error TanStack Query supplies the signal.
      http: { signal: null },
    });
    // @ts-expect-error A locked option.
    getGetLockedQueryOptions(http, tenant, { http: { withCredentials: true } });
  });

  describe('a configured Accept header', () => {
    const json = { total: 1 };
    const text = JSON.stringify(json);
    const callerHeaders = { http: { headers: { accept: 'text/caller' } } };

    /** What a query sends and returns, when the server answers with `text`. */
    const fetched = async (
      options: { queryKey: readonly unknown[] } & Record<string, unknown>,
    ) => {
      const data = queryClient.fetchQuery({ ...options, retry: false });
      const { request } = await vi.waitFor(() => {
        const testRequest = httpMock.expectOne(() => true);
        testRequest.flush(
          testRequest.request.responseType === 'json' ? json : text,
        );
        return testRequest;
      });
      return {
        accept: request.headers.getAll('Accept'),
        data: await data,
        queryKey: options.queryKey,
      };
    };

    it.each([
      ['nothing else', undefined, undefined],
      ['a header parameter', { Accept: 'application/json' }, undefined],
      ['headers of the call', undefined, callerHeaders],
    ])(
      'asks for the locked media type with %s',
      async (_name, headers, options) => {
        expect(
          await fetched(getGetLockedReportQueryOptions(http, headers, options)),
        ).toEqual({
          accept: ['text/plain'],
          data: text,
          queryKey: ['/accept/locked'],
        });
        getGetLockedReportQueryOptions(http, undefined, {
          // @ts-expect-error The configuration picks the media type.
          accept: 'application/json',
        });
      },
    );

    it.each<
      [
        name: string,
        headers: { Accept?: string } | undefined,
        options: Parameters<typeof getGetStaticReportQueryOptions>[2],
        accept: string,
      ]
    >([
      ['nothing else', undefined, undefined, 'text/plain'],
      ['headers of the call', undefined, callerHeaders, 'text/plain'],
      ['another header value', { Accept: 'a/b' }, undefined, 'text/plain'],
      [
        'a header parameter',
        { Accept: 'application/json' },
        undefined,
        'application/json',
      ],
      [
        '`accept`',
        { Accept: 'text/plain' },
        { accept: 'application/json' },
        'application/json',
      ],
    ])(
      'asks for the static media type unless the call picks one: %s',
      async (_name, headers, options, accept) => {
        const isDefault = accept === 'text/plain';
        expect(
          await fetched(getGetStaticReportQueryOptions(http, headers, options)),
        ).toEqual({
          accept: [accept],
          data: isDefault ? text : json,
          queryKey: [
            '/accept/static',
            ...(isDefault ? [] : [[{ $accept: accept }]]),
          ],
        });
      },
    );

    it('ignores a media type that the operation does not offer', async () => {
      expect(await fetched(getGetOtherReportQueryOptions(http))).toEqual({
        accept: ['application/json'],
        data: json,
        queryKey: ['/accept/other'],
      });
      expect(
        await fetched(
          getGetOtherReportQueryOptions(http, undefined, {
            accept: 'text/plain',
          }),
        ),
      ).toEqual({
        accept: ['text/plain'],
        data: text,
        queryKey: ['/accept/other', [{ $accept: 'text/plain' }]],
      });
      expect(
        await fetched(
          getGetOnlyJsonReportQueryOptions(
            http,
            { Accept: 'text/plain' },
            callerHeaders,
          ),
        ),
      ).toEqual({
        accept: ['application/json'],
        data: json,
        queryKey: ['/accept/only-json'],
      });
    });

    it('is sent as given by an operation with one media type', async () => {
      const acceptOf = async (options: { queryKey: readonly unknown[] }) =>
        (await fetched(options)).accept;

      expect(await acceptOf(getGetTextReportQueryOptions(http))).toEqual([
        'text/static',
      ]);
      expect(
        await acceptOf(getGetTextReportQueryOptions(http, callerHeaders)),
      ).toEqual(['text/caller']);
      expect(
        await fetched(getGetLockedTextReportQueryOptions(http, callerHeaders)),
      ).toEqual({
        accept: ['text/html'],
        data: text,
        queryKey: ['/accept/locked-text'],
      });
    });
  });

  describe('cancellation', () => {
    it.each<[name: string, smuggled: object]>([
      ['no signal', {}],
      ['signal: null', { signal: null }],
      ['signal: undefined', { signal: undefined }],
      ['a signal of its own', { signal: new AbortController().signal }],
    ])('aborts a pending query with %s in `http`', async (_name, smuggled) => {
      const response = queryClient.fetchQuery(
        getListItemsQueryOptions(http, undefined, undefined, {
          http: smuggled,
        }),
      );
      const rejected = expect(response).rejects.toThrow('CancelledError');
      const testRequest = await vi.waitFor(() =>
        httpMock.expectOne('/items?format=full'),
      );

      await queryClient.cancelQueries({ queryKey: getListItemsQueryKey() });

      expect(testRequest.cancelled).toBe(true);
      await rejected;
    });

    it('sends no request for a signal that is already aborted', async () => {
      const signal = AbortSignal.abort(new Error('stopped'));

      await expect(
        listItems(http, undefined, undefined, { signal }),
      ).rejects.toThrow('stopped');
      await expect(getHealth(http, { signal })).rejects.toThrow('stopped');
      // Before it runs the `paramsFilter` or the mutator.
      await expect(listFiltered(http, undefined, { signal })).rejects.toThrow(
        'stopped',
      );
      await expect(
        (
          getGetWithThreeArgumentsQueryOptions(http).queryFn as (context: {
            signal: AbortSignal;
          }) => Promise<unknown>
        )({ signal }),
      ).rejects.toThrow('stopped');
      httpMock.expectNone(() => true);
    });
  });
});
