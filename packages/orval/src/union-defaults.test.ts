import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { OpenApiDocument, ZodVariantOption } from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils';

const members = [
  {
    type: 'object',
    required: ['mode'],
    properties: { mode: { type: 'string', enum: ['a'], default: 'a' } },
  },
  {
    type: 'object',
    required: ['n'],
    properties: { n: { type: 'number' } },
  },
];

const target = {
  openapi: '3.1.0',
  info: { title: 'Union defaults', version: '1.0.0' },
  paths: {
    '/config': {
      post: {
        operationId: 'saveConfig',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  any: { anyOf: members, default: {} },
                  one: { oneOf: members, default: {} },
                  all: { allOf: [{ anyOf: members }], default: {} },
                  ref: { $ref: '#/components/schemas/Config', default: {} },
                  nested: {
                    type: 'object',
                    properties: { any: { anyOf: members } },
                    default: { any: {} },
                  },
                  set: { anyOf: members, default: { n: 1 } },
                  composed: {
                    anyOf: [
                      { allOf: [members[0]] },
                      { allOf: [{ properties: { on: { default: true } } }] },
                    ],
                    default: {},
                  },
                  never: { anyOf: [members[0], { not: {} }], default: {} },
                  mismatch: {
                    anyOf: [
                      {
                        ...members[0],
                        properties: {
                          ...members[0].properties,
                          n: { type: 'integer' },
                        },
                      },
                      {
                        type: 'object',
                        required: ['n'],
                        properties: { n: { type: 'string' } },
                      },
                    ],
                    default: { n: 1 },
                  },
                  list: {
                    anyOf: [
                      { type: 'array', items: members[0] },
                      { type: 'array', items: { type: 'number' } },
                    ],
                    default: [{}],
                  },
                  numbers: {
                    anyOf: [
                      { type: 'array', items: members[0] },
                      { type: 'array', items: { type: 'number' } },
                    ],
                    default: [1],
                  },
                  shared: {
                    anyOf: [
                      {
                        type: 'object',
                        anyOf: [{ $ref: '#/components/schemas/Common' }],
                        properties: { mode: { type: 'string', default: 'a' } },
                      },
                      {
                        type: 'object',
                        anyOf: [{ $ref: '#/components/schemas/Common' }],
                        properties: { payload: { type: 'string' } },
                      },
                    ],
                    default: { payload: 'keep' },
                  },
                  mixedEnum: {
                    anyOf: [
                      {
                        ...members[0],
                        properties: {
                          ...members[0].properties,
                          n: { type: 'object' },
                        },
                      },
                      {
                        type: 'object',
                        required: ['n'],
                        properties: { n: { enum: [{ x: 1 }, 'off'] } },
                      },
                    ],
                    default: { n: {} },
                  },
                  objectEnum: {
                    anyOf: [
                      members[0],
                      {
                        type: 'object',
                        required: ['n'],
                        properties: {
                          n: {
                            type: 'object',
                            properties: { x: { type: 'number' } },
                            allOf: [{ enum: [{ x: 1 }] }],
                          },
                        },
                      },
                    ],
                    default: { n: { x: 1 } },
                  },
                  open: {
                    anyOf: [members[0], {}],
                    default: { payload: 'keep' },
                  },
                },
              },
            },
          },
        },
        responses: { 204: { description: 'ok' } },
      },
    },
  },
  components: {
    schemas: {
      Config: { anyOf: members },
      Common: { type: 'object', properties: { n: { type: 'number' } } },
    },
  },
} as unknown as OpenApiDocument;

describe('defaults of unions that omit a nested default', () => {
  // In the package, so that the generated file resolves `zod`.
  const parent = path.resolve(import.meta.dirname, '../../zod');
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(parent, '.orval-union-defaults-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it.each<[ZodVariantOption, boolean]>([
    ['classic', false],
    ['classic', true],
    ['mini', false],
    ['mini', true],
  ])(
    'compiles and fills them in with Zod 4 %s, reusable schemas: %s',
    async (variant, generateReusableSchemas) => {
      await generateSpec(
        workspace,
        await normalizeOptions(
          {
            input: { target },
            output: {
              target: './out.ts',
              client: 'zod',
              override: {
                zod: { version: 4, variant, generateReusableSchemas },
              },
            },
          },
          workspace,
        ),
      );

      expect(
        typeCheck(
          { 'out.ts': undefined },
          {
            cwd: workspace,
            compilerOptions: {
              strict: true,
              skipLibCheck: true,
              types: [],
              module: 'ESNext',
              moduleResolution: 'bundler',
              target: 'ES2022',
            },
          },
        ),
      ).toEqual([]);
      const { SaveConfigBody } = (await import(
        /* @vite-ignore */ pathToFileURL(path.join(workspace, 'out.ts')).href
      )) as { SaveConfigBody: { parse: (value: unknown) => unknown } };
      const filled = { mode: 'a' };
      expect(SaveConfigBody.parse({})).toEqual({
        any: filled,
        one: filled,
        all: filled,
        ref: filled,
        nested: { any: filled },
        set: { n: 1 },
        composed: filled,
        never: filled,
        mismatch: { mode: 'a', n: 1 },
        list: [filled],
        numbers: [1],
        shared: { payload: 'keep' },
        mixedEnum: { mode: 'a', n: {} },
        objectEnum: { n: { x: 1 } },
        open: { payload: 'keep' },
      });
    },
  );
});
