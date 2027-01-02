import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ZodError } from 'zod';

import {
  readItem,
  readItemOrCreated,
  readReport,
} from '../api/endpoints-validated-statuses/items';

const at = '2026-01-01T00:00:00.000Z';
const item = { at: new Date(at) };

describe('runtime validation by status and media type', () => {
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

  const respond = <T>(
    url: string,
    response: Promise<T>,
    body: object | string | null,
    status = 200,
  ) => {
    httpMock.expectOne(url).flush(body, { status, statusText: 'OK' });
    return response;
  };

  it('converts and validates a 200 next to a 204', async () => {
    expect(await respond('/item', readItem(http), { at })).toEqual(item);
    await expect(
      respond('/item', readItem(http), { at: 1 }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('accepts null from a 204 but not from a 200', async () => {
    expect(await respond('/item', readItem(http), null, 204)).toBeNull();
    await expect(
      respond('/item', readItem(http), null),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('cancels a request that reads the status', async () => {
    const controller = new AbortController();
    const response = readItem(http, { signal: controller.signal });
    const request = httpMock.expectOne('/item');
    controller.abort();

    await expect(response).rejects.toThrow();
    expect(request.cancelled).toBe(true);
  });

  it('validates only the status and media type that have a schema', async () => {
    expect(await respond('/created', readItemOrCreated(http), { at })).toEqual(item);
    expect(await respond('/created', readItemOrCreated(http), { at }, 201)).toEqual({ at });
    const body = { arbitrary: true };

    expect(
      await respond('/created', readItemOrCreated(http), body, 201),
    ).toEqual(body);
    expect(
      await respond(
        '/created',
        readItemOrCreated(http, { accept: 'application/vnd.item+json' }),
        body,
      ),
    ).toEqual(body);
    await expect(
      respond('/created', readItemOrCreated(http), body),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('does not take the text of a $ref response for its JSON', async () => {
    expect(await respond('/report', readReport(http), { at })).toEqual(item);
    await expect(
      respond('/report', readReport(http), 'text'),
    ).rejects.toBeInstanceOf(ZodError);
    expect(
      await respond(
        '/report',
        readReport(http, { accept: 'text/plain' }),
        'text',
      ),
    ).toBe('text');
  });
});
