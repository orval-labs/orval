import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';

import {
  type CreatePetsMutationVariables,
  getListPetsQueryKey,
  injectCreatePets,
} from '../api/endpoints/pets/pets';

describe('mutation options', () => {
  let queryClient: QueryClient;
  let httpCtrl: HttpTestingController;

  beforeEach(() => {
    queryClient = new QueryClient();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTanStackQuery(() => queryClient),
      ],
    });
    httpCtrl = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    queryClient.clear();
    httpCtrl.verify();
  });

  const run = async (mutation: {
    mutateAsync: (variables: CreatePetsMutationVariables) => Promise<void>;
  }) => {
    const result = mutation.mutateAsync({ data: { name: 'a', tag: 'b' } });
    await vi.waitFor(() =>
      httpCtrl.expectOne((request) => request.method === 'POST').flush(null),
    );
    await result;
  };

  it('follows the signals read by a getter', async () => {
    queryClient.setQueryData(getListPetsQueryKey(), []);
    const tag = signal('first');
    const recorded: string[] = [];
    const mutation = TestBed.runInInjectionContext(() =>
      injectCreatePets(() => {
        const label = tag();
        return { mutation: { onSuccess: () => void recorded.push(label) } };
      }),
    );

    await run(mutation);
    tag.set('second');
    await run(mutation);

    expect(recorded).toEqual(['first', 'second']);
    expect(queryClient.getQueryState(getListPetsQueryKey())?.isInvalidated).toBe(
      true,
    );
  });

  it('does not read an options object again after setup', async () => {
    const tag = signal('first');
    let reads = 0;
    const recorded: string[] = [];
    const mutation = TestBed.runInInjectionContext(() =>
      injectCreatePets({
        get mutation() {
          reads++;
          const label = tag();
          return { onSuccess: () => void recorded.push(label) };
        },
      }),
    );
    const readsAtSetup = reads;

    tag.set('second');
    await run(mutation);

    expect(recorded).toEqual(['first']);
    expect(reads).toBe(readsAtSetup);
  });
});
