import vm from 'node:vm';

import {
  OutputClient,
  type OpenApiDocument,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';
import * as zod4 from 'zod';
import * as mini from 'zod/mini';
import * as zod3 from 'zod/v3';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { toScript } from '../../core/src/test-utils/typescript';
import {
  generateZodSections,
  generateZodValidationSchemaDefinition,
} from './index';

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
  namingConvention = {},
  packageJson?: object,
) => {
  const override = {
    namingConvention,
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
        ...((client ?? packageJson) && { output: { client, packageJson } }),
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

  describe('a `$dynamicRef` that reads itself without a property', () => {
    const node = { $dynamicRef: '#node' };
    const text = { type: 'string' };
    const named = {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' } },
    };
    const nodeWith = (schema: object, others = {}) =>
      ({
        Node: { $dynamicAnchor: 'node', ...schema },
        ...others,
      }) as unknown as typeof schemas;

    it.each([
      ['anyOf', nodeWith({ anyOf: [node, text] })],
      ['oneOf', nodeWith({ oneOf: [node, text] })],
      ['allOf', nodeWith({ allOf: [node, named] })],
      ['a nested composition', nodeWith({ anyOf: [{ allOf: [node] }, text] })],
      ['no composition', nodeWith(node)],
      [
        'a `$ref` to another component',
        nodeWith({ anyOf: [ref('Other'), text] }, { Other: { anyOf: [node] } }),
      ],
      [
        'a `$ref` back to the component',
        nodeWith(
          { anyOf: [{ $dynamicRef: '#other' }, text] },
          { Other: { $dynamicAnchor: 'other', oneOf: [ref('Node')] } },
        ),
      ],
      [
        'a template',
        nodeWith(
          {
            allOf: [
              {
                $defs: { item: { $dynamicAnchor: 'item', ...ref('Node') } },
                ...ref('Template'),
              },
            ],
          },
          {
            Template: {
              $defs: { item: { $dynamicAnchor: 'item', not: {} } },
              anyOf: [{ $dynamicRef: '#item' }, text],
            },
          },
        ),
      ],
      [
        'an item next to it',
        nodeWith({ anyOf: [node, { type: 'array', items: node }] }),
      ],
    ])('is cut in %s', async (_, components) => {
      const kept = await generate('Node', options, true, components);
      const cut = await generate('Node', options, false, components);
      expect(kept.request).toBe(cut.request);
      expect(kept.response).toBe(cut.response);

      for (const schema of await load('Node', true, components)) {
        expect(schema.safeParse({ name: 'a' }).success).toBe(true);
      }
    });

    it('is cut in a component that extends it', async () => {
      const components = {
        Base: { $dynamicAnchor: 'node', anyOf: [node, named] },
        Node: { $dynamicAnchor: 'node', allOf: [ref('Base'), named] },
      } as unknown as typeof schemas;

      for (const schema of await load('Node', true, components)) {
        expect(schema.safeParse({ name: 'a' }).success).toBe(true);
        expect(schema.safeParse({}).success).toBe(false);
      }
    });

    it.each([
      ['first', (members: object[]) => members],
      ['last', (members: object[]) => members.toReversed()],
    ])('is found with the longest path %s', async (_, order) => {
      const read = (name: string) => ({ anyOf: [ref(name)] });
      const components = {
        Leaf: { $dynamicAnchor: 'self', type: 'string' },
        Node: {
          $defs: { self: { $dynamicAnchor: 'self', ...ref('Node') } },
          anyOf: order([{ ...ref('R'), ...read('X') }, ref('X')]),
        },
        R: { anyOf: [{ $dynamicRef: '#self' }, text] },
        X: read('Y'),
        Y: read('R'),
      } as unknown as typeof schemas;

      const kept = await generate('Node', options, true, components);
      const cut = await generate('Node', options, false, components);
      expect(kept.request).toBe(cut.request);
      for (const schema of await load('Node', true, components)) {
        expect(schema.safeParse('a').success).toBe(true);
      }
    });

    const list = { type: 'object', properties: { next: ref('List') } };

    it.each([
      [
        'a node that also has a `$ref`',
        nodeWith(
          { anyOf: [{ ...ref('Named'), ...node }, text] },
          { Named: named },
        ),
      ],
      [
        'a part of a component that is a ref itself',
        nodeWith(
          {
            $defs: { Self: ref('Node') },
            anyOf: [{ ...ref('List'), anyOf: [ref('Node/$defs/Self')] }, text],
          },
          { List: list },
        ),
      ],
      [
        'a part of a component that holds the ref',
        nodeWith({
          type: 'object',
          properties: {
            next: ref('Node'),
            part: {
              anyOf: [{ ...ref('Node'), anyOf: [ref('Node/properties/part')] }],
            },
          },
        }),
      ],
    ])('is cut in %s', async (_, components) => {
      for (const schema of await load('Node', true, components)) {
        expect(() => schema.safeParse('a')).not.toThrow();
        expect(schema.safeParse({ name: 'a', part: {} }).success).toBe(true);
      }
    });

    // `List` has an end, but not with a composition next to it that reads `Node`.
    it.each([
      ['a `$ref`', ref('Node'), 'anyOf'],
      ['a `$dynamicRef`', node, 'anyOf'],
      ['a `$dynamicRef` in `allOf`', node, 'allOf'],
    ])('is cut in %s next to another ref', async (_, member, keyword) => {
      const next = { ...ref('List'), [keyword]: [member] };
      const components = nodeWith({ anyOf: [next, text] }, { List: list });

      for (const schema of await load('Node', true, components)) {
        expect(schema.safeParse('a').success).toBe(true);
      }
    });

    it('is cut where its own component gives it another scope', async () => {
      const inline = {
        $dynamicAnchor: 'node',
        anyOf: [{ ...ref('Holder'), allOf: [node] }],
      };
      const components = nodeWith(
        { allOf: [inline, text] },
        { Holder: { type: 'object', properties: { next: ref('Node') } } },
      );

      for (const schema of await load('Node', true, components)) {
        expect(schema.safeParse(1).success).toBe(false);
      }
    });

    // Without a limit these searches take 2^25 or 30! steps, so they fail on
    // any runner, and a slow runner still has time for a search with a limit.
    const TIMEOUT = 30_000;
    const LAYERS = 25;
    const layers = Array.from({ length: LAYERS }, (_, layer) => layer);
    const parts = Array.from({ length: 30 }, (_, index) => `Part${index}`);

    it.each([
      [
        'layers of components',
        Object.fromEntries(
          layers.flatMap((layer) =>
            ['A', 'B'].map((side): [string, object] => [
              `Layer${layer}${side}`,
              {
                $dynamicAnchor: `layer${layer}${side}`,
                oneOf: ['A', 'B']
                  .filter(() => layer < LAYERS - 1)
                  .map((next) => ref(`Layer${layer + 1}${next}`)),
              },
            ]),
          ),
        ),
      ],
      [
        'components that all read each other',
        Object.fromEntries(
          parts.map((part) => [part, { allOf: parts.map((to) => ref(to)) }]),
        ),
      ],
    ])(
      'is looked for once in %s',
      async (_, others) => {
        const components = nodeWith({ properties: { next: node } }, others);

        const { request } = await generate('Node', options, true, components);

        expect(request).toContain('() => NodeSchema');
      },
      TIMEOUT,
    );

    // Each layer doubles the number of scopes.
    const anchored = (name: string) => ({ $dynamicAnchor: name });
    const inDefs = Object.fromEntries(
      layers.flatMap((layer) =>
        ['A', 'B'].map((side): [string, object] => [
          `Layer${layer}${side}`,
          {
            ...anchored('shared'),
            $defs: {
              own: { ...anchored(`own${layer}${side}`), ...ref('Node') },
            },
            allOf: ['A', 'B']
              .filter(() => layer < LAYERS - 1)
              .map((next) => ref(`Layer${layer + 1}${next}`)),
          },
        ]),
      ),
    );
    const inMembers = Object.fromEntries(
      layers.map((layer): [string, object] => [
        `Layer${layer}`,
        {
          oneOf: ['A', 'B'].map((side) => ({
            ...anchored(`own${layer}${side}`),
            oneOf: [layer < LAYERS - 1 ? ref(`Layer${layer + 1}`) : text],
          })),
        },
      ]),
    );
    const readAll = {
      All: {
        properties: Object.fromEntries(
          layers.flatMap((layer) =>
            ['A', 'B'].map((side) => [
              `${layer}${side}`,
              { $dynamicRef: `#own${layer}${side}` },
            ]),
          ),
        ),
      },
    };

    it.each([
      ['`$defs`', inDefs],
      ['`$defs`, all in use', { ...inDefs, ...readAll }],
      ['members', inMembers],
      ['members, all in use', { ...inMembers, ...readAll }],
    ])(
      'is looked for in a bounded time with anchors in %s',
      async (_, others) => {
        const components = nodeWith({ properties: { next: node } }, others);

        const { request } = await generate('Node', options, true, components);

        expect(request).toContain('() => NodeSchema');
      },
      TIMEOUT,
    );

    it(
      'is taken for granted when there are too many scopes to search',
      async () => {
        const components = nodeWith(
          {
            properties: {
              next: ref('Node'),
              layer: { ...ref('Node'), anyOf: [ref('Layer0')] },
            },
          },
          { ...inMembers, ...readAll },
        );

        const kept = await generate('Node', options, true, components);

        expect(kept.request).toContain('() => NodeSchema');
        expect(kept.request).not.toContain('Variant');
      },
      TIMEOUT,
    );

    it('stays with another binding of the same template', async () => {
      const bind = (name: string) => ({
        $defs: { item: { $dynamicAnchor: 'item', ...ref(name) } },
        ...ref('Template'),
      });
      const components = {
        Template: {
          $defs: { item: { $dynamicAnchor: 'item', not: {} } },
          anyOf: [{ $dynamicRef: '#item' }, { type: 'number' }],
        },
        Node: {
          allOf: [bind('Leaf')],
          properties: { next: ref('Node') },
        },
        // It reads `Node`, which does not read it.
        Outer: { allOf: [bind('Node')] },
        Leaf: named,
      } as unknown as typeof schemas;

      for (const schema of await load('Node', true, components)) {
        const nest = (next: unknown) => ({
          name: 'a',
          next: { name: 'b', next },
        });
        expect(schema.safeParse(nest({ name: 'c' })).success).toBe(true);
        expect(schema.safeParse(nest({})).success).toBe(false);
      }
    });
  });

  describe('a circular ref next to a ref to a part of a component', () => {
    const tagged = (others = {}) => ({
      type: 'object',
      required: ['tag'],
      properties: { tag: { type: 'string' }, ...others },
    });
    const nodeNextTo = (members: object, parts: object) =>
      ({
        Node: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            next: { ...ref('Node'), ...members },
            own: tagged(),
          },
        },
        Parts: { type: 'object', ...parts },
      }) as unknown as typeof schemas;
    const meta = { properties: { meta: tagged() } };
    const toMeta = ref('Parts/properties/meta');

    it.each([
      ['in `allOf`', nodeNextTo({ allOf: [toMeta] }, meta)],
      ['in `anyOf`', nodeNextTo({ anyOf: [toMeta] }, meta)],
      ['in `oneOf`', nodeNextTo({ oneOf: [toMeta] }, meta)],
      [
        'of the component itself',
        nodeNextTo({ allOf: [ref('Node/properties/own')] }, {}),
      ],
      [
        'that has a property with the component',
        nodeNextTo(
          { allOf: [toMeta] },
          { properties: { meta: tagged({ owner: ref('Node') }) } },
        ),
      ],
      [
        'that is a ref to another part',
        nodeNextTo(
          { allOf: [ref('Parts/$defs/Alias')] },
          { ...meta, $defs: { Alias: toMeta } },
        ),
      ],
    ])('stays with a part %s', async (_, components) => {
      for (const schema of await load('Node', true, components)) {
        const nest = (label: unknown) => ({
          next: { tag: 'a', next: { tag: 'b', next: { tag: 'c', label } } },
        });
        expect(schema.safeParse(nest('d')).success).toBe(true);
        expect(schema.safeParse(nest(1)).success).toBe(false);
        const untagged = { next: { tag: 'a', next: { label: 'b' } } };
        expect(schema.safeParse(untagged).success).toBe(false);
      }
    });

    // A part with the same ref in it as `Node/properties/next`.
    const members = { anyOf: [ref('Parts/$defs/Back')] };
    const back = { anyOf: [{ ...ref('Node'), ...members }, tagged()] };

    it.each([
      ['directly', { Back: back }],
      [
        'through another part',
        { Back: { anyOf: [ref('Parts/$defs/Next'), tagged()] }, Next: back },
      ],
    ])('is cut when the part leads back to it %s', async (_, $defs) => {
      const components = nodeNextTo(members, { $defs });

      for (const schema of await load('Node', true, components)) {
        const value = { next: { next: { label: 'a' } } };
        expect(schema.safeParse(value).success).toBe(true);
      }
    });
  });

  // A ref that stays is rendered without the scope around it.
  describe('a ref to a component that reads the scope around it', () => {
    const leaves = {
      Text: { $dynamicAnchor: 'item', type: 'string' },
      Count: { type: 'integer' },
      Box: {
        type: 'object',
        properties: { value: { $dynamicRef: '#item' }, next: ref('Box') },
      },
    };
    const bound = {
      $defs: { item: { $dynamicAnchor: 'item', ...ref('Count') } },
    };

    it.each([
      ['next to the ref', { allOf: [{ ...bound, ...ref('Box') }] }],
      ['around the ref', { ...bound, allOf: [ref('Box')] }],
    ])('accepts what an anchor %s points at', async (_, CountBox) => {
      const components = { ...leaves, CountBox } as unknown as typeof schemas;

      for (const schema of await load('CountBox', true, components)) {
        expect(schema.safeParse({ value: 1 }).success).toBe(true);
        expect(schema.safeParse({ value: 'a' }).success).toBe(false);
        expect(schema.safeParse({ next: { value: 1 } }).success).toBe(true);
      }
    });

    it('accepts what an anchor points at through a part of a component', async () => {
      const components = {
        ...leaves,
        Envelope: { $defs: { Inner: { $dynamicRef: '#item' } } },
        Box: {
          type: 'object',
          properties: { value: ref('Envelope/$defs/Inner'), next: ref('Box') },
        },
        CountBox: { ...bound, allOf: [ref('Box')] },
      } as unknown as typeof schemas;

      for (const schema of await load('CountBox', true, components)) {
        expect(schema.safeParse({ next: { value: 1 } }).success).toBe(true);
      }
    });

    // Both keywords apply, so a value that is no `Child` is not valid.
    it('stays next to a `$dynamicRef`', async () => {
      const components = {
        Text: leaves.Text,
        Child: {
          type: 'object',
          properties: { child: { ...ref('Child'), $dynamicRef: '#item' } },
        },
      } as unknown as typeof schemas;

      for (const schema of await load('Child', true, components)) {
        expect(schema.safeParse({ child: 'a' }).success).toBe(false);
      }
    });

    it('accepts what a `$dynamicRef` next to the ref points at', async () => {
      const self = { $dynamicRef: '#self' };
      const components = {
        Leaf: { $dynamicAnchor: 'self', type: 'string' },
        Tree: {
          type: 'object',
          properties: { parent: ref('Tree'), node: ref('Node') },
        },
        Node: {
          $defs: { self: { $dynamicAnchor: 'self', ...ref('Node') } },
          anyOf: [
            {
              ...ref('Tree'),
              anyOf: [
                self,
                { type: 'object', required: ['k'], properties: { k: self } },
              ],
            },
            { type: 'string' },
          ],
        },
      } as unknown as typeof schemas;

      for (const schema of await load('Tree', true, components)) {
        const value = { node: { k: { k: 'a' } } };
        expect(schema.safeParse(value).success).toBe(true);
      }
    });
  });

  it('gives each empty array constant of a circular schema a type', async () => {
    const strings = { type: 'array', items: { type: 'string' } };
    const components = {
      Tree: {
        type: 'object',
        properties: {
          tags: { ...strings, default: [] },
          rows: { type: 'array', items: strings, default: [[]] },
          children: { type: 'array', items: ref('Tree'), default: [] },
          lists: ref('List'),
        },
      },
      List: { type: 'array', items: ref('List'), default: [] },
    } as unknown as typeof schemas;

    const { request } = await generate('Tree', options, true, components);

    expect(request).toContain('\nconst treeSchemaTagsDefault: never[] = [];');
    expect(request).toContain(
      '\nconst treeSchemaChildrenDefault: never[] = [];',
    );
    expect(request).toContain('\nconst listSchemaDefault: never[] = [];');
    // The other constants have a type already.
    expect(request).toContain('\nconst treeSchemaRowsDefault = [[]];');
    expect(request).toContain('export const saveBodyTagsDefault = [];');
    const empty = { tags: [], rows: [[]], children: [], lists: [] };
    for (const schema of await load('Tree', true, components)) {
      expect(schema.safeParse({ children: [{}] }).data).toEqual({
        ...empty,
        children: [empty],
      });
    }
  });

  describe('a filled default that sets a circular ref', () => {
    const kind = { type: 'string', enum: ['a', 'b'] };
    const flag = { type: 'boolean', const: true };
    const pair = {
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'number' }],
    };
    const list = (items: object, item: object) => ({
      type: 'array',
      items,
      default: [item],
    });
    const plain = { kind: 'a', flag: true, extra: 1, list: [] };
    const tuple = {
      flag: true,
      pair: ['a', 1],
      extra: { more: [1] },
      list: [],
    };

    it.each([
      [
        'a list',
        plain,
        'ListDefault = [{ "kind": "a" as const, "flag": true as const, "extra": 1 as const, "list": [] }];',
      ],
      [
        'a list with a tuple',
        tuple,
        '[{ ...{ "flag": true as const, "pair": ["a" as const, 1 as const], "extra": { ...{ "more": [1 as const] } }, "list": [] } }]',
      ],
    ])('narrows the literals of %s', async (_, item, expected) => {
      const components = {
        Tree: {
          type: 'object',
          properties: { kind, flag, pair, list: list(ref('Tree'), item) },
        },
        Kind: { $dynamicAnchor: 'kind', ...kind },
        Pair: { $dynamicAnchor: 'pair', ...pair },
        BaseNode: {
          $dynamicAnchor: 'self',
          type: 'object',
          properties: {
            kind: { $dynamicRef: '#kind' },
            flag,
            pair: { $dynamicRef: '#pair' },
            list: list({ $dynamicRef: '#self' }, item),
          },
        },
        BoundNode: { $dynamicAnchor: 'self', allOf: [ref('BaseNode')] },
      } as unknown as typeof schemas;

      for (const name of ['Tree', 'BoundNode']) {
        const { request } = await generate(name, options, true, components);
        expect(request).toContain(expected);
        for (const schema of await load(name, true, components)) {
          // Zod 3 parses its defaults, which drops the undeclared keys.
          const { extra: _extra, ...declared } = item;
          expect(schema.safeParse({}).data).toMatchObject({ list: [declared] });
        }
      }
    });

    it.each([
      [
        'an object',
        plain,
        // Parsing it never ends, so Zod 3 sets a new value on each parse.
        options.version === 3
          ? '(value = { ...{ "next": { ...{ "kind": "a" as const, "flag": true as const, "extra": 1 as const, "list": [] } }, "extra": 1 as const } }) => value'
          : 'ConfigDefault = { "next": { "kind": "a" as const, "flag": true as const, "extra": 1 as const, "list": [] }, "extra": 1 as const };',
      ],
      [
        'an object with a tuple',
        tuple,
        '{ ...{ "next": { ...{ "flag": true as const, "pair": ["a" as const, 1 as const], "extra": { ...{ "more": [1 as const] } }, "list": [] } }, "extra": 1 as const } }',
      ],
    ])('narrows the literals of %s', async (_, next, expected) => {
      const components = {
        Tree: {
          type: 'object',
          properties: {
            kind,
            flag,
            pair,
            list: { type: 'array', items: ref('Tree') },
            config: {
              type: 'object',
              properties: { next: ref('Tree') },
              default: { next, extra: 1 },
            },
          },
        },
      } as unknown as typeof schemas;

      const { request } = await generate('Tree', options, true, components);

      expect(request).toContain(expected);
    });

    it.each<[string, (self: object) => object]>([
      ['oneOf', (self) => ({ oneOf: [self, { type: 'string' }] })],
      ['anyOf', (self) => ({ anyOf: [self, { type: 'null' }] })],
      [
        'allOf',
        (self) => ({
          allOf: [
            self,
            { type: 'object', properties: { tag: { type: 'string' } } },
          ],
        }),
      ],
    ])(
      'narrows a filled default reaching a circular ref through %s',
      async (_, wrap) => {
        const components = {
          Tree: {
            type: 'object',
            properties: {
              kind,
              flag,
              list: list(wrap(ref('Tree')), {
                kind: 'a',
                flag: true,
                list: [],
              }),
            },
          },
        } as unknown as typeof schemas;

        const { request } = await generate('Tree', options, true, components);

        expect(request).toContain(
          '"kind": "a" as const, "flag": true as const',
        );
        for (const schema of await load('Tree', true, components)) {
          expect(schema.safeParse({}).data).toMatchObject({
            list: [{ kind: 'a', flag: true, list: [] }],
          });
        }
      },
    );

    it('escapes reference sentinels in inline tuple defaults', async () => {
      const components = {
        Tree: {
          type: 'object',
          properties: {
            pair,
            list: list(ref('Tree'), {
              pair: ['__REF_Tree__', 1],
              list: [],
            }),
          },
        },
      } as unknown as typeof schemas;

      const { request } = await generate('Tree', options, true, components);

      expect(request).toContain('\\u005f_REF_Tree__');
      for (const schema of await load('Tree', true, components)) {
        expect(schema.safeParse({}).data).toMatchObject({
          list: [{ pair: ['__REF_Tree__', 1], list: [] }],
        });
      }
    });

    it('terminates when a tuple-like property has a cyclic allOf', async () => {
      const components = {
        Pair: { type: 'array', allOf: [ref('Pair')] },
        Tree: {
          type: 'object',
          properties: {
            pair: ref('Pair'),
            list: list(ref('Tree'), { pair: ['x', 1], list: [] }),
          },
        },
      } as unknown as typeof schemas;

      const { request } = await generate('Tree', options, true, components);

      expect(request).toContain('"pair": ["x" as const, 1 as const]');
    });

    it.each([
      ['items before prefixItems', [{ type: 'array', items: {} }, pair]],
      ['prefixItems before items', [pair, { type: 'array', items: {} }]],
    ])(
      'detects a tuple in allOf regardless of member order (%s)',
      async (_, members) => {
        const components = {
          Tree: {
            type: 'object',
            properties: {
              pair: { allOf: members },
              list: list(ref('Tree'), { pair: ['x', 1], list: [] }),
            },
          },
        } as unknown as typeof schemas;

        const { request } = await generate('Tree', options, true, components);

        expect(request).toContain(
          '[{ ...{ "pair": ["x" as const, 1 as const], "list": [] } }]',
        );
        expect(request).not.toContain('ListDefault =');
      },
    );
  });

  describe('a default that applies itself again', () => {
    const name = { type: 'string' };
    const object = (properties: object, others = {}) => ({
      type: 'object',
      properties,
      ...others,
    });

    it.each<[string, object, unknown]>([
      [
        'a ref in `allOf`',
        { Tree: object({ child: { allOf: [ref('Tree')], default: {} } }) },
        { child: {} },
      ],
      [
        'a ref',
        { Tree: object({ child: { ...ref('Tree'), default: {} } }) },
        { child: {} },
      ],
      [
        'a filled object',
        {
          Tree: object({
            name,
            child: { allOf: [ref('Tree')], default: { name: 'a' } },
          }),
        },
        { child: { name: 'a' } },
      ],
      [
        'a list',
        {
          Tree: object({
            list: { type: 'array', items: ref('Tree'), default: [{}] },
          }),
        },
        { list: [{}] },
      ],
      [
        'a union',
        {
          Tree: object({
            child: { anyOf: [ref('Tree'), { type: 'null' }], default: {} },
          }),
        },
        { child: {} },
      ],
      [
        'a union of `allOf` members without a type',
        {
          Tree: object({
            child: {
              anyOf: [{ allOf: [ref('Tree')] }, { type: 'null' }],
              default: {},
            },
          }),
        },
        { child: {} },
      ],
      [
        'an inline object',
        {
          Tree: object({
            config: object({ next: ref('Tree') }, { default: { next: {} } }),
          }),
        },
        { config: { next: {} } },
      ],
      [
        'another component',
        {
          Tree: object({ other: { allOf: [ref('Other')], default: {} } }),
          Other: object({ tree: { allOf: [ref('Tree')], default: {} } }),
        },
        { other: {} },
      ],
      [
        'nested defaults that end',
        {
          Tree: object(
            {
              name: { type: 'string', default: 'a' },
              config: object(
                { size: { type: 'number', default: 1 } },
                { default: {} },
              ),
              list: { type: 'array', items: ref('Tree'), default: [] },
              child: { ...ref('Tree'), default: {} },
            },
            { required: ['name'] },
          ),
        },
        {
          name: 'a',
          config: { size: 1 },
          list: [],
          child: { name: 'a', config: { size: 1 }, list: [] },
        },
      ],
      [
        'nested defaults of a union in `allOf`',
        {
          Tree: object({
            config: {
              allOf: [
                {
                  anyOf: [
                    object(
                      { kind: { type: 'string', enum: ['a'], default: 'a' } },
                      { required: ['kind'] },
                    ),
                    object({ n: { type: 'number' } }, { required: ['n'] }),
                  ],
                },
              ],
            },
            child: { ...ref('Tree'), default: { config: {} } },
          }),
        },
        { child: { config: { kind: 'a' } } },
      ],
      ...[false, true].map((isReversed): [string, object, unknown] => {
        const payload = (...members: object[]) => ({
          anyOf: [object({ payload: { anyOf: members } })],
        });
        const number = (value: number) => ({ type: 'number', default: value });
        const unions = [
          payload(object({ kind: { type: 'string', default: 'b' } })),
          payload(
            object({ size: number(1) }, { required: ['size'] }),
            object(
              { kind: { type: 'string', enum: ['b'] }, other: number(2) },
              { required: ['kind', 'other'] },
            ),
          ),
        ];
        return [
          `two unions in \`allOf\`${isReversed ? ', reversed' : ''}`,
          {
            Tree: object({
              config: { allOf: isReversed ? unions.toReversed() : unions },
              child: { ...ref('Tree'), default: { config: { payload: {} } } },
            }),
          },
          { child: { config: { payload: { kind: 'b', size: 1 } } } },
        ];
      }),
      [
        'a recursive union in `allOf`',
        {
          Tree: object({
            child: {
              allOf: [{ anyOf: [ref('Tree'), { type: 'null' }] }],
              default: {},
            },
          }),
        },
        { child: {} },
      ],
      [
        'additional properties',
        {
          Tree: object({
            map: {
              type: 'object',
              additionalProperties: ref('Tree'),
              default: { a: {} },
            },
          }),
        },
        { map: { a: {} } },
      ],
    ])('ends with %s', async (_, components, expected) => {
      const loaded = await load(
        'Tree',
        true,
        components as unknown as typeof schemas,
      );
      for (const schema of loaded) {
        expect(schema.safeParse({}).data).toEqual(expected);
        expect(schema.safeParse(expected).data).toMatchObject(
          expected as object,
        );
        expect(
          schema.safeParse({ child: 1, list: 1, config: 1, other: 1, map: 1 })
            .success,
        ).toBe(false);
      }
    });

    it('parses the default of a union whose first member ends', async () => {
      const sized = object({ size: { type: 'number', default: 1 } });
      const components = (members: object[], value: object) =>
        ({
          Tree: object({ child: { anyOf: members, default: value } }),
        }) as unknown as typeof schemas;

      for (const first of [sized, { ...sized, required: ['size'] }]) {
        const ends = components([first, ref('Tree')], {});
        for (const schema of await load('Tree', true, ends)) {
          expect(schema.safeParse({}).data).toEqual({ child: { size: 1 } });
        }
      }
      if (options.version === 4) {
        // It does parse one with a key to rename.
        const renamed = object({ page_size: { type: 'number', default: 1 } });
        const { request } = await generate(
          'Tree',
          options,
          true,
          components([renamed, ref('Tree')], {}),
          undefined,
          { properties: 'camelCase' },
        );
        expect(request).toContain('prefault(');
      }

      // The first member rejects this default, so the second one parses it.
      const long = { type: 'string', minLength: 3 };
      const rejects = components([object({ name: long }), ref('Tree')], {
        name: 'a',
      });
      for (const schema of await load('Tree', true, rejects)) {
        expect(schema.safeParse({}).data).toEqual({ child: { name: 'a' } });
      }

      // It rejects the default of its own property.
      const invalid = object({
        size: { type: 'number', minimum: 1, default: 0 },
      });
      const rejectsOwn = components([invalid, ref('Tree')], {});
      for (const schema of await load('Tree', true, rejectsOwn)) {
        expect(schema.safeParse({}).data).toEqual({ child: {} });
      }
    });

    it('generates a default of a union that holds itself', async () => {
      const components = {
        Tree: object({
          union: { ...ref('Outer'), default: {} },
          child: { ...ref('Tree'), default: { union: {} } },
        }),
        Outer: object(
          { name: { type: 'string', default: 'a' } },
          { anyOf: [ref('Inner'), object({ size: { type: 'number' } })] },
        ),
        Inner: object({ text: name }, { anyOf: [ref('Again')] }),
        Again: { type: 'object', allOf: [ref('Outer')] },
      } as unknown as typeof schemas;

      const { request } = await generate('Tree', options, true, components);

      expect(request).toContain('"union"');
    });

    it('reads unions that members share once', async () => {
      const depth = 22;
      const components: Record<string, object> = {};
      for (let level = 0; level < depth; level++) {
        const next = level + 1 < depth ? [ref(`Union${level + 1}`)] : [];
        for (const side of ['Left', 'Right']) {
          components[`${side}${level}`] = object(
            { [`${side}${level}`]: { type: 'string', default: 'a' } },
            { allOf: next },
          );
        }
        components[`Union${level}`] = {
          anyOf: [ref(`Left${level}`), ref(`Right${level}`)],
        };
      }

      // Reading them again for each member takes longer than a test may run.
      const definition = generateZodValidationSchemaDefinition(
        { allOf: [ref('Union0')], default: {} } as OpenApiSchemaObject,
        createTestContextSpec({
          spec: { components: { schemas: components } } as OpenApiDocument,
        }),
        'shared',
        false,
        options.version === 4,
        { useReusableSchemas: true },
      );
      expect(definition.functions.map(([fn]) => fn)).toContain(
        options.version === 4 ? 'prefault' : 'default',
      );
    });

    it.each(['anyOf', 'oneOf', 'nested'])(
      'parses the default of a union with `generateXor`, %s',
      async (keyword) => {
        const sized = object({ page_size: { type: 'number', default: 1 } });
        const members = [sized, ref('Tree')];
        const child =
          keyword === 'nested'
            ? { anyOf: [{ oneOf: members }] }
            : { [keyword]: members };
        const components = {
          Tree: object({ child: { ...child, default: {} } }),
        } as unknown as typeof schemas;

        // Zod 4 parses this default because of the key to rename.
        const { request } = await generate(
          'Tree',
          { ...options, generateXor: true },
          true,
          components,
          undefined,
          { properties: 'camelCase' },
          { dependencies: { zod: '4.2.0' } },
        );

        const parses =
          options.version === 3
            ? '.default(saveBodyChildDefault)'
            : 'prefault(';
        // `zod.xor` also parses the recursive member, which never ends.
        if (options.version === 4 && keyword !== 'anyOf') {
          expect(request).not.toContain(parses);
        } else {
          expect(request).toContain(parses);
        }
      },
    );

    it('leaves a readOnly default out of the body', async () => {
      const components = {
        Tree: object({
          id: { type: 'string', readOnly: true, default: 'x' },
          name: { type: 'string', default: 'a' },
          child: { ...ref('Tree'), default: {} },
        }),
      } as unknown as typeof schemas;

      const [body, response] = await load('Tree', true, components);
      expect(body.safeParse({}).data).toEqual({
        name: 'a',
        child: { name: 'a' },
      });
      expect(response.safeParse({}).data).toEqual({
        id: 'x',
        name: 'a',
        child: { id: 'x', name: 'a' },
      });
    });

    it('still parses a default that requires itself', async () => {
      const components = {
        Tree: object(
          { child: { ...ref('Tree'), default: {} } },
          { required: ['child'] },
        ),
      } as unknown as typeof schemas;

      // No finite value has the required key at every level.
      const { request } = await generate('Tree', options, true, components);
      expect(request).toContain(
        options.version === 3 ? '.default({' : 'prefault(',
      );
      expect(request).not.toContain('.transform(');
    });

    it('sets a new value on each parse', async () => {
      if (options.version !== 3) return;
      const components = {
        Tree: object({
          name,
          child: { allOf: [ref('Tree')], default: { name: 'a' } },
          list: { type: 'array', items: ref('Tree'), default: [{}] },
        }),
      } as unknown as typeof schemas;

      for (const schema of await load('Tree', true, components)) {
        const first = schema.safeParse({}).data as {
          child: { name: string };
          list: { name?: string }[];
        };
        first.child.name = 'b';
        first.list[0].name = 'b';
        expect(schema.safeParse({}).data).toEqual({
          child: { name: 'a' },
          list: [{}],
        });
      }
    });

    it('still fills in the nested defaults of one that ends', async () => {
      const components = {
        Tree: object({
          next: ref('Tree'),
          config: object(
            { size: { type: 'number', default: 1 } },
            { default: {} },
          ),
        }),
      } as unknown as typeof schemas;

      for (const schema of await load('Tree', true, components)) {
        expect(schema.safeParse({}).data).toEqual({ config: { size: 1 } });
      }
    });
  });

  it('keeps the empty default of an object with a circular property in a constant', async () => {
    const components = {
      Tree: {
        type: 'object',
        properties: {
          empty: {
            type: 'object',
            properties: { next: ref('Tree') },
            default: {},
          },
        },
      },
    } as unknown as typeof schemas;

    const { request } = await generate('Tree', options, true, components);

    expect(request).toContain('export const saveBodyEmptyDefault = {};');
    expect(request).toContain('\nconst treeSchemaEmptyDefault = {};');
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

  it('leaves writeOnly properties out of the response at every level', async () => {
    const components = {
      Account: {
        type: 'object',
        required: ['name', 'secret'],
        properties: {
          name: { type: 'string' },
          secret: { type: 'string', writeOnly: true },
          children: { type: 'array', items: ref('Account') },
        },
      },
    } as unknown as Record<string, OpenApiSchemaObject>;
    const [body, response] = await load('Account', true, components);
    const value = { name: 'a', children: [{ name: 'b' }] };

    expect(response.safeParse(value).success).toBe(true);
    expect(body.safeParse(value).success).toBe(false);
    expect(
      body.safeParse({ name: 'a', secret: 's', children: [] }).success,
    ).toBe(true);
  });

  it('leaves out a writeOnly property that refers to a cycle', async () => {
    const components = {
      Wrapper: {
        type: 'object',
        required: ['secret'],
        properties: { secret: { ...ref('Secret'), writeOnly: true } },
      },
      Secret: { type: 'object', properties: { next: ref('Secret') } },
    } as unknown as Record<string, OpenApiSchemaObject>;
    const [body, response] = await load('Wrapper', true, components);

    expect(response.safeParse({}).success).toBe(true);
    expect(body.safeParse({}).success).toBe(false);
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

describe('nested compositions in strict mode', () => {
  const text = { type: 'string' };
  const withExtra = (name: string) => ({
    allOf: [
      ref(name),
      { type: 'object', required: ['ex_tra'], properties: { ex_tra: text } },
    ],
  });
  const withTail = (tail: object) =>
    ({
      Root: {
        allOf: [ref('Node'), { type: 'object', properties: { tail } }],
      },
      Node: { type: 'object', properties: { name: text, next: ref('Node') } },
    }) as unknown as Record<string, OpenApiSchemaObject>;
  const parse = async (
    components: Record<string, OpenApiSchemaObject>,
    version: 3 | 4,
    value: unknown,
    namingConvention?: object,
  ) => {
    const { request } = await generate(
      'Root',
      { version, strict: { body: true, response: true } },
      true,
      components,
      undefined,
      namingConvention,
    );
    const evaluate = vm.runInThisContext(
      `(zod) => {\n${toScript(request ?? '')}\nreturn SaveBody;\n}`,
    ) as (zod: unknown) => Schema;
    return evaluate(version === 3 ? zod3 : zod4).safeParse(value);
  };
  const valid = { name: 'a', ex_tra: 'b' };

  describe.each([3, 4] as const)('zod %i', (version) => {
    it.each<[string, object, (value: object) => unknown]>([
      ['a property', withExtra('Node'), (value) => value],
      [
        'an item',
        { type: 'array', items: withExtra('Node') },
        (value) => [value],
      ],
      [
        'a tuple item',
        { type: 'array', prefixItems: [withExtra('Node')] },
        (value) => [value],
      ],
      [
        'a record value',
        { type: 'object', additionalProperties: withExtra('Node') },
        (value) => ({ key: value }),
      ],
      [
        'a union member',
        { oneOf: [withExtra('Node'), text] },
        (value) => value,
      ],
      [
        'a union with properties',
        { oneOf: [ref('Node')], properties: { ex_tra: text } },
        (value) => value,
      ],
    ])('merges %s', async (_, tail, wrap) => {
      const components = withTail(tail);
      const check = async (value: object) =>
        (await parse(components, version, { tail: wrap(value) })).success;

      expect(await check(valid)).toBe(true);
      expect(await check({ ...valid, other: 1 })).toBe(false);
    });

    it('merges those of an inlined component at every level', async () => {
      const components = {
        Root: withExtra('Tree'),
        Tree: {
          type: 'object',
          properties: { name: text, tail: withExtra('Tree') },
        },
      } as unknown as Record<string, OpenApiSchemaObject>;
      const nest = (value: object) => ({
        ...valid,
        tail: { ...valid, tail: { ...valid, tail: value } },
      });

      expect((await parse(components, version, nest(valid))).success).toBe(
        true,
      );
      expect(
        (await parse(components, version, nest({ name: 'a' }))).success,
      ).toBe(false);
    });

    it('merges the items of an inlined array', async () => {
      const components = {
        Root: {
          type: 'object',
          properties: {
            list: { allOf: [ref('List'), { type: 'array', minItems: 1 }] },
          },
        },
        List: { type: 'array', items: withExtra('Node') },
        Node: { type: 'object', properties: { name: text, list: ref('List') } },
      } as unknown as Record<string, OpenApiSchemaObject>;
      const check = async (value: unknown) =>
        (await parse(components, version, value)).success;

      expect(await check({ list: [{ ...valid, list: [valid] }] })).toBe(true);
      expect(await check({ list: [{ ...valid, list: [{}] }] })).toBe(false);
    });

    it('renames the keys of all members', async () => {
      const { data } = await parse(
        withTail(withExtra('Node')),
        version,
        { tail: valid },
        { properties: 'camelCase' },
      );

      expect(data).toEqual({ tail: { name: 'a', exTra: 'b' } });
    });
  });

  it('grows with the number of compositions, not of paths', async () => {
    const getObjectCount = async (size: number) => {
      const keys = Array.from({ length: size }, (_, index) => `C${index}`);
      const { request } = await generate(
        'C0',
        { version: 3, strict: { body: true, response: true } },
        true,
        Object.fromEntries(
          keys.map((key) => [
            key,
            {
              type: 'object',
              properties: Object.fromEntries(
                keys.map((to) => [to, withExtra(to)]),
              ),
            },
          ]),
        ) as unknown as Record<string, OpenApiSchemaObject>,
      );
      return request?.match(/zod\.object\(/g)?.length ?? 0;
    };

    // One for each property of each component, and at most as many at the root.
    expect(await getObjectCount(6)).toBeLessThanOrEqual(6 * 6 * 2);
  });

  it('merges a cast undeclared-only object default in strict `allOf`', async () => {
    const components = {
      Root: {
        type: 'object',
        required: ['config'],
        properties: {
          config: {
            allOf: [
              {
                type: 'object',
                properties: { next: ref('Root') },
                default: { extra: 1 },
              },
              {
                type: 'object',
                properties: { label: text },
                default: { label: 'x' },
              },
            ],
          },
        },
      },
    } as unknown as Record<string, OpenApiSchemaObject>;

    const result = await parse(components, 4, {});
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ config: { extra: 1, label: 'x' } });
  });

  it('generates reusable schemas for 9 mutually referencing allOf components without exponential blowup', () => {
    const components: Record<string, unknown> = {};
    for (let i = 0; i < 9; i++) {
      components[`S${i}`] = {
        allOf: [
          ...Array.from({ length: 9 }, (_, j) => j)
            .filter((j) => j !== i)
            .map((j) => ref(`S${j}`)),
          {
            type: 'object',
            required: [`p${i}`],
            properties: { [`p${i}`]: text },
          },
        ],
      };
    }

    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: components as Record<string, OpenApiSchemaObject>,
        },
      },
    });
    const definition = generateZodValidationSchemaDefinition(
      {
        allOf: [ref('S0')],
        default: { p0: 'ok' },
      } as OpenApiSchemaObject,
      context,
      'S0',
      true,
      true,
      { useReusableSchemas: true },
    );
    const defaultCall = definition.functions.find(([fn]) => fn === 'default');
    expect(defaultCall?.[1]).toBe('S0Default');
    expect(definition.consts.join('\n')).toContain('"p0": "ok"');
  });

  it('generates reusable schemas for an 18-layer diamond allOf DAG without stack overflow', () => {
    const components: Record<string, unknown> = {
      Leaf: {
        type: 'object',
        required: ['leaf'],
        properties: { leaf: text },
      },
    };
    for (let layer = 18; layer >= 0; layer--) {
      const children =
        layer === 18
          ? [ref('Leaf')]
          : [ref(`L${layer + 1}A`), ref(`L${layer + 1}B`)];
      components[`L${layer}A`] = { allOf: children };
      components[`L${layer}B`] = { allOf: children };
    }

    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: components as Record<string, OpenApiSchemaObject>,
        },
      },
    });
    const definition = generateZodValidationSchemaDefinition(
      {
        allOf: [ref('L0A')],
        default: { leaf: 'ok' },
      } as OpenApiSchemaObject,
      context,
      'L0A',
      true,
      true,
      { useReusableSchemas: true },
    );
    const defaultCall = definition.functions.find(([fn]) => fn === 'default');
    expect(defaultCall?.[1]).toBe('L0ADefault');
    expect(definition.consts.join('\n')).toContain('"leaf": "ok"');
  });

  it('preserves later-member precedence and own-property precedence across diamond allOf defaults', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Shared: {
              type: 'object',
              properties: {
                shared: { type: 'string', enum: ['fromShared'] },
              },
            },
            Left: {
              allOf: [
                ref('Shared'),
                {
                  type: 'object',
                  properties: {
                    kind: { type: 'string', enum: ['fromLeft'] },
                    tupleOrArr: { type: 'array', items: text },
                  },
                },
              ],
            },
            Right: {
              allOf: [
                ref('Shared'),
                {
                  type: 'object',
                  properties: {
                    kind: { type: 'string', enum: ['fromRight'] },
                    tupleOrArr: {
                      type: 'array',
                      prefixItems: [text],
                    },
                  },
                },
              ],
            },
          } as unknown as Record<string, OpenApiSchemaObject>,
        },
      },
    });

    const definition = generateZodValidationSchemaDefinition(
      {
        allOf: [ref('Left'), ref('Right')],
        default: {
          shared: 'fromShared',
          kind: 'fromRight',
          tupleOrArr: ['a'],
        },
      } as OpenApiSchemaObject,
      context,
      'Diamond',
      true,
      true,
    );
    // Right overrides Left's array with a tuple, forcing inline default formatting.
    const defaultCall = definition.functions.find(([fn]) => fn === 'default');
    expect(defaultCall?.[1]).toContain('"kind": "fromRight" as const');
    expect(definition.consts).toEqual([]);
  });

  it('reports the first forward path when a shared allOf member has boolean required', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            First: {
              allOf: [
                {
                  type: 'object',
                  required: true,
                  properties: { a: text },
                },
              ],
            },
            Second: {
              allOf: [
                {
                  type: 'object',
                  required: true,
                  properties: { b: text },
                },
              ],
            },
          } as unknown as Record<string, OpenApiSchemaObject>,
        },
      },
    });

    expect(() =>
      generateZodValidationSchemaDefinition(
        {
          allOf: [ref('First'), ref('Second')],
          default: { a: 'x' },
        } as OpenApiSchemaObject,
        context,
        'Root',
        true,
        true,
      ),
    ).toThrow(/schema "#\/components\/schemas\/First\.allOf\[0\]"/);
  });

  it('handles a 5000-node linear allOf chain with an object default without stack overflow', () => {
    const components: Record<string, unknown> = {
      Leaf: {
        type: 'object',
        required: ['leaf'],
        properties: { leaf: text },
      },
    };
    for (let i = 4999; i >= 0; i--) {
      const target = i === 4999 ? 'Leaf' : `N${i + 1}`;
      components[`N${i}`] = { allOf: [ref(target)] };
    }

    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: components as Record<string, OpenApiSchemaObject>,
        },
      },
    });

    const definition = generateZodValidationSchemaDefinition(
      {
        allOf: [ref('N0')],
        default: { leaf: 'ok' },
      } as OpenApiSchemaObject,
      context,
      'ChainRoot',
      true,
      true,
      { useReusableSchemas: true },
    );
    expect(definition.functions.some(([fn]) => fn === 'default')).toBe(true);
  });

  it('does not pollute Object.prototype when an allOf property is named __proto__', () => {
    const protoProps: Record<string, unknown> = {};
    Object.defineProperty(protoProps, '__proto__', {
      value: { type: 'array', prefixItems: [text] },
      enumerable: true,
      configurable: true,
    });
    const defaultObj: Record<string, unknown> = {};
    Object.defineProperty(defaultObj, '__proto__', {
      value: ['ok'],
      enumerable: true,
      configurable: true,
    });
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            ProtoSchema: {
              type: 'object',
              properties: protoProps,
            },
          } as unknown as Record<string, OpenApiSchemaObject>,
        },
      },
    });

    const definition = generateZodValidationSchemaDefinition(
      {
        allOf: [ref('ProtoSchema')],
        default: defaultObj,
      } as OpenApiSchemaObject,
      context,
      'ProtoRoot',
      true,
      true,
    );
    expect(({} as Record<string, unknown>).type).toBeUndefined();
    // Only an own enumerable `__proto__` property reaches `Object.values(properties)`
    // and triggers inline tuple default formatting (`consts` stays empty).
    expect(definition.consts).toEqual([]);
    const defaultCall = definition.functions.find(([fn]) => fn === 'default');
    expect(defaultCall?.[1]).toContain('"__proto__": ["ok" as const]');
  });
});
