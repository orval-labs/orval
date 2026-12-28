import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { noopReporter, type OutputOptions, withReporter } from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { generate } from './generate';

describe('angular-query httpClient (#4967)', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'orval-angular-query-')),
    );
    await writeFile(
      path.join(workspace, 'one-arg.ts'),
      'export default <T>(config: unknown): Promise<T> => Promise.resolve(config as T);\n',
    );
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const run = (output: Partial<OutputOptions>, tags?: string[]) =>
    withReporter(noopReporter, () =>
      generate(
        {
          input: {
            target: {
              openapi: '3.1.0',
              info: { title: 'Ping', version: '1.0.0' },
              paths: {
                '/ping': {
                  get: {
                    operationId: 'ping',
                    tags: ['pings'],
                    parameters: [
                      {
                        name: 'cursor',
                        in: 'query',
                        schema: { type: 'string' },
                      },
                    ],
                    responses: { '200': { description: 'OK' } },
                  },
                },
              },
            },
            filters: tags && { tags },
          },
          output: { target: './api.ts', client: 'angular-query', ...output },
        },
        workspace,
        { throwOnError: true },
      ),
    );

  it.each(['fetch', 'axios'] as const)(
    "rejects httpClient '%s'",
    async (httpClient) => {
      await expect(run({ httpClient })).rejects.toThrow(
        "`client: 'angular-query'` needs `httpClient: 'angular'`",
      );
    },
  );

  it.each([undefined, 'angular'] as const)(
    'allows httpClient %s',
    async (httpClient) => {
      await expect(run({ httpClient })).resolves.toBeUndefined();
    },
  );

  it.each<[string, OutputOptions['override']]>([
    ['the output', { mutator: './one-arg.ts' }],
    ['an operation', { operations: { ping: { mutator: './one-arg.ts' } } }],
    ['a tag', { tags: { pings: { mutator: './one-arg.ts' } } }],
    ['mutatorForOperation', { mutatorForOperation: () => './one-arg.ts' }],
  ])(
    'calls a one-argument mutator from %s with httpClient fetch',
    async (_, override) => {
      await run({
        httpClient: 'fetch',
        override: { ...override, query: { signal: false } },
      });

      const api = await readFile(path.join(workspace, 'api.ts'), 'utf8');
      expect(api).toMatch(/return \w+<void>\(\s*\{\s*url: `\/ping`/);
      expect(api).not.toContain('HttpClient');
      expect(api).not.toContain('lastValueFrom');
    },
  );

  it('allows fetch when no operation is selected', async () => {
    await expect(
      run({ httpClient: 'fetch' }, ['none']),
    ).resolves.toBeUndefined();
  });
});
