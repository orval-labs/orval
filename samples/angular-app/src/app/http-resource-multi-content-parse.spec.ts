import { type HttpResourceRef, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ZodError } from 'zod';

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
    body: Parameters<ReturnType<HttpTestingController['expectOne']>['flush']>[0],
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
});
