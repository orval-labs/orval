import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import type { OpenApiDocument, OutputOptions } from '@orval/core';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { toCommonJsScript } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

type Params = Record<string, unknown>;

const query = (name: string, schema: object, required = false) => ({
  name,
  in: 'query',
  required,
  schema,
});

const spec = {
  openapi: '3.0.3',
  info: { title: 'Demo', version: '1.0.0' },
  paths: {
    '/things': {
      get: {
        operationId: 'listThings',
        parameters: [
          query('when', { type: 'string', format: 'date-time' }, true),
          query('who', { type: 'string', format: 'email' }),
          query('day', { type: 'string', format: 'date' }),
          query('ids', { type: 'array', items: { type: 'string' } }),
          query('filter', {
            type: 'object',
            properties: {
              name: { type: 'string' },
              id: { type: 'integer', format: 'int64' },
            },
          }),
          query('cursor', { type: 'string', nullable: true }, true),
          query('note', { type: 'string', nullable: true }),
          query('big', { type: 'integer', format: 'int64' }),
          query('bigs', {
            type: 'array',
            items: { type: 'integer', format: 'int64' },
          }),
        ],
        responses: { 200: { description: 'OK' } },
      },
    },
  },
} as OpenApiDocument;

const when = new Map([['from', 'now']]);
const who = new Set(['a@b.c']);
const day = new Date('2024-01-02T00:00:00.000Z');
const ids = ['1', null, '2'];
const filter = { name: 'x' };
const params = {
  when,
  who,
  day,
  ids,
  filter,
  cursor: null,
  note: null,
  big: undefined,
};
const expected = { when, who, day, ids, filter, cursor: null };

describe.each([true, false])(
  'angular paramsSerializer input, requestOptions: %s',
  (requestOptions) => {
    let workspace: string;
    const sources = new Map<string, string>();

    const generate = async (
      retrievalClient: 'httpClient' | 'httpResource',
      useBigInt: boolean,
    ) => {
      const target = path.join(
        workspace,
        `${retrievalClient}-${useBigInt}`,
        'endpoints.ts',
      );
      await generateSpec(
        workspace,
        await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target,
              client: 'angular',
              override: {
                useBigInt,
                useDates: true,
                requestOptions: requestOptions ? undefined : false,
                angular: { retrievalClient },
                formatType: {
                  'date-time': {
                    type: 'Map<string,string>',
                    encode: '(v) => JSON.stringify([...v])',
                  },
                  email: { type: 'Set<string>' },
                },
                paramsSerializer: {
                  path: path.join(workspace, 'serialize.ts'),
                  name: 'serialize',
                },
              },
            } satisfies OutputOptions,
          },
          workspace,
        ),
      );
      return readFile(target, 'utf8');
    };

    /** Runs a generated module and returns what the serializer receives. */
    const run = (
      source: string,
      call: string,
      input: Params,
      options?: { params: Params },
    ) => {
      let received: unknown;
      runInNewContext(
        `${toCommonJsScript(source.replaceAll(/^@Injectable\(.*$/gm, ''))}\n${call};`,
        {
          input,
          options,
          exports: {},
          require: () => ({
            inject: () => ({ get: () => undefined }),
            HttpClient: class {},
            HttpParams: class {},
            httpResource: (build: () => unknown) => build(),
            serialize: (value: unknown) => {
              received = value;
              return {};
            },
          }),
        },
      );
      // The serializer's input comes from the realm of the script.
      return structuredClone(received);
    };

    const send = (
      retrievalClient: 'httpClient' | 'httpResource',
      input: Params,
      useBigInt = false,
      options?: { params: Params },
    ) =>
      run(
        sources.get(`${retrievalClient}-${useBigInt}`) ?? '',
        retrievalClient === 'httpClient'
          ? 'new DemoService().listThings(input, options)'
          : 'listThingsResource(() => input)',
        input,
        options,
      );

    beforeAll(async () => {
      workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-serializer-'));
      await writeFile(
        path.join(workspace, 'serialize.ts'),
        'export const serialize = (params: object) => params;',
      );
      for (const retrievalClient of ['httpClient', 'httpResource'] as const) {
        for (const useBigInt of [false, true]) {
          sources.set(
            `${retrievalClient}-${useBigInt}`,
            await generate(retrievalClient, useBigInt),
          );
        }
      }
    }, 60_000);

    afterAll(async () => {
      await rm(workspace, { recursive: true, force: true });
    });

    it.each(['httpClient', 'httpResource'] as const)(
      'passes every present value to the serializer with %s',
      (retrievalClient) => {
        expect(send(retrievalClient, params)).toStrictEqual(expected);
      },
    );

    it.each(['httpClient', 'httpResource'] as const)(
      'drops an optional object param set to null with %s',
      (retrievalClient) => {
        expect(
          send(retrievalClient, { filter: null, cursor: null }),
        ).toStrictEqual({ cursor: null });
      },
    );

    it.each(['httpClient', 'httpResource'] as const)(
      'passes bigint values as they are with %s',
      (retrievalClient) => {
        const input = {
          big: 9007199254740993n,
          bigs: [1n, 9007199254740993n],
          filter: { id: 9007199254740993n },
        };

        expect(send(retrievalClient, input, true)).toStrictEqual(input);
        expect(send(retrievalClient, { bigs: [1n, null] }, true)).toStrictEqual(
          { bigs: [1n, null] },
        );
      },
    );

    it.runIf(requestOptions)('passes options.params values as they are', () => {
      const options = { params: { extra: 9007199254740993n, ids: [1n, null] } };

      expect(send('httpClient', {}, true, options)).toStrictEqual(
        options.params,
      );
    });
  },
);
