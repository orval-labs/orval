import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';

import {
  getListItemsFilteredAndSerializedQueryOptions,
  getListItemsQueryOptions,
  getListItemsSerializedQueryOptions,
  getListItemsWithMutatorQueryOptions,
} from '../api/endpoints-params-hooks/items';

describe('override.paramsFilter and override.paramsSerializer', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let queryClient: QueryClient;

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
  });

  afterEach(() => {
    queryClient.clear();
    httpMock.verify();
  });

  const expectRequest = async (response: Promise<string[]>, url: string) => {
    const { request, flush } = await vi.waitFor(() => {
      const testRequest = httpMock.expectOne(() => true);
      return {
        request: testRequest.request,
        flush: () => testRequest.flush(['item']),
      };
    });
    flush();
    expect(decodeURIComponent(request.urlWithParams)).toBe(url);
    await expect(response).resolves.toEqual(['item']);
  };

  it('sends what paramsFilter returns', async () => {
    await expectRequest(
      queryClient.fetchQuery(getListItemsQueryOptions(http, { filter: 'a' })),
      '/items?filter=a&filtered=yes',
    );
    await expectRequest(
      queryClient.fetchQuery(
        getListItemsQueryOptions(http, { where: { color: 'red' } }),
      ),
      '/items?where={"color":"red"}&filtered=yes',
    );
  });

  it('runs paramsFilter when the caller passes no params', async () => {
    await expectRequest(
      queryClient.fetchQuery(getListItemsQueryOptions(http)),
      '/items?filtered=yes',
    );
  });

  it('sends what paramsSerializer returns, with objects passed to it', async () => {
    await expectRequest(
      queryClient.fetchQuery(
        getListItemsSerializedQueryOptions(http, {
          filter: 'a',
          where: { color: 'red' },
        }),
      ),
      '/items/serialized?serialized={"filter":"a","where":{"color":"red"}}',
    );
  });

  it('runs paramsFilter before paramsSerializer', async () => {
    await expectRequest(
      queryClient.fetchQuery(
        getListItemsFilteredAndSerializedQueryOptions(http, { filter: 'a' }),
      ),
      '/items/filtered-and-serialized?serialized={"filter":"a","filtered":"yes"}',
    );
  });

  it('passes what paramsFilter returns to a mutator', async () => {
    await expectRequest(
      queryClient.fetchQuery(
        getListItemsWithMutatorQueryOptions(http, { filter: 'a' }),
      ),
      '/items/mutator?filter=a&filtered=yes',
    );
  });
});
