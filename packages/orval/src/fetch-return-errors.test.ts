import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import {
  dynamicImport,
  type FetchOptions,
  type OpenApiDocument,
  type OpenApiReferenceObject,
  type OpenApiResponseObject,
  type OutputOptions,
  type OverrideOutput,
} from '@orval/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: ReturnType<typeof ref>, description = 'JSON.') => ({
  description,
  content: { 'application/json': { schema } },
});
const petId = {
  name: 'petId',
  in: 'path',
  required: true,
  schema: { type: 'string' },
};

const spec = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '0.0.0' },
  paths: {
    '/pets/{petId}': {
      get: {
        operationId: 'getPet',
        parameters: [petId],
        responses: {
          200: json(ref('Pet')),
          404: json(ref('NotFound')),
          503: {
            description: 'Text.',
            content: { 'text/plain': { schema: { type: 'string' } } },
          },
        },
      },
      delete: {
        operationId: 'deletePet',
        parameters: [petId],
        responses: {
          204: { description: 'Deleted.' },
          404: json(ref('NotFound')),
        },
      },
    },
    '/health': {
      get: { operationId: 'getHealth', responses: { 200: json(ref('Pet')) } },
    },
    '/pets/{petId}/photo': {
      get: {
        operationId: 'getPhoto',
        parameters: [petId],
        responses: {
          200: {
            description: 'A photo.',
            content: {
              'image/png': { schema: { type: 'string', format: 'binary' } },
            },
          },
          404: json(ref('NotFound')),
        },
      },
    },
    '/mixed': {
      get: {
        operationId: 'getMixed',
        responses: {
          200: json(ref('Pet')),
          204: { description: 'Nothing.' },
          401: { description: 'No body.' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Any.',
            content: { '*/*': { schema: ref('NotFound') } },
          },
          409: { $ref: '#/components/responses/Conflict' },
        },
      },
    },
    '/report': {
      get: {
        operationId: 'getReport',
        responses: {
          200: {
            description: 'A report.',
            content: {
              'application/pdf': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          403: { $ref: '#/components/responses/Forbidden' },
          500: {
            description: 'Typed text or schemaless JSON.',
            content: {
              'text/plain': { schema: { type: 'string' } },
              'application/json': {},
            },
          },
          404: {
            description: 'Any.',
            content: { '*/*': { schema: ref('NotFound') } },
          },
        },
      },
    },
    '/fallback': {
      get: {
        operationId: 'getFallback',
        responses: {
          200: json(ref('Pet')),
          '3XX': json(ref('Redirect')),
          404: json(ref('NotFound')),
          '4XX': json(ref('Problem')),
          default: {
            description: 'Text.',
            content: { 'text/plain': { schema: { type: 'string' } } },
          },
        },
      },
    },
    '/events': {
      get: {
        operationId: 'watchPets',
        responses: {
          200: {
            description: 'Events.',
            content: { 'text/event-stream': { schema: ref('Pet') } },
          },
        },
      },
    },
    '/lines': {
      get: {
        operationId: 'exportPets',
        responses: {
          200: {
            description: 'Lines.',
            content: { 'application/x-ndjson': { schema: ref('Pet') } },
          },
        },
      },
    },
  },
  components: {
    responses: {
      Forbidden: { description: 'No body.' },
      Conflict: {
        description: 'Text or JSON.',
        content: {
          'text/plain': { schema: { type: 'string' } },
          'application/problem+json': { schema: ref('Problem') },
        },
      },
    },
    schemas: {
      Redirect: {
        type: 'object',
        required: ['location'],
        properties: { location: { type: 'string' } },
      },
      Problem: {
        type: 'object',
        required: ['title'],
        properties: { title: { type: 'string' } },
      },
      Pet: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' } },
      },
      NotFound: {
        type: 'object',
        required: ['message'],
        properties: { message: { type: 'string' } },
      },
    },
  },
} as unknown as OpenApiDocument;

type Result = {
  data?: unknown;
  error?: Error & { status?: number; info?: unknown };
};
type Client = Record<string, (...args: unknown[]) => Promise<Result>>;

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(
    path.resolve(import.meta.dirname, '../../../tests/.orval-return-errors-'),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(workspace, { recursive: true, force: true });
});

const generate = async (
  fetch: FetchOptions = {},
  override: OverrideOutput = {},
  output: Partial<OutputOptions> = {},
  input = spec,
) => {
  const options = await normalizeOptions(
    {
      input: { target: input },
      output: {
        target: './client.ts',
        schemas: './model',
        client: 'fetch',
        ...output,
        override: {
          header: false,
          ...override,
          fetch: {
            runtimeImplementationStyle: 'shared',
            returnErrors: true,
            ...fetch,
          },
        },
      },
    },
    workspace,
  );
  await generateSpec(workspace, options);
};

const load = <Module = Client>() =>
  dynamicImport<Module>('./client.ts', workspace, false);
const read = (file = 'client.ts') =>
  readFile(path.join(workspace, file), 'utf8');

const stubFetch = (respond: () => Response | Promise<Response>) => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => respond());
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const notFound = () =>
  Response.json({ message: 'No such pet' }, { status: 404 });

/** Typechecks a file that uses the generated client. */
const diagnose = (consumer: string, exactOptionalPropertyTypes = true) =>
  typeCheck(
    { 'consumer.ts': consumer },
    {
      cwd: workspace,
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes,
        noUncheckedIndexedAccess: true,
        noUnusedLocals: true,
        skipLibCheck: true,
        types: [],
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
      },
    },
  );

describe('fetch returnErrors', () => {
  it('returns the body as `data`', async () => {
    await generate();
    const { getPet } = await load();
    stubFetch(() => Response.json({ name: 'Rex' }));
    expect(await getPet('1')).toEqual({
      data: { name: 'Rex' },
      error: undefined,
    });
  });

  it('returns a failed response as `error`', async () => {
    await generate();
    const { getPet, getPhoto } = await load();
    stubFetch(notFound);
    for (const request of [getPet, getPhoto]) {
      const { data, error } = await request('1');
      expect(data).toBeUndefined();
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({
        status: 404,
        info: { message: 'No such pet' },
      });
    }
    stubFetch(() => new Response('Down', { status: 503 }));
    expect((await getPet('1')).error).toMatchObject({
      status: 503,
      info: 'Down',
    });
  });

  it('has no `data` for a response without a body', async () => {
    await generate();
    const { deletePet, getMixed } = await load();
    stubFetch(() => new Response(null, { status: 204 }));
    for (const result of [await deletePet('1'), await getMixed()]) {
      expect(result).toEqual({ data: undefined, error: undefined });
    }
    expect(await getMixed({ throwOnError: true })).toBeUndefined();
    stubFetch(() => new Response(''));
    expect(await getMixed()).toEqual({ data: undefined, error: undefined });
    stubFetch(() => new Response(null, { status: 401 }));
    const { error } = await getMixed();
    expect(error?.status).toBe(401);
    expect(error?.info).toBeUndefined();
  });

  it('returns a failure without a response as `error` without a status', async () => {
    await generate();
    const { getPet } = await load();
    const failure = new TypeError('Failed to fetch');
    stubFetch(() => Promise.reject(failure));
    expect((await getPet('1')).error).toBe(failure);

    const abort = new DOMException('Stopped', 'AbortError');
    stubFetch(() => Promise.reject(abort));
    expect((await getPet('1')).error).toBe(abort);

    stubFetch(
      () =>
        new Response('{', { headers: { 'content-type': 'application/json' } }),
    );
    const { error } = await getPet('1');
    expect(error).toBeInstanceOf(SyntaxError);
    expect(error?.status).toBeUndefined();
  });

  it.each([
    [undefined, 'Request failed'],
    ['Stopped', 'Stopped'],
    [{ message: 'Offline' }, 'Offline'],
    [Object.create(null), 'Request failed'],
  ])('sets `error` when the call fails with %o', async (reason, message) => {
    await generate();
    const { getPet } = await load();
    stubFetch(() => {
      throw reason;
    });
    const { error } = await getPet('1');
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe(message);
    expect(error?.cause).toBe(reason);
  });

  it('keeps the status of a failed response that cannot be parsed', async () => {
    await generate();
    const { deletePet } = await load();
    stubFetch(
      () =>
        new Response('<html>', {
          status: 502,
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect((await deletePet('1')).error).toMatchObject({ status: 502 });
  });

  it('returns the body or throws with `throwOnError`', async () => {
    await generate();
    const { getPet } = await load();
    const fetchMock = stubFetch(() => Response.json({ name: 'Rex' }));
    expect(
      await getPet('1', { throwOnError: true, cache: 'no-store' }),
    ).toEqual({ name: 'Rex' });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('throwOnError');
    stubFetch(notFound);
    await expect(getPet('1', { throwOnError: true })).rejects.toMatchObject({
      status: 404,
      info: { message: 'No such pet' },
    });
    expect((await getPet('1', { throwOnError: false })).error).toMatchObject({
      status: 404,
    });
  });

  it('types the result by `throwOnError`', async () => {
    await generate();
    expect(
      diagnose(`import { deletePet, getHealth, getMixed, getPet, getPhoto } from './client';
import type { NotFound, Pet, Problem } from './model';
import type { ResultCallOptions } from './runtime';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const check = <T extends true>(value?: T) => value;
const readStatus = (error: Error & { status?: number }) => error.status;

export const use = async (throwOnError: boolean, signal: AbortSignal) => {
  const { data, error } = await getPet('1', { signal });
  if (error) {
    readStatus(error);
    check<Equal<typeof data, undefined>>();
    check<Equal<typeof error.status, 404 | 503 | undefined>>();
    check<Equal<typeof error.info, NotFound | string | undefined>>();
    check<Equal<typeof error.name, string>>();
    return error.message;
  }
  check<Equal<typeof data, Pet>>();

  const pet = await getPet('1', { throwOnError: true });
  check<Equal<typeof pet, Pet>>();

  const either = await getPet('1', { throwOnError });
  if ('name' in either) check<Equal<typeof either, Pet>>();
  else check<Equal<typeof either.data, Pet | undefined>>();

  const removed = await deletePet('1');
  if (removed.error) check<Equal<typeof removed.error.info, NotFound | undefined>>();
  await deletePet('1', { throwOnError: true });

  const photo = await getPhoto('1');
  if (!photo.error) check<Equal<typeof photo.data, Blob>>();

  const health = await getHealth();
  if (health.error) {
    check<Equal<typeof health.error.status, number | undefined>>();
    check<Equal<typeof health.error.info, unknown>>();
  }

  const mixed = await getMixed();
  if (mixed.error) check<Equal<typeof mixed.error.info, NotFound | Problem | string | undefined>>();
  if (mixed.error && typeof mixed.error.info === 'object') {
    const { info } = mixed.error;
    return 'title' in info ? info.title : info.message;
  }

  type PetResult = Awaited<ReturnType<typeof getPet<false>>>;
  const result: PetResult = await getPet('1');
  if (!result.error) check<Equal<typeof result.data, Pet>>();

  // The type says that the call throws, so the flag can't be missing
  // @ts-expect-error
  const options: ResultCallOptions<true> = {};
  // @ts-expect-error
  await getPet('1', { throwOnError: throwOnError ? true : undefined });
  await getPet('1', options);
  return data.name;
};
`),
    ).toEqual([]);
  });

  it('narrows error info by status', async () => {
    await generate({}, { useReadonly: true });
    const consumer = `import { getFallback, getMixed, getPet } from './client';
import type { NotFound, Problem, Redirect } from './model';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const check = <T extends true>(value?: T) => value;

export const use = async () => {
  const { error } = await getPet('1');
  if (error?.status === 404) check<Equal<typeof error.info, NotFound | undefined>>();
  if (error?.status === 503) check<Equal<typeof error.info, string | undefined>>();
  // @ts-expect-error getPet does not declare 409
  if (error?.status === 409) return;
  if (error && error.status === undefined) check<Equal<typeof error.info, undefined>>();

  const mixed = (await getMixed()).error;
  if (mixed?.status === 401) check<Equal<typeof mixed.info, '' | undefined>>();
  if (mixed?.status === 403) check<Equal<typeof mixed.info, '' | undefined>>();
  if (mixed?.status === 409) check<Equal<typeof mixed.info, Problem | string | undefined>>();

  const fallback = (await getFallback()).error;
  if (fallback?.status === 302) check<Equal<typeof fallback.info, Redirect | undefined>>();
  if (fallback?.status === 403) check<Equal<typeof fallback.info, Problem | undefined>>();
  if (fallback?.status === 404) check<Equal<typeof fallback.info, NotFound | undefined>>();
  if (fallback?.status === 502) check<Equal<typeof fallback.info, string | undefined>>();
  // @ts-expect-error a successful response is not an error
  if (fallback?.status === 200) return;
};
`;
    expect(diagnose(consumer)).toEqual([]);
    expect(diagnose(consumer, false)).toEqual([]);
  });

  it('includes untyped and filtered error statuses and skips response extensions', async () => {
    await generate(
      {},
      { operations: { getPet: { contentType: { exclude: ['text/plain'] } } } },
      {},
      {
        ...spec,
        paths: {
          ...spec.paths,
          '/untyped': {
            get: {
              operationId: 'getUntyped',
              responses: {
                200: json(ref('Pet')),
                404: json(ref('NotFound')),
                500: {
                  description: 'Untyped JSON.',
                  content: { 'application/json': {} },
                },
                503: {
                  description: 'Typed text or untyped JSON.',
                  content: {
                    'text/plain': { schema: { type: 'string' } },
                    'application/json': {},
                  },
                },
                'x-extra': { description: 'Extension.' },
              },
            },
          },
        },
      },
    );
    const { getUntyped } = await load();
    stubFetch(() => Response.json({ retry: true }, { status: 503 }));
    expect((await getUntyped()).error?.info).toEqual({ retry: true });
    expect(
      diagnose(`import { getPet, getUntyped } from './client';
import type { NotFound } from './model';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const check = <T extends true>(value?: T) => value;

export const use = async () => {
  const untyped = (await getUntyped()).error;
  if (untyped) check<Equal<typeof untyped.status, 404 | 500 | 503 | undefined>>();
  if (untyped?.status === 404) check<Equal<typeof untyped.info, NotFound | undefined>>();
  if (untyped?.status === 500) check<Equal<typeof untyped.info, unknown>>();
  if (untyped?.status === 503) check<Equal<typeof untyped.info, unknown>>();

  const filtered = (await getPet('1')).error;
  if (filtered?.status === 404) check<Equal<typeof filtered.info, NotFound | undefined>>();
  if (filtered?.status === 503) check<Equal<typeof filtered.info, unknown>>();
};
`),
    ).toEqual([]);
  });

  it.each(['text', 'auto'] as const)(
    'matches declared error bodies to the %s decoder',
    async (mode) => {
      const text = { schema: { type: 'string' as const } };
      const typedJson = { schema: ref('NotFound') };
      const payload = { message: 'No such pet' };
      const jsonType = 'application/json';
      const textType = 'text/plain';
      const droppedType = 'application/dropped+json';
      const cases: {
        response: Pick<OpenApiResponseObject, 'content'>;
        bodies?: readonly (readonly [string, string | typeof payload])[];
        auto?: string;
      }[] = [
        { response: {} },
        { response: { content: {} } },
        {
          response: { content: { [jsonType]: typedJson } },
          bodies: [[jsonType, payload]],
          auto: 'NotFound',
        },
        {
          response: { content: { [textType]: text } },
          bodies: [[textType, 'Missing']],
          auto: 'string',
        },
        {
          response: { content: { [jsonType]: {} } },
          bodies: [[jsonType, payload]],
          auto: 'unknown',
        },
        {
          response: { content: { [textType]: {} } },
          bodies: [[textType, 'Missing']],
          auto: 'string',
        },
        {
          response: { content: { [textType]: text, [jsonType]: {} } },
          bodies: [
            [textType, 'Missing'],
            [jsonType, payload],
          ],
          auto: 'unknown',
        },
        {
          response: { content: { [jsonType]: typedJson, [textType]: {} } },
          bodies: [
            [jsonType, payload],
            [textType, 'Missing'],
          ],
          auto: 'NotFound | string',
        },
        {
          response: { content: { [droppedType]: typedJson } },
          bodies: [[droppedType, payload]],
          auto: 'unknown',
        },
      ];
      const components = Object.fromEntries(
        cases.map(({ response }, index) => [
          `ErrorBody${index}`,
          { description: 'Error.', ...response },
        ]),
      );
      const responses = Object.fromEntries<
        OpenApiResponseObject | OpenApiReferenceObject
      >(
        Object.entries(components).flatMap(([name, response], index) => [
          [400 + index, response],
          [420 + index, { $ref: `#/components/responses/${name}` }],
        ]),
      );
      await generate(
        {},
        {
          operations: {
            getMatrix: {
              contentType: {
                exclude:
                  mode === 'text' ? [jsonType, droppedType] : [droppedType],
              },
            },
          },
        },
        {},
        {
          ...spec,
          paths: {
            ...spec.paths,
            '/matrix': {
              get: {
                operationId: 'getMatrix',
                responses: {
                  ...responses,
                  200: { description: 'OK.', content: { [textType]: text } },
                },
              },
            },
          },
          components: {
            ...spec.components,
            responses: { ...spec.components?.responses, ...components },
          },
        },
      );
      const { getMatrix } = await load();
      const checks: string[] = [];
      for (const [index, { bodies, auto }] of cases.entries()) {
        for (const status of [400 + index, 420 + index]) {
          const info = mode === 'text' ? 'string' : (auto ?? "''");
          checks.push(
            `if (error?.status === ${status}) check<Equal<typeof error.info, ${info} | undefined>>();`,
          );
          for (const [contentType, body] of bodies ?? []) {
            const rawBody =
              typeof body === 'string' ? body : JSON.stringify(body);
            stubFetch(
              () =>
                new Response(rawBody, {
                  status,
                  headers: { 'content-type': contentType },
                }),
            );
            expect((await getMatrix()).error).toMatchObject({
              status,
              info: mode === 'text' ? rawBody : body,
            });
          }
          if (!bodies) {
            stubFetch(() => new Response(null, { status }));
            expect((await getMatrix()).error).toMatchObject({
              status,
              info: mode === 'text' ? '' : undefined,
            });
            stubFetch(
              () =>
                new Response(null, {
                  status,
                  headers: { 'content-type': textType },
                }),
            );
            expect((await getMatrix()).error).toMatchObject({
              status,
              info: '',
            });
          }
        }
      }
      expect(
        diagnose(`import { getMatrix } from './client';
${mode === 'auto' ? "import type { NotFound } from './model';" : ''}
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const check = <T extends true>(value?: T) => value;
export const use = async () => {
  const { error } = await getMatrix();
  ${checks.join('\n  ')}
};
`),
      ).toEqual([]);
    },
  );

  it('types `error.info` as text when the runtime reads it as text', async () => {
    await generate();
    const { getReport } = await load();
    stubFetch(notFound);
    expect((await getReport()).error?.info).toBe('{"message":"No such pet"}');
    stubFetch(() => new Response(null, { status: 403 }));
    expect((await getReport()).error?.info).toBe('');
    stubFetch(() => Response.json({ retry: true }, { status: 500 }));
    expect((await getReport()).error?.info).toBe('{"retry":true}');
    expect(
      diagnose(`import { getReport } from './client';
export const use = async () => {
  const { error } = await getReport();
  if (error?.status === 403) error.info?.toUpperCase();
  if (error?.status === 500) error.info?.toUpperCase();
};
`),
    ).toEqual([]);
  });

  it('decodes empty error bodies in auto mode based on their content type', async () => {
    await generate();
    const { getMixed } = await load();
    for (const status of [401, 403]) {
      stubFetch(() => new Response(null, { status }));
      expect((await getMixed()).error?.info).toBeUndefined();
      stubFetch(
        () =>
          new Response(null, {
            status,
            headers: { 'content-type': 'text/plain' },
          }),
      );
      expect((await getMixed()).error?.info).toBe('');
    }
  });

  it('returns a failed validation as `error`', async () => {
    await generate(
      { runtimeValidation: true },
      {},
      { schemas: { path: './model', type: 'zod' } },
    );
    const { getHealth } = await load();
    stubFetch(() => Response.json({ name: 1 }));
    const { data, error } = await getHealth();
    expect(data).toBeUndefined();
    expect(error?.name).toBe('ZodError');
    expect(error?.status).toBeUndefined();
  });

  it('leaves streams as they are', async () => {
    const pick = (code: string, name: string) =>
      code
        .split(/^(?=export const )/m)
        .find((part) => part.startsWith(`export const ${name} =`));
    await generate();
    const withOption = await read();
    await generate({ returnErrors: false });
    const without = await read();
    for (const name of ['watchPets', 'exportPets']) {
      expect(pick(withOption, name)).toContain('execute<');
      expect(pick(withOption, name)).toBe(pick(without, name));
    }
  });

  it('can be set for one operation', async () => {
    await generate(
      { returnErrors: false },
      { operations: { getPet: { fetch: { returnErrors: true } } } },
    );
    const { getPet, deletePet } = await load();
    stubFetch(notFound);
    expect((await getPet('1')).error).toMatchObject({ status: 404 });
    expect(await deletePet('1')).toMatchObject({ status: 404 });
  });

  it('works with the options that change the request functions', async () => {
    await generate({ useSingleArgument: true, httpClientInjection: 'factory' });
    const { getDemo } = await load<{
      getDemo: (fetchFn: typeof fetch) => Client;
    }>();
    const { getPet } = getDemo(stubFetch(notFound));
    expect((await getPet({ petId: '1' })).error).toMatchObject({ status: 404 });
    expect(
      diagnose(`import { getDemo } from './client';
export const name = async () => {
  const { data, error } = await getDemo().getPet({ petId: '1' });
  return error ? error.message : data.name;
};
`),
    ).toEqual([]);
  });

  it('works with a custom client built on fetch', async () => {
    await generate({}, {}, { client: (clients) => ({ ...clients.fetch }) });
    const { getPet } = await load();
    stubFetch(notFound);
    expect((await getPet('1')).error).toMatchObject({ status: 404 });
  });

  it.each(['react-query', 'swr', 'pinia-colada'] as const)(
    'is ignored by %s, which needs the call to throw',
    async (client) => {
      const output = { client, httpClient: 'fetch' } as const;
      await generate({}, {}, output);
      const withOption = await read();
      await generate({ returnErrors: false }, {}, output);
      expect(withOption).toBe(await read());
    },
  );

  it('is ignored by mcp, which needs the call to throw', async () => {
    const output = { client: 'mcp' } as const;
    const files = ['client.ts', 'http-client.ts'];
    const readFiles = () => Promise.all(files.map((file) => read(file)));
    await generate({}, {}, output);
    const withOption = await readFiles();
    await generate({ returnErrors: false }, {}, output);
    expect(withOption).toEqual(await readFiles());
  });

  it('is ignored by a call with a mutator', async () => {
    const mutator = {
      path: path.resolve(
        import.meta.dirname,
        '../../../tests/mutators/custom-fetch.ts',
      ),
      name: 'customFetch',
    };
    await generate({}, { mutator });
    const withOption = await read();
    await generate({ returnErrors: false }, { mutator });
    expect(withOption).toBe(await read());
  });

  it('needs the shared runtime', async () => {
    const message = /returnErrors.*runtimeImplementationStyle: 'shared'/;
    await expect(
      generate({ runtimeImplementationStyle: 'inline' }),
    ).rejects.toThrow(message);
    await expect(
      generate(
        { runtimeImplementationStyle: 'inline', returnErrors: false },
        { operations: { getPet: { fetch: { returnErrors: true } } } },
      ),
    ).rejects.toThrow(message);
  });
});
