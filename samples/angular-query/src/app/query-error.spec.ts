import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query';
import { expectTypeOf } from 'vitest';

import {
  type DeleteItemsMutationError,
  injectDeleteItems,
} from '../api/endpoints-bigint-requests/items';
import {
  type CreatePetsMutationError,
  type DownloadFileQueryError,
  injectCreatePets,
  injectListPets,
  injectShowPetText,
  type ListPetsQueryError,
  type ShowPetTextQueryError,
} from '../api/endpoints-no-transformer/pets/pets';
import {
  injectListItems,
  type ListItemsQueryError,
} from '../api/endpoints-nullable-headers/items';
import type { Error as PetError } from '../api/model-no-transformer';

interface ErrorWithBody<TBody> extends HttpErrorResponse {
  readonly error: TBody | null;
}

// `listPets` and `createPets` declare an error schema, `listItems` and
// `deleteItems` declare none.
describe('the error of a query without a custom mutator', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTanStackQuery(
          () =>
            new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        ),
      ],
    });
  });

  it('is typed as HttpErrorResponse with the error body', () => {
    expectTypeOf<ListPetsQueryError>().toEqualTypeOf<ErrorWithBody<PetError>>();
    expectTypeOf<CreatePetsMutationError>().toEqualTypeOf<
      ErrorWithBody<PetError>
    >();
    expectTypeOf<ListItemsQueryError>().toEqualTypeOf<ErrorWithBody<unknown>>();
    expectTypeOf<DeleteItemsMutationError>().toEqualTypeOf<
      ErrorWithBody<unknown>
    >();

    runInInjectionContext(TestBed.inject(Injector), () => {
      const pets = injectListPets();
      const items = injectListItems({ 'X-Tenant': 'a' });
      const createPets = injectCreatePets();
      const deleteItems = injectDeleteItems();

      // `tsc` checks these reads. Nothing has failed yet.
      expect(pets.error()?.status).toBeUndefined();
      expect(pets.error()?.error?.code).toBeUndefined();
      // @ts-expect-error: the error schema has no such field.
      expect(pets.error()?.error?.missing).toBeUndefined();
      expect(items.error()?.status).toBeUndefined();
      // @ts-expect-error: without an error schema the body is `unknown`.
      expect(items.error()?.error?.code).toBeUndefined();
      expect(createPets.error()?.status).toBeUndefined();
      expect(createPets.error()?.error?.code).toBeUndefined();
      expect(deleteItems.error()?.status).toBeUndefined();
      expect(deleteItems.error()?.error).toBeUndefined();
    });
  });

  it('keeps the type of the body after an instanceof check', () => {
    // The type of `error()` on a query: narrowing a union with `null`.
    const read = (error: ListPetsQueryError | null) => {
      if (error instanceof HttpErrorResponse) {
        expectTypeOf(error.error).toEqualTypeOf<PetError | null>();
        // @ts-expect-error: the error schema has no such field.
        return error.error?.missing;
      }
      return;
    };

    expect(read(null)).toBeUndefined();
  });

  it('has the body that HttpClient leaves for the response type', () => {
    expectTypeOf<ShowPetTextQueryError['error']>().toEqualTypeOf<
      string | null
    >();
    expectTypeOf<DownloadFileQueryError['error']>().toEqualTypeOf<Blob | null>();
  });

  it('holds the body of a text request as a string', async () => {
    const text = runInInjectionContext(TestBed.inject(Injector), () =>
      injectShowPetText('1'),
    );
    const httpMock = TestBed.inject(HttpTestingController);

    await vi.waitFor(() => {
      httpMock
        .expectOne('/pets/1/text')
        .flush(
          { code: 7, message: 'Bad id' },
          { status: 400, statusText: 'Bad Request' },
        );
    });
    await vi.waitFor(() => expect(text.isError()).toBe(true));

    expect(text.error()?.error).toBe('{"code":7,"message":"Bad id"}');
  });

  it('holds the status and the body of the response', async () => {
    const pets = runInInjectionContext(TestBed.inject(Injector), () =>
      injectListPets(),
    );
    const httpMock = TestBed.inject(HttpTestingController);

    await vi.waitFor(() => {
      httpMock
        .expectOne('/pets')
        .flush(
          { code: 7, message: 'No pets' },
          { status: 404, statusText: 'Not Found' },
        );
    });
    await vi.waitFor(() => expect(pets.isError()).toBe(true));

    expect(pets.error()).toBeInstanceOf(HttpErrorResponse);
    expect(pets.error()?.status).toBe(404);
    expect(pets.error()?.error?.code).toBe(7);
    expect(pets.error()?.error?.message).toBe('No pets');
  });
});
