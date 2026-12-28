import {
  HttpHeaders,
  type HttpRequest,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  provideZonelessChangeDetection,
  type Signal,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { AngularRequestOptionsService } from '../api/request-options-both/items';
import {
  getHealthResource,
  getItemReportResource,
  getItemResource as getItemWithStaticOptions,
  listItemsResource,
  listReportsResource,
} from '../api/request-options-both/items.resource';
import {
  getItemReportResource as getItemReportWithMutator,
  getItemResource as getItemWithHeaders,
  listReportsResource as listReportsWithMutator,
} from '../api/request-options-http-resource/items';

describe('static requestOptions of httpResource helpers', () => {
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  const sent = (url: string) => httpMock.expectOne(url).request;

  const requestOf = (url: string, create: () => unknown) => {
    TestBed.runInInjectionContext(create);
    TestBed.tick();
    return sent(url);
  };

  /** Header names in lower case, because HTTP ignores their case. */
  const options = (request: HttpRequest<unknown>) => ({
    withCredentials: request.withCredentials,
    timeout: request.timeout,
    headers: Object.fromEntries(
      request.headers
        .keys()
        .map((key) => [key.toLowerCase(), request.headers.getAll(key)]),
    ),
  });

  const staticOptions = {
    withCredentials: true,
    timeout: 5000,
    headers: { 'x-tenant': ['static'], 'x-app': ['orval'] },
  };

  it('sends the same options as the service', () => {
    TestBed.inject(AngularRequestOptionsService).listItems().subscribe();
    const fromService = options(sent('/items'));

    expect(options(requestOf('/items', () => listItemsResource()))).toEqual(
      fromService,
    );
    expect(fromService).toEqual(staticOptions);
  });

  it('uses the options of a tag and of an operation', () => {
    expect(
      options(requestOf('/reports', () => listReportsResource())),
    ).toEqual({ ...staticOptions, timeout: 60_000 });
    expect(options(requestOf('/health', () => getHealthResource()))).toEqual({
      withCredentials: false,
      timeout: undefined,
      headers: {},
    });
  });

  it('keeps the options after a signal input changes', () => {
    const id = signal<string | undefined>(undefined);
    TestBed.runInInjectionContext(() => getItemWithStaticOptions(id));
    TestBed.tick();
    httpMock.expectNone(() => true);

    for (const value of ['1', '2']) {
      id.set(value);
      TestBed.tick();
      expect(options(sent(`/items/${value}`))).toEqual(staticOptions);
    }
  });

  it.each([
    {
      accept: 'application/json',
      create: (id: Signal<string>) =>
        getItemReportResource(id, 'application/json'),
    },
    {
      accept: 'text/plain',
      create: (id: Signal<string>) => getItemReportResource(id, 'text/plain'),
    },
  ])(
    'keeps the options after a signal input changes for $accept',
    ({ accept, create }) => {
      const id = signal('1');
      TestBed.runInInjectionContext(() => create(id));

      for (const value of ['1', '2']) {
        id.set(value);
        TestBed.tick();
        expect(options(sent(`/items/${value}/report`))).toEqual({
          withCredentials: true,
          timeout: 60_000,
          headers: { ...staticOptions.headers, accept: [accept] },
        });
      }
    },
  );

  it('lets the options of one call override the static ones', () => {
    const request = requestOf('/items', () =>
      listItemsResource({
        headers: { 'X-Tenant': 'caller' },
        request: (built) => ({ ...built, timeout: 100 }),
      }),
    );

    expect(options(request)).toEqual({
      withCredentials: true,
      timeout: 100,
      headers: { 'x-tenant': ['caller'], 'x-app': ['orval'] },
    });
  });

  it('lets the request function of one call replace the static headers', () => {
    const request = requestOf('/items', () =>
      listItemsResource({
        request: (built) => ({ ...built, headers: { 'X-Tenant': 'caller' } }),
      }),
    );

    expect(options(request).headers).toEqual({ 'x-tenant': ['caller'] });
  });

  it('puts operation headers over static ones, and call headers over both', () => {
    const headersOf = (
      operationHeaders: { 'X-Tenant'?: string },
      headers?: HttpHeaders | Record<string, string>,
    ) =>
      options(
        requestOf('/items/1', () =>
          getItemWithHeaders(signal('1'), signal(operationHeaders), {
            headers,
          }),
        ),
      ).headers;

    expect(headersOf({})).toEqual(staticOptions.headers);
    expect(headersOf({ 'X-Tenant': 'operation' })).toEqual({
      'x-tenant': ['operation'],
      'x-app': ['orval'],
    });
    // The config spells the name like this call does.
    for (const headers of [
      { 'x-tenant': 'caller' },
      new HttpHeaders({ 'x-tenant': 'caller' }),
    ]) {
      expect(headersOf({ 'X-Tenant': 'operation' }, headers)).toEqual({
        'x-tenant': ['caller'],
        'x-app': ['orval'],
      });
    }
  });

  it('gives the static options to the mutator, which can replace them', () => {
    const withMutator = {
      withCredentials: true,
      timeout: 5001,
      headers: {
        'x-tenant': ['mutator'],
        'x-app': ['orval'],
        'x-request-id': ['42'],
      },
    };

    expect(
      options(requestOf('/reports', () => listReportsWithMutator())),
    ).toEqual(withMutator);
    expect(
      options(
        requestOf('/items/1/report', () =>
          getItemReportWithMutator(signal('1'), 'text/plain'),
        ),
      ),
    ).toEqual({
      ...withMutator,
      headers: { ...withMutator.headers, accept: ['text/plain'] },
    });
  });

  it('puts call options over the mutator', () => {
    const request = requestOf('/reports', () =>
      listReportsWithMutator({
        headers: { 'x-tenant': 'caller' },
        request: (built) => ({ ...built, timeout: 100 }),
      }),
    );

    expect(options(request)).toEqual({
      withCredentials: true,
      timeout: 100,
      headers: {
        'x-tenant': ['caller'],
        'x-app': ['orval'],
        'x-request-id': ['42'],
      },
    });
  });
});
