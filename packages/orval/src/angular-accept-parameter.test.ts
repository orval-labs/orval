import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { noopReporter, type OverrideOutput, withReporter } from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { generate } from './generate';

describe('angular operations with a parameter named accept (#4969)', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'orval-angular-accept-')),
    );
    await writeFile(
      path.join(workspace, 'mutator.ts'),
      'export const customClient = <T>(config: unknown, http: unknown): T => [config, http] as T;\n',
    );
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const run = async (override: OverrideOutput) => {
    await withReporter(noopReporter, () =>
      generate(
        {
          input: {
            target: {
              openapi: '3.1.0',
              info: { title: 'Accept', version: '1.0.0' },
              paths: {
                '/x/{accept}': {
                  get: {
                    operationId: 'readX',
                    parameters: [
                      {
                        name: 'accept',
                        in: 'path',
                        required: true,
                        schema: { type: 'string' },
                      },
                    ],
                    responses: {
                      '200': {
                        description: 'OK',
                        content: {
                          'application/json': {
                            schema: {
                              type: 'object',
                              properties: { id: { type: 'string' } },
                            },
                          },
                          'text/plain': { schema: { type: 'string' } },
                          'image/png': {},
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          output: { target: './api.ts', client: 'angular', override },
        },
        workspace,
        { throwOnError: true },
      ),
    );
    return readFile(path.join(workspace, 'api.ts'), 'utf8');
  };

  it.each<[string, OverrideOutput]>([
    ['a service', { angular: { retrievalClient: 'httpClient' } }],
    ['separate observe methods', { angular: { observeMode: 'separate' } }],
    ['named parameters', { useNamedParameters: true }],
    ['a resource', { angular: { retrievalClient: 'httpResource' } }],
    ['a mutator', { mutator: { name: 'customClient', path: './mutator.ts' } }],
  ])('names the media type argument of %s accept2', async (_, override) => {
    const code = await run(override);

    expect(code).toContain("accept2: ReadXAccept = 'application/json'");
    expect(code).not.toMatch(/\baccept\??: (ReadXAccept|')/);
    // The `Accept` header takes the argument, not the parameter.
    expect(code).toMatch(/(Accept: |'Accept', |options\), )accept2\b/);
    // So does the choice of the response type, except in a mutator.
    if (!override.mutator) {
      expect(code).toContain("if (accept2.includes('json')");
      expect(code).not.toMatch(/\baccept\.(includes|startsWith)/);
    }
  });
});
