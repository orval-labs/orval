import { type HttpResourceRef, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ZodError } from 'zod';

import {
  getEventCopyResource,
  getEventDocumentResource,
  getEventReportResource,
  getEventResource,
} from '../api/multi-content-dates/events/events.service';
import { getEventDocumentResource as getValidatedEventDocumentResource } from '../api/multi-content-dates-zod/events/events.service';
import { Error as ErrorSchema } from '../api/multi-content-zod/model';
import {
  getNameFaultResource,
  getNameLastFaultResource,
  getNameResource,
} from '../api/multi-content-zod/names/names.service';

describe('httpResource response parsing per media type', () => {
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
    vi.restoreAllMocks();
  });

  /** Creates the resource and answers its request with `body`. */
  const load = async <T>(
    create: () => HttpResourceRef<T>,
    url: string,
    body: Parameters<
      ReturnType<HttpTestingController['expectOne']>['flush']
    >[0],
  ): Promise<HttpResourceRef<T>> => {
    const resource = TestBed.runInInjectionContext(create);
    TestBed.tick();
    httpMock.expectOne(url).flush(body);
    await Promise.resolve();
    return resource;
  };

  describe('two JSON media types with different schemas', () => {
    const name = () => getNameResource(signal('x'), 'application/json');
    const item = () => getNameResource(signal('x'), 'application/vnd.api+json');

    it('accepts the declared body of each media type', async () => {
      expect((await load(name, '/names/x', 'Rex')).value()).toBe('Rex');
      expect((await load(item, '/names/x', { id: 'x' })).value()).toEqual({
        id: 'x',
      });
    });

    it('rejects the body of the other media type', async () => {
      const nameResource = await load(name, '/names/x', { id: 'x' });
      expect(nameResource.error()).toBeInstanceOf(ZodError);

      const itemResource = await load(item, '/names/x', 'Rex');
      expect(itemResource.error()).toBeInstanceOf(ZodError);
    });
  });

  describe('a schema named Error', () => {
    it('parses the only media type with the schema', async () => {
      const parse = vi.spyOn(ErrorSchema, 'parse');
      const resource = await load(
        () => getNameLastFaultResource(signal('x')),
        '/names/x/last-fault',
        { code: 'E1' },
      );

      expect(resource.value()).toEqual({ code: 'E1' });
      expect(parse).toHaveBeenCalledOnce();
    });

    it('parses each of several media types', async () => {
      const fault = await load(
        () => getNameFaultResource(signal('x'), 'application/json'),
        '/names/x/fault',
        { code: 'E1' },
      );
      const faults = await load(
        () => getNameFaultResource(signal('x'), 'application/vnd.api+json'),
        '/names/x/fault',
        [{ code: 'E1' }],
      );

      expect(fault.value()).toEqual({ code: 'E1' });
      expect(faults.value()).toEqual([{ code: 'E1' }]);
    });
  });

  describe('useDatesTransform', () => {
    const wireDate = '2026-01-01T00:00:00.000Z';
    const date = new Date(wireDate);

    it('converts the dates of the JSON branch', async () => {
      const resource = await load(
        () => getEventResource(signal('x'), 'application/json'),
        '/events/x',
        { createdAt: wireDate },
      );

      expect(resource.value()?.createdAt).toBeInstanceOf(Date);
      expect(resource.value()).toEqual({ createdAt: date });
    });

    it('returns a text body as it is and runs a `parse` option', async () => {
      const plain = await load(
        () => getEventResource(signal('x'), 'text/plain'),
        '/events/x',
        'ok',
      );
      expect(plain.value()).toBe('ok');

      const parsed = await load(
        () =>
          getEventResource(signal('x'), 'text/plain', {
            parse: (raw) => raw.toUpperCase(),
          }),
        '/events/x',
        'ok',
      );
      expect(parsed.value()).toBe('OK');
    });

    it('converts JSON next to a binary media type', async () => {
      const json = await load(
        () => getEventReportResource(signal('x'), 'application/json'),
        '/events/x/report',
        { createdAt: wireDate },
      );
      expect(json.value()).toEqual({ createdAt: date });

      const bytes = new ArrayBuffer(2);
      const pdf = await load(
        () => getEventReportResource(signal('x'), 'application/pdf'),
        '/events/x/report',
        bytes,
      );
      expect(pdf.value()).toBe(bytes);
    });

    it('converts each JSON media type by its own schema', async () => {
      const event = await load(
        () => getEventDocumentResource(signal('x'), 'application/json'),
        '/events/x/document',
        { createdAt: wireDate },
      );
      expect(event.value()).toEqual({ createdAt: date });

      const document = await load(
        () => getEventDocumentResource(signal('x'), 'application/vnd.api+json'),
        '/events/x/document',
        { data: { createdAt: wireDate } },
      );
      expect(document.value()).toEqual({ data: { createdAt: date } });
    });

    it('converts both media types of one schema', async () => {
      const resource = await load(
        () => getEventCopyResource(signal('x'), 'application/vnd.api+json'),
        '/events/x/copy',
        { createdAt: wireDate },
      );

      expect(resource.value()).toEqual({ createdAt: date });
    });

    it('converts the dates before the schema validates them', async () => {
      const create = () =>
        getValidatedEventDocumentResource(
          signal('x'),
          'application/vnd.api+json',
        );
      const valid = await load(create, '/events/x/document', {
        data: { createdAt: wireDate },
      });
      expect(valid.value()).toEqual({ data: { createdAt: date } });

      const invalid = await load(create, '/events/x/document', {
        createdAt: wireDate,
      });
      expect(invalid.error()).toBeInstanceOf(ZodError);
    });
  });
});
