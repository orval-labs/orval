import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

import type { OpenApiDocument, OutputOptions } from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const createSpec = (schemas: object) =>
  ({
    openapi: '3.1.0',
    info: { title: 'Recursive', version: '1.0.0' },
    paths: {
      '/holder': {
        get: {
          operationId: 'getHolder',
          responses: {
            200: {
              description: 'ok',
              content: { 'application/json': { schema: ref('Holder') } },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Holder: {
          type: 'object',
          required: ['node'],
          properties: { node: ref('Node') },
        },
        ...schemas,
      },
    },
  }) as OpenApiDocument;

const nodeWith = (properties: object) => ({
  Node: {
    type: 'object',
    required: Object.keys(properties),
    properties: { ...properties, next: ref('Node') },
  },
});

const labelled = {
  type: 'object',
  required: ['label'],
  properties: { label: { type: 'string' } },
};

describe('input types of recursive schemas', () => {
  // In the package, so that the generated files resolve `zod`.
  const parent = path.resolve(import.meta.dirname, '../../zod');
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(parent, '.orval-recursive-input-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** Generates the schemas and type-checks them together with `usage`. */
  const check = async (
    schemas: object,
    usage: string,
    {
      zod = { version: 4 },
      override,
      compilerOptions,
      ...output
    }: Omit<OutputOptions, 'target' | 'override'> & {
      zod?: NonNullable<OutputOptions['override']>['zod'];
      override?: OutputOptions['override'];
      compilerOptions?: Record<string, unknown>;
    } = {},
  ) => {
    await generateSpec(
      workspace,
      await normalizeOptions(
        {
          input: { target: createSpec(schemas) },
          output: {
            target: './out.ts',
            client: 'zod',
            ...output,
            override: {
              ...override,
              zod: { ...zod, generateReusableSchemas: true },
            },
          },
        },
        workspace,
      ),
    );
    const files = readdirSync(workspace, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .toSorted();
    let source = '';
    for (const file of files) {
      const filePath = path.join(workspace, file);
      let content = readFileSync(filePath, 'utf8');
      if (zod.version === 3) {
        content = content.replace("from 'zod'", "from 'zod/v3'");
        writeFileSync(filePath, content);
      }
      source += content;
    }
    const from = output.schemas ? './schemas' : './out';
    const errors = typeCheck(
      {
        ...Object.fromEntries(files.map((file) => [file, undefined])),
        'usage.ts': `import type { Holder } from '${from}';\n${usage}\n`,
      },
      {
        cwd: workspace,
        compilerOptions: {
          strict: true,
          skipLibCheck: true,
          types: [],
          module: 'ESNext',
          moduleResolution: 'bundler',
          target: 'ES2022',
          verbatimModuleSyntax: true,
          ...compilerOptions,
        },
      },
    );
    return { source, errors };
  };

  it.each([
    ['Zod 4', {}, 'zod.ZodType<Node, NodeInput>'],
    [
      'Zod 3',
      { zod: { version: 3 as const } },
      'zod.ZodType<Node, zod.ZodTypeDef, NodeInput>',
    ],
    [
      'Zod Mini',
      { zod: { version: 4 as const, variant: 'mini' as const } },
      'zod.ZodMiniType<Node, NodeInput>',
    ],
  ])(
    'keeps the input typed and defaults optional in %s',
    async (_, options, pin) => {
      const { source, errors } = await check(
        nodeWith({
          name: { type: 'string' },
          size: { type: 'number', default: 1 },
        }),
        `export const holder: Holder = { node: { name: 'a', next: { name: 'b' } } };
export const name: string = holder.node.name;
// @ts-expect-error the name is a string
export const wrong: Holder = { node: { name: 1 } };`,
        options,
      );

      expect(errors).toEqual([]);
      expect(source).toContain(`export const Node: ${pin} = `);
    },
  );

  it.each([
    ['Zod 4', { zod: { version: 4 as const } }],
    ['Zod 3', { zod: { version: 3 as const } }],
    ['Zod Mini', { zod: { version: 4 as const, variant: 'mini' as const } }],
  ])(
    'requires a property without a type and sets a default that applies itself in %s',
    async (_, options) => {
      const { source, errors } = await check(
        {
          ...nodeWith({
            any: { description: 'x' },
            alias: ref('Anything'),
            inline: {
              type: 'object',
              required: ['value'],
              properties: { value: {} },
            },
          }),
          Anything: { description: 'y' },
          Tree: {
            type: 'object',
            required: ['kind', 'pair'],
            properties: {
              name: { type: 'string' },
              kind: { type: 'string', enum: ['a', 'b'], default: 'a' },
              pair: {
                type: 'array',
                prefixItems: [{ type: 'string' }, { type: 'number' }],
                default: ['a', 1],
              },
              // Zod 4 does not fill in the defaults of a union member.
              ...(options.zod.version === 3 && {
                config: {
                  default: {},
                  allOf: [
                    {
                      anyOf: [
                        {
                          type: 'object',
                          required: ['mode'],
                          properties: {
                            mode: { type: 'string', enum: ['a'], default: 'a' },
                          },
                        },
                        {
                          type: 'object',
                          required: ['n'],
                          properties: { n: { type: 'number' } },
                        },
                      ],
                    },
                  ],
                },
              }),
              child: { allOf: [ref('Tree')], default: { name: 'a' } },
            },
          },
          Holder: {
            type: 'object',
            required: ['node', 'tree'],
            properties: { node: ref('Node'), tree: ref('Tree') },
          },
        },
        `const node = { any: 1, alias: 2, inline: { value: 3 } };
export const holder: Holder = { node: { ...node, next: node }, tree: {} };
// @ts-expect-error the key is required
export const wrong: Holder = { node: { alias: 2, inline: { value: 3 } }, tree: {} };`,
        options,
      );

      expect(errors).toEqual([]);
      // Only Zod 3 needs the assertion, and only for the schema that it loosens.
      expect(source.match(/ as zod\.Zod\w*Type</g) ?? []).toHaveLength(
        options.zod.version === 3 ? 1 : 0,
      );
    },
  );

  it.each([
    ['Zod 4', { zod: { version: 4 as const } }],
    ['Zod 3', { zod: { version: 3 as const } }],
    ['Zod Mini', { zod: { version: 4 as const, variant: 'mini' as const } }],
  ])('sets a date of a union in a recursive default in %s', async (_, zod) => {
    const date = {
      type: 'string',
      format: 'date-time',
      default: '2024-01-02T00:00:00Z',
    };
    const dated = { type: 'object', properties: { at: date } };
    const { source, errors } = await check(
      {
        Tree: {
          type: 'object',
          properties: {
            wrapped: { allOf: [{ anyOf: [dated] }] },
            never: {
              anyOf: [
                { type: 'string', format: 'date-time' },
                { type: 'string', enum: ['never'] },
              ],
            },
            child: {
              ...ref('Tree'),
              default: { wrapped: {}, never: date.default },
            },
          },
        },
        Holder: { type: 'object', properties: { tree: ref('Tree') } },
      },
      'export const holder: Holder = { tree: {} };',
      { ...zod, override: { useDates: true } },
    );

    expect(errors).toEqual([]);
    expect(source).toContain('"wrapped": { "at": new Date(');
    expect(source).toContain('"never": new Date(');
  });

  it('imports the input types of schemas in other files', async () => {
    const { source, errors } = await check(
      {
        ...nodeWith({ edges: { type: 'array', items: ref('Edge') } }),
        Edge: {
          type: 'object',
          required: ['to', 'weight'],
          properties: {
            to: ref('Node'),
            weight: { type: 'number', default: 1 },
          },
        },
      },
      `export const holder: Holder = { node: { edges: [{ to: { edges: [] } }] } };`,
      { schemas: { path: './schemas', type: 'zod' } },
    );

    expect(errors).toEqual([]);
    expect(source).toMatch(/import type \{ EdgeInput \} from '\.\/[Ee]dge/);
  });

  it('avoids the names of other schemas and of nested models', async () => {
    const { source, errors } = await check(
      {
        ...nodeWith({
          input: {
            type: 'object',
            required: ['depth'],
            properties: { depth: { type: 'number', default: 1 } },
          },
        }),
        NodeInput2: { type: 'string' },
      },
      `export const holder: Holder = { node: { input: {} } };`,
    );

    expect(errors).toEqual([]);
    expect(source).toContain('zod.ZodType<Node, NodeInput3>');
  });

  it('takes a default from another allOf member', async () => {
    const { errors } = await check(
      {
        Base: {
          type: 'object',
          properties: { label: { type: 'string', default: 'a' } },
        },
        Node: {
          allOf: [
            ref('Base'),
            { type: 'object', properties: { next: ref('Node') } },
            { type: 'object', required: ['label'] },
          ],
        },
      },
      `export const holder: Holder = { node: { next: {} } };`,
    );

    expect(errors).toEqual([]);
  });

  it('accepts undefined for a schema that has a default itself', async () => {
    const { errors } = await check(
      {
        Node: {
          type: 'object',
          default: {},
          properties: { next: ref('Node') },
        },
      },
      `export const holder: Holder = { node: undefined };`,
    );

    expect(errors).toEqual([]);
  });

  it('types a coerced value as unknown', async () => {
    const { errors } = await check(
      nodeWith({
        size: { type: 'number' },
        kind: { type: 'string', enum: ['a'] },
      }),
      `export const holder: Holder = { node: { size: '1', kind: 'a' } };
// @ts-expect-error an enum is not coerced
export const wrong: Holder = { node: { size: 1, kind: 'b' } };`,
      { zod: { version: 4, coerce: { body: ['number'] } } },
    );

    expect(errors).toEqual([]);
  });

  it('uses the wire keys and the wire value of a codec', async () => {
    writeFileSync(
      path.join(workspace, 'money.ts'),
      `import * as zod from 'zod';
export type Money = { cents: number };
export const moneyCodec = zod.codec(zod.string(), zod.custom<Money>(), {
  decode: (value) => ({ cents: Number(value) }),
  encode: (value) => String(value.cents),
});
`,
    );
    const { errors } = await check(
      nodeWith({ unit_price: { type: 'string', format: 'money' } }),
      `export const holder: Holder = { node: { unit_price: '5' } };`,
      {
        override: {
          namingConvention: { properties: 'camelCase' },
          formatType: {
            money: {
              type: 'Money',
              import: { name: 'Money', importPath: './money' },
              zod: {
                codec: 'moneyCodec',
                codecImport: { name: 'moneyCodec', importPath: './money' },
              },
            },
          },
        },
      },
    );

    expect(errors).toEqual([]);
  });

  it('avoids name clashes between nested models of the input and the output', async () => {
    const nested = {
      type: 'object',
      properties: { a: { type: 'string' } },
    };
    const { errors } = await check(
      nodeWith({ meta: nested, input_meta: nested }),
      `export const holder: Holder = { node: { meta: {}, input_meta: {} } };`,
    );

    expect(errors).toEqual([]);
  });

  it.each([
    ['string', 'a', 'b'],
    ['number', 1, 2],
  ])('keeps a %s enum typed when its type is coerced', async (type, a, b) => {
    const { errors } = await check(
      nodeWith({ kind: { type, enum: [a] }, fixed: { type, const: a } }),
      `const kind = ${JSON.stringify(a)};
export const holder: Holder = { node: { kind, fixed: kind } };
// @ts-expect-error not a member of the enum
export const wrong: Holder = { node: { kind: ${JSON.stringify(b)}, fixed: kind } };`,
      { zod: { version: 4, coerce: { body: true } } },
    );

    expect(errors).toEqual([]);
  });

  it('keeps a default optional when a referenced allOf member requires it', async () => {
    const { errors } = await check(
      {
        Requirements: { type: 'object', required: ['label'] },
        Node: {
          allOf: [
            ref('Requirements'),
            {
              type: 'object',
              properties: {
                label: { type: 'string', default: 'a' },
                next: ref('Node'),
              },
            },
          ],
        },
      },
      `export const holder: Holder = { node: { next: {} } };`,
    );

    expect(errors).toEqual([]);
  });

  describe.each([
    ['referenced', { Labelled: labelled }, ref('Labelled')],
    ['inline', {}, labelled],
  ])(
    'a key that a %s allOf member declares and requires',
    (_, schemas, member) => {
      const node = {
        ...schemas,
        Node: {
          allOf: [
            member,
            {
              type: 'object',
              properties: {
                label: { type: 'string', default: 'a' },
                next: ref('Node'),
              },
            },
          ],
        },
      };

      it('stays required next to a default', async () => {
        const { errors } = await check(
          node,
          `export const holder: Holder = { node: { label: 'a' } };
// @ts-expect-error the validator of the member rejects a missing label
export const wrong: Holder = { node: {} };`,
        );

        expect(errors).toEqual([]);
      });

      it('compiles when strict objects are merged', async () => {
        const { errors } = await check(
          node,
          `export const holder: Holder = { node: { label: 'a' } };`,
          { zod: { version: 4, strict: { body: true } } },
        );

        expect(errors).toEqual([]);
      });
    },
  );

  it.each([
    ['nullable', ['object', 'null'], 'null'],
    ['non-nullable', 'object', "{ label: 'a' }"],
  ])('keeps a %s type next to an inlined $ref', async (_, type, node) => {
    const { errors } = await check(
      {
        Labelled: labelled,
        Node: {
          allOf: [
            { ...ref('Labelled'), type },
            {
              type,
              properties: {
                label: { type: 'string', default: 'a' },
                next: ref('Node'),
              },
            },
          ],
        },
      },
      `export const holder: Holder = { node: ${node} };`,
      { zod: { version: 4, strict: { body: true } } },
    );

    expect(errors).toEqual([]);
  });

  it('ends the inlining of a base schema and its subtype', async () => {
    const { source } = await check(
      {
        Base: {
          type: 'object',
          required: ['label'],
          oneOf: [ref('Dog')],
        },
        Dog: {
          allOf: [
            ref('Base'),
            { type: 'object', properties: { bark: { type: 'boolean' } } },
          ],
        },
        Node: {
          allOf: [
            ref('Base'),
            {
              type: 'object',
              properties: {
                label: { type: 'string', default: 'a' },
                next: ref('Node'),
              },
            },
          ],
        },
      },
      `export const holder: Holder = { node: { next: {} } };`,
    );

    // The output types of this cycle do not compile, with or without inputs.
    expect(source).toContain('zod.ZodType<Node, NodeInput>');
  });

  it('ends the inlining of a schema that contains the composition', async () => {
    const { errors } = await check(
      {
        Requirements: {
          type: 'object',
          required: ['label'],
          properties: {
            node: {
              allOf: [
                ref('Requirements'),
                {
                  type: 'object',
                  properties: { label: { type: 'string', default: 'a' } },
                },
              ],
            },
          },
        },
        Node: ref('Requirements'),
      },
      `export type Node = Holder['node'];`,
    );

    expect(errors).toEqual([]);
  });

  it('lets the properties next to a $ref replace those of its target', async () => {
    const { errors } = await check(
      {
        Labelled: {
          ...labelled,
          properties: { ...labelled.properties, extra: { type: 'number' } },
        },
        Node: {
          allOf: [
            {
              ...ref('Labelled'),
              properties: labelled.properties,
              additionalProperties: true,
            },
            {
              type: 'object',
              additionalProperties: true,
              properties: {
                label: { type: 'string', default: 'a' },
                next: ref('Node'),
              },
            },
          ],
        },
      },
      `export const holder: Holder = { node: { label: 'a', extra: 'wire' } };`,
      { zod: { version: 4, strict: { body: true } } },
    );

    expect(errors).toEqual([]);
  });

  it('requires the keys of both a $ref and its siblings', async () => {
    const { errors } = await check(
      {
        Labelled: {
          type: 'object',
          required: ['label', 'other'],
          properties: { ...labelled.properties, other: { type: 'string' } },
        },
        Node: {
          allOf: [
            { ...ref('Labelled'), required: ['label'] },
            {
              type: 'object',
              properties: {
                label: { type: 'string', default: 'a' },
                next: ref('Node'),
              },
            },
          ],
        },
      },
      `export const holder: Holder = { node: { other: 'b' } };
// @ts-expect-error the validator requires the key
export const wrong: Holder = { node: {} };`,
      { zod: { version: 4, strict: { body: true } } },
    );

    expect(errors).toEqual([]);
  });

  it('compiles defaults with exactOptionalPropertyTypes', async () => {
    const { errors } = await check(
      {
        Node: {
          type: 'object',
          required: ['size', 'nested', 'children'],
          properties: {
            size: { type: 'number', default: 1 },
            nested: {
              type: 'object',
              required: ['on'],
              properties: { on: { type: 'boolean', default: true } },
            },
            children: { type: 'array', items: ref('Node') },
          },
        },
      },
      `export const holder: Holder = { node: { size: undefined, nested: {}, children: [] } };
// @ts-expect-error the size is a number
export const wrong: Holder = { node: { size: 'a', nested: {}, children: [] } };`,
      { compilerOptions: { exactOptionalPropertyTypes: true } },
    );

    expect(errors).toEqual([]);
  });
});
