# MSW & Faker Mock Generation

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      target: './src/api/petstore.ts',
      mock: {
        generators: [
          {
            type: 'msw',
            delay: 1000,
            delayFunctionLazyExecute: false,
            useExamples: true,
            generateEachHttpStatus: false,
            baseUrl: 'https://api.example.com',
            locale: 'en',
            preferredContentType: 'application/json',
          },
        ],
      },
    },
  },
});
```

`mock: true` is shorthand for `{ generators: [{ type: 'msw' }, { type: 'faker' }] }` and emits both `<file>.msw.ts` and `<file>.faker.ts`. Use `{ type: 'faker' }` alone for response-mock factories without an MSW dependency.

## Generated Mock Handler & Response Helpers

```ts
import {
  HttpResponse,
  delay,
  http,
  type HttpResponseResolver,
  type RequestHandlerOptions,
} from 'msw';

export const getShowPetByIdMockHandler = (
  overrideResponse?:
    | Pet
    | ((info: Parameters<HttpResponseResolver>[0]) => Promise<Pet> | Pet),
  options?: RequestHandlerOptions,
) => {
  return http.get(
    '*/pets/:petId',
    async (info) => {
      await delay(1000);
      return HttpResponse.json(
        overrideResponse !== undefined
          ? typeof overrideResponse === 'function'
            ? await overrideResponse(info)
            : overrideResponse
          : getShowPetByIdResponseMock(),
        { status: 200 },
      );
    },
    options,
  );
};
```

Content-type aware responses:

| Content type                          | Response helper                                     |
| ------------------------------------- | --------------------------------------------------- |
| `application/json`                    | `HttpResponse.json()`                               |
| `application/xml`, `*+xml`            | `HttpResponse.xml()`                                |
| `text/html`                           | `HttpResponse.html()`                               |
| `text/plain`, other `text/*`          | `HttpResponse.text()`                               |
| `application/octet-stream`, `image/*` | `new HttpResponse(binaryBody, { status, headers })` |
| No body (204, etc.)                   | `new HttpResponse(null, { status })`                |

## Test Setup with Vitest

Pass individual handlers to `setupServer(...)` (or spread the generated aggregate array: `get<Title>Mock()`, e.g. `getSwaggerPetstoreMock()`, in `single`/`split` modes, or `get<Tag>Mock()` in tag-grouped modes):

```ts
import { setupServer } from 'msw/node';

import {
  getListPetsMockHandler,
  getShowPetByIdMockHandler,
} from './api/petstore.msw';

const server = setupServer(
  getListPetsMockHandler(),
  getShowPetByIdMockHandler(),
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it('handles empty list', () => {
  server.use(getListPetsMockHandler([]));
});

it('returns pet by id', () => {
  server.use(
    getShowPetByIdMockHandler(async ({ params }) => ({
      id: Number(params.petId),
      name: 'Test Pet',
    })),
  );
});
```

Generated handlers work with MSW 2 and MSW 3. In MSW 3, pass `onUnhandledFrame` instead of `onUnhandledRequest` to `server.listen()` and `worker.start()`, and run `npx msw init <public-dir>` after upgrading to refresh `mockServiceWorker.js`. For the other differences, see the [MSW guide](https://orval.dev/docs/guides/msw#msw-2-and-3).

## Mock Customization & v8 Options

```ts
import { faker } from '@faker-js/faker';
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      mode: 'tags-split',
      target: './src/api/endpoints',
      schemas: './src/api/model',
      mock: {
        indexMockFiles: true, // Supported in `split` and `tags-split`
        generators: [{ type: 'msw' }, { type: 'faker' }],
      },
      override: {
        mock: {
          properties: {
            '/tag|name/': 'jon',
            email: () => faker.internet.email(),
          },
          format: {
            email: () => faker.internet.email(),
            iban: () => faker.finance.iban(),
          },
          required: true,
          nonNullable: true,
          exactOptional: false,
          delay: 500,
          arrayMin: 1,
          arrayMax: 10,
          stringMin: 10,
          stringMax: 20,
          numberMin: 0,
          numberMax: 100,
          fractionDigits: 2,
        },
        operations: {
          listPets: {
            mock: {
              properties: () => ({
                '[].id': () => faker.number.int({ min: 1, max: 99999 }),
              }),
            },
          },
          showPetById: {
            mock: {
              data: () => ({
                id: faker.number.int({ min: 1, max: 99 }),
                name: faker.person.firstName(),
              }),
            },
          },
        },
      },
    },
  },
});
```

Additional v8 mock options on `output.mock` and generators:

- **`mock.path` / `mock.inline`** — Write mocks to a custom directory or inline alongside clients.
- **`mock.fixtures`** — Set `fixtures: true` to emit typed fixture helpers backed by the Faker index (requires a Faker generator in `mock.generators`, `mock.indexMockFiles: true`, and `mock.inline` off).
- **`faker.schemas` / `faker.schemasPath` / `faker.schemasImportPath`** — Emit reusable per-schema faker factories.
- **`arrayItems`** — Boolean on a generator entry (`arrayItems: true`) that emits reusable array-item factories (use `override.mock.arrayMin` / `arrayMax` to control array lengths).
