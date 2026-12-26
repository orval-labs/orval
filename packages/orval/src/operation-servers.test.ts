import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { OpenApiDocument, OutputOptions } from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils';

const server = (name: string) => [{ url: `https://${name}.example.com` }];
const operation = (operationId: string, servers?: { url: string }[]) => ({
  operationId,
  ...(servers ? { servers } : {}),
  responses: { '200': { description: 'OK' } },
});

const target: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'servers', version: '1.0.0' },
  servers: server('root'),
  paths: {
    '/root-level': { get: operation('getRootLevel') },
    '/operation-level': {
      get: operation('getOperationLevel', server('operation')),
    },
    '/path-level': {
      servers: server('path'),
      get: operation('getPathLevel'),
    },
    '/both': {
      servers: server('path'),
      get: operation('getBoth', server('operation')),
    },
    '/path-ref': { $ref: '#/components/pathItems/Shared' },
    '/verbs': {
      get: operation('getVerbs', server('read')),
      post: operation('postVerbs', server('write')),
    },
  },
  components: {
    pathItems: {
      Shared: { servers: server('path'), get: operation('getPathRef') },
    },
  },
};

const ALL_URLS = [
  'https://operation.example.com/both',
  'https://operation.example.com/operation-level',
  'https://path.example.com/path-level',
  'https://path.example.com/path-ref',
  'https://read.example.com/verbs',
  'https://root.example.com/root-level',
  'https://write.example.com/verbs',
];

describe('servers precedence with getBaseUrlFromSpecification (#4841)', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-operation-servers-'),
    );
  });

  afterEach(async () => {
    await fs.promises.rm(workspace, { recursive: true, force: true });
  });

  /** Every distinct URL written to the generated files. */
  const generateUrls = async (output: Partial<OutputOptions>) => {
    const options = await normalizeOptions(
      {
        input: { target },
        output: {
          target: './out/api.ts',
          baseUrl: { getBaseUrlFromSpecification: true },
          ...output,
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);

    const directory = path.join(workspace, 'out');
    const files = await fs.promises.readdir(directory, { recursive: true });
    const sources = files
      .filter((file) => file.endsWith('.ts'))
      .map((file) => fs.readFileSync(path.join(directory, file), 'utf8'));
    const urls = sources
      .join('\n')
      .match(/https:\/\/[a-z]+\.example\.com\/[a-z-]+/g);
    return [...new Set(urls)].toSorted();
  };

  it.each(['fetch', 'axios', 'react-query', 'swr', 'angular', 'mcp'] as const)(
    'uses operation, then path item, then root servers for %s',
    async (client) => {
      expect(await generateUrls({ client })).toEqual(ALL_URLS);
    },
  );

  it('uses the same precedence for angular httpResource files', async () => {
    expect(
      await generateUrls({
        client: 'angular',
        override: { angular: { retrievalClient: 'both' } },
      }),
    ).toEqual(ALL_URLS);
  });

  it('uses the same precedence in the operation manifest', async () => {
    expect(
      await generateUrls({ client: 'fetch', operationManifest: true }),
    ).toEqual(ALL_URLS);
  });
});
