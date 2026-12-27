import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { OpenApiDocument, OutputOptions } from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const json = (name: string) => ({
  description: name,
  content: {
    'application/json': { schema: { $ref: `#/components/schemas/${name}` } },
  },
});

// The schemas are named like the types the generated code uses from ky.
const spec: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'Pets', version: '1.0.0' },
  paths: {
    '/pets': {
      get: {
        operationId: 'getPet',
        responses: { 200: json('Options'), 404: json('HTTPError') },
      },
      post: {
        operationId: 'createPet',
        requestBody: json('Options'),
        responses: { 200: json('Options'), 404: json('HTTPError') },
      },
    },
  },
  components: {
    schemas: {
      Options: { type: 'object', properties: { name: { type: 'string' } } },
      HTTPError: { type: 'object', properties: { code: { type: 'integer' } } },
    },
  },
};

const eventSpec: OpenApiDocument = {
  ...spec,
  paths: {
    '/events': {
      get: {
        operationId: 'getEvents',
        responses: {
          200: {
            description: 'Events',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
        },
      },
    },
  },
};

const mutator = { path: './custom-ky.ts', name: 'customKy' };

describe('httpClient: ky', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'orval-ky-'));
    await writeFile(
      path.join(workspace, 'custom-ky.ts'),
      'export const customKy = async <T>(url: string, options?: RequestInit): Promise<T> => (await fetch(url, options)) as T;\n',
    );
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const generate = async (output: OutputOptions, input = spec) => {
    const options = await normalizeOptions(
      {
        input: { target: input },
        output: { target: './client.ts', httpClient: 'ky', ...output },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    return readFile(path.join(workspace, 'client.ts'), 'utf8');
  };

  it('returns the success types only, and declares just what the file uses', async () => {
    const source = await generate({ client: 'fetch' });

    expect(source).toMatch(/^import ky\b.* from 'ky'/m);
    expect(source).toContain(
      "type KyRequestOptions = import('ky').Options & { json?: never; throwHttpErrors?: never };",
    );
    expect(source).not.toContain('KyRequestError');
    expect(source).toContain('Promise<getPetResponseSuccess>');
    expect(source).toContain('Promise<createPetResponseSuccess>');
    expect(source).not.toMatch(/\bfetch\(/);
  });

  it.each([
    'react-query',
    'vue-query',
    'svelte-query',
    'solid-query',
    'swr',
  ] as const)(
    'types the errors of %s hooks as thrown by ky',
    async (client) => {
      const source = await generate({ client });

      expect(source.match(/^type KyRequestError<T> =/gm)).toHaveLength(1);
      expect(source).toContain('KyRequestError<HTTPError>');
      expect(source).toContain('ky?: KyRequestOptions');
      expect(source).toContain('await ky(');
      expect(source).not.toMatch(/\bfetch\(|fetchOptions|axios/);
    },
  );

  it('renames parameters called ky, but only where ky is called', async () => {
    const input: OpenApiDocument = {
      ...spec,
      paths: {
        '/pets/{ky}': {
          get: {
            operationId: 'getPet',
            parameters: [
              { name: 'ky', in: 'path', required: true, schema: {} },
            ],
            responses: { 200: json('Options') },
          },
        },
        '/pets': {
          post: {
            operationId: 'createPet',
            requestBody: {
              ...json('Options'),
              'x-codegen-request-body-name': 'ky',
            },
            responses: { 200: json('Options') },
          },
        },
      },
    };

    const source = await generate({ client: 'fetch' }, input);
    expect(source).toContain('await ky(getGetPetUrl(_ky)');
    expect(source).toContain('body: JSON.stringify(_ky)');

    const withFetch = await generate(
      { client: 'fetch', httpClient: 'fetch' },
      input,
    );
    expect(withFetch).toContain('await fetch(getGetPetUrl(ky)');
    expect(withFetch).not.toContain('_ky');
  });

  it('renames an operation called ky, but not with another httpClient', async () => {
    const input: OpenApiDocument = {
      ...spec,
      paths: {
        '/ky': {
          get: { operationId: 'ky', responses: { 200: json('Options') } },
        },
      },
    };

    const source = await generate({ client: 'fetch' }, input);
    expect(source).toContain('export const ky2 = async');
    expect(source).not.toMatch(/export const ky\b/);
    expect(source).toContain('await ky(');

    const withFetch = await generate(
      { client: 'fetch', httpClient: 'fetch' },
      input,
    );
    expect(withFetch).toContain('export const ky = async');

    const withMutator = await generate(
      { client: 'fetch', override: { mutator } },
      input,
    );
    expect(withMutator).toContain('export const ky = async');
  });

  it('imports nothing from ky when a mutator issues every request', async () => {
    const source = await generate({
      client: 'react-query',
      override: { mutator },
    });

    expect(source).not.toContain("from 'ky'");
    expect(source).toContain('customKy<getPetResponseSuccess>(');
  });

  it('keeps ky for the operations without a mutator', async () => {
    const source = await generate({
      client: 'fetch',
      override: { operations: { getPet: { mutator } } },
    });

    expect(source).toContain('customKy<getPetResponseSuccess>(');
    expect(source).toContain('await ky(getCreatePetUrl()');
  });

  it('rejects an event stream, unless a mutator issues the request', async () => {
    await expect(generate({ client: 'fetch' }, eventSpec)).rejects.toThrow(
      "`httpClient: 'ky'` does not support the event stream of `getEvents`",
    );

    await expect(
      generate({ client: 'fetch', override: { mutator } }, eventSpec),
    ).resolves.toContain('customKy');
  });
});
