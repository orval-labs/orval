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

const EXPECTED_URLS = [
  'getBoth https://operation.example.com/both',
  'getOperationLevel https://operation.example.com/operation-level',
  'getPathLevel https://path.example.com/path-level',
  'getPathRef https://path.example.com/path-ref',
  'getRootLevel https://root.example.com/root-level',
  'getVerbs https://read.example.com/verbs',
  'postVerbs https://write.example.com/verbs',
];

const OPERATION_OR_URL = new RegExp(
  `(${EXPECTED_URLS.map((entry) => entry.split(' ')[0]).join('|')})|https://[a-z]+\\.example\\.com/[a-z-]+`,
  'gi',
);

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

  /**
   * Every distinct `<operation> <url>` pair in the generated files whose name
   * ends with `suffix`, from the operation named last before each URL.
   */
  const generateUrls = async (
    output: Partial<OutputOptions>,
    suffix = '.ts',
  ) => {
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
      .filter((file) => file.endsWith(suffix))
      .map((file) => fs.readFileSync(path.join(directory, file), 'utf8'));
    const pairs = new Set<string>();
    for (const source of sources) {
      let operationName = '';
      for (const [match, name] of source.matchAll(OPERATION_OR_URL)) {
        if (name) operationName = name[0].toLowerCase() + name.slice(1);
        else pairs.add(`${operationName} ${match}`);
      }
    }
    return [...pairs].toSorted();
  };

  it.each(['fetch', 'axios', 'react-query', 'swr', 'angular', 'mcp'] as const)(
    'uses operation, then path item, then root servers for %s',
    async (client) => {
      expect(await generateUrls({ client })).toEqual(EXPECTED_URLS);
    },
  );

  // Only the file under test is read: the client file next to it has the same
  // URLs and would hide a missing one.
  it('uses the same precedence for angular httpResource files', async () => {
    expect(
      await generateUrls(
        {
          client: 'angular',
          override: { angular: { retrievalClient: 'both' } },
        },
        '.resource.ts',
      ),
    ).toEqual(EXPECTED_URLS.filter((entry) => entry.startsWith('get')));
  });

  it('uses the same precedence in the operation manifest', async () => {
    expect(
      await generateUrls(
        { client: 'fetch', operationManifest: true },
        '.operations.ts',
      ),
    ).toEqual(EXPECTED_URLS);
  });
});
