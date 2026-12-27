import { HTTPError, isNetworkError, isTimeoutError } from 'ky';
import { afterEach, expect, test, vi } from 'vite-plus/test';

import { createPets as createPetsWithForm } from './generated/ky/form-data-optional-request/endpoints';
import {
  createPets,
  deletePetById,
  healthCheck,
  listPets,
  showPetById,
} from './generated/ky/petstore/endpoints';
import {
  createPets as createPetsWithInstance,
  deletePetById as deletePetByIdWithInstance,
} from './generated/ky/react-query-mutator/endpoints';
import { getShowPetByIdQueryOptions } from './generated/ky/react-query/endpoints';
import { stream } from './generated/ky/stream/endpoints';

// The generated clients run on the real ky, with only `fetch` replaced.

const pet = { id: 1, name: 'Rex', type: 'cat' as const };

const respondWith = (
  status: number,
  body: string | null,
  contentType = 'application/json',
) => {
  const requests: Request[] = [];
  const fetch = vi.fn((request: Request) => {
    // Cloned, as ky cancels the bodies it no longer needs.
    requests.push(request.clone());
    return Promise.resolve(
      new Response(body, { status, headers: { 'content-type': contentType } }),
    );
  });
  return {
    fetch,
    requests,
    options: { prefix: 'https://api.example.test', fetch },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

test('sends query parameters, header parameters and the headers of the caller', async () => {
  const { options, requests } = respondWith(200, JSON.stringify([pet]));

  const response = await listPets(
    { limit: '10', sort: '-name' },
    { 'X-EXAMPLE': 'ONE' },
    { ...options, headers: { 'X-Trace': 'abc', 'X-Skipped': undefined } },
  );

  expect(response.status).toBe(200);
  expect(response.data).toEqual([pet]);
  expect(response.headers.get('content-type')).toBe('application/json');

  const [request] = requests;
  expect(request.method).toBe('GET');
  expect(request.url).toBe('https://api.example.test/pets?limit=10&sort=-name');
  expect(request.headers.get('x-example')).toBe('ONE');
  expect(request.headers.get('x-trace')).toBe('abc');
  expect(request.headers.has('x-skipped')).toBe(false);
});

test('sends a JSON body', async () => {
  const { options, requests } = respondWith(200, JSON.stringify(pet));

  const { data } = await createPets(
    { name: 'Rex', tag: 'dog' },
    { sort: 'name' },
    { 'X-EXAMPLE': 'TWO' },
    options,
  );

  expect(data).toEqual(pet);

  const [request] = requests;
  expect(request.method).toBe('POST');
  expect(request.headers.get('content-type')).toBe('application/json');
  expect(await request.json()).toEqual({ name: 'Rex', tag: 'dog' });
});

test('sends a form body, or none when it is omitted', async () => {
  const { options, requests } = respondWith(200, JSON.stringify(pet));

  await createPetsWithForm({ id: 1, name: 'Rex' }, options);
  await createPetsWithForm(undefined, options);

  const [withBody, withoutBody] = requests;
  expect(withBody.headers.get('content-type')).toMatch(
    /^multipart\/form-data; boundary=/,
  );
  expect((await withBody.formData()).get('name')).toBe('Rex');
  expect(withoutBody.body).toBeNull();
});

test('reads text and empty responses', async () => {
  const text = respondWith(200, 'up', 'text/plain');
  expect((await healthCheck(text.options)).data).toBe('up');

  const empty = respondWith(204, null);
  const { data, status } = await deletePetById('1', empty.options);
  expect(data).toBeUndefined();
  expect(status).toBe(204);
});

test('rejects with the HTTPError of ky and the parsed error body', async () => {
  const body = { code: 404, message: 'No such pet' };
  const { options, fetch } = respondWith(404, JSON.stringify(body));

  const error = await showPetById('1', options).catch(
    (cause: unknown) => cause,
  );

  expect(error).toBeInstanceOf(HTTPError);
  const { data, response } = error as HTTPError;
  expect(response.status).toBe(404);
  expect(data).toEqual(body);
  expect(fetch).toHaveBeenCalledOnce();
});

test.each([
  ['a timeout', () => new Promise<Response>(() => undefined), isTimeoutError],
  [
    'a network error',
    () => Promise.reject(new TypeError('fetch failed')),
    isNetworkError,
  ],
])('rejects without a response on %s', async (_name, fetch, isExpected) => {
  const error = await showPetById('1', {
    prefix: 'https://api.example.test',
    timeout: 20,
    retry: 0,
    fetch,
  }).catch((cause: unknown) => cause);

  expect(isExpected(error)).toBe(true);
  expect(error).not.toHaveProperty('response');
});

test('streams the entries of an ndjson response', async () => {
  const { options } = respondWith(
    200,
    '{"foo":1}\n{"foo":2}\n',
    'application/x-ndjson',
  );

  const response = await stream(options);
  const entries: unknown[] = [];
  for await (const entry of response.stream) entries.push(entry);

  expect(entries).toEqual([{ foo: 1 }, { foo: 2 }]);
});

test('a query passes its signal and the ky options of the hook', async () => {
  const fetch = vi.fn(
    ({ signal }: Request) =>
      new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(signal.reason as Error);
        });
      }),
  );
  const controller = new AbortController();
  const { queryFn } = getShowPetByIdQueryOptions('1', {
    ky: { prefix: 'https://api.example.test', fetch },
  });

  const query = (
    queryFn as unknown as (context: { signal: AbortSignal }) => Promise<unknown>
  )({ signal: controller.signal });
  await vi.waitFor(() => {
    expect(fetch).toHaveBeenCalledOnce();
  });
  const reason = new Error('Unmounted');
  controller.abort(reason);

  await expect(query).rejects.toBe(reason);
  expect(fetch.mock.calls[0][0].url).toBe('https://api.example.test/pets/1');
});

test('a mutator sends the request with its own ky instance', async () => {
  const { fetch, requests } = respondWith(200, JSON.stringify(pet));
  vi.stubGlobal('fetch', fetch);

  const { data } = await createPetsWithInstance(
    { name: 'Rex', tag: 'dog' },
    { sort: 'name' },
    { headers: { 'X-Trace': 'abc' } },
  );

  expect(data).toEqual(pet);

  const [request] = requests;
  expect(request.url).toBe('https://api.example.test/pets?sort=name');
  expect(request.headers.get('x-client')).toBe('custom-ky');
  expect(request.headers.get('x-trace')).toBe('abc');
  expect(request.headers.get('content-type')).toBe('application/json');
});

test.each([204, 205])(
  'a mutator reads an empty %i response with a JSON content type',
  async (status) => {
    vi.stubGlobal('fetch', respondWith(status, null).fetch);

    const response = await deletePetByIdWithInstance('1');
    expect(response.data).toBeUndefined();
    expect(response.status).toBe(status);
  },
);

test.each([
  ['parses JSON whatever the case', 'Application/JSON', '{"id":1}', { id: 1 }],
  ['reads an empty JSON body as undefined', 'application/json', '', undefined],
  ['keeps an empty text body', 'text/plain', '', ''],
])('a mutator %s', async (_name, contentType, body, expected) => {
  vi.stubGlobal('fetch', respondWith(200, body, contentType).fetch);

  const { data } = await deletePetByIdWithInstance('1');
  expect(data).toEqual(expected);
});
