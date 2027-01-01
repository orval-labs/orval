import {
  HttpHeaders,
  type HttpRequest,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Observable } from 'rxjs';

import { AngularMultiContentRequestOptionsService } from '../api/multi-content-request-options/reports';
import { getExportResource } from '../api/multi-content-request-options/reports.resource';

type Headers = HttpHeaders | Record<string, string | string[]>;
interface Options {
  headers?: Headers;
  timeout?: number;
}
type Accept = 'application/json' | 'text/plain' | 'application/pdf';

// An operation with one response media type and operations with three send the
// same request, apart from `Accept`. The caller's headers win, then the header
// parameters, then the static headers of `override.requestOptions`.
describe('requestOptions of methods with several response media types', () => {
  let httpMock: HttpTestingController;
  let service: AngularMultiContentRequestOptionsService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    service = TestBed.inject(AngularMultiContentRequestOptionsService);
  });

  afterEach(() => {
    httpMock.verify();
  });

  const send = (request: Observable<unknown>) => {
    request.subscribe();
    return httpMock.expectOne(() => true).request;
  };

  /** Header names in lower case, because HTTP ignores their case. */
  const headersOf = ({ headers }: HttpRequest<unknown>) =>
    Object.fromEntries(
      headers.keys().map((key) => [key.toLowerCase(), headers.getAll(key)]),
    );

  const optionsOf = (request: HttpRequest<unknown>) => ({
    withCredentials: request.withCredentials,
    timeout: request.timeout,
    headers: headersOf(request),
  });

  const tenant = { 'X-Tenant': 'declared' };
  const path = ['a', 'b', 'c'] as const;

  const callerHeaders: [name: string, headers: Headers | undefined][] = [
    ['no headers', undefined],
    ['a plain object', { 'X-Extra': 'caller', accept: 'text/csv' }],
    ['a plain object that spells Accept twice', { Accept: 'a/b', accept: 'c/d' }],
    ['HttpHeaders', new HttpHeaders({ 'X-Extra': 'caller', accept: 'text/csv' })],
    ['a plain object with the parameter', { 'x-tenant': 'caller' }],
    [
      'HttpHeaders with the parameter',
      new HttpHeaders({ 'x-tenant': 'caller' }),
    ],
  ];

  const methods: [
    name: string,
    call: (accept: Accept, options?: Options) => Observable<unknown>,
  ][] = [
    [
      'default',
      (accept, options) =>
        service.getReport(...path, tenant, accept, { page: 2 }, options),
    ],
    [
      'body',
      (accept, options) =>
        service.putReport(
          ...path,
          tenant,
          { total: 1 },
          accept,
          { page: 2 },
          options,
        ),
    ],
    [
      'separate body',
      (accept, options) =>
        service.deleteReport(...path, tenant, accept, { page: 2 }, options),
    ],
    [
      'separate response',
      (accept, options) =>
        service.deleteReportResponse(
          ...path,
          tenant,
          accept,
          { page: 2 },
          options,
        ),
    ],
    [
      'separate events',
      (accept, options) =>
        service.deleteReportEvent(
          ...path,
          tenant,
          accept,
          { page: 2 },
          options,
        ),
    ],
  ];

  describe.each(methods)('observeMode %s', (mode, call) => {
    it.each(callerHeaders)(
      'sends what a method with one media type sends for %s',
      (_name, headers) => {
        const options = headers ? { headers, timeout: 100 } : undefined;
        const single = optionsOf(send(service.getSummary(tenant, options)));
        const request = send(call('text/plain', options));

        // Only getReport configures a static format parameter.
        expect(request.urlWithParams).toBe(
          mode === 'default'
            ? '/reports/a/b/c?format=full&page=2'
            : '/reports/a/b/c?page=2',
        );
        expect(optionsOf(request)).toEqual({
          ...single,
          headers: { ...single.headers, accept: ['text/plain'] },
        });
        expect(single).toMatchObject({
          withCredentials: true,
          timeout: headers ? 100 : 5000,
        });
      },
    );

    it.each([
      ['application/json', 'json'],
      ['text/plain', 'text'],
      ['application/pdf', 'blob'],
    ] as const)('requests %s as %s', (accept, responseType) => {
      const request = send(call(accept));

      expect(request.headers.getAll('Accept')).toEqual([accept]);
      expect(request.responseType).toBe(responseType);
    });
  });

  it('sends the static options without header or query parameters', () => {
    const request = send(service.getArchive());

    expect(request.urlWithParams).toBe('/archive?format=full');
    expect(optionsOf(request)).toEqual({
      withCredentials: true,
      timeout: 5000,
      headers: { accept: ['application/json'] },
    });
  });

  it('puts header parameters over static headers', () => {
    const expected = {
      withCredentials: true,
      timeout: 5000,
      headers: {
        'x-tenant': ['declared'],
        'x-app': ['orval'],
        accept: ['text/plain'],
      },
    };
    expect(optionsOf(send(service.getExport(tenant, 'text/plain')))).toEqual(
      expected,
    );

    TestBed.runInInjectionContext(() =>
      getExportResource(() => tenant, 'text/plain'),
    );
    TestBed.tick();
    expect(optionsOf(httpMock.expectOne('/exports').request)).toEqual(expected);
  });

  it.each<[name: string, headers: Headers]>([
    ['a plain object', { 'X-Extra': 'caller' }],
    ['HttpHeaders', new HttpHeaders({ 'X-Extra': 'caller' })],
  ])('keeps unrelated static headers with %s', (_name, headers) => {
    const request = send(service.getExport(tenant, 'text/plain', { headers }));

    expect(headersOf(request)).toEqual({
      'x-extra': ['caller'],
      'x-app': ['orval'],
      'x-tenant': ['declared'],
      accept: ['text/plain'],
    });
  });

  it('returns the body when the static options set observe and responseType', () => {
    let body: unknown;
    service.getExport(tenant).subscribe((value) => {
      body = value;
    });
    const testRequest = httpMock.expectOne('/exports');
    testRequest.flush({ total: 1 });

    expect(testRequest.request.withCredentials).toBe(true);
    expect(testRequest.request.headers.get('X-App')).toBe('orval');
    expect(testRequest.request.responseType).toBe('json');
    expect(body).toEqual({ total: 1 });
  });

  it('sends header parameters and no static options with requestOptions off', () => {
    expect(
      optionsOf(send(service.getPublicReport(tenant, 'text/plain'))),
    ).toEqual({
      withCredentials: false,
      timeout: undefined,
      headers: { 'x-tenant': ['declared'], accept: ['text/plain'] },
    });
  });
});
