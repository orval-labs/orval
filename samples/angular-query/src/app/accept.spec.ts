import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';

import {
  getCsvFile,
  getDeclared,
  getGetCsvFileQueryKey,
  getGetDeclaredItemQueryData,
  getGetDeclaredItemQueryKey,
  getGetDeclaredQueryKey,
  getGetDeclaredQueryOptions,
  getGetNamedCsvFileQueryKey,
  getExport,
  getGetNotesQueryOptions,
  getGetVersionsQueryKey,
  getReportQueryData,
  getReportQueryKey,
  getReportQueryOptions,
  getVersions,
  getXml,
  injectCreateReport,
  injectGetDeclared,
  injectReport,
  invalidateGetNotes,
  invalidateReport,
  report,
  type ReportAccept2,
  setGetDeclaredItemQueryData,
  setGetNotesQueryData,
  setReportQueryData,
  useGetDeclaredItemQueryOptions,
} from '../api/endpoints-accept/reports';

describe('options.accept', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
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
  });

  afterEach(() => {
    queryClient.clear();
    httpMock.verify();
  });

  const nextRequest = (url: string) =>
    vi.waitFor(() => {
      TestBed.tick();
      return httpMock.expectOne(url);
    });

  it('asks for JSON by default', async () => {
    const response = report(http);

    const testRequest = httpMock.expectOne('/report');
    expect(testRequest.request.headers.get('Accept')).toBe('application/json');
    expect(testRequest.request.responseType).toBe('json');
    testRequest.flush({ id: 'x' });
    await expect(response).resolves.toEqual({ id: 'x' });
  });

  it('reads the text that accept asks for', async () => {
    const response = report(http, undefined, { accept: 'text/plain' });

    const testRequest = httpMock.expectOne('/report');
    expect(testRequest.request.headers.get('Accept')).toBe('text/plain');
    expect(testRequest.request.responseType).toBe('text');
    testRequest.flush('all good');
    await expect(response).resolves.toBe('all good');
  });

  it('reads a binary media type as a Blob', async () => {
    const pdf = new Blob(['%PDF']);
    const response = report(http, undefined, { accept: 'application/pdf' });

    const testRequest = httpMock.expectOne('/report');
    expect(testRequest.request.headers.get('Accept')).toBe('application/pdf');
    expect(testRequest.request.responseType).toBe('blob');
    testRequest.flush(pdf);
    await expect(response).resolves.toBe(pdf);
  });

  it('caches the media types of one URL apart', async () => {
    const accept = signal<ReportAccept2 | undefined>(undefined);
    const query = TestBed.runInInjectionContext(() =>
      injectReport(undefined, () => ({ accept: accept() })),
    );

    (await nextRequest('/report')).flush({ id: 'x' });
    await vi.waitFor(() => expect(query.data()).toEqual({ id: 'x' }));

    accept.set('text/plain');
    const textRequest = await nextRequest('/report');
    expect(textRequest.request.headers.get('Accept')).toBe('text/plain');
    textRequest.flush('all good');
    await vi.waitFor(() => expect(query.data()).toBe('all good'));

    // Back to the first cache entry, without a request.
    accept.set('application/json');
    TestBed.tick();
    expect(query.data()).toEqual({ id: 'x' });

    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ queryKey, state }) => [queryKey, state.data]),
    ).toEqual([
      [['/report'], { id: 'x' }],
      [['/report', [{ $accept: 'text/plain' }]], 'all good'],
    ]);
  });

  it('reads, writes and invalidates the cache entry of a media type', async () => {
    queryClient.setQueryData(getReportQueryKey(), { id: 'x' });
    queryClient.setQueryData(getReportQueryKey(undefined, 'text/plain'), 'old');

    setReportQueryData(queryClient, undefined, 'new', true, 'text/plain');

    expect(getReportQueryData(queryClient)).toEqual({ id: 'x' });
    expect(getReportQueryData(queryClient, undefined, 'text/plain')).toBe(
      'new',
    );

    await invalidateReport(queryClient);

    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ state }) => state.isInvalidated),
    ).toEqual([true, true]);
  });

  it('requests the media type of the query key when the options change', async () => {
    const options: { accept?: ReportAccept2 } = {};
    const query = getReportQueryOptions(http, undefined, options);
    options.accept = 'text/plain';

    const response = queryClient.fetchQuery(query);

    const testRequest = await nextRequest('/report');
    expect(testRequest.request.headers.get('Accept')).toBe('application/json');
    testRequest.flush({ id: 'x' });
    await response;
    expect(queryClient.getQueryData(getReportQueryKey())).toEqual({ id: 'x' });
  });

  it('invalidates every media type when a mutator appends to the key', async () => {
    const queryKeys = ([undefined, 'image/png'] as const).map(
      (accept) => getGetNotesQueryOptions(http, { accept }).queryKey,
    );
    expect(queryKeys).toEqual([
      ['/notes', 'tenant-a'],
      ['/notes', [{ $accept: 'image/png' }], 'tenant-a'],
    ]);
    for (const queryKey of queryKeys) queryClient.setQueryData(queryKey, 'old');
    queryClient.setQueryData(['/other'], 'old');

    await invalidateGetNotes(queryClient);

    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ state }) => state.isInvalidated),
    ).toEqual([true, true, false]);
  });

  it('sets the data of every media type when a mutator appends to the key', () => {
    const [text, image] = ([undefined, 'image/png'] as const).map(
      (accept) => getGetNotesQueryOptions(http, { accept }).queryKey,
    );
    const set = (...args: [boolean?, 'image/png'?]) => {
      queryClient.setQueryData(text, 'old');
      queryClient.setQueryData(image, 'old');
      setGetNotesQueryData(queryClient, 'new', ...args);
      return [text, image].map((key) => queryClient.getQueryData(key));
    };

    expect(set(false)).toEqual(['new', 'new']);
    expect(set()).toEqual(['new', 'old']);
    expect(set(false, 'image/png')).toEqual(['old', 'new']);
  });

  it.each([
    [{}, undefined],
    [{ Accept: 'text/plain' }, undefined],
    [{ Accept: 'text/plain' }, 'application/json'],
  ] as const)(
    'gives the key factory of a mutator the key of the query for %j and %s',
    (headers, accept) => {
      expect(getGetDeclaredItemQueryKey(headers, accept)).toEqual(
        useGetDeclaredItemQueryOptions(http, headers, { accept }).queryKey,
      );
    },
  );

  it('reads and writes the entry that the declared header picks', () => {
    const headers = { Accept: 'text/plain' };
    const [json, text] = [{}, headers].map(
      (value) => useGetDeclaredItemQueryOptions(http, value).queryKey,
    );
    const set = (...args: [object, boolean?, 'application/json'?]) => {
      const [value, ...rest] = args;
      queryClient.setQueryData(json, 'old');
      queryClient.setQueryData(text, 'old');
      setGetDeclaredItemQueryData(queryClient, value, 'new', ...rest);
      return [{}, headers].map((value) =>
        getGetDeclaredItemQueryData(queryClient, value),
      );
    };

    expect(set(headers)).toEqual(['old', 'new']);
    expect(set({})).toEqual(['new', 'old']);
    expect(set(headers, true, 'application/json')).toEqual(['new', 'old']);
    expect(set({}, false)).toEqual(['new', 'new']);
  });

  it('requests the media type of the query key when the headers change', async () => {
    const headers: { Accept?: string } = {};
    const query = getGetDeclaredQueryOptions(http, headers);
    headers.Accept = 'text/plain';

    const response = queryClient.fetchQuery(query);

    const testRequest = await nextRequest('/declared');
    expect(testRequest.request.headers.get('Accept')).toBe('application/json');
    testRequest.flush({ id: 'x' });
    await response;
    expect(queryClient.getQueryData(getGetDeclaredQueryKey())).toEqual({
      id: 'x',
    });
  });

  it('keeps a media type apart from a path parameter in a split key', () => {
    expect(getGetNamedCsvFileQueryKey('text/csv')).toEqual([
      'csv-file',
      'text/csv',
    ]);
    expect(getGetCsvFileQueryKey('text/csv')).toEqual([
      'csv-file',
      [{ $accept: 'text/csv' }],
    ]);
  });

  it('keeps a media type apart from a query parameter named $accept', () => {
    const accept = 'application/vnd.version+json';

    expect(getGetVersionsQueryKey({ $accept: accept })).toEqual([
      '/versions',
      { $accept: accept },
    ]);
    expect(getGetVersionsQueryKey(undefined, accept)).toEqual([
      '/versions',
      [{ $accept: accept }],
    ]);
  });

  it('converts the dates of JSON next to text and a binary type', async () => {
    const json = report(http);
    httpMock
      .expectOne('/report')
      .flush({ id: 'x', createdAt: '2026-01-02T00:00:00Z' });

    await expect(json).resolves.toEqual({
      id: 'x',
      createdAt: new Date('2026-01-02T00:00:00Z'),
    });
  });

  it('uses the returned media type when the server ignores Accept', async () => {
    const response = getVersions(http, undefined, { accept: 'application/json' });
    httpMock.expectOne('/versions').flush(
      { releasedAt: '2026-01-02T00:00:00Z' },
      { headers: { 'Content-Type': 'application/vnd.version+json; charset=UTF-8' } },
    );

    await expect(response).resolves.toEqual({
      releasedAt: new Date('2026-01-02T00:00:00Z'),
    });
  });

  it('converts the dates of the JSON media type that accept asks for', async () => {
    const response = getVersions(http, undefined, {
      accept: 'application/vnd.version+json',
    });
    httpMock
      .expectOne('/versions')
      .flush({ releasedAt: '2026-01-02T00:00:00Z' });

    await expect(response).resolves.toEqual({
      releasedAt: new Date('2026-01-02T00:00:00Z'),
    });
  });

  it('adds the media type after the params in the query key', () => {
    const { queryKey } = getReportQueryOptions(
      http,
      { page: 2 },
      { accept: 'text/plain' },
    );

    expect(queryKey).toEqual([
      '/report',
      { page: 2 },
      [{ $accept: 'text/plain' }],
    ]);
  });

  it('passes accept through a mutation', async () => {
    const mutation = TestBed.runInInjectionContext(() =>
      injectCreateReport({ accept: 'text/plain' }),
    );
    const response = mutation.mutateAsync({ data: { id: 'x' } });

    const testRequest = await nextRequest('/report');
    expect(testRequest.request.method).toBe('POST');
    expect(testRequest.request.body).toEqual({ id: 'x' });
    expect(testRequest.request.headers.get('Accept')).toBe('text/plain');
    testRequest.flush('created');
    await expect(response).resolves.toBe('created');
  });

  it('sends the declared headers next to Accept', async () => {
    const response = getExport(
      http,
      'daily',
      { 'X-Tenant': 'a' },
      { accept: 'text/csv' },
    );

    const testRequest = httpMock.expectOne('/exports/daily');
    expect(testRequest.request.headers.get('X-Tenant')).toBe('a');
    expect(testRequest.request.headers.get('Accept')).toBe('text/csv');
    expect(testRequest.request.responseType).toBe('text');
    testRequest.flush('id');
    await expect(response).resolves.toBe('id');
  });

  it.each([
    [{}, undefined, 'application/json', 'json'],
    [{ Accept: 'text/plain' }, undefined, 'text/plain', 'text'],
    [{ Accept: 'text/plain' }, 'application/json', 'application/json', 'json'],
    // Not one of the media types, so it counts as none.
    [{ Accept: 'application/xml' }, undefined, 'application/json', 'json'],
  ] as const)(
    'with the header parameters %j and accept %s, asks for %s',
    async (headers, accept, sent, responseType) => {
      const response = getDeclared(http, headers, { accept });

      const testRequest = httpMock.expectOne('/declared');
      expect(testRequest.request.headers.getAll('Accept')).toEqual([sent]);
      expect(testRequest.request.responseType).toBe(responseType);
      testRequest.flush(null);
      await response;
    },
  );

  it('caches the media types that a header parameter asks for apart', async () => {
    const [json, text] = TestBed.runInInjectionContext(() => [
      injectGetDeclared(),
      injectGetDeclared({ Accept: 'text/plain' }),
    ]);

    const requests = await vi.waitFor(() => {
      TestBed.tick();
      const matches = httpMock.match('/declared');
      expect(matches).toHaveLength(2);
      return matches;
    });
    for (const testRequest of requests) {
      const isText = testRequest.request.headers.get('Accept') === 'text/plain';
      testRequest.flush(isText ? 'all good' : { id: 'x' });
    }

    await vi.waitFor(() => {
      expect(json.data()).toEqual({ id: 'x' });
      expect(text.data()).toBe('all good');
    });
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ queryKey }) => queryKey),
    ).toEqual([['/declared'], ['/declared', [{ $accept: 'text/plain' }]]]);
  });

  it('reads a referenced binary schema as a Blob', async () => {
    const csv = new Blob(['id']);
    const response = getCsvFile(http, { accept: 'text/csv' });

    const testRequest = httpMock.expectOne('/csv-file');
    expect(testRequest.request.responseType).toBe('blob');
    testRequest.flush(csv);
    await expect(response).resolves.toBe(csv);
  });

  it.each([undefined, { Accept: 'application/xml' }])(
    'asks for the only media type with the header parameters %j',
    async (headers) => {
      const response = getXml(http, headers);

      const testRequest = httpMock.expectOne('/xml');
      expect(testRequest.request.headers.get('Accept')).toBe(
        'application/json',
      );
      expect(testRequest.request.responseType).toBe('json');
      testRequest.flush({ id: 'x' });
      await expect(response).resolves.toEqual({ id: 'x' });
    },
  );
});
