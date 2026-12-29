import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
    await writeFile(
      path.join(workspace, 'helpers.ts'),
      `export const encodeDate = (date: { iso: string }): string => date.iso;
export class MoneyBox {
  static baseUrl = 'https://prices.test';
  constructor(readonly value: string) {}
  static decode(value: string) { return new MoneyBox(value); }
  static encode(box: MoneyBox) { return box.value; }
}
`,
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

  describe('formatType functions named only in a URL or a comment', () => {
    const date = { type: 'string', format: 'date' } as const;
    const target = spec({
      '/encodeDate': { get: operation('getUrl', 'url') },
      '/things': {
        get: operation('getThing', 'summary', {
          summary: "Doesn't call encodeDate",
        }),
        put: operation('setThing', 'summary', { summary: 'Uses encodeDate' }),
      },
      '/encodeDate/{on}': {
        get: operation('getDay', 'used', {
          parameters: [
            { name: 'on', in: 'path', required: true, schema: date },
            { name: 'from', in: 'query', schema: date },
          ],
        }),
      },
    });

    it.each([
      'angular',
      'angular-query',
      'fetch',
      'axios',
      'react-query',
    ] as const)('%s', async (client) => {
      const files = await generate(target, {
        client,
        mode: 'tags-split',
        override: {
          angular: { observeMode: 'separate' },
          formatType: {
            date: {
              type: '{ iso: string }',
              encode: 'encodeDate',
              encodeImport: { name: 'encodeDate', importPath: '../helpers' },
            },
          },
        },
      });

      expect(check(files)).toEqual([]);
      const calls = Object.keys(files).filter((file) =>
        files[file].includes('${encodeDate('),
      );
      expect(calls).toHaveLength(1);
    });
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

  describe('a formatType class that Angular `both` mode uses as a type and a value', () => {
    const money = { type: 'string', format: 'decimal' } as const;
    const target = spec({
      '/prices/{amount}': {
        get: operation('getPrice', 'prices', {
          parameters: [
            { name: 'amount', in: 'path', required: true, schema: money },
            { name: 'min', in: 'query', schema: money },
          ],
        }),
      },
    });
    const box = { name: 'MoneyBox', importPath: '../helpers' };

    it.each([
      [
        'encode and decode',
        {
          override: {
            formatType: {
              decimal: {
                type: 'MoneyBox',
                import: box,
                decode: 'MoneyBox.decode',
                decodeImport: box,
                encode: 'MoneyBox.encode',
                encodeImport: box,
              },
            },
          },
        },
      ],
      [
        'the runtime baseUrl',
        {
          baseUrl: { runtime: 'MoneyBox.baseUrl', imports: [box] },
          override: {
            formatType: { decimal: { type: 'MoneyBox', import: box } },
          },
        },
      ],
    ] satisfies [string, OutputOptions][])('%s', async (_, output) => {
      const files = await generate(target, {
        client: 'angular',
        mode: 'tags-split',
        ...output,
        override: { ...output.override, angular: { retrievalClient: 'both' } },
      });

      expect(check(files)).toEqual([]);
    });
  });
});
