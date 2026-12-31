import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

import type { OpenApiDocument, OutputOptions } from '@orval/core';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

type Params = Record<string, unknown>;
type HttpParamsConstructor = new (options: { fromObject: Params }) => {
  toString(): string;
};

const array = { type: 'array', items: { type: 'string' } };
const responses = { 200: { description: 'OK' } };

const spec = {
  openapi: '3.2.0',
  info: { title: 'Demo', version: '1.0.0' },
  paths: {
    '/search': {
      parameters: [
        { name: 'inherited', in: 'query', explode: false, schema: array },
        {
          name: 'overridden',
          in: 'query',
          style: 'pipeDelimited',
          schema: array,
        },
      ],
      get: {
        operationId: 'search',
        parameters: [
          {
            name: 'ids',
            in: 'query',
            style: 'form',
            explode: false,
            schema: array,
          },
          {
            name: 'tags',
            in: 'query',
            style: 'pipeDelimited',
            explode: false,
            schema: array,
          },
          {
            name: 'words',
            in: 'query',
            style: 'spaceDelimited',
            schema: array,
          },
          { name: 'plain', in: 'query', schema: array },
          {
            name: 'repeated',
            in: 'query',
            style: 'pipeDelimited',
            explode: true,
            schema: array,
          },
          {
            name: 'overridden',
            in: 'query',
            style: 'form',
            explode: true,
            schema: array,
          },
          {
            $ref: '#/components/parameters/Referenced',
          },
          {
            name: 'filter',
            in: 'query',
            style: 'deepObject',
            schema: { type: 'object', properties: { a: { type: 'string' } } },
          },
        ],
        responses,
      },
      query: {
        operationId: 'querySearch',
        parameters: [
          { name: 'ids', in: 'query', style: 'pipeDelimited', schema: array },
        ],
        responses,
      },
    },
    '/arrays': {
      post: {
        operationId: 'saveArrays',
        parameters: [
          { name: 'ids', in: 'query', explode: false, schema: array },
        ],
        responses,
      },
    },
  },
  components: {
    parameters: {
      Referenced: {
        name: 'referenced',
        in: 'query',
        style: 'spaceDelimited',
        schema: { $ref: '#/components/schemas/Dates' },
      },
    },
    schemas: {
      Dates: { type: 'array', items: { type: 'string', format: 'date-time' } },
    },
  },
} as unknown as OpenApiDocument;

type Client = {
  name: string;
  output: Omit<OutputOptions, 'target'>;
  kind: 'service' | 'resource' | 'query';
};

const clients: Client[] = [
  {
    name: 'angular service',
    kind: 'service',
    output: {
      client: 'angular',
      override: { angular: { retrievalClient: 'httpClient' } },
    },
  },
  {
    name: 'angular service without request options',
    kind: 'service',
    output: {
      client: 'angular',
      override: {
        requestOptions: false,
        angular: { retrievalClient: 'httpClient' },
      },
    },
  },
  {
    name: 'angular httpResource',
    kind: 'resource',
    output: {
      client: 'angular',
      override: { angular: { retrievalClient: 'httpResource' } },
    },
  },
  {
    name: 'angular-query',
    kind: 'query',
    output: { client: 'angular-query' },
  },
];

describe('Angular array query parameter serialization (#4916)', () => {
  let workspace: string;
  let HttpParams: HttpParamsConstructor;

  beforeAll(async () => {
    const require = createRequire(
      path.resolve(
        import.meta.dirname,
        '../../../samples/angular-app/package.json',
      ),
    );
    await import(pathToFileURL(require.resolve('@angular/compiler')).href);
    ({ HttpParams } = (await import(
      pathToFileURL(require.resolve('@angular/common/http')).href
    )) as { HttpParams: HttpParamsConstructor });
  });

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-angular-arrays-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  async function generate(
    client: Client,
    hook?: 'paramsFilter' | 'paramsSerializer',
  ) {
    if (hook) {
      await writeFile(
        path.join(workspace, 'hook.ts'),
        'export const customHook = (params: unknown) => params;\n',
      );
    }
    const options = await normalizeOptions(
      {
        input: { target: spec },
        output: {
          target: './client.ts',
          ...client.output,
          override: {
            ...client.output.override,
            header: false,
            ...(hook
              ? {
                  [hook]: {
                    path: path.join(workspace, 'hook.ts'),
                    name: 'customHook',
                  },
                }
              : {}),
          },
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    const source = await readFile(path.join(workspace, 'client.ts'), 'utf8');
    let captured: Params = {};
    const capture = (params: Params | undefined) => {
      captured = params ?? {};
      return captured;
    };
    const send = (...args: unknown[]) => {
      const options = args.at(-1) as { params?: Params } | undefined;
      const params = options?.params;
      if (params instanceof HttpParams) {
        captured = {
          serialized: String(params),
        };
      } else {
        capture(params);
      }
    };
    const http = {
      get: send,
      post: send,
      request: send,
    };
    const javascript = stripTypeScriptTypes(
      source
        .replace(/^import\s[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
        .replace(/^@Injectable.*$/gm, '')
        .replace(/^[ \t]*export /gm, ''),
    );
    const module = runInNewContext(
      `${javascript}
({
  service: typeof DemoService === 'undefined' ? undefined : DemoService,
  search: typeof search === 'undefined' ? undefined : search,
  querySearch: typeof querySearch === 'undefined' ? undefined : querySearch,
  saveArrays: typeof saveArrays === 'undefined' ? undefined : saveArrays,
  searchResource: typeof searchResource === 'undefined' ? undefined : searchResource,
  querySearchResource: typeof querySearchResource === 'undefined' ? undefined : querySearchResource,
});`,
      {
        HttpParams,
        HttpClient: undefined,
        Date,
        Array,
        Object,
        Injectable: () => () => undefined,
        inject: () => http,
        httpResource: (request: () => { params?: Params }) => {
          capture(request().params);
        },
        lastValueFrom: () => undefined,
        customHook: (params: Params) => params,
      },
    ) as Record<string, unknown>;

    const call = (
      operation: 'search' | 'querySearch' | 'saveArrays',
      params: Params,
    ): Params => {
      captured = {};
      if (client.kind === 'query') {
        const fn = module[operation] as (http: unknown, params: Params) => void;
        fn(http, params);
      } else if (client.kind === 'resource' && operation !== 'saveArrays') {
        const fn = module[`${operation}Resource`] as (
          params: () => Params,
        ) => void;
        fn(() => params);
      } else {
        const Service = module.service as new () => Record<
          string,
          (params: Params) => void
        >;
        new Service()[operation](params);
      }
      return captured;
    };
    const query = (
      operation: 'search' | 'querySearch' | 'saveArrays',
      params: Params,
    ) => {
      const result = call(operation, params);
      return typeof result.serialized === 'string'
        ? result.serialized
        : new HttpParams({ fromObject: result }).toString();
    };
    return { call, query };
  }

  it.each(clients)(
    'honors explicit styles and explode in $name',
    async (client) => {
      const { query } = await generate(client);
      expect(
        query('search', {
          ids: ['1', '2'],
          tags: ['x', 'a b'],
          words: ['p', 'q|r'],
          plain: ['a', 'b'],
          repeated: ['c', 'd'],
          inherited: [1, 2],
          overridden: ['e', 'f'],
          referenced: [
            new Date('2026-01-01T00:00:00.000Z'),
            new Date('2026-01-02T00:00:00.000Z'),
          ],
          filter: { a: 'z' },
        }),
      ).toBe(
        'ids=1,2&tags=x%7Ca%20b&words=p%20q%7Cr&plain=a&plain=b&repeated=c&repeated=d&inherited=1,2&overridden=e&overridden=f&referenced=2026-01-01T00:00:00.000Z%202026-01-02T00:00:00.000Z&filter%5Ba%5D=z',
      );
      expect(query('querySearch', { ids: ['1', '2'] })).toBe('ids=1%7C2');
      expect(query('saveArrays', { ids: ['1', '2'] })).toBe('ids=1,2');
      expect(query('search', { ids: [], tags: [null, undefined] })).toBe('');
    },
  );

  it.each(
    clients.flatMap((client) =>
      (['paramsFilter', 'paramsSerializer'] as const).map((hook) => ({
        ...client,
        hook,
      })),
    ),
  )('leaves arrays to $hook in $name', async (client) => {
    const { call } = await generate(client, client.hook);
    const result = call('search', { ids: ['1', '2'] });
    expect(result).toEqual({ ids: ['1', '2'] });
  });
});
