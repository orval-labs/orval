import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  dynamicImport,
  type FetchOptions,
  type OpenApiDocument,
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

const pet = { $ref: '#/components/schemas/Pet' };
const petBody = { content: { 'application/json': { schema: pet } } };
const responses = {
  200: {
    description: 'A pet.',
    content: { 'application/json': { schema: pet } },
  },
};
const inPath = (name: string, schema: object = { type: 'string' }) => ({
  name,
  in: 'path',
  required: true,
  schema,
});
const inQuery = (name: string, required = false) => ({
  name,
  in: 'query',
  required,
  schema: { type: 'string' },
});

const spec = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '0.0.0' },
  paths: {
    '/health': { get: { operationId: 'getHealth', responses } },
    '/pets': {
      get: {
        operationId: 'listPets',
        parameters: [inQuery('limit')],
        responses,
      },
      post: { operationId: 'createPet', requestBody: petBody, responses },
    },
    '/search': {
      get: {
        operationId: 'searchPets',
        parameters: [inQuery('text', true)],
        responses,
      },
    },
    '/pets/{petId}': {
      put: {
        operationId: 'updatePet',
        parameters: [
          inPath('petId'),
          inQuery('notify'),
          {
            name: 'x-trace',
            in: 'header',
            schema: { type: 'string' },
          },
        ],
        requestBody: { ...petBody, required: true },
        responses,
      },
    },
    '/pets/{petId}/photo': {
      post: {
        operationId: 'uploadPhoto',
        parameters: [inPath('petId')],
        requestBody: {
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: { title: { type: 'string' } },
              },
            },
          },
        },
        responses,
      },
    },
    '/pets/{petId}/events': {
      get: {
        operationId: 'watchPet',
        parameters: [inPath('petId')],
        responses: {
          200: {
            description: 'The events.',
            content: { 'text/event-stream': { schema: pet } },
          },
        },
      },
    },
    '/pages/{page}/{size}': {
      get: {
        operationId: 'getPage',
        parameters: [
          inPath('page', { type: 'integer', default: 1 }),
          inPath('size', { type: 'integer', default: 20 }),
        ],
        responses,
      },
    },
    // Named like the key of the body and like a local of the function.
    '/records/{data}': {
      get: {
        operationId: 'getRecord',
        parameters: [inPath('data')],
        responses,
      },
      put: {
        operationId: 'updateRecord',
        parameters: [inPath('data')],
        requestBody: { ...petBody, required: true },
        responses,
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' } },
      },
    },
  },
} as unknown as OpenApiDocument;

type Request = (...args: unknown[]) => Promise<unknown>;
type Client = Record<string, Request>;

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(
    path.resolve(import.meta.dirname, '../../../tests/.orval-single-argument-'),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(workspace, { recursive: true, force: true });
});

/** Runs a request and returns what it passed to `fetch`. */
const capture = async (send: () => Promise<unknown>) => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ name: 'Rex' }));
  vi.stubGlobal('fetch', fetchMock);
  await send();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  return { url, init, headers: new Headers(init?.headers) };
};

/** Typechecks a file that uses the generated client. */
const diagnose = (consumer: string) =>
  typeCheck(
    { 'consumer.ts': consumer },
    {
      cwd: workspace,
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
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

describe.each(['inline', 'shared'] as const)(
  'fetch useSingleArgument with %s runtime',
  (runtimeImplementationStyle) => {
    const generate = async (
      fetch: FetchOptions = { useSingleArgument: true },
      override: OverrideOutput = {},
      output: Partial<OutputOptions> = {},
      target = spec,
    ) => {
      const options = await normalizeOptions(
        {
          input: { target },
          output: {
            target: './client.ts',
            schemas: './model',
            client: 'fetch',
            headers: true,
            ...output,
            override: {
              header: false,
              ...override,
              fetch: { runtimeImplementationStyle, ...fetch },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
    };

    const load = () => dynamicImport<Client>('./client.ts', workspace, false);
    const read = () => readFile(path.join(workspace, 'client.ts'), 'utf8');

    it('takes the path parameters, body, query and headers as one object', async () => {
      await generate();
      const { updatePet } = await load();
      const { url, init, headers } = await capture(() =>
        updatePet(
          {
            petId: '1',
            data: { name: 'Rex' },
            params: { notify: 'yes' },
            headers: { 'x-trace': '1' },
          },
          { headers: { 'x-extra': '2' } },
        ),
      );
      expect(url).toBe('/pets/1?notify=yes');
      expect(init).toMatchObject({ method: 'PUT', body: '{"name":"Rex"}' });
      expect(headers.get('x-trace')).toBe('1');
      expect(headers.get('x-extra')).toBe('2');
    });

    it('can be called without the object when nothing in it is required', async () => {
      await generate();
      const { listPets, createPet, getPage } = await load();
      expect((await capture(() => listPets())).url).toBe('/pets');
      expect((await capture(() => createPet())).init?.body).toBeUndefined();
      expect((await capture(() => getPage())).url).toBe('/pages/1/20');
      expect((await capture(() => getPage({ size: 5 }))).url).toBe(
        '/pages/1/5',
      );
    });

    it('takes only the options when there is nothing to pass', async () => {
      await generate();
      const { getHealth } = await load();
      const { init } = await capture(() => getHealth({ cache: 'no-store' }));
      expect(init).toMatchObject({ cache: 'no-store' });
      expect(await read()).not.toContain('GetHealthVariables');
    });

    it('renames a path parameter that has the key of the body', async () => {
      await generate();
      const { getRecord, updateRecord } = await load();
      expect((await capture(() => getRecord({ data: 'x' }))).url).toBe(
        '/records/x',
      );
      const { url, init } = await capture(() =>
        updateRecord({ data_: 'x', data: { name: 'Rex' } }),
      );
      expect(url).toBe('/records/x');
      expect(init?.body).toBe('{"name":"Rex"}');
    });

    it('sends a form body', async () => {
      await generate();
      const { uploadPhoto } = await load();
      const { init } = await capture(() =>
        uploadPhoto({ petId: '1', data: { title: 'Rex' } }),
      );
      const form = init?.body as FormData;
      expect(form.get('title')).toBe('Rex');
      const withoutBody = await capture(() => uploadPhoto({ petId: '1' }));
      expect(withoutBody.init?.body).toBeUndefined();
    });

    it('groups named path parameters under `pathParams`', async () => {
      await generate(undefined, { useNamedParameters: true });
      const { updateRecord, getPage } = await load();
      const { url, init } = await capture(() =>
        updateRecord({ pathParams: { data: 'x' }, data: { name: 'Rex' } }),
      );
      expect(url).toBe('/records/x');
      expect(init?.body).toBe('{"name":"Rex"}');
      expect((await capture(() => getPage())).url).toBe('/pages/1/20');
      expect(
        (await capture(() => getPage({ pathParams: { page: 3 } }))).url,
      ).toBe('/pages/3/20');
      expect(
        diagnose(`import { getPage, updateRecord } from './client';
void updateRecord({ pathParams: { data: 'x' }, data: { name: 'Rex' } });
void getPage();
void getPage({ pathParams: { page: 3 } });
`),
      ).toEqual([]);
    });

    it('keeps a named default that looks like its type annotation', async () => {
      const value = 'a: GetPagePathParameters';
      await generate(undefined, { useNamedParameters: true }, {}, {
        ...spec,
        paths: {
          '/pages/{page}': {
            get: {
              operationId: 'getPage',
              parameters: [inPath('page', { type: 'string', default: value })],
              responses,
            },
          },
        },
      } as unknown as OpenApiDocument);
      const { getPage } = await load();
      expect((await capture(() => getPage())).url).toBe(`/pages/${value}`);
    });

    it('exports the type of the object', async () => {
      await generate();
      expect(
        diagnose(`import {
  createPet, getHealth, getPage, getRecord, listPets, searchPets, updatePet, updateRecord, uploadPhoto, watchPet,
  type CreatePetVariables, type GetPageVariables, type GetRecordVariables, type ListPetsVariables,
  type SearchPetsVariables, type UpdatePetVariables, type UpdateRecordVariables, type WatchPetVariables,
} from './client';
import type { ListPetsParams, Pet, SearchPetsParams, UpdatePetHeaders, UpdatePetParams } from './model';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_?: T) => {};
assert<Equal<ListPetsVariables, { params?: ListPetsParams }>>();
assert<Equal<SearchPetsVariables, { params: SearchPetsParams }>>();
assert<Equal<CreatePetVariables, { data?: Pet }>>();
assert<Equal<UpdatePetVariables, { petId: string; data: Pet; params?: UpdatePetParams; headers?: UpdatePetHeaders }>>();
assert<Equal<GetPageVariables, { page?: number; size?: number }>>();
assert<Equal<GetRecordVariables, { data: string }>>();
assert<Equal<UpdateRecordVariables, { data_: string; data: Pet }>>();
assert<Equal<WatchPetVariables, { petId: string }>>();
void listPets();
void createPet();
void getPage();
void getHealth({ cache: 'no-store' });
void uploadPhoto({ petId: '1' });
void watchPet({ petId: '1' });
void getRecord({ data: 'x' });
void updateRecord({ data_: 'x', data: { name: 'Rex' } });
void updatePet({ petId: '1', data: { name: 'Rex' } }, { cache: 'no-store' });
// @ts-expect-error The query is required.
void searchPets();
// @ts-expect-error The body is required.
void updatePet({ petId: '1' });
// @ts-expect-error The arguments are not positional.
void updatePet('1', { name: 'Rex' });
`),
      ).toEqual([]);
    });

    it.each([
      ['a component', { ListPetsVariables: { type: 'string' } }],
      [
        'a property of a component',
        {
          ListPets: {
            type: 'object',
            properties: { variables: { type: 'string', enum: ['a', 'b'] } },
          },
        },
      ],
    ])('numbers the type past the type of %s', async (_, schemas) => {
      const [name] = Object.keys(schemas);
      const schema = { $ref: `#/components/schemas/${name}` };
      await generate(undefined, {}, { schemas: undefined }, {
        ...spec,
        paths: {
          '/pets': {
            get: {
              operationId: 'listPets',
              parameters: [inQuery('limit')],
              responses: {
                200: {
                  description: 'The pets.',
                  content: { 'application/json': { schema } },
                },
              },
            },
          },
        },
        components: { schemas },
      } as unknown as OpenApiDocument);
      expect(
        diagnose(`import { listPets, type ListPetsVariables2 } from './client';
const variables: ListPetsVariables2 = { params: { limit: '1' } };
void listPets(variables);
`),
      ).toEqual([]);
    });

    it('marks the keys readonly with `useReadonly`', async () => {
      await generate(undefined, { useReadonly: true });
      expect(
        diagnose(`import type { UpdatePetVariables } from './client';
export const change = (variables: UpdatePetVariables) => {
  // @ts-expect-error The keys are readonly.
  variables.petId = '2';
};
`),
      ).toEqual([]);
    });

    it('passes the request on to a custom mutator', async () => {
      await writeFile(
        path.join(workspace, 'mutator.ts'),
        `export const customFetch = async <T>(url: string, options?: RequestInit): Promise<T> => {
  const res = await fetch(\`https://api.test\${url}\`, options);
  return { data: await res.json(), status: res.status, headers: res.headers } as T;
};
`,
      );
      await generate(undefined, {
        mutator: { path: './mutator.ts', name: 'customFetch' },
      });
      const { updatePet } = await load();
      const { url, init } = await capture(() =>
        updatePet({ petId: '1', data: { name: 'Rex' } }),
      );
      expect(url).toBe('https://api.test/pets/1');
      expect(init?.body).toBe('{"name":"Rex"}');
      expect(
        diagnose(`import { updatePet } from './client';
void updatePet({ petId: '1', data: { name: 'Rex' } });
`),
      ).toEqual([]);
    });

    it('keeps the types outside of the factory', async () => {
      await generate({
        useSingleArgument: true,
        httpClientInjection: 'factory',
      });
      expect(
        diagnose(`import { getDemo, type UpdatePetVariables } from './client';
const variables: UpdatePetVariables = { petId: '1', data: { name: 'Rex' } };
void getDemo().updatePet(variables);
`),
      ).toEqual([]);
    });

    it('can be set for one operation', async () => {
      await generate(
        {},
        {
          operations: { updatePet: { fetch: { useSingleArgument: true } } },
        },
      );
      const { getRecord, updatePet } = await load();
      expect((await capture(() => getRecord('x'))).url).toBe('/records/x');
      const { url } = await capture(() =>
        updatePet({ petId: '1', data: { name: 'Rex' } }),
      );
      expect(url).toBe('/pets/1');
    });

    it('can be turned off for one operation', async () => {
      await generate(undefined, {
        operations: { getRecord: { fetch: { useSingleArgument: false } } },
      });
      const { getRecord, updatePet } = await load();
      expect((await capture(() => getRecord('x'))).url).toBe('/records/x');
      const { url } = await capture(() =>
        updatePet({ petId: '1', data: { name: 'Rex' } }),
      );
      expect(url).toBe('/pets/1');
    });

    it('keeps separate arguments by default', async () => {
      await generate({});
      const { updatePet } = await load();
      const { url, init } = await capture(() =>
        updatePet('1', { name: 'Rex' }, { notify: 'yes' }),
      );
      expect(url).toBe('/pets/1?notify=yes');
      expect(init?.body).toBe('{"name":"Rex"}');
      expect(await read()).not.toContain('Variables');
    });

    it('works with a custom client built on fetch', async () => {
      await generate(
        undefined,
        {},
        { client: ({ fetch }) => ({ ...fetch }), httpClient: 'fetch' },
      );
      const { updatePet } = await load();
      const { url, init } = await capture(() =>
        updatePet({ petId: '1', data: { name: 'Rex' } }),
      );
      expect(url).toBe('/pets/1');
      expect(init?.body).toBe('{"name":"Rex"}');
    });

    // These clients call the request functions with separate arguments.
    it.each(['react-query', 'swr', 'pinia-colada', 'mcp'] as const)(
      'is ignored by %s and by a custom client built on it',
      async (name) => {
        const { '/pets/{petId}': petPath } = spec.paths ?? {};
        const clients: OutputOptions['client'][] = [
          name,
          (builders) => builders[name],
        ];
        for (const client of clients) {
          await generate(
            undefined,
            {},
            { client, httpClient: 'fetch' },
            { ...spec, paths: { '/pets/{petId}': petPath } },
          );
          const file = name === 'mcp' ? 'http-client.ts' : 'client.ts';
          expect(await readFile(path.join(workspace, file), 'utf8')).toMatch(
            /\bupdatePet = (async )?\(\s*petId: string,/,
          );
        }
      },
    );
  },
);

it('returns a function with one object from a hook mutator', async () => {
  await writeFile(
    path.join(workspace, 'hook.ts'),
    `export const useCustomFetch = () => async <T>(url: string, options?: RequestInit): Promise<T> => {
  const res = await fetch(url, options);
  return { data: await res.json(), status: res.status, headers: res.headers } as T;
};
`,
  );
  const options = await normalizeOptions(
    {
      input: { target: spec },
      output: {
        target: './client.ts',
        schemas: './model',
        client: 'fetch',
        override: {
          mutator: { path: './hook.ts', name: 'useCustomFetch' },
          fetch: { useSingleArgument: true },
        },
      },
    },
    workspace,
  );
  await generateSpec(workspace, options);
  const { useUpdateRecordHook } = await dynamicImport<
    Record<string, () => Request>
  >('./client.ts', workspace, false);
  const { url, init } = await capture(() =>
    useUpdateRecordHook()({ data_: 'x', data: { name: 'Rex' } }),
  );
  expect(url).toBe('/records/x');
  expect(init?.body).toBe('{"name":"Rex"}');
  expect(
    diagnose(`import { useGetPageHook, useUpdatePetHook } from './client';
void useUpdatePetHook()({ petId: '1', data: { name: 'Rex' } }, { method: 'PUT' });
void useGetPageHook()();
// @ts-expect-error the path parameter is required
void useUpdatePetHook()({ data: { name: 'Rex' } });
`),
  ).toEqual([]);
});
