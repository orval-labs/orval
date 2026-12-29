import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import type {
  OpenApiDocument,
  OpenApiOperationObject,
  OutputOptions,
} from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const operation = (
  operationId: string,
  tag: string,
  options: Partial<OpenApiOperationObject> = {},
): OpenApiOperationObject => ({
  operationId,
  tags: [tag],
  responses: {
    '200': {
      description: 'ok',
      content: {
        'application/json': {
          schema: { type: 'object', properties: { name: { type: 'string' } } },
        },
      },
    },
  },
  ...options,
});

const spec = (paths: OpenApiDocument['paths']): OpenApiDocument => ({
  openapi: '3.1.0',
  info: { title: 'Imports', version: '1.0.0' },
  paths,
});

describe('generated files compile with noUnusedLocals', () => {
  let workspace: string;

  beforeEach(async () => {
    // Inside `tests`, where the generated imports resolve.
    workspace = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-imports-'),
    );
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** Generates the client and returns the code of each file by its path. */
  const generate = async (target: OpenApiDocument, output: OutputOptions) => {
    await generateSpec(
      workspace,
      await normalizeOptions(
        { input: { target }, output: { target: './out/api.ts', ...output } },
        workspace,
      ),
    );
    const names = await readdir(path.join(workspace, 'out'), {
      recursive: true,
    });
    const files = names
      .filter((name) => name.endsWith('.ts'))
      .map((name) => path.join('out', name));
    return Object.fromEntries(
      await Promise.all(
        files.map(async (file) => [
          file,
          await readFile(path.join(workspace, file), 'utf8'),
        ]),
      ),
    ) as Record<string, string>;
  };

  const check = (files: Record<string, string>) =>
    typeCheck(files, {
      cwd: workspace,
      compilerOptions: {
        strict: true,
        noUnusedLocals: true,
        skipLibCheck: true,
        types: ['node'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
        allowSyntheticDefaultImports: true,
        experimentalDecorators: true,
      },
    });

  describe('Angular names only in a URL or a comment', () => {
    const summary = 'Calls inject, unlike httpResource. Takes no HttpParams';
    const target = spec({
      '/httpResource/ResourceParamsContext': {
        put: operation('updateThing', 'writes', { summary }),
      },
      '/inject/HttpParams/ResourceParamsContext': {
        get: operation('getThing', 'reads', { summary }),
      },
    });
    const overrides = {
      'no override': {},
      'a read as HttpClient': {
        operations: {
          getThing: { angular: { retrievalClient: 'httpClient' } },
        },
      },
      'a write as httpResource': {
        operations: {
          updateThing: { angular: { retrievalClient: 'httpResource' } },
        },
      },
      'a tag as HttpClient': {
        tags: { reads: { angular: { retrievalClient: 'httpClient' } } },
      },
    } satisfies Record<string, OutputOptions['override']>;

    it.each(
      (['httpResource', 'both'] as const).flatMap((retrievalClient) =>
        (['single', 'split', 'tags', 'tags-split'] as const).flatMap((mode) =>
          Object.entries(overrides).map(([name, override]) => ({
            retrievalClient,
            mode,
            name,
            override,
          })),
        ),
      ),
    )(
      '$retrievalClient in $mode mode with $name',
      async ({ retrievalClient, mode, override }) => {
        const files = await generate(target, {
          client: 'angular',
          mode,
          override: { ...override, angular: { retrievalClient } },
        });

        expect(check(files)).toEqual([]);
      },
    );
  });

  describe('HttpHeaders and HttpResponse only in a URL or a comment', () => {
    const summary = 'Makes new HttpHeaders and an AngularHttpResponse';
    const target = spec({
      '/HttpHeaders/AngularHttpResponse': {
        get: operation('getThing', 'things', { summary }),
        put: operation('updateThing', 'things', { summary }),
      },
    });

    it.each(
      (['httpClient', 'httpResource', 'both'] as const).flatMap(
        (retrievalClient) =>
          [true, false].map((requestOptions) => ({
            retrievalClient,
            requestOptions,
          })),
      ),
    )(
      '$retrievalClient with requestOptions $requestOptions',
      async ({ retrievalClient, requestOptions }) => {
        const files = await generate(target, {
          client: 'angular',
          mode: 'split',
          override: {
            requestOptions: requestOptions ? undefined : false,
            angular: { retrievalClient },
          },
        });

        expect(check(files)).toEqual([]);
      },
    );
  });

  it.each(['httpResource', 'both'] as const)(
    '%s with a non-null assertion before a division in an encoder',
    async (retrievalClient) => {
      const files = await generate(
        spec({
          '/items/{id}/more': {
            get: operation('getItem', 'items', {
              parameters: [
                {
                  name: 'id',
                  in: 'path',
                  required: true,
                  schema: { type: 'string', format: 'decimal' },
                },
              ],
            }),
          },
        }),
        {
          client: 'angular',
          mode: 'split',
          override: {
            angular: { retrievalClient },
            formatType: {
              decimal: {
                type: 'number | null',
                encode: '(v) => String(v! / 2)',
              },
            },
          },
        },
      );

      expect(check(files)).toEqual([]);
    },
  );
});
