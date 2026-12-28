import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  provideZonelessChangeDetection,
  ResourceDependencyError,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';

import {
  downloadFileResource,
  listPetsResource,
  showPetByIdResource,
  showPetTextResource,
} from '../api/http-resource/pets/pets.service';

const pet = { id: 7, name: 'Rex', requiredNullableString: null };

describe('chained httpResource helpers', () => {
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

  const createPetAndImage = () => {
    const resources = TestBed.runInInjectionContext(() => {
      const petResource = showPetByIdResource(signal('7'), 'application/json');
      const image = downloadFileResource(
        ({ chain }) => chain(petResource)?.id,
      );
      return { petResource, image };
    });
    TestBed.tick();
    return resources;
  };

  it('loads the second resource with the value of the first', async () => {
    const { petResource, image } = createPetAndImage();

    expect(petResource.status()).toBe('loading');
    expect(image.status()).toBe('loading');
    httpMock.expectNone('/v1/pet/7/downloadImage');

    httpMock.expectOne('/v1/pets/7').flush(pet);
    await Promise.resolve();
    TestBed.tick();

    expect(petResource.status()).toBe('resolved');
    expect(image.status()).toBe('loading');

    const blob = new Blob(['image']);
    httpMock.expectOne('/v1/pet/7/downloadImage').flush(blob);
    await Promise.resolve();

    expect(image.status()).toBe('resolved');
    expect(image.value()).toBe(blob);
  });

  it('gives the second resource an error when the first one fails', async () => {
    const { petResource, image } = createPetAndImage();

    httpMock
      .expectOne('/v1/pets/7')
      .flush(null, { status: 404, statusText: 'Not Found' });
    await Promise.resolve();
    TestBed.tick();

    expect(petResource.status()).toBe('error');
    expect(image.status()).toBe('error');
    expect(image.error()).toBeInstanceOf(ResourceDependencyError);
  });

  it('keeps the second resource idle while the first one is idle', () => {
    const petId = signal<string | undefined>(undefined);
    const chained = TestBed.runInInjectionContext(() => {
      const text = showPetTextResource(petId);
      return showPetTextResource(({ chain }) => chain(text));
    });
    TestBed.tick();

    expect(chained.status()).toBe('idle');
  });

  it('chains into a helper with several response media types', async () => {
    const petResource = TestBed.runInInjectionContext(() => {
      const pets = listPetsResource('application/json');
      return showPetByIdResource(
        ({ chain }) => String(chain(pets)?.[0]?.id),
        'application/json',
      );
    });
    TestBed.tick();

    expect(petResource.status()).toBe('loading');

    httpMock.expectOne('/v1/pets').flush([pet]);
    await Promise.resolve();
    TestBed.tick();
    httpMock.expectOne('/v1/pets/7').flush(pet);
    await Promise.resolve();

    expect(petResource.value()).toEqual(pet);
  });

  it('accepts plain signals', async () => {
    const petId = signal<number | undefined>(undefined);
    const version = signal(2);
    const image = TestBed.runInInjectionContext(() =>
      downloadFileResource(petId, version),
    );
    TestBed.tick();

    expect(image.status()).toBe('idle');

    petId.set(7);
    TestBed.tick();
    const blob = new Blob(['image']);
    httpMock.expectOne('/v2/pet/7/downloadImage').flush(blob);
    await Promise.resolve();

    expect(image.value()).toBe(blob);
  });
});
