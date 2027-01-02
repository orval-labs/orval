# Angular Clients

## Angular Query

Signal-based reactivity with Angular dependency injection (`@tanstack/angular-query` or `@tanstack/angular-query-experimental`):

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'angular-query',
      httpClient: 'angular',
      mode: 'tags-split',
      target: './src/api/endpoints',
      schemas: { path: './src/api/model', type: 'zod' },
      override: {
        query: {
          useInvalidate: true,
          signal: true,
          runtimeValidation: true,
          mutationInvalidates: [
            { onMutations: ['createPets'], invalidates: ['listPets'] },
          ],
        },
      },
    },
  },
});
```

See [tanstack-query.md](tanstack-query.md) for full `mutationInvalidates`, `invalidateMode: 'reset'`, and `skipInvalidation` patterns.

Generated injectable functions accept signal getters and inject `HttpClient`:

```ts
export function injectShowPetById<TData = Pet, TError = unknown>(
  petId: string | (() => string),
  options?:
    | { query?: Partial<CreateQueryOptions<Pet, TError, TData>> }
    | (() => { query?: Partial<CreateQueryOptions<Pet, TError, TData>> }),
): CreateQueryResult<TData, TError> {
  const http = inject(HttpClient);
  return injectQuery(() => {
    const _petId = typeof petId === 'function' ? petId() : petId;
    const _options = typeof options === 'function' ? options() : options;
    return getShowPetByIdQueryOptions(http, _petId, _options);
  });
}

export const injectCreatePets = <TError = Error, TContext = unknown>(
  options?:
    | { mutation?: CreateMutationOptions<...>; http?: HttpClientOptions }
    | (() => { mutation?: CreateMutationOptions<...>; http?: HttpClientOptions }),
): CreateMutationResult<...> => {
  const http = inject(HttpClient);
  const queryClient = inject(QueryClient);
  if (typeof options === 'function') {
    return injectMutation(() => getCreatePetsMutationOptions(http, queryClient, options()));
  }
  const mutationOptions = getCreatePetsMutationOptions(http, queryClient, options);
  return injectMutation(() => mutationOptions);
};
```

Component usage:

```ts
@Component({ ... })
export class PetDetailComponent {
  petId = signal('1');
  pet = injectShowPetById(() => this.petId());
  conditionalPet = injectShowPetById(
    () => this.petId(),
    () => ({ query: { enabled: this.isEnabled() } }),
  );
  deletePet = injectDeletePet({
    mutation: { onSuccess: () => this.snackbar.open('Pet deleted!') },
  });
}
```

Pass the options of one request under `http`, for example `injectListPets(params, { http: { timeout: 5000, headers: { 'X-Request-Id': id } } })`. The type is that of Angular's `HttpClient` without `observe` and `responseType`, and without `signal`, which TanStack Query supplies. `http` is not part of the query key. From lowest to highest precedence: `override.requestOptions`, `http`, `override.lockedRequestOptions`. Headers merge by name, ignoring case. Per-call headers override OpenAPI parameters, which override static headers. Choosing a response media type preserves static query parameters. A call that passes a signal that is already aborted rejects before the request function runs a `paramsFilter` or a mutator.

An operation with several success media types requests the first declared JSON media type by default, or the first declared media type when none is JSON. Pass `accept` in the options to pick another one whose runtime value matches its schema type, for example `injectReport(() => ({ accept: 'text/plain' }))` for an operation `report` without parameters. Parameters come before the options. Each media type has its own cache entry. Operations with a custom mutator do not take `accept`, and neither do operations with only one such type, such as JSON plus XML with an object schema. An `Accept` header in `override.requestOptions.headers` changes the default to another offered type. In `override.lockedRequestOptions.headers` it fixes the type and removes the `accept` option. Orval warns about a type that the operation does not offer and ignores it. `Accept` in `http.headers` never picks the type.

When `runtimeValidation: true` and `schemas.type: 'zod'`, responses pipe through Zod:

```ts
const request$ = http
  .get<PetsOutput>(url, { params: httpParams })
  .pipe(map((data) => Pets.parse(data)));
```

## Angular (`HttpClient` & `httpResource`)

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'angular',
      mode: 'tags-split',
      target: './src/api/endpoints',
      schemas: './src/api/model',
      mock: true,
      override: {
        angular: {
          provideIn: 'root', // 'root' | 'any' | boolean
          retrievalClient: 'httpResource', // 'httpClient' | 'httpResource' | 'both'
          observeMode: 'separate', // 'overloads' | 'separate' | 'body'
          queryObjectSerialization: 'spec', // 'legacy' | 'spec'
        },
      },
    },
  },
});
```

Key v8 `override.angular` options:

- **`retrievalClient`:** `'httpClient'` (default service methods), `'httpResource'` (Angular `httpResource` helpers for reads; mutations stay on `HttpClient`), or `'both'`. Configure `httpResource` options under `override.angular.httpResource`.
- **`httpResource.mutator`:** A one-argument function that changes the request of `httpResource` helpers. `override.mutator` takes `(config, http)` and sends the requests of the service. With `'both'`, set each one separately: a one-argument `override.mutator` is an error with `'httpClient'` and `'both'`. For auth headers, base URLs and logging, use an `HttpInterceptorFn` instead of a mutator.
- **`observeMode`:** Separate `HttpClient` methods use the original operation name for the body and add `Event` and `Response` suffixes. This setting applies to service methods, including mutations when retrievals use `httpResource`. If omitted, the legacy `observeOverloads` setting applies.
- **`baseUrl`:** Configure a runtime DI `InjectionToken` base URL (cannot be combined with `output.baseUrl`).
- **`runtimeValidation`:** Supports response validation and `requestBodies` validation.

## Angular Custom Mutator with `HttpClient`

```ts
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

export interface ExtendedServerErrorResponse<Error> extends HttpErrorResponse {
  error: Error | unknown | null;
}
export type ErrorType<Error> = ExtendedServerErrorResponse<Error>;

export const customAngularClient = <Result>(
  {
    url,
    method,
    params,
    data,
    responseType,
  }: {
    url: string;
    method: string;
    params?: Record<
      string,
      string | number | boolean | ReadonlyArray<string | number | boolean>
    >;
    data?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    responseType?: 'arraybuffer' | 'blob' | 'json' | 'text';
  },
  http: HttpClient,
): Promise<Result> =>
  lastValueFrom(
    http.request<Result>(method, url, {
      params,
      body: data,
      responseType: (responseType ?? 'json') as 'json',
    }),
  );

export default customAngularClient;
```

With `angular-query`, a third argument receives the options of one call. The functions then take them as `request`, typed from that argument, and `override.requestOptions` and `override.lockedRequestOptions` go into it too. When the mutator requires that argument, `request` is required too, and `requestOptions: false` is an error. A mutator with two arguments gets no options, and its functions have no `request` option. Orval warns when the config sets options for it.
