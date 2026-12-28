import {
  HttpHeaders,
  type HttpResourceRef,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  provideZonelessChangeDetection,
  signal,
  type WritableSignal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { showPetByIdResource } from '../api/http-resource/pets/pets.service';

const pet = { id: 1, name: 'Rex', requiredNullableString: null };

describe('httpResource helpers with several response media types', () => {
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

  const acceptKeys = (headers: HttpHeaders) =>
    headers.keys().filter((key) => key.toLowerCase() === 'accept');

  // The `addTenant` mutator of this operation also sets `accept: '*/*'`.
  it('runs the mutator and keeps the chosen Accept for JSON', async () => {
    const resource = TestBed.runInInjectionContext(() =>
      showPetByIdResource(signal('1'), 'application/json'),
    );
    TestBed.tick();

    const testRequest = httpMock.expectOne('/v1/pets/1');
    const { request } = testRequest;
    expect(request.headers.get('X-Tenant')).toBe('1');
    expect(request.headers.getAll('Accept')).toEqual(['application/json']);
    expect(acceptKeys(request.headers)).toEqual(['Accept']);
    testRequest.flush(pet);
    await Promise.resolve();

    expect(resource.value()).toEqual(pet);
  });

  it('runs the mutator and keeps the chosen Accept for text', async () => {
    const resource = TestBed.runInInjectionContext(() =>
      showPetByIdResource(signal('1'), 'text/plain'),
    );
    TestBed.tick();

    const testRequest = httpMock.expectOne('/v1/pets/1');
    const { request } = testRequest;
    expect(request.headers.get('X-Tenant')).toBe('1');
    expect(request.headers.getAll('Accept')).toEqual(['text/plain']);
    expect(acceptKeys(request.headers)).toEqual(['Accept']);
    testRequest.flush('Rex');
    await Promise.resolve();

    expect(resource.value()).toBe('Rex');
  });

  it.each([
    ['a plain object', { accept: 'image/png', 'X-Extra': 'e' }],
    [
      'HttpHeaders',
      new HttpHeaders({ accept: 'image/png', 'X-Extra': 'e' }),
    ],
  ])('keeps the chosen Accept over options.headers as %s', (_, headers) => {
    TestBed.runInInjectionContext(() =>
      showPetByIdResource(signal('1'), 'text/plain', undefined, { headers }),
    );
    TestBed.tick();

    const { request } = httpMock.expectOne('/v1/pets/1');
    expect(request.headers.get('X-Tenant')).toBe('1');
    expect(request.headers.get('X-Extra')).toBe('e');
    expect(request.headers.getAll('Accept')).toEqual(['text/plain']);
  });

  const expectIdleUntilSet = (
    petId: WritableSignal<string | undefined>,
    resource: HttpResourceRef<unknown>,
    accept: string,
  ) => {
    TestBed.tick();
    expect(resource.status()).toBe('idle');
    httpMock.expectNone(() => true);

    petId.set('1');
    TestBed.tick();
    expect(resource.status()).toBe('loading');
    const { request } = httpMock.expectOne('/v1/pets/1');
    expect(request.headers.get('Accept')).toBe(accept);
  };

  it('stays idle until the input is set for JSON', () => {
    const petId = signal<string | undefined>(undefined);
    const resource = TestBed.runInInjectionContext(() =>
      showPetByIdResource(petId, 'application/json'),
    );

    expectIdleUntilSet(petId, resource, 'application/json');
  });

  it('stays idle until the input is set for text', () => {
    const petId = signal<string | undefined>(undefined);
    const resource = TestBed.runInInjectionContext(() =>
      showPetByIdResource(petId, 'text/plain'),
    );

    expectIdleUntilSet(petId, resource, 'text/plain');
  });
});
