import vm from 'node:vm';

import {
  type OpenApiParameterObject,
  OutputClient,
  type ZodCoerceType,
  type ZodVariantOption,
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
import { generateZod, generateZodSections } from './index';

const json = (name: string, schema: object, required = false) =>
  ({
    name,
    in: 'query',
    required,
    content: { 'application/json': { schema } },
  }) as OpenApiParameterObject;

const parameters = [
  json('filter', { $ref: '#/components/schemas/Filter' }, true),
  json('ids', { type: 'array', items: { type: 'number' } }),
  json('sort', { type: 'array', items: { type: 'string' }, default: ['id'] }),
  json('term', { type: 'string' }),
];

const generate = async (
  client: OutputClient,
  zod: {
    version?: 3 | 4;
    variant?: ZodVariantOption;
    generateReusableSchemas?: boolean;
    unsupported?: 'error';
    coerce?: { query: ZodCoerceType[] };
  } = {},
  queryParameters = parameters,
  useDates = false,
) => {
  const override = {
    useDates,
    zod: { ...zod, generate: { query: true, param: true, header: true } },
  };
  const options = createTestGeneratorOptions({
    pathRoute: '/search',
    override,
    context: {
      output: { client },
      override,
      spec: {
        paths: {
          '/search': {
            get: {
              operationId: 'search',
              parameters: queryParameters,
              responses: { '204': { description: 'ok' } },
            },
          },
        },
        components: {
          schemas: {
            Filter: {
              type: 'object',
              required: ['status'],
              properties: { status: { type: 'string' } },
            },
            Tree: {
              type: 'object',
              properties: { child: { $ref: '#/components/schemas/Tree' } },
            },
          },
        },
      },
    },
  });
  const { implementation } = await generateZod(
    createTestGeneratorVerbOptions({
      operationName: 'search',
      typeName: 'search',
      pathRoute: '/search',
      override,
    }),
    options,
    client,
  );
  return implementation;
};

interface QuerySchema {
  safeParse: (value: unknown) => { success: boolean; data?: unknown };
}

const evaluate = (implementation: string, zod: unknown) => {
  const load = vm.runInThisContext(
    `(zod) => {\n${toScript(implementation)}\nreturn SearchQueryParams;\n}`,
  ) as (zod: unknown) => QuerySchema;
  return load(zod);
};

describe.each([
  ['zod 4', zod4, { version: 4 }],
  ['zod mini', mini, { version: 4, variant: 'mini' }],
  ['zod 3', zod3, { version: 3 }],
] as const)('query parameters declared with content, %s', (_, zod, options) => {
  it('validates the value itself', async () => {
    const schema = evaluate(await generate(OutputClient.ZOD, options), zod);

    expect(
      schema.safeParse({ filter: { status: 'open' }, ids: [1] }),
    ).toMatchObject({
      success: true,
      data: { filter: { status: 'open' }, ids: [1], sort: ['id'] },
    });
    expect(schema.safeParse({}).success).toBe(false);
  });

  it('decodes the raw query string for hono', async () => {
    const schema = evaluate(await generate(OutputClient.HONO, options), zod);

    expect(
      schema.safeParse({
        filter: '{"status":"open"}',
        ids: '[1,2]',
        sort: '["name"]',
        term: '42',
      }),
    ).toMatchObject({
      success: true,
      data: {
        filter: { status: 'open' },
        ids: [1, 2],
        sort: ['name'],
        term: '42',
      },
    });
    expect(schema.safeParse({ filter: '{"status":"open"}' })).toMatchObject({
      success: true,
      data: { filter: { status: 'open' }, sort: ['id'] },
    });
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ filter: 'open' }).success).toBe(false);
  });
});

it('keeps a component $ref under content as a named reference', async () => {
  expect(
    await generate(OutputClient.ZOD, { generateReusableSchemas: true }),
  ).toContain('"filter": Filter,');
});

it.each([OutputClient.HONO, OutputClient.MCP])(
  'inlines components for %s, which writes no component constants',
  async (client) => {
    expect(await generate(client, { generateReusableSchemas: true })).toBe(
      await generate(client),
    );
  },
);

describe.each([
  ['zod 4', zod4, { version: 4 }],
  ['zod mini', mini, { version: 4, variant: 'mini' }],
  ['zod 3', zod3, { version: 3 }],
] as const)('raw query string for hono, %s', (_, zod, options) => {
  const parser = async (schema: object) => {
    const query = evaluate(
      await generate(OutputClient.HONO, options, [json('q', schema)]),
      zod,
    );
    return (value?: string) =>
      query.safeParse(value === undefined ? {} : { q: value });
  };
  const object = { type: 'object', properties: { a: { type: 'string' } } };
  const filter = { $ref: '#/components/schemas/Filter' };
  const integer = { type: 'integer' };

  it.each([
    ['integer', integer, '42', 42],
    ['number', { type: 'number' }, '1.5', 1.5],
    ['boolean', { type: 'boolean' }, 'true', true],
    ['boolean', { type: 'boolean' }, 'false', false],
    ['nullable integer', { type: ['integer', 'null'] }, 'null', null],
    ['nullable integer', { type: ['integer', 'null'] }, '42', 42],
    ['enum of numbers', { type: 'integer', enum: [1, 2] }, '2', 2],
    [
      'named enum of numbers',
      { type: 'integer', enum: [1, 2], 'x-enumNames': ['one', 'two'] },
      '2',
      2,
    ],
    ['constant number', { type: 'integer', const: 3 }, '3', 3],
    ['object', object, '{"a":"x"}', { a: 'x' }],
    ['object without a type', { properties: object.properties }, '{}', {}],
    ['map', { type: 'object', additionalProperties: {} }, '{"b":1}', { b: 1 }],
    ['array', { type: 'array', items: { type: 'number' } }, '[1]', [1]],
    ['$ref to an object', filter, '{"status":"x"}', { status: 'x' }],
    ['allOf', { allOf: [filter, object] }, '{"status":"x"}', { status: 'x' }],
    [
      'object or integer',
      { oneOf: [object, integer] },
      '{"a":"x"}',
      { a: 'x' },
    ],
    ['object or integer', { oneOf: [object, integer] }, '42', 42],
    [
      'object or array',
      { oneOf: [object, { type: 'array', items: {} }] },
      '[1]',
      [1],
    ],
    ['nullable object', { ...object, type: ['object', 'null'] }, 'null', null],
    ['object or null', { anyOf: [object, { type: 'null' }] }, 'null', null],
  ])('decodes: %s, %#', async (_, schema, value, expected) => {
    const parse = await parser(schema);
    expect(parse(value)).toMatchObject({
      success: true,
      data: { q: expected },
    });
    expect(parse().success).toBe(true);
    expect(parse('shoes').success).toBe(false);
  });

  it.each([
    ['string', { type: 'string' }],
    ['nullable string', { type: ['string', 'null'] }],
    ['object or string', { oneOf: [object, { type: 'string' }] }],
    ['type list with a string', { type: ['object', 'string'] }],
    ['any value', {}],
    ['enum with strings', { enum: ['shoes', '42', 'true', 'null', '{}'] }],
    [
      'named enum of strings',
      {
        type: 'string',
        enum: ['shoes', '42', 'true', 'null', '{}'],
        'x-enumNames': ['a', 'b', 'c', 'd', 'e'],
      },
    ],
    ['integer or string', { anyOf: [integer, { type: 'string' }] }],
  ])('keeps the text: %s', async (_, schema) => {
    const parse = await parser(schema);
    for (const value of ['shoes', '42', 'true', 'null', '{}']) {
      expect(parse(value)).toMatchObject({ success: true, data: { q: value } });
    }
    expect(parse().success).toBe(true);
  });

  const auto = { const: 'auto' };

  it.each([
    ['constant or integer', { anyOf: [auto, integer] }, 'auto', 'auto'],
    ['constant or integer', { anyOf: [auto, integer] }, '42', 42],
    ['constant or object', { oneOf: [auto, object] }, '{"a":"x"}', { a: 'x' }],
    ['enum of both', { enum: ['auto', '1', 1, 2] }, '1', '1'],
    ['enum of both', { enum: ['auto', '1', 1, 2] }, '2', 2],
    ['nullable enum', { enum: ['auto', null] }, 'null', null],
    [
      'short string or integer',
      { anyOf: [{ type: 'string', maxLength: 1 }, integer] },
      '42',
      42,
    ],
    [
      'short string or integer',
      { anyOf: [{ type: 'string', maxLength: 1 }, integer] },
      '4',
      '4',
    ],
  ])(
    'decodes a text that is not a valid string: %s, %#',
    async (_, schema, value, expected) => {
      const parse = await parser(schema);
      expect(parse(value)).toMatchObject({
        success: true,
        data: { q: expected },
      });
      expect(parse().success).toBe(true);
      expect(parse('shoes').success).toBe(false);
      expect(parse('[1]').success).toBe(false);
    },
  );

  it('applies the default of a union with a string', async () => {
    const parse = await parser({ anyOf: [auto, integer], default: 'auto' });
    expect(parse()).toMatchObject({ success: true, data: { q: 'auto' } });
    expect(parse('42')).toMatchObject({ success: true, data: { q: 42 } });
  });

  it('reads a coerced date as text and as JSON', async () => {
    const query = evaluate(
      await generate(
        OutputClient.HONO,
        { ...options, coerce: { query: ['date'] } },
        [json('q', { type: 'string', format: 'date-time' })],
        true,
      ),
      zod,
    );
    const text = '2026-01-02T03:04:05.000Z';
    const date = new Date(text);

    // The axios client sends the text. The fetch, angular and solid-start
    // clients send JSON.
    expect(query.safeParse({ q: text })).toMatchObject({ data: { q: date } });
    expect(query.safeParse({ q: JSON.stringify(date) })).toMatchObject({
      data: { q: date },
    });
    expect(query.safeParse({ q: 'shoes' }).success).toBe(false);
    expect(query.safeParse({}).success).toBe(true);
  });

  it('keeps the text of a string format and a constant', async () => {
    const date = await parser({ type: 'string', format: 'date' });
    expect(date('2026-01-02')).toMatchObject({ data: { q: '2026-01-02' } });

    const constant = await parser({ type: 'string', const: '42' });
    expect(constant('42')).toMatchObject({ data: { q: '42' } });
  });
});

it.each([
  [OutputClient.HONO, false],
  [OutputClient.MCP, false],
  [OutputClient.ZOD, true],
])(
  'names the option that keeps a circular $ref only where it works: %s',
  async (client, expected) => {
    const generated = generate(client, { unsupported: 'error' }, [
      json('q', { $ref: '#/components/schemas/Tree' }),
    ]);
    await expect(generated).rejects.toThrow('Circular $ref');
    const { message } = (await generated.catch(
      (error: unknown) => error,
    )) as Error;
    expect(message.includes('generateReusableSchemas')).toBe(expected);
  },
);

describe('names of the request schemas', () => {
  const bodyName = async (contentType: string, generateBody = true) => {
    const override = { zod: { generate: { body: generateBody } } };
    const { requestSchemas } = await generateZodSections(
      createTestGeneratorVerbOptions({
        verb: 'post',
        operationName: 'upload',
        typeName: 'upload',
        pathRoute: '/files',
        override,
      }),
      createTestGeneratorOptions({
        pathRoute: '/files',
        context: {
          spec: {
            paths: {
              '/files': {
                post: {
                  requestBody: {
                    content: { [contentType]: { schema: { type: 'string' } } },
                  },
                  responses: {},
                },
              },
            },
          },
        },
      }),
    );
    return requestSchemas.body;
  };

  it.each([
    ['application/json', 'UploadBody'],
    ['application/x-www-form-urlencoded', 'UploadBody'],
    ['application/octet-stream', undefined],
    ['image/png', undefined],
    ['text/plain', undefined],
    ['application/xml', undefined],
  ])('names a %s body %s', async (contentType, expected) => {
    expect(await bodyName(contentType)).toBe(expected);
  });

  it('names no body when its generation is off', async () => {
    expect(await bodyName('application/json', false)).toBeUndefined();
  });
});
