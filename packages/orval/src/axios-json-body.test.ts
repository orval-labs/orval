import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import type {
  NormalizedOverrideOutput,
  OpenApiDocument,
  OpenApiSchemaObject,
  OutputClient,
} from '@orval/core';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const pet: OpenApiSchemaObject = {
  type: 'object',
  properties: { name: { type: 'string' } },
};
const schemas: Record<string, OpenApiSchemaObject> = {
  Count: { type: 'number' },
  Flag: { type: 'boolean' },
  Text: { type: 'string' },
  NullableText: { type: ['string', 'null'] },
  Name: { $ref: '#/components/schemas/PetName' },
  // Generates a value named `JSON`, which shadows the global.
  Format: { $ref: '#/components/schemas/J_S_O_N' },
  Status: { enum: ['open', 'closed'] },
  Day: { type: 'string', format: 'date' },
  Pet: { $ref: '#/components/schemas/Pet' },
  Pets: { type: 'array', items: { $ref: '#/components/schemas/Pet' } },
  PetOrText: {
    oneOf: [{ $ref: '#/components/schemas/Pet' }, { type: 'string' }],
  },
  NullablePet: {
    anyOf: [{ $ref: '#/components/schemas/Pet' }, { type: 'null' }],
  },
  FileEnum: { type: 'string', format: 'binary', enum: ['Rex'] },
  FileEnumOrPet: {
    anyOf: [
      { type: 'string', format: 'binary', enum: ['Rex'] },
      { $ref: '#/components/schemas/Pet' },
    ],
  },
  NullableFile: { type: ['string', 'null'], format: 'binary' },
  NullableVisit: {
    anyOf: [
      {
        type: 'object',
        properties: { day: { type: 'string', format: 'date' } },
      },
      { type: 'null' },
    ],
  },
  Any: {},
};
const verbs = ['post', 'put', 'patch', 'delete', 'query'];

const operation = (
  operationId: string,
  schema: OpenApiSchemaObject,
  { contentType = 'application/json', required = true } = {},
) => ({
  operationId,
  requestBody: { required, content: { [contentType]: { schema } } },
  responses: { 200: { description: 'OK' } },
});

const spec = {
  openapi: '3.2.0',
  info: { title: 'JSON bodies', version: '1' },
  paths: {
    ...Object.fromEntries(
      Object.entries(schemas).map(([name, schema]) => [
        `/${name}`,
        Object.fromEntries(
          verbs.map((verb) => [verb, operation(`${verb}${name}`, schema)]),
        ),
      ]),
    ),
    '/optional': {
      post: operation('postOptional', { type: 'string' }, { required: false }),
      delete: operation(
        'deleteOptional',
        { type: 'string' },
        { required: false },
      ),
    },
    '/vendor': {
      post: operation(
        'postVendor',
        { type: ['string', 'number', 'null'] },
        { contentType: 'application/vnd.pet+json' },
      ),
      put: operation(
        'putVendor',
        { anyOf: [pet, { type: 'null' }] },
        { contentType: 'application/vnd.pet+json' },
      ),
    },
    '/plain': {
      post: operation(
        'postPlain',
        { type: 'string' },
        { contentType: 'text/plain' },
      ),
    },
    '/header': {
      post: {
        ...operation('postHeader', { type: 'string' }),
        parameters: [
          { name: 'content-type', in: 'header', schema: { type: 'string' } },
        ],
      },
    },
    // The generated local for the body is `postLocalBodyJson` too.
    '/local/{postLocalBodyJson}': {
      post: {
        ...operation('postLocal', {}),
        parameters: [
          {
            name: 'postLocalBodyJson',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
      },
    },
  },
  components: {
    schemas: {
      Pet: pet,
      PetName: { type: 'string' },
      J_S_O_N: { type: 'string', enum: ['pretty', 'compact'] },
    },
  },
} as unknown as OpenApiDocument;

type Send = (...args: unknown[]) => Promise<{
  data: { method: string; contentType?: string; body: string };
}>;

const form = 'application/x-www-form-urlencoded';

// The packages that the generated clients import are installed for `tests`.
const testsDirectory = path.resolve(import.meta.dirname, '../../../tests');

let server: http.Server;
let config: { baseURL: string };
const workspaces: string[] = [];

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          method: request.method,
          contentType: request.headers['content-type'],
          body: Buffer.concat(chunks).toString(),
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  config = {
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await Promise.all(
    workspaces.map((workspace) => rm(workspace, { recursive: true })),
  );
});

const generate = async (
  client: `${OutputClient}`,
  override: Partial<NormalizedOverrideOutput> = {},
) => {
  const workspace = await mkdtemp(path.join(testsDirectory, '.orval-body-'));
  workspaces.push(workspace);
  await generateSpec(
    workspace,
    await normalizeOptions(
      {
        input: { target: spec },
        output: {
          target: './client.ts',
          client,
          httpClient: 'axios',
          headers: true,
          override: { header: false, ...override } as never,
        },
      },
      workspace,
    ),
  );
  const file = path.join(workspace, 'client.ts');
  return {
    workspace,
    source: await readFile(file, 'utf8'),
    api: (await import(/* @vite-ignore */ file)) as Record<string, Send>,
  };
};

const cases: [name: string, value: unknown][] = [
  ['Count', 42],
  ['Count', 0],
  ['Flag', true],
  ['Flag', false],
  ['Text', 'Rex'],
  ['Text', ''],
  ['Text', '42'],
  ['Text', 'true'],
  ['Text', 'null'],
  ['NullableText', 'null'],
  ['NullableText', null],
  ['Name', '42'],
  ['Format', 'pretty'],
  ['Status', 'open'],
  ['FileEnum', 'Rex'],
  ['Pet', { name: 'Rex' }],
  ['Pets', [{ name: 'Rex' }]],
  ['PetOrText', { name: 'Rex' }],
  ['PetOrText', '42'],
  ['NullablePet', { name: 'Rex' }],
  ['NullablePet', null],
  ['NullableFile', null],
  ['Any', '42'],
  ['Any', 42],
  ['Any', null],
  ['Any', { name: 'Rex' }],
];

describe.each(['axios-functions', 'react-query', 'swr'] as const)(
  'JSON request bodies of %s on Axios',
  (client) => {
    let generated: Awaited<ReturnType<typeof generate>>;
    beforeAll(async () => {
      generated = await generate(client);
    });

    it.each(verbs.flatMap((verb) => cases.map((item) => [verb, ...item])))(
      '%s %s sends %j as JSON',
      async (verb, name, value) => {
        const { data } = await generated.api[
          `${verb as string}${name as string}`
        ](value, config);
        expect(data).toEqual({
          method: (verb as string).toUpperCase(),
          contentType: 'application/json',
          body: JSON.stringify(value),
        });
      },
    );

    it('sends no JSON Content-Type for an omitted optional body', async () => {
      const omitted = await generated.api.deleteOptional(undefined, config);
      expect(omitted.data).toEqual({ method: 'DELETE', body: '' });
      const post = await generated.api.postOptional(undefined, config);
      expect(post.data).toMatchObject({ contentType: form, body: '' });
      for (const name of ['postOptional', 'deleteOptional']) {
        const { data } = await generated.api[name]('42', config);
        expect(data).toMatchObject({
          contentType: 'application/json',
          body: '"42"',
        });
      }
    });

    it('leaves an object that is not JSON to Axios', async () => {
      const formData = new FormData();
      formData.append('name', 'Rex');
      const { postAny, deleteAny } = generated.api;

      const multipart = await postAny(formData, config);
      expect(multipart.data.contentType).toMatch(/^multipart\/form-data; /);
      expect(multipart.data.body).toContain('name="name"');

      const search = await postAny(new URLSearchParams({ a: '1' }), config);
      expect(search.data).toMatchObject({
        contentType: `${form};charset=utf-8`,
        body: 'a=1',
      });

      const bytes = new TextEncoder().encode('Rex');
      const posted = await postAny(bytes, config);
      expect(posted.data).toMatchObject({ contentType: form, body: 'Rex' });

      const { postFileEnumOrPet } = generated.api;
      const blob = await postFileEnumOrPet(new Blob(['Rex']), config);
      expect(blob.data.body).toBe('Rex');

      const deleted = await deleteAny(bytes, config);
      expect(deleted.data).toEqual({ method: 'DELETE', body: 'Rex' });
    });

    it('names the serialized body apart from the parameters', async () => {
      const { data } = await generated.api.postLocal('id', '42', config);
      expect(data.body).toBe('"42"');
    });

    it('serializes the scalars of a +json body', async () => {
      const { postVendor, putVendor } = generated.api;
      for (const [send, value] of [
        [postVendor, 'Rex'],
        [postVendor, '42'],
        [postVendor, 42],
        [postVendor, null],
        [putVendor, { name: 'Rex' }],
        [putVendor, null],
      ] as const) {
        const { data } = await send(value, config);
        expect(data).toMatchObject({
          contentType: 'application/vnd.pet+json',
          body: JSON.stringify(value),
        });
      }
    });

    it('sends a text/plain string as it is', async () => {
      const { data } = await generated.api.postPlain('42', config);
      expect(data).toMatchObject({ contentType: 'text/plain', body: '42' });
    });

    it.each(['content-type', 'Content-Type'])(
      "lets the caller's %s win",
      async (name) => {
        const contentType = 'application/json; charset=utf-8';
        const headers = { [name]: contentType };
        const { postText, postHeader } = generated.api;
        for (const response of [
          await postText('42', { ...config, headers }),
          await postHeader('42', undefined, { ...config, headers }),
          await postHeader(
            '42',
            { 'content-type': 'application/json; from=parameter' },
            { ...config, headers },
          ),
        ]) {
          expect(response.data).toMatchObject({ contentType, body: '"42"' });
        }
        const declared = await postHeader(
          '42',
          { 'content-type': contentType },
          config,
        );
        expect(declared.data).toMatchObject({ contentType, body: '"42"' });
      },
    );

    it('compiles', () => {
      expect(generated.source).toContain('export const JSON = ');
      expect(
        typeCheck(
          { 'client.ts': undefined },
          {
            cwd: generated.workspace,
            compilerOptions: {
              strict: true,
              skipLibCheck: true,
              types: [],
              lib: ['ES2022', 'DOM'],
              module: 'ESNext',
              moduleResolution: 'Bundler',
              target: 'ES2022',
            },
          },
        ),
      ).toEqual([]);
    });
  },
);

it('serializes what useDatesTransform makes of a body, and converts it once', async () => {
  const { api, source } = await generate('react-query', {
    useDates: true,
    useDatesTransform: true,
  });
  const day = new Date('2026-07-01');
  for (const [name, value, body] of [
    ['postDay', day, '"2026-07-01"'],
    ['postNullableVisit', { day }, '{"day":"2026-07-01"}'],
    ['postNullableVisit', null, 'null'],
  ] as const) {
    const { data } = await api[name](value, config);
    expect(data).toMatchObject({ contentType: 'application/json', body });
  }
  expect(source.match(/\w+\(postNullableVisitBody\)/g)).toHaveLength(1);
});

it('leaves the serialization to a mutator', async () => {
  const { source } = await generate('axios-functions', {
    mutator: { path: '../mutators/custom-instance.ts', name: 'customInstance' },
  } as never);
  expect(source).toContain('data: postTextBody');
  expect(source).not.toContain('JSON.stringify');
});
