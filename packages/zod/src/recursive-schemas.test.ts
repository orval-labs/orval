import vm from 'node:vm';

import {
  OutputClient,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';
import * as zod4 from 'zod';
import * as mini from 'zod/mini';
import * as zod3 from 'zod/v3';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { toScript } from '../../core/src/test-utils/typescript';
import { generateZodSections } from './index';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (schema: OpenApiReferenceObject) => ({
  'application/json': { schema },
});

const schemas = {
  Node: {
    type: 'object',
    required: ['id', 'name'],
    properties: {
      id: { type: 'string', readOnly: true },
      name: { type: 'string' },
      parent: ref('Node'),
      children: { type: 'array', items: ref('Node') },
    },
  },
  A: { type: 'object', required: ['b'], properties: { b: ref('B') } },
  B: {
    type: 'object',
    properties: { list: { type: 'array', items: ref('A') } },
  },
  Linked: {
    type: 'object',
    required: ['next'],
    properties: { next: { oneOf: [ref('Linked'), { type: 'null' }] } },
  },
  Base: { type: 'object', properties: { next: ref('Base') } },
  // Every level but the first requires `name`.
  Required: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      next: {
        allOf: [ref('Required'), { type: 'object', required: ['name'] }],
      },
    },
  },
  Marked: {
    type: 'object',
    properties: {
      next: ref('Marked'),
      kind: { type: 'string', enum: ['__REF_Marked__', 'zod.lazy'] },
    },
  },
} as unknown as Record<string, OpenApiSchemaObject>;

const generate = (
  name: string,
  zod: object,
  named = true,
  components = schemas,
  client?: OutputClient,
) => {
  const override = {
    zod: { ...zod, generate: { body: true, response: true } },
  };
  return generateZodSections(
    createTestGeneratorVerbOptions({
      operationName: 'save',
      typeName: 'save',
      verb: 'post',
      pathRoute: '/save',
      override,
    }),
    createTestGeneratorOptions({
      pathRoute: '/save',
      override,
      context: {
        override,
        ...(client && { output: { client } }),
        spec: {
          paths: {
            '/save': {
              post: {
                operationId: 'save',
                requestBody: { required: true, content: content(ref(name)) },
                responses: {
                  '200': { description: 'ok', content: content(ref(name)) },
                },
              },
            },
          },
          components: { schemas: components },
        },
      },
    }),
    named ? (model, isBody) => (isBody ? `Body<${model}>` : model) : undefined,
  );
};

interface Schema {
  safeParse: (value: unknown) => { success: boolean; data?: unknown };
}

describe.each([
  ['zod 4', zod4, { version: 4 }],
  ['zod mini', mini, { version: 4, variant: 'mini' }],
  ['zod 3', zod3, { version: 3 }],
] as const)('recursive schemas, %s', (_, zod, options) => {
  const load = async (name: string, named = true, components = schemas) => {
    const { request, response } = await generate(
      name,
      options,
      named,
      components,
    );
    const evaluate = vm.runInThisContext(
      `(zod) => {\n${toScript(`${request}\n${response}`)}\nreturn [SaveBody, SaveResponse];\n}`,
    ) as (zod: unknown) => [Schema, Schema];
    return evaluate(zod);
  };

  it.each([
    [
      'A',
      { b: { list: [{ b: { list: [{ b: {} }] } }] } },
      { b: { list: [{ b: { list: [{}] } }] } },
    ],
    [
      'Linked',
      { next: { next: { next: null } } },
      { next: { next: { next: 1 } } },
    ],
    ['Base', { next: { next: {} } }, { next: { next: 1 } }],
    [
      'Required',
      { next: { name: 'a', next: { name: 'b', next: { name: 'c' } } } },
      { next: { name: 'a', next: { name: 'b', next: {} } } },
    ],
    [
      'Marked',
      { next: { next: { kind: '__REF_Marked__' } } },
      { next: { next: { kind: 'other' } } },
    ],
  ])('validates every level of %s', async (name, valid, invalid) => {
    for (const schema of await load(name)) {
      expect(schema.safeParse(valid).success).toBe(true);
      expect(schema.safeParse(invalid).success).toBe(false);
    }
  });

  it('leaves readOnly properties out of the body at every level', async () => {
    const [body, response] = await load('Node');
    const value = {
      name: 'a',
      children: [{ name: 'b', parent: { name: 'c' } }],
    };

    expect(body.safeParse(value).success).toBe(true);
    expect(body.safeParse({ name: 'a', children: [{}] }).success).toBe(false);
    expect(response.safeParse({ ...value, id: '1' }).success).toBe(false);
    expect(response.safeParse({ id: '1', name: 'a' }).success).toBe(true);
  });

  // Without model names a cycle is cut to an unknown value, but the first
  // level is complete, so it tells what the keywords next to a ref have to do.
  it.each<[string, object]>([
    ['nothing', {}],
    ['required', { required: ['name'] }],
    ['default', { default: { name: 'new' } }],
    [
      'properties',
      { properties: { label: { type: 'string' } }, required: ['label'] },
    ],
    ['readOnly', { readOnly: true }],
    ['type', { type: ['object', 'null'] }],
    ['additionalProperties', { additionalProperties: false }],
    [
      'an additionalProperties schema',
      { additionalProperties: { type: 'number' } },
    ],
    ['patternProperties', { patternProperties: { '^x': { type: 'number' } } }],
    ['propertyNames', { propertyNames: { pattern: '^n' } }],
    ['minProperties', { minProperties: 1 }],
    ['maxProperties', { maxProperties: 1 }],
    ['dependentRequired', { dependentRequired: { name: ['next'] } }],
    ['enum', { enum: [{ name: 'a' }] }],
    ['const', { const: { name: 'a' } }],
    ['not', { not: { required: ['name'] } }],
    ['allOf', { allOf: [{ type: 'object', required: ['name'] }] }],
    [
      'oneOf',
      {
        oneOf: [
          {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' } },
          },
          {
            type: 'object',
            required: ['label'],
            properties: { label: { type: 'string' } },
          },
        ],
      },
    ],
    [
      'anyOf',
      {
        anyOf: [
          {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' } },
          },
          { type: 'null' },
        ],
      },
    ],
  ])('applies %s next to a circular ref', async (_keyword, siblings) => {
    const components = {
      Parent: {
        type: 'object',
        required: ['child'],
        properties: { child: { ...ref('Child'), ...siblings } },
      },
      Child: {
        type: 'object',
        properties: { name: { type: 'string' }, next: ref('Child') },
      },
    } as unknown as Record<string, OpenApiSchemaObject>;
    const inputs = [
      {},
      ...[
        null,
        'a',
        {},
        { name: 'a' },
        { name: 'b' },
        { name: 1 },
        { label: 'a' },
        { label: 1 },
        { x: 1 },
        { x: 'a' },
        { name: 'a', next: {} },
      ].map((child) => ({ child })),
    ];
    const parse = async (named: boolean) =>
      (await load('Parent', named, components)).map((schema) =>
        inputs.map((input) => {
          const { success, data } = schema.safeParse(input);
          return { input, success, data };
        }),
      );

    expect(await parse(true)).toEqual(await parse(false));
  });

  it('adds properties next to a circular ref to those of the component', async () => {
    const components = {
      Parent: {
        type: 'object',
        properties: {
          child: {
            ...ref('Child'),
            properties: { label: { type: 'string' } },
          },
        },
      },
      Child: {
        type: 'object',
        properties: { name: { type: 'string' }, next: ref('Child') },
      },
    } as unknown as Record<string, OpenApiSchemaObject>;
    const value = { child: { name: 'a', label: 'b' } };

    for (const schema of await load('Parent', true, components)) {
      expect(schema.safeParse(value).data).toEqual(value);
      expect(schema.safeParse({ child: { name: 1 } }).success).toBe(false);
    }
  });

  it('keeps `required` next to a circular ref to a union in an `allOf`', async () => {
    const components = {
      Parent: {
        type: 'object',
        properties: {
          child: { allOf: [{ ...ref('Union'), required: ['name'] }] },
        },
      },
      Union: {
        oneOf: [
          {
            type: 'object',
            properties: { name: { type: 'string' }, next: ref('Union') },
          },
          { type: 'string' },
        ],
      },
    } as unknown as Record<string, OpenApiSchemaObject>;

    for (const schema of await load('Parent', true, components)) {
      expect(schema.safeParse({ child: { name: 'a' } }).success).toBe(true);
      expect(schema.safeParse({ child: {} }).success).toBe(false);
    }
  });
});

it('types a request schema as its model', async () => {
  const { request, response, recursiveModels } = await generate('Node', {});

  expect(recursiveModels).toEqual(['Node']);
  expect(request).toContain('const NodeSchema: zod.ZodType<Body<Node>> =');
  expect(response).toContain('const NodeSchema: zod.ZodType<unknown> =');
});

it('cuts a cycle to an unknown value without model names', async () => {
  const { request, recursiveModels } = await generate('Base', {}, false);

  expect(recursiveModels).toEqual([]);
  expect(request).toBe(
    'export const SaveBody = zod.object({\n  "next": zod.unknown().optional()\n})',
  );
});

it.each<[string, object]>([
  ['once', {}],
  ['once with the same keywords next to each ref', { required: ['A'] }],
])('names each component of a dense graph %s', async (_, siblings) => {
  const keys = ['A', 'B', 'C', 'D', 'E', 'F'];
  const components = Object.fromEntries(
    keys.map((key) => [
      key,
      {
        type: 'object',
        properties: Object.fromEntries(
          keys.map((to) => [to, { ...ref(to), ...siblings }]),
        ),
      },
    ]),
  ) as Record<string, OpenApiSchemaObject>;
  const { request } = await generate('A', {}, true, components);

  expect(request?.match(/zod\.object\(/g)).toHaveLength(keys.length + 1);
});

it('keeps an `oneOf` with a circular member in error mode', async () => {
  const { request } = await generate('Linked', { unsupported: 'error' });

  expect(request).toContain('zod.lazy(() => LinkedSchema)');
});

it.each([OutputClient.ZOD, OutputClient.HONO, OutputClient.MCP])(
  'treats the key of a circular ref in a document as any extension, %s',
  async (client) => {
    const { request } = await generate(
      'Plain',
      {},
      client === OutputClient.MCP,
      {
        Plain: {
          type: 'object',
          properties: {
            a: {
              type: 'string',
              'x-orval-circular-ref': { ref: '#/components/schemas/Plain' },
            },
          },
        },
      } as Record<string, OpenApiSchemaObject>,
      client,
    );

    expect(request).toBe(
      'export const SaveBody = zod.object({\n  "a": zod.string().optional()\n})',
    );
  },
);
