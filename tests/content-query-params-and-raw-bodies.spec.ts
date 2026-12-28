import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

import type { RegisteredTool } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { generate } from 'orval';
import { describe, expect, test } from 'vite-plus/test';

import { typeCheck } from '../packages/core/src/test-utils/typescript';
import { zValidator } from './generated/hono/content-query-params-and-raw-bodies/endpoints.validator';
import { SearchQueryParams } from './generated/hono/content-query-params-and-raw-bodies/endpoints.zod';
import { getSearchUrl } from './generated/mcp/content-query-params-and-raw-bodies/http-client';
import { createMcpServer } from './generated/mcp/content-query-params-and-raw-bodies/mcp-server';
import { SearchInput } from './generated/mcp/content-query-params-and-raw-bodies/tool-schemas.zod';

const openFilter = { status: 'open' as const, limit: 5 };

describe('hono', () => {
  const app = new Hono().get(
    '/search',
    zValidator('query', SearchQueryParams),
    (c) => c.json(c.req.valid('query')),
  );

  test.each([
    { filter: openFilter },
    { filter: openFilter, ids: [1, 2], term: 'shoes', label: '42' },
    { filter: openFilter, page: 42, scope: 7 },
    { filter: openFilter, scope: { name: 'x' } },
    { filter: openFilter, term: '42' },
    { filter: openFilter, term: 'null' },
  ])('reads the query that the generated client sends: %j', async (params) => {
    const response = await app.request(getSearchUrl(params));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(params);
  });

  test.each([
    '',
    '?filter=open',
    '?filter={"status":"unknown"}',
    '?filter={"status":"open"}&page=x',
  ])('rejects %j', async (query) => {
    expect((await app.request(`/search${query}`)).status).toBe(400);
  });
});

describe('mcp', () => {
  test('takes a content query parameter as an object', () => {
    expect(
      SearchInput.safeParse({ queryParams: { filter: openFilter } }).success,
    ).toBe(true);
    expect(SearchInput.safeParse({ queryParams: {} }).success).toBe(false);
  });

  test('describes every tool input as JSON Schema', () => {
    const { tools } = createMcpServer();
    for (const tool of Object.values<RegisteredTool>(tools)) {
      expect(
        tool.inputSchema?.['~standard'].jsonSchema.input({
          target: 'draft-2020-12',
        }),
      ).toMatchObject({ type: 'object' });
    }
  });
});

// Both clients inline the components, as neither writes constants for them.
test.each([
  ['hono', 'endpoints.ts'],
  ['mcp', 'mcp-server.ts'],
] as const)(
  '%s compiles with `generateReusableSchemas`',
  async (client, entry) => {
    const dir = await mkdtemp(
      path.join(import.meta.dirname, '.tmp-model-checks-'),
    );
    try {
      await generate(
        {
          input: path.join(
            import.meta.dirname,
            'specifications/content-query-params-and-raw-bodies.yaml',
          ),
          output: {
            target: 'endpoints.ts',
            client,
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        dir,
      );
      const modules = import.meta.dirname + '/node_modules';
      expect(
        typeCheck(
          { [entry]: undefined },
          {
            cwd: dir,
            compilerOptions: {
              module: 'preserve',
              moduleResolution: 'bundler',
              target: 'es2022',
              lib: ['es2022', 'dom'],
              types: [],
              strict: true,
              skipLibCheck: true,
              // As in the tsconfig of this package.
              paths: {
                zod: [`${modules}/zod`],
                'zod/*': [`${modules}/zod/*`],
              },
            },
          },
        ),
      ).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
