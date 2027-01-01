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
  injectCreatePets,
  injectListPets,
  type ListPetsQueryError,
} from '../api/endpoints-no-transformer/pets/pets';
import {
  injectListItems,
  type ListItemsQueryError,
} from '../api/endpoints-nullable-headers/items';
import type { Error as PetError } from '../api/model-no-transformer';

type ErrorWithBody<TBody> = Omit<HttpErrorResponse, 'error'> & {
  readonly error: TBody | null;
};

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
