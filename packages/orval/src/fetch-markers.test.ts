import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type {
  NormalizedOverrideOutput,
  OpenApiDocument,
  OutputOptions,
} from '@orval/core';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils';

const START = '/* orval:factory-operation-start */';
const END = '/* orval:factory-operation-end */';
const PAYLOAD = `x${START} INJECTED(); ${END}y`;

const document = (
  paths: OpenApiDocument['paths'],
  servers?: OpenApiDocument['servers'],
): OpenApiDocument => ({
  openapi: '3.1.0',
  info: { title: 'Pet Store', version: '1.0.0' },
  paths,
  ...(servers ? { servers } : {}),
});

const responses = (schema: Record<string, unknown> = { type: 'string' }) => ({
  '200': {
    description: 'OK',
    content: { 'application/json': { schema } },
  },
});

const formDocument = (contentType: string) =>
  document({
    '/pets': {
      post: {
        operationId: 'createPet',
        requestBody: {
          content: {
            [contentType]: {
              schema: {
                type: 'object',
                properties: { [PAYLOAD]: { type: 'string' } },
              },
            },
          },
        },
        responses: responses(),
      },
    },
  });

/** Counts syntax errors and calls that the payload turned into source code. */
const inspect = (source: string) => {
  const { diagnostics = [] } = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  });
  let injectedCalls = 0;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'INJECTED'
    ) {
      injectedCalls++;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('api.ts', source, ts.ScriptTarget.ESNext));
  return { injectedCalls, syntaxErrors: diagnostics.length };
};

describe('fetch client markers written in the OpenAPI document (GHSA-h49h-475h-c9c5)', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-fetch-markers-'),
    );
  });

  afterEach(async () => {
    await fs.promises.rm(workspace, { recursive: true, force: true });
  });

  const generate = async (
    target: OpenApiDocument,
    fetch: Partial<NormalizedOverrideOutput['fetch']> = {},
    output: Partial<OutputOptions> = {},
  ) => {
    const options = await normalizeOptions(
      {
        input: { target },
        output: {
          target: './api.ts',
          client: 'fetch',
          override: { fetch },
          ...output,
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    return fs.promises.readFile(path.join(workspace, 'api.ts'), 'utf8');
  };

  it.each<[string, OpenApiDocument, Partial<OutputOptions>?]>([
    [
      'a path key',
      document({
        [`/${PAYLOAD}`]: {
          get: { operationId: 'listPets', responses: responses() },
        },
      }),
    ],
    ['a multipart property name', formDocument('multipart/form-data')],
    [
      'a urlencoded property name',
      formDocument('application/x-www-form-urlencoded'),
    ],
    [
      'a response const',
      document({
        '/pets': {
          get: {
            operationId: 'listPets',
            responses: responses({ type: 'string', const: PAYLOAD }),
          },
        },
      }),
    ],
    [
      'a server url',
      document(
        {
          '/pets': { get: { operationId: 'listPets', responses: responses() } },
        },
        [{ url: `https://example.com/${PAYLOAD}` }],
      ),
      { baseUrl: { getBaseUrlFromSpecification: true } },
    ],
  ])('keeps factory markers in %s as text', async (_, target, output) => {
    const source = await generate(
      target,
      { runtimeImplementationStyle: 'shared', httpClientInjection: 'factory' },
      output,
    );

    expect(source).toContain(PAYLOAD);
    expect(inspect(source)).toEqual({ injectedCalls: 0, syntaxErrors: 0 });
  });

  it.each([
    '/* orval:fetch-headers */ getHeaders(',
    '/* orval:fetch-sse */ createEventStream',
    '/* orval:fetch-ndjson */ toNdJsonStream',
  ])('keeps %s in a path key as text', async (marker) => {
    const source = await generate(
      document({
        [`/pets/${marker}`]: {
          get: { operationId: 'listPets', responses: responses() },
        },
      }),
    );

    expect(source).toContain(`/pets/${marker}`);
  });

  it.each<Partial<NormalizedOverrideOutput['fetch']>>([
    {},
    { runtimeImplementationStyle: 'shared', httpClientInjection: 'factory' },
  ])('leaves no marker in the output with %o', async (fetch) => {
    const source = await generate(
      document({
        '/pets': { get: { operationId: 'listPets', responses: responses() } },
      }),
      fetch,
    );

    expect(source).not.toContain('orval:');
  });
});
