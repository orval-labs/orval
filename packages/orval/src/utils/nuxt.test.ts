import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { MutatorOperation, OutputOptions } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { generateSpec } from '../generate-spec';
import { fetchSource, projectFolder, withNuxtDefaults } from './nuxt';
import { normalizeOptions } from './options';

const mutator = { path: '/build/orval/fetch.ts', name: 'useApiFetch' };

const resolve = (
  output: OutputOptions,
  operation: Partial<MutatorOperation> = {},
) => {
  const { output: result } = withNuxtDefaults(
    { input: 'spec.yaml', output },
    '/app/gen',
    mutator.path,
  );
  if (typeof result !== 'object') throw new Error('output not normalized');
  return {
    output: result,
    mutator: result.override?.mutatorForOperation?.({
      operationId: 'getPet',
      verb: 'get',
      path: '/pets',
      tags: ['pets'],
      responses: {
        200: { description: '', content: { 'application/json': {} } },
      },
      ...operation,
    } as MutatorOperation),
  };
};

describe('withNuxtDefaults', () => {
  it.each(['vue-query', 'pinia-colada'] as const)(
    'defaults the target and routes %s through useApiFetch',
    (client) => {
      const { output, mutator: used } = resolve({ client });
      expect(output.target).toBe('/app/gen');
      expect(used).toEqual(mutator);
      expect(output.override?.fetch?.includeHttpResponseReturnType).toBe(false);
    },
  );

  it('adds no target to schemas without a client', () => {
    const schemas = { path: './model.ts', mode: 'single' as const };
    expect(resolve({ schemas }).output.target).toBeUndefined();
    expect(resolve({ schemas, client: 'fetch' }).output.target).toBe(
      '/app/gen',
    );
    expect(resolve({}).output.target).toBe('/app/gen');
  });

  it.each([
    ['vue-query', 'axios'],
    ['vue-query', 'ky'],
    ['pinia-colada', 'axios'],
    ['pinia-colada', 'ky'],
  ] as const)('leaves %s on %s alone', (client, httpClient) => {
    const { output } = resolve({ client, httpClient });
    expect(output.override).toBeUndefined();
  });

  it('keeps the default fetch for event streams with media type parameters', () => {
    const { mutator: used } = resolve(
      { client: 'vue-query' },
      {
        responses: {
          200: {
            description: '',
            content: { 'Text/Event-Stream; charset=utf-8': {} },
          },
          204: { description: '' },
        },
      },
    );
    expect(used).toBeUndefined();
  });

  it('ignores event streams on error responses', () => {
    const { mutator: used } = resolve(
      { client: 'vue-query' },
      {
        responses: {
          200: { description: '', content: { 'application/json': {} } },
          500: { description: '', content: { 'text/event-stream': {} } },
        },
      },
    );
    expect(used).toEqual(mutator);
  });

  it('keeps the transport when success responses mix SSE and JSON', () => {
    const { mutator: used } = resolve(
      { client: 'vue-query' },
      {
        responses: {
          200: { description: '', content: { 'application/json': {} } },
          201: { description: '', content: { 'text/event-stream': {} } },
          204: { description: '' },
        },
      },
    );
    expect(used).toEqual(mutator);
  });

  it('applies contentType filters before classifying streams', () => {
    const responses = {
      200: { description: '', content: { 'text/event-stream': {} } },
      201: { description: '', content: { 'application/json': {} } },
    };
    const sseOnly = { contentType: { include: ['text/event-stream'] } };
    expect(
      resolve({ client: 'vue-query', override: sseOnly }, { responses })
        .mutator,
    ).toBeUndefined();
    expect(resolve({ client: 'vue-query' }, { responses }).mutator).toEqual(
      mutator,
    );
  });

  it('keeps the default fetch for ndjson streams', () => {
    const { mutator: used } = resolve(
      { client: 'vue-query' },
      {
        responses: {
          200: { description: '', content: { 'application/x-ndjson': {} } },
        },
      },
    );
    expect(used).toBeUndefined();
  });

  it('ignores ndjson on error responses', () => {
    const { mutator: used } = resolve(
      { client: 'vue-query' },
      {
        responses: {
          200: { description: '', content: { 'application/json': {} } },
          500: { description: '', content: { 'application/ndjson': {} } },
        },
      },
    );
    expect(used).toEqual(mutator);
  });

  it('keeps the default fetch for an ndjson default response', () => {
    const { mutator: used } = resolve(
      { client: 'vue-query' },
      {
        responses: {
          default: { description: '', content: { 'application/ndjson': {} } },
        },
      },
    );
    expect(used).toBeUndefined();
  });

  it('honors operation and tag includeHttpResponseReturnType', () => {
    const full = { fetch: { includeHttpResponseReturnType: true } };
    expect(
      resolve({
        client: 'vue-query',
        override: { operations: { getPet: full } },
      }).mutator,
    ).toBeUndefined();
    expect(
      resolve({ client: 'vue-query', override: { tags: { pets: full } } })
        .mutator,
    ).toBeUndefined();
    expect(
      resolve({
        client: 'vue-query',
        override: {
          tags: { pets: full },
          operations: {
            getPet: { fetch: { includeHttpResponseReturnType: false } },
          },
        },
      }).mutator,
    ).toEqual(mutator);
  });

  it.each([
    { runtimeValidation: true },
    { runtimeValidation: { strategy: 'both' as const } },
    { jsonReviver: { path: './reviver.ts', name: 'reviver' } },
    { useRuntimeFetcher: true },
  ])('keeps the default fetch for pinia-colada with %o', (fetch) => {
    const client = 'pinia-colada';
    expect(resolve({ client, override: { fetch } }).mutator).toBeUndefined();
    expect(
      resolve({ client, override: { operations: { getPet: { fetch } } } })
        .mutator,
    ).toBeUndefined();
  });

  it.each([
    [undefined, undefined],
    [false, mutator],
  ])(
    'resolves an operation or tag runtimeValidation of %s over a global true',
    (runtimeValidation, expected) => {
      const entry = { fetch: { runtimeValidation } };
      for (const levels of [
        { operations: { getPet: entry } },
        { tags: { pets: entry } },
      ]) {
        const { mutator: used } = resolve({
          client: 'pinia-colada',
          override: { fetch: { runtimeValidation: true }, ...levels },
        });
        expect(used).toEqual(expected);
      }
    },
  );

  it('uses useApiFetch for pinia-colada with validation turned off', () => {
    const { mutator: used } = resolve({
      client: 'pinia-colada',
      override: { fetch: { runtimeValidation: false } },
    });
    expect(used).toEqual(mutator);
  });

  it('leaves the shared runtime and own mutators alone', () => {
    for (const override of [
      { fetch: { runtimeImplementationStyle: 'shared' as const } },
      { mutator: { path: './fetch.ts', name: 'customFetch' } },
      { fetch: { includeHttpResponseReturnType: true } },
    ]) {
      const { output } = resolve({ client: 'vue-query', override });
      expect(output.override).toEqual(override);
    }
  });
});

describe('fetchSource', () => {
  it.each(['vue-query', 'pinia-colada'] as const)(
    'keeps lockedRequestOptions with %s',
    async (client) => {
      const workspace = await mkdtemp(
        path.join(import.meta.dirname, '.orval-nuxt-'),
      );
      try {
        const fetchPath = path.join(workspace, 'fetch.ts');
        await writeFile(fetchPath, fetchSource);
        const options = await normalizeOptions(
          withNuxtDefaults(
            {
              input: path.resolve(
                import.meta.dirname,
                '../../../../samples/pinia-colada/openapi.json',
              ),
              output: {
                client,
                override: { lockedRequestOptions: { cache: 'no-store' } },
              },
            },
            './client.ts',
            fetchPath,
          ),
          workspace,
        );
        await generateSpec(workspace, options);
        const source = await readFile(
          path.join(workspace, 'client.ts'),
          'utf8',
        );
        expect(source).toContain('useApiFetch()');
        expect(source).toMatch(/cache: ['"`]no-store['"`]/);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('projectFolder', () => {
  it('keeps plain names and makes the others safe folder names', () => {
    expect(projectFolder('pets')).toBe('pets');
    expect(projectFolder('api_v1-beta')).toBe('api_v1-beta');
    expect(projectFolder('account.v1')).toBe('account-v1');
    expect(projectFolder('../outside')).toBe('---outside');
    expect(projectFolder('a/b:c')).toBe('a-b-c');
  });
});
