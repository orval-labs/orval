import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
  noopReporter,
  type OpenApiDocument,
  type OutputOptions,
  type OverrideOutput,
  withReporter,
} from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { typeCheckDiagnostics } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const names = {
  200: {
    description: 'Names',
    content: {
      'application/json': {
        schema: { type: 'array', items: { type: 'string' } },
      },
    },
  },
};

const page = { name: 'page', in: 'query', schema: { type: 'integer' } };
const tenant = { name: 'X-Tenant', in: 'header', schema: { type: 'string' } };
const pathParam = (name: string) => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string' },
});

const document = (
  paths: Record<string, unknown>,
  schemas: Record<string, unknown> = {},
) =>
  ({
    openapi: '3.1.0',
    info: { title: 'Demo', version: '1.0.0' },
    paths,
    components: { schemas },
  }) as OpenApiDocument;

const itemsSpec = document({
  '/items': {
    get: {
      operationId: 'listItems',
      tags: ['items'],
      parameters: [page, tenant],
      responses: names,
    },
    post: {
      operationId: 'createItem',
      tags: ['items'],
      requestBody: {
        content: { 'application/json': { schema: { type: 'string' } } },
      },
      responses: names,
    },
  },
  '/users/{id}': {
    get: {
      operationId: 'getUser',
      tags: ['users'],
      parameters: [pathParam('id'), page],
      responses: names,
    },
  },
});

const reportResponses = {
  200: {
    description: 'The report in two formats',
    content: {
      'application/json': {
        schema: {
          type: 'object' as const,
          required: ['total'],
          properties: { total: { type: 'integer' as const } },
        },
      },
      'text/plain': { schema: { type: 'string' as const } },
    },
  },
};
const MUTATORS = `import type { HttpClient, HttpHeaders } from '@angular/common/http';

export interface Config {
  url: string;
  method: string;
  params?: object;
  data?: unknown;
  headers?: object | undefined;
  signal?: AbortSignal;
}
interface Options { timeout?: number }
interface HeaderOptions { headers?: HttpHeaders }

declare const send: <T>(...args: unknown[]) => Promise<T>;

export const twoArguments = <T>(config: Config, http: HttpClient) =>
  send<T>(config, http);
export const threeArguments = <T>(config: Config, http: HttpClient, options?: Options) =>
  send<T>(config, http, options);
export const optionalHttp = <T>(config: Config, http?: HttpClient, options?: Options) =>
  send<T>(config, http, options);
export function token<T>(config: Config, http: HttpClient | undefined, options: { token: string }) {
  return send<T>(config, http, options);
}
export const undefinedOptions = <T>(config: Config, http: HttpClient, options: Options | undefined) =>
  send<T>(config, http, options);
export const annotated: <T>(config: Config, http: HttpClient, options?: Options) => Promise<T> =
  (config, http, options) => send(config, http, options);
export const httpHeaders = <T>(config: Config, http: HttpClient, options?: HeaderOptions) =>
  send<T>(config, http, options?.headers?.get('X-Tenant'));
export const plainHeaders = <T>(
  config: Config,
  http: HttpClient,
  options?: { headers?: Record<string, string> },
) => send<T>(config, http, options?.headers?.['X-Tenant']);
`;

const mutator = (name: string) => ({ path: './mutators.ts', name });

describe('angular-query request options (#4920)', () => {
  let workspace: string;
  let warnings: string[];

  beforeEach(async () => {
    warnings = [];
    // Resolves the Angular and TanStack packages that `tests` installs.
    workspace = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-angular-query-'),
    );
    await writeFile(path.join(workspace, 'mutators.ts'), MUTATORS);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const generate = (
    target: OpenApiDocument,
    override: OverrideOutput,
    output: Partial<OutputOptions> = {},
  ) =>
    withReporter(
      {
        ...noopReporter,
        warn: ({ message }) =>
          warnings.push(stripVTControlCharacters(message).replace('⚠️  ', '')),
      },
      async () =>
        generateSpec(
          workspace,
          await normalizeOptions(
            {
              input: { target },
              output: {
                target: './api/client.ts',
                schemas: './model',
                client: 'angular-query',
                httpClient: 'angular',
                headers: true,
                ...output,
                override: {
                  ...override,
                  query: {
                    useInfinite: true,
                    useInfiniteQueryParam: 'page',
                    usePrefetch: true,
                    useInvalidate: true,
                    useSetQueryData: true,
                    ...override.query,
                  },
                },
              },
            },
            workspace,
            { throwOnError: true },
          ),
        ),
    );

  /** The errors in the generated files and in `usage`, which imports them. */
  const compile = async (usage = '', compilerOptions = {}) => {
    const files = await readdir(path.join(workspace, 'api'), {
      recursive: true,
    });
    return typeCheckDiagnostics(
      {
        ...Object.fromEntries(
          files
            .filter((file) => file.endsWith('.ts'))
            .map((file) => [path.join('api', file), undefined]),
        ),
        'usage.ts': `${usage}\nexport {};\n`,
      },
      {
        cwd: workspace,
        compilerOptions: {
          strict: true,
          skipLibCheck: true,
          types: [],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          target: 'ES2022',
          ...compilerOptions,
        },
      },
    );
  };

  describe('mutators that require their arguments', () => {
    const modes = ['single', 'split', 'tags', 'tags-split'] as const;

    it.each(
      modes.flatMap((mode) =>
        [
          { name: 'twoArguments', requestOptions: true },
          { name: 'twoArguments', requestOptions: false },
          { name: 'threeArguments', requestOptions: true },
          { name: 'threeArguments', requestOptions: false },
          { name: 'annotated', requestOptions: true },
          { name: 'undefinedOptions', requestOptions: true },
          { name: 'undefinedOptions', requestOptions: false },
          { name: 'token', requestOptions: true },
        ].map((config) => ({ mode, ...config })),
      ),
    )(
      'compiles $name in $mode mode with requestOptions: $requestOptions',
      async ({ mode, name, requestOptions }) => {
        await generate(
          itemsSpec,
          { mutator: mutator(name), requestOptions },
          { mode },
        );
        expect(await compile()).toEqual([]);
      },
    );

    it('requires HttpClient for every mutator with a second argument', async () => {
      const usage = `import type { HttpClient } from '@angular/common/http';
import { listItems } from './api/client';
declare const http: HttpClient;
void listItems(undefined, undefined, http);`;
      const withoutHttp = 'void listItems();';
      const query = { shouldExportHttpClient: true };

      await generate(itemsSpec, { mutator: mutator('threeArguments'), query });
      expect(
        await compile(`${usage}\n// @ts-expect-error\n${withoutHttp}`),
      ).toEqual([]);

      await generate(itemsSpec, { mutator: mutator('optionalHttp'), query });
      expect(
        await compile(`${usage}\n// @ts-expect-error\n${withoutHttp}`),
      ).toEqual([]);
    });

    it('requires the request option when the mutator requires its third argument', async () => {
      await generate(itemsSpec, { mutator: mutator('token') });

      expect(
        await compile(`import type { HttpClient } from '@angular/common/http';
import type { QueryClient } from '@tanstack/angular-query';
import {
  getCreateItemMutationOptions,
  getListItemsQueryOptions,
  injectCreateItem,
  injectListItems,
  injectListItemsInfinite,
  prefetchListItemsQuery,
} from './api/client';
declare const http: HttpClient;
declare const queryClient: QueryClient;
const request = { token: 'a' };
injectListItems(undefined, undefined, { request });
injectListItems(undefined, undefined, () => ({ request }));
injectListItemsInfinite({ page: 1 }, undefined, { request });
injectCreateItem({ request });
getListItemsQueryOptions(http, undefined, undefined, { request });
getCreateItemMutationOptions(http, { request });
void prefetchListItemsQuery(queryClient, http, undefined, undefined, { request });
// @ts-expect-error
injectListItems();
// @ts-expect-error
injectListItems(undefined, undefined, {});
// @ts-expect-error
injectListItems(undefined, undefined, { request: {} });
// @ts-expect-error
injectCreateItem();
// @ts-expect-error
injectCreateItem({});
// @ts-expect-error
getListItemsQueryOptions(http, undefined, undefined, {});`),
      ).toEqual([]);
    });

    it('rejects requestOptions: false for a mutator that requires its third argument', async () => {
      await expect(
        generate(itemsSpec, {
          mutator: mutator('token'),
          requestOptions: false,
        }),
      ).rejects.toThrow(
        "listItems: the mutator token from '../mutators' requires a third argument, but `override.requestOptions` is `false`",
      );
    });
  });

  describe('static options that a mutator cannot receive', () => {
    it.each([
      { name: 'twoArguments', requestOptions: { timeout: 1 }, count: 1 },
      { name: 'twoArguments', requestOptions: {}, count: 0 },
      { name: 'twoArguments', requestOptions: true, count: 0 },
      { name: 'threeArguments', requestOptions: { timeout: 1 }, count: 0 },
    ])(
      'warns $count times for $name with $requestOptions',
      async ({ name, requestOptions, count }) => {
        await generate(itemsSpec, { mutator: mutator(name), requestOptions });
        expect(warnings).toEqual(
          Array.from(
            { length: count },
            () =>
              '`override.requestOptions` has no effect on an angular-query mutator without a third argument. Ignoring.',
          ),
        );
      },
    );

    it('warns once for lockedRequestOptions and drops them', async () => {
      await generate(itemsSpec, {
        mutator: mutator('twoArguments'),
        lockedRequestOptions: { timeout: 1 },
      });
      expect(warnings).toEqual([
        '`override.lockedRequestOptions` has no effect on an angular-query mutator without a third argument. Ignoring.',
      ]);
      expect(await compile()).toEqual([]);
    });
  });

  describe('names of the spec that equal generated names', () => {
    const namedPath = (name: string) =>
      document({
        [`/items/{${name}}`]: {
          get: {
            operationId: 'getItem',
            tags: ['items'],
            parameters: [pathParam(name), page],
            responses: names,
          },
          delete: {
            operationId: 'deleteItem',
            tags: ['items'],
            parameters: [pathParam(name)],
            responses: names,
          },
        },
      });

    it.each([
      { name: 'httpOptions', override: {} },
      {
        name: 'requestOptions',
        override: { mutator: mutator('threeArguments') },
      },
    ])('compiles a path parameter $name', async ({ name, override }) => {
      await generate(namedPath(name), override);
      expect(await compile()).toEqual([]);
    });

    it.each([
      { operationId: 'paramsToObject', override: {} },
      {
        operationId: 'mergeHeaders',
        override: {
          mutator: mutator('plainHeaders'),
          lockedRequestOptions: { headers: { 'X-Tenant': 'a' } },
        },
      },
    ])('compiles an operation $operationId', async (config) => {
      await generate(
        document({
          '/items': {
            get: {
              operationId: config.operationId,
              tags: ['items'],
              parameters: [page],
              responses: names,
            },
          },
        }),
        config.override,
      );
      expect(await compile()).toEqual([]);
    });

    it.each(['native', 'mutator'])(
      'qualifies Array in %s request headers',
      async (kind) => {
        const target = document(
          {
            '/items': {
              get: {
                operationId: 'listItems',
                parameters: [page, tenant],
                responses: {
                  200: {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: { $ref: '#/components/schemas/Array' },
                      },
                    },
                  },
                },
              },
            },
          },
          { Array: { type: 'string', enum: ['a', 'b'] } },
        );
        await generate(target, {
          requestOptions: { headers: { 'X-App': 'orval' } },
          ...(kind === 'mutator' && { mutator: mutator('plainHeaders') }),
        });
        const code = await readFile(
          path.join(workspace, 'api/client.ts'),
          'utf8',
        );
        expect(code).toContain(
          kind === 'native'
            ? 'globalThis.Array.of'
            : 'globalThis.Array.isArray',
        );
        expect(code).not.toMatch(/(?<![.\w])Array\.(?:isArray|of)\b/);
        expect(await compile()).toEqual([]);
      },
    );

    it.each(
      ['HttpClientOptions', 'ThirdParameter'].flatMap((name) => [
        { name, mode: 'single' as const, schemas: undefined },
        { name, mode: 'tags-split' as const, schemas: './model' },
      ]),
    )('compiles a schema $name in $mode mode', async ({ name, ...output }) => {
      await generate(
        document(
          {
            '/options': {
              get: {
                operationId: 'getOptions',
                tags: ['options'],
                responses: {
                  200: {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: { $ref: `#/components/schemas/${name}` },
                      },
                    },
                  },
                },
              },
            },
          },
          {
            [name]: {
              type: 'object',
              properties: { timeout: { type: 'string' } },
            },
          },
        ),
        name === 'ThirdParameter' ? { mutator: mutator('threeArguments') } : {},
        output,
      );
      expect(await compile()).toEqual([]);
    });
  });

  describe('locked headers of a mutator', () => {
    it.each(['httpHeaders', 'plainHeaders'])(
      'compiles the headers type of %s',
      async (name) => {
        await generate(itemsSpec, {
          mutator: mutator(name),
          requestOptions: { headers: { 'X-App': 'orval' } },
          lockedRequestOptions: { headers: { 'X-Tenant': 'locked' } },
        });
        expect(await compile()).toEqual([]);
      },
    );
  });

  describe('a configured Accept header', () => {
    const query = { shouldExportHttpClient: true };
    const xml = {
      200: {
        description: 'Only the JSON arrives with the type of its schema',
        content: {
          'application/json': reportResponses[200].content['application/json'],
          'application/xml': reportResponses[200].content['application/json'],
        },
      },
    };
    const report = (operationId: string, responses: object) => ({
      get: { operationId, parameters: [page], responses },
    });
    const spec = document({
      '/report': report('getReport', reportResponses),
      '/other': report('getOther', reportResponses),
      '/xml': report('getXml', xml),
      '/names': report('getNames', names),
    });

    const typeOfReport = (
      type: string,
    ) => `import type { HttpClient } from '@angular/common/http';
import { getGetReportQueryOptions, getReport } from './api/client';
declare const http: HttpClient;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const report = getReport(http);
export const isTyped: Equal<Awaited<typeof report>, ${type}> = true;`;

    it.each([
      ['text/plain', 'string'],
      ['application/json', '{ total: number }'],
    ])(
      'gives the response the type of the locked %s and no accept option',
      async (value, type) => {
        await generate(spec, {
          lockedRequestOptions: { headers: { accept: value } },
          query,
        });
        expect(
          await compile(`${typeOfReport(type)}
// @ts-expect-error The configuration picks the media type.
getGetReportQueryOptions(http, undefined, { accept: 'application/json' });`),
        ).toEqual([]);
      },
    );

    it('narrows a referenced response to its locked JSON representation', async () => {
      const target = document({
        '/report': report('getReport', {
          200: { $ref: '#/components/responses/Report' },
        }),
      });
      target.components = { responses: { Report: reportResponses[200] } };
      await generate(target, {
        lockedRequestOptions: { headers: { Accept: 'application/json' } },
        query,
      });
      expect(
        await compile(`${typeOfReport('{ total: number }')}
getGetReportQueryOptions(http);`),
      ).toEqual([]);
    });

    it.each(['requestOptions', 'lockedRequestOptions'] as const)(
      'warns once for an Accept in %s that operations cannot ask for',
      async (option) => {
        await generate(spec, {
          [option]: { headers: { ACCEPT: 'text/csv' } },
          query,
        });
        expect(warnings).toEqual([
          `\`override.${option}\` sets the \`Accept\` header to 'text/csv', which is not a media type that these operations can ask for: getReport, getOther, getXml. Ignoring it for them.`,
        ]);
        expect(
          await compile(`${typeOfReport('{ total: number } | string')}
getGetReportQueryOptions(http, undefined, { accept: 'text/plain' });`),
        ).toEqual([]);
      },
    );

    it.each(['requestOptions', 'lockedRequestOptions'] as const)(
      'does not warn for an Accept in %s that every operation can ask for',
      async (option) => {
        await generate(spec, {
          [option]: { headers: { Accept: 'application/json' } },
        });
        expect(warnings).toEqual([]);
      },
    );
  });

  describe('exactOptionalPropertyTypes', () => {
    it.each(['threeArguments', 'token'])('compiles %s', async (name) => {
      await generate(
        itemsSpec,
        { mutator: mutator(name) },
        {
          tsconfig: {
            compilerOptions: { exactOptionalPropertyTypes: true },
          },
        },
      );
      expect(await compile('', { exactOptionalPropertyTypes: true })).toEqual(
        [],
      );
    });
  });
});
