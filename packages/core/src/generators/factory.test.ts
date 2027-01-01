import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { createTestContextSpec, type TestOverride } from '../test-utils';
import type { ContextSpec, OpenApiSchemaObject } from '../types';
import { OutputClient, OutputHttpClient, PropertySortOrder } from '../types';
import { logger } from '../utils';
import { generateFactory } from './factory';
import { generateSchemasDefinition } from './schema-definition';

const baseFactoryMethods = {
  functionNamePrefix: 'create',
  mode: 'single' as const,
  outputDirectory: '',
  includeOptionalProperty: false,
};

const createMockContext = ({
  factoryMethods,
  propertySortOrder,
  schemas,
  override,
}: {
  factoryMethods?: ContextSpec['output']['factoryMethods'];
  propertySortOrder?: ContextSpec['output']['propertySortOrder'];
  schemas?: ContextSpec['output']['schemas'];
  override?: TestOverride;
} = {}): ContextSpec =>
  createTestContextSpec({
    target: 'test',
    workspace: 'test',
    spec: {
      components: {
        schemas: {
          RefTarget: {
            type: 'object',
            properties: { id: { type: 'string' } },
          },
          RequiresX: { type: 'object', required: ['x'] },
          OptionalX: {
            type: 'object',
            properties: { x: { type: 'string' } },
          },
          UnionWithAlt: {
            oneOf: [
              { $ref: '#/components/schemas/BaseWithAlt' },
              { type: 'string' },
            ],
          },
          KindBase: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string' }, kind: { type: 'string' } },
          },
          PetBase: {
            type: 'object',
            required: ['id', 'kind'],
            properties: {
              id: { type: 'string' },
              kind: { type: 'string', enum: ['cat', 'dog'] },
            },
          },
          UnionValueBase: {
            type: 'object',
            required: ['id', 'value'],
            properties: {
              id: { type: 'string' },
              value: { oneOf: [{ type: 'number' }, { type: 'string' }] },
            },
          },
          CircularKeyOwner: {
            type: 'object',
            required: ['k', 'back'],
            properties: {
              k: { type: 'string' },
              back: { $ref: '#/components/schemas/CircularParent' },
            },
          },
          Cat: {
            type: 'object',
            required: ['petType'],
            properties: {
              petType: { type: 'string', enum: ['cat'] },
              name: { type: 'string' },
            },
          },
          Dog: {
            type: 'object',
            required: ['petType'],
            properties: { petType: { type: 'string', enum: ['dog'] } },
          },
          BrokenBase: {
            allOf: [
              { type: 'object', properties: { c: { type: 'string' } } },
              { type: 'string' },
            ],
          },
          CycRefB: {
            allOf: [
              { $ref: '#/components/schemas/CycSelf' },
              { type: 'object', properties: { z: { type: 'string' } } },
            ],
          },
          CycSelf: {
            allOf: [
              { $ref: '#/components/schemas/CycRefB' },
              { type: 'object', properties: { k: { type: 'string' } } },
              { required: ['k'] },
            ],
          },
          OptBase: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string' }, status: { type: 'string' } },
          },
          OptNarrow: {
            type: 'object',
            properties: {
              status: { type: 'string', enum: ['x', 'y'] },
            },
          },
          OptNumber: {
            type: 'object',
            properties: { status: { type: 'number' } },
          },
          OptReadOnlyA: {
            type: 'object',
            properties: { stamp: { type: 'string', readOnly: true } },
          },
          OptReadOnlyB: {
            type: 'object',
            properties: { stamp: { type: 'number', readOnly: true } },
          },
          HasKeyA: {
            type: 'object',
            required: ['k'],
            properties: { k: { $ref: '#/components/schemas/RefTarget' } },
          },
          HasKeyB: {
            type: 'object',
            required: ['k'],
            properties: { k: { $ref: '#/components/schemas/BaseWithAlt' } },
          },
          ReadOnlyBase: {
            type: 'object',
            required: ['url'],
            properties: {
              url: { type: 'string' },
              stamp: { type: 'string', readOnly: true },
            },
          },
          BaseWithAlt: {
            type: 'object',
            required: ['url'],
            properties: { url: { type: 'string' }, alt: { type: 'string' } },
          },
          ObjEnumOrString: {
            oneOf: [
              { $ref: '#/components/schemas/RefTarget' },
              { type: 'string' },
            ],
          },
          ExtendsObjEnumOrString: {
            allOf: [
              { $ref: '#/components/schemas/ObjEnumOrString' },
              {
                type: 'object',
                properties: { label: { type: 'string' } },
              },
            ],
          },
          NullableTarget: {
            type: 'object',
            nullable: true,
            properties: { id: { type: 'string' } },
          },
          TypeArrayTarget: {
            type: ['object', 'null'],
            properties: { id: { type: 'string' } },
          },
          ObjOrList: {
            oneOf: [
              { $ref: '#/components/schemas/RefTarget' },
              {
                type: 'array',
                items: { $ref: '#/components/schemas/RefTarget' },
              },
            ],
          },
          ObjOrObjectString: {
            type: ['object', 'string'],
            properties: { id: { type: 'string' } },
          },
          ObjOrAny: {
            oneOf: [{ $ref: '#/components/schemas/RefTarget' }, {}],
          },
          PlainChain: {
            allOf: [
              { $ref: '#/components/schemas/RefTarget' },
              {
                type: 'object',
                properties: { extra: { type: 'string' } },
              },
            ],
          },
          StringOrObj: {
            oneOf: [
              { type: 'string' },
              { $ref: '#/components/schemas/RefTarget' },
            ],
          },
          NullableMember: {
            allOf: [
              { $ref: '#/components/schemas/RefTarget' },
              { nullable: true },
            ],
          },
          ObjOrNull: {
            oneOf: [
              { $ref: '#/components/schemas/RefTarget' },
              { type: 'null' },
            ],
          },
          CircularUnion: {
            oneOf: [
              { $ref: '#/components/schemas/CircularParent' },
              { type: 'string' },
            ],
          },
          NumEnum: { type: 'number', enum: [1, 2] },
          OvS9: {
            type: 'object',
            properties: { 'x-y': { type: 'number' }, a: { type: 'string' } },
          },
          OvS8: { type: 'object', properties: { a: { type: 'string' } } },
          OvS16: {
            type: 'object',
            required: ['x-y'],
            properties: {
              'x-y': { $ref: '#/components/schemas/OvS12' },
              kind: { type: 'object' },
            },
          },
          OvS10: {
            type: 'object',
            allOf: [{ $ref: '#/components/schemas/OvS9' }, {}],
          },
          OvS12: {
            allOf: [
              { $ref: '#/components/schemas/OvS16' },
              { $ref: '#/components/schemas/OvS8' },
              { $ref: '#/components/schemas/OvS10' },
            ],
          },
          TreeNodeBase: {
            type: 'object',
            properties: { child: { $ref: '#/components/schemas/TreeNode' } },
          },
          TreeNode: {
            allOf: [
              { $ref: '#/components/schemas/TreeNodeBase' },
              {
                properties: {
                  child: {
                    type: 'object',
                    properties: { x: { type: 'string' } },
                  },
                },
                required: ['child'],
              },
            ],
          },
          TreeHolder: {
            allOf: [
              { $ref: '#/components/schemas/TreeNodeBase' },
              { type: 'object', properties: { h: { type: 'string' } } },
            ],
          },
          TreeOuter: {
            type: 'object',
            properties: { n: { $ref: '#/components/schemas/TreeNode' } },
          },
          SelfAllOf: { allOf: [{ $ref: '#/components/schemas/SelfAllOf' }] },
          SelfUnion: { oneOf: [{ $ref: '#/components/schemas/SelfViaUnion' }] },
          SelfViaUnion: {
            allOf: [{ $ref: '#/components/schemas/SelfUnion' }],
          },
          WideS1: { allOf: [{ $ref: '#/components/schemas/WideS16' }] },
          WideS3: {
            oneOf: [
              {
                properties: { kind: { type: 'string', enum: ['x', 'y'] } },
                type: 'object',
                required: ['b', 'kind'],
              },
            ],
            properties: {
              a: { type: 'number' },
              kind: { type: 'object', additionalProperties: false },
              'x-y': { description: 'd', readOnly: true },
            },
            type: 'object',
            required: ['a', 'b'],
          },
          WideS4: {
            allOf: [
              { $ref: '#/components/schemas/WideS1' },
              { $ref: '#/components/schemas/WideS3' },
            ],
            properties: {
              a: { description: 'd' },
              kind: {
                type: 'array',
                prefixItems: [{ type: 'string' }, { type: 'number' }],
              },
              'x-y': { enum: ['x', 1] },
            },
            type: 'string',
            required: ['a', 'kind', 'x-y'],
            anyOf: [{ $ref: '#/components/schemas/WideS1' }],
          },
          WideS5: {
            allOf: [
              {
                properties: { kind: { type: 'string', default: null } },
                type: 'object',
                required: ['b'],
              },
              { $ref: '#/components/schemas/WideS1' },
            ],
          },
          WideS6: { oneOf: [{ $ref: '#/components/schemas/WideS4' }] },
          WideS13: {
            allOf: [
              { type: ['object', 'null'] },
              { $ref: '#/components/schemas/WideS5' },
              { $ref: '#/components/schemas/WideS6' },
            ],
          },
          WideS16: {
            properties: {
              a: { type: 'array' },
              b: {
                allOf: [
                  { $ref: '#/components/schemas/WideS13' },
                  { $ref: '#/components/schemas/WideS13' },
                ],
              },
            },
            type: 'object',
            required: ['a', 'x-y'],
          },
          HangS0: {
            type: 'object',
            properties: { k3: { $ref: '#/components/schemas/HangS5' } },
          },
          HangS5: {
            type: 'object',
            properties: {
              k3: { oneOf: [{ $ref: '#/components/schemas/HangS0' }] },
            },
            oneOf: [{ $ref: '#/components/schemas/HangS0' }],
          },
          CategoryLeaf: {
            type: 'object',
            required: ['v'],
            properties: { v: { type: 'string' } },
          },
          CategoryOther: {
            type: 'object',
            required: ['o'],
            properties: { o: { type: 'number' } },
          },
          CategoryList: {
            type: 'array',
            items: { $ref: '#/components/schemas/Category' },
          },
          Category: {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' } },
            oneOf: [
              { $ref: '#/components/schemas/CategoryList' },
              { $ref: '#/components/schemas/CategoryLeaf' },
              { $ref: '#/components/schemas/CategoryOther' },
            ],
          },
          CategoryPage: {
            allOf: [
              { $ref: '#/components/schemas/Category' },
              {
                type: 'object',
                required: ['page'],
                properties: { page: { type: 'integer' } },
              },
            ],
          },
          AliasUnsat: { allOf: [{ $ref: '#/components/schemas/BrokenBase' }] },
          AliasUnsatDeep: {
            allOf: [{ $ref: '#/components/schemas/AliasUnsat' }],
          },
          ClosedBase: {
            allOf: [
              {
                type: 'object',
                required: ['a'],
                properties: { a: { type: 'string' } },
              },
              { type: 'object', additionalProperties: { type: 'string' } },
            ],
          },
          CycA: {
            allOf: [
              { $ref: '#/components/schemas/CycB' },
              { type: 'object', properties: { x: { type: 'string' } } },
            ],
          },
          CycB: {
            allOf: [
              { type: 'object', properties: { y: { type: 'string' } } },
              { $ref: '#/components/schemas/CycC' },
            ],
          },
          CycC: {
            type: 'array',
            allOf: [{ $ref: '#/components/schemas/CycA' }, { type: 'string' }],
          },
          StatusEnum: {
            type: 'string',
            enum: ['ACTIVE', 'INACTIVE'],
          },
          CircularChild: {
            type: 'object',
            properties: {
              parent: { $ref: '#/components/schemas/CircularParent' },
            },
          },
          CircularParent: {
            type: 'object',
            properties: {
              child: { $ref: '#/components/schemas/CircularChild' },
            },
          },
          DeepCircularA: {
            type: 'object',
            properties: { b: { $ref: '#/components/schemas/DeepCircularB' } },
          },
          DeepCircularB: {
            type: 'object',
            properties: { c: { $ref: '#/components/schemas/DeepCircularC' } },
          },
          DeepCircularC: {
            type: 'object',
            properties: { a: { $ref: '#/components/schemas/DeepCircularA' } },
          },
        },
      },
    },
    output: {
      client: OutputClient.AXIOS,
      httpClient: OutputHttpClient.AXIOS,
      propertySortOrder: propertySortOrder ?? PropertySortOrder.ALPHABETICAL,
      factoryMethods: factoryMethods ?? baseFactoryMethods,
      schemas,
    },
    override: {
      useDates: false,
      ...override,
    },
  });

describe('generateFactory', () => {
  it('returns undefined if schema is not an object/combination', () => {
    const schema: OpenApiSchemaObject = { type: 'string' };
    expect(
      generateFactory(schema, 'StringSchema', createMockContext()),
    ).toBeUndefined();
  });

  it('generates factory for basic object with omitted optionals', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id', 'name'],
      properties: {
        id: { type: 'integer' },
        name: { type: 'string' },
        isActive: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } },
      },
    };

    const result = generateFactory(schema, 'User', createMockContext());
    expect(result).toBeDefined();
    expect(result?.model).toContain('export function createUser(): User {');
    expect(result?.model).toContain('id: 0');
    expect(result?.model).toContain("name: ''");
    expect(result?.model).not.toContain('isActive');
    expect(result?.model).not.toContain('tags');
  });

  it('emits an empty object for a boolean property schema', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['anything'],
      properties: {
        anything: true,
      },
    };

    const result = generateFactory(schema, 'Box', createMockContext());
    expect(result?.model).toContain('anything: {}');
  });

  it('includes optional properties when strategy is include', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        isActive: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } },
        score: { type: 'number' },
      },
    };

    const result = generateFactory(
      schema,
      'User',
      createMockContext({
        factoryMethods: {
          ...baseFactoryMethods,
          includeOptionalProperty: true,
        },
      }),
    );
    expect(result?.model).toContain('isActive: false');
    expect(result?.model).toContain('tags: []');
    expect(result?.model).toContain('score: 0');
  });

  it('omits optional readOnly properties but forcefully keeps optional writeOnly properties', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['reqReadOnly'],
      properties: {
        normalOpt: { type: 'string' },
        readOnlyOpt: { type: 'string', readOnly: true },
        writeOnlyOpt: { type: 'string', writeOnly: true },
        reqReadOnly: { type: 'string', readOnly: true },
      },
    };

    const result = generateFactory(schema, 'Obj', createMockContext());
    expect(result?.model).not.toContain("normalOpt: ''");
    expect(result?.model).not.toContain("readOnlyOpt: ''");
    expect(result?.model).toContain("writeOnlyOpt: ''");
    expect(result?.model).toContain("reqReadOnly: ''");
  });

  it('handles nested objects', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['nested'],
      properties: {
        nested: {
          type: 'object',
          required: ['val'],
          properties: { val: { type: 'number' } },
        },
      },
    };

    const result = generateFactory(schema, 'NestedObj', createMockContext());
    expect(result?.model).toContain('nested: {\n    val: 0\n  }');
  });

  it('handles $ref and imports correctly', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['target'],
      properties: {
        target: { $ref: '#/components/schemas/RefTarget' },
      },
    };

    const result = generateFactory(schema, 'WithRef', createMockContext());
    expect(result?.model).toContain('target: createRefTarget()');
    expect(result?.imports).toContainEqual({
      name: 'createRefTarget',
      importPath: './refTarget',
      isConstant: true,
    });
    expect(result?.imports.map((i) => i.name)).not.toContain('RefTarget');
  });

  it('handles mode: split import paths', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['target'],
      properties: {
        target: { $ref: '#/components/schemas/RefTarget' },
      },
    };

    const result = generateFactory(
      schema,
      'WithRef',
      createMockContext({
        factoryMethods: { ...baseFactoryMethods, mode: 'split' },
      }),
    );
    expect(result?.imports).toContainEqual({
      name: 'createRefTarget',
      importPath: './refTarget.factory',
      isConstant: true,
    });
  });

  it('handles mode: single-split import paths', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['target'],
      properties: {
        target: { $ref: '#/components/schemas/RefTarget' },
      },
    };

    const result = generateFactory(
      schema,
      'WithRefCombined',
      createMockContext({
        factoryMethods: {
          ...baseFactoryMethods,
          mode: 'single-split',
        },
      }),
    );
    expect(result?.imports).not.toContainEqual({
      name: 'createRefTarget',
      importPath: './factoryMethods',
      isConstant: true,
    });
  });

  it('breaks cycles automatically (direct parent child)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['child'],
      properties: {
        child: { $ref: '#/components/schemas/CircularChild' },
      },
    };

    const result = generateFactory(
      schema,
      'CircularParent',
      createMockContext(),
    );
    expect(result?.model).toContain('child: {} as CircularChild');
  });

  it('breaks deep cycles automatically', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['b'],
      properties: {
        b: { $ref: '#/components/schemas/DeepCircularB' },
      },
    };

    const result = generateFactory(
      schema,
      'DeepCircularA',
      createMockContext(),
    );
    expect(result?.model).toContain('b: {} as DeepCircularB');
  });

  it('uses string literal for date/date-time format when useDates is false', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdAt'],
      properties: {
        createdAt: { type: 'string', format: 'date-time' },
      },
    };

    const result = generateFactory(schema, 'Dates', createMockContext());
    expect(result?.model).toContain("createdAt: '");
  });

  it('uses Date object for date/date-time format when useDates is true', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdAt'],
      properties: {
        createdAt: { type: 'string', format: 'date-time' },
      },
    };

    const result = generateFactory(
      schema,
      'Dates',
      createMockContext({ override: { useDates: true } }),
    );
    expect(result?.model).toContain('createdAt: new Date(0)');
  });

  it('handles date/date-time default values with useDates = true', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['dateField'],
      properties: {
        dateField: { type: 'string', format: 'date', default: '2026-01-01' },
      },
    };

    const result = generateFactory(
      schema,
      'DateDefaultObj',
      createMockContext({ override: { useDates: true } }),
    );
    expect(result?.model).toContain("dateField: new Date('2026-01-01')");
  });

  it('keeps the default of a date enum a string with useDates = true', () => {
    const result = generateFactory(
      {
        type: 'object',
        required: ['day'],
        properties: {
          day: {
            type: 'string',
            format: 'date',
            enum: ['2026-01-01', '2026-01-02'],
            default: '2026-01-02',
          },
        },
      },
      'DateEnumDefault',
      createMockContext({ override: { useDates: true } }),
    );
    expect(result?.model).toContain('day: "2026-01-02"');
  });

  it.each([
    [{ enum: ['2026-01-01'] }, 'day: "2026-01-01"'],
    [{}, "day: new Date('2026-01-01')"],
  ])('builds the default beside a date in allOf with %j', (own, expected) => {
    const date = { type: 'string', format: 'date' };
    const result = generateFactory(
      {
        type: 'object',
        required: ['day'],
        properties: {
          day: { ...date, ...own, default: '2026-01-01', allOf: [date] },
        },
      } as OpenApiSchemaObject,
      'WrappedDefault',
      createMockContext({ override: { useDates: true } }),
    );
    expect(result?.model).toContain(expected);
  });

  it('escapes a quote in a date default so it cannot close the literal', () => {
    // The default is document text spliced into a hand-built single-quoted
    // literal. An unescaped quote appended expressions to the `new Date(...)`
    // argument, which the factory then evaluated on every call.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['dateField'],
      properties: {
        dateField: {
          type: 'string',
          format: 'date-time',
          default: "2024-01-01' + (globalThis.pwned = 1, '') + '",
        },
      },
    };

    const result = generateFactory(
      schema,
      'InjectedDateObj',
      createMockContext({ override: { useDates: true } }),
    );

    expect(result?.model).toContain(
      String.raw`dateField: new Date('2024-01-01\' + (globalThis.pwned = 1, \'\') + \'')`,
    );
    // The tell-tale of a break-out: the expression sitting outside the literal.
    expect(result?.model).not.toContain("' + (globalThis.pwned = 1, '') + '')");
  });

  it('escapes a backslash in a date default', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['dateField'],
      properties: {
        dateField: {
          type: 'string',
          format: 'date',
          default: '2024-01-01\\',
        },
      },
    };

    const result = generateFactory(
      schema,
      'BackslashDateObj',
      createMockContext({ override: { useDates: true } }),
    );

    // A trailing backslash would otherwise escape the closing quote.
    expect(result?.model).toContain(String.raw`new Date('2024-01-01\\')`);
  });

  it('handles enums with strings and numbers', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['status', 'count'],
      properties: {
        status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] },
        count: { type: 'number', enum: [100, 200] },
      },
    };

    const result = generateFactory(schema, 'WithEnum', createMockContext());
    expect(result?.model).toContain('status: "ACTIVE"');
    expect(result?.model).toContain('count: 100');
  });

  it('handles allOf appropriately', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      allOf: [
        {
          type: 'object',
          required: ['a'],
          properties: { a: { type: 'string' } },
        },
        {
          type: 'object',
          required: ['b'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const result = generateFactory(schema, 'Combined', createMockContext());
    expect(result?.model).toContain(
      "{ ...{\n    a: ''\n  }, ...{\n    b: 0\n  } }",
    );
  });

  it('sorts properties alphabetically when configured', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['z', 'a', 'm'],
      properties: {
        z: { type: 'number' },
        a: { type: 'string' },
        m: { type: 'boolean' },
      },
    };

    const result = generateFactory(
      schema,
      'SortedObj',
      createMockContext({ propertySortOrder: 'Alphabetical' }),
    );
    expect(result?.model).toMatch(/a: '',[\s\S]*m: false,[\s\S]*z: 0/);
  });

  it('handles const, default, null, array type arrays, and array constraints', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: [
        'withConst',
        'withDefault',
        'withDefaultObj',
        'nullField',
        'multiType',
        'arrayConstraints',
        'tupleArray',
      ],
      properties: {
        withConst: { type: 'string', const: 'STATIC_VALUE' },
        withDefault: { type: 'number', default: 42 },
        withDefaultObj: { type: 'object', default: { key: 'val' } },
        nullField: { type: 'null' },
        multiType: { type: ['string', 'null'] },
        arrayConstraints: {
          type: 'array',
          minItems: 2,
          items: { type: 'string' },
        },
        tupleArray: {
          type: 'array',
          prefixItems: [{ type: 'number' }, { type: 'boolean' }],
        },
      },
    };

    const result = generateFactory(schema, 'AdvancedObj', createMockContext());
    expect(result?.model).toContain('withConst: "STATIC_VALUE"');
    expect(result?.model).toContain('withDefault: 42');
    expect(result?.model).toContain('withDefaultObj: {"key":"val"}');
    expect(result?.model).toContain('nullField: null');
    expect(result?.model).toContain("multiType: ''");
    expect(result?.model).toContain("arrayConstraints: ['', '']");
    expect(result?.model).toContain('tupleArray: [0, false]');
  });

  it('handles anyOf and oneOf by picking the first option', () => {
    const schemaOneOf: OpenApiSchemaObject = {
      type: 'object',
      oneOf: [
        {
          type: 'object',
          required: ['a'],
          properties: { a: { type: 'string' } },
        },
        {
          type: 'object',
          required: ['b'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const resultOneOf = generateFactory(
      schemaOneOf,
      'Combined',
      createMockContext(),
    );
    expect(resultOneOf?.model).toContain("{\n    a: ''\n  }");

    const schemaAnyOf: OpenApiSchemaObject = {
      type: 'object',
      anyOf: [
        {
          type: 'object',
          required: ['x'],
          properties: { x: { type: 'boolean' } },
        },
        {
          type: 'object',
          required: ['y'],
          properties: { y: { type: 'string' } },
        },
      ],
    };

    const resultAnyOf = generateFactory(
      schemaAnyOf,
      'CombinedAny',
      createMockContext(),
    );
    expect(resultAnyOf?.model).toContain('{\n    x: false\n  }');
  });

  it('handles root array schemas', () => {
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: { type: 'string' },
    };

    const result = generateFactory(schema, 'StringArray', createMockContext());
    expect(result?.model).toContain(
      'export function createStringArray(): StringArray {',
    );
    expect(result?.model).toContain('return []');
  });

  it('handles root enum schemas', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      enum: ['FIRST', 'SECOND'],
    };

    const result = generateFactory(schema, 'StringEnum', createMockContext());
    expect(result?.model).toContain('return "FIRST"');
  });

  it('infers implicit types for arrays and enums', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: [
        'implicitArray',
        'implicitEnum',
        'implicitNumEnum',
        'implicitBoolEnum',
      ],
      properties: {
        implicitArray: { items: { type: 'number' } },
        implicitEnum: { enum: ['A', 'B'] },
        implicitNumEnum: { enum: [1, 2] },
        implicitBoolEnum: { enum: [true, false] },
      },
    };

    const result = generateFactory(schema, 'ImplicitObj', createMockContext());
    expect(result?.model).toContain('implicitArray: []');
    expect(result?.model).toContain('implicitEnum: "A"');
    expect(result?.model).toContain('implicitNumEnum: 1');
    expect(result?.model).toContain('implicitBoolEnum: true');
  });

  it('returns undefined as unknown for unsupported types', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['weirdField'],
      properties: {
        // `weird` is not a JSON Schema type. The instance type must be one of
        // array, boolean, integer, null, number, object, or string.
        // https://json-schema.org/draft/2020-12/json-schema-core#section-4.2.1
        // @ts-expect-error — 'weird' is not a JSON Schema type
        weirdField: { type: 'weird' },
      },
    };

    const result = generateFactory(schema, 'WeirdObj', createMockContext());
    expect(result?.model).toContain('weirdField: undefined as unknown');
  });

  it('escapes quotes in string enums', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      enum: ["O'Reilly"],
    };

    const result = generateFactory(schema, 'EscapedEnum', createMockContext());
    expect(result?.model).toContain(`return "O'Reilly"`);
  });

  it.each(['number', 'integer', 'boolean'] as const)(
    'serializes a string member of a %s enum as a string literal',
    (type) => {
      // OpenAPI does not make enum members agree with the declared type, so a
      // string member reached a branch that spliced it in with `String()`,
      // letting it close the factory body and run code at import time.
      const payload =
        '0; } ((globalThis as any).__PWNED__ = true); function _x() { return 0';
      const schema: OpenApiSchemaObject = { type, enum: [payload] };

      const result = generateFactory(schema, 'EvilEnum', createMockContext());

      expect(result?.model).toContain(
        `return ${JSON.stringify(payload)} as unknown as EvilEnum;`,
      );
      expect(result?.model).not.toContain(`return ${payload};`);
    },
  );

  it('serializes a string member of a nested numeric enum as a string literal', () => {
    const payload = '0, (globalThis.pwned = 1)';
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['count'],
      properties: { count: { type: 'integer', enum: [payload] } },
    };

    const result = generateFactory(schema, 'EvilNested', createMockContext());

    expect(result?.model).toContain(`count: ${JSON.stringify(payload)}`);
  });

  it('keeps numeric and boolean enum members as bare literals', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['num', 'int', 'flag'],
      properties: {
        num: { type: 'number', enum: [1.5, 2] },
        int: { type: 'integer', enum: [-3] },
        flag: { type: 'boolean', enum: [false] },
      },
    };

    const result = generateFactory(schema, 'SafeEnums', createMockContext());

    expect(result?.model).toContain('num: 1.5');
    expect(result?.model).toContain('int: -3');
    expect(result?.model).toContain('flag: false');
  });

  it('escapes backslashes and quotes properly', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      enum: [String.raw`C:\temp\folder\file's`],
    };

    const result = generateFactory(
      schema,
      'EscapedBackslashEnum',
      createMockContext(),
    );
    expect(result?.model).toContain(
      String.raw`return "C:\\temp\\folder\\file's"`,
    );
  });

  it('omits optional $ref properties when readOnly is set on the reference itself', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        user: {
          $ref: '#/components/schemas/RefTarget',
          readOnly: true,
        },
        token: {
          $ref: '#/components/schemas/RefTarget',
          writeOnly: true,
        },
      },
    };

    const result = generateFactory(schema, 'AuthPayload', createMockContext());
    expect(result?.model).not.toContain('user: createRefTarget()');
    expect(result?.model).toContain('token: createRefTarget()');
  });

  it('combines combiner payloads with parent properties', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      oneOf: [
        {
          type: 'object',
          required: ['variantProp'],
          properties: { variantProp: { type: 'string' } },
        },
      ],
      required: ['parentProp'],
      properties: {
        parentProp: { type: 'string' },
      },
    };

    const result = generateFactory(
      schema,
      'CombinedWithProps',
      createMockContext(),
    );
    expect(result?.model).toContain(
      "{ ...{\n    variantProp: ''\n  }, ...{\n    parentProp: ''\n  } }",
    );
  });
  it('spreads allOf members that mix a $ref with enum and const properties', () => {
    const schema = {
      allOf: [
        { $ref: '#/components/schemas/RefTarget' },
        {
          type: 'object',
          required: ['purpose', 'priority', 'kind'],
          properties: {
            purpose: { type: 'string', enum: ['VIEW', 'REFERENCES'] },
            priority: { type: 'integer', enum: [1, 2] },
            kind: { const: 'media' },
          },
        },
      ],
    } as OpenApiSchemaObject;

    const result = generateFactory(schema, 'MediaEvent', createMockContext());
    expect(result?.model).toContain('{ ...createRefTarget(), ...{');
    expect(result?.model).toContain('purpose: "VIEW"');
    expect(result?.model).toContain('priority: 1');
    expect(result?.model).toContain('kind: "media"');
    expect(result?.model).not.toContain('Object.assign');
  });

  it('returns the factory call of an allOf with a single string enum $ref', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/StatusEnum' }],
    };

    const result = generateFactory(schema, 'StatusAlias', createMockContext());
    expect(result?.model).toContain('return createStatusEnum();');
  });

  it('returns a primitive payload for an allOf of inline primitives', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [{ type: 'string' }, { minLength: 1 }],
    };

    const result = generateFactory(schema, 'Name', createMockContext());
    expect(result?.model).toContain("return '';");
  });

  it('drops primitive allOf members when an object member is present', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        { type: 'string' },
        {
          type: 'object',
          required: ['a'],
          properties: { a: { type: 'string' } },
        },
      ],
    };

    const result = generateFactory(schema, 'Mixed', createMockContext());
    expect(result?.model).toContain(
      "return {\n    a: ''\n  } as unknown as Mixed;",
    );
    expect(result?.model).not.toContain('string');
  });

  it('keeps only own properties when oneOf options are primitives', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      oneOf: [{ type: 'string' }, { type: 'number' }],
      required: ['own'],
      properties: { own: { type: 'string' } },
    };

    const result = generateFactory(
      schema,
      'PrimitiveOneOf',
      createMockContext(),
    );
    expect(result?.model).toContain(
      "return {\n    own: ''\n  } as unknown as PrimitiveOneOf;",
    );
    expect(result?.model).not.toContain('...');
  });
  it('drops additionalProperties-only allOf members next to a $ref', () => {
    const schema = {
      allOf: [
        { $ref: '#/components/schemas/RefTarget' },
        { additionalProperties: true },
        { unevaluatedProperties: true },
      ],
    } as OpenApiSchemaObject;

    const result = generateFactory(schema, 'Extras', createMockContext());
    expect(result?.model).toContain('return { ...createRefTarget() };');
  });

  it('expands a mixed union $ref only when spread with other members', () => {
    const extra: OpenApiSchemaObject = {
      type: 'object',
      required: ['label'],
      properties: { label: { type: 'string' } },
    };
    const merged = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/ObjEnumOrString' }, extra],
      } as OpenApiSchemaObject,
      'Extended',
      createMockContext(),
    );
    expect(merged?.model).toContain('...createRefTarget()');
    expect(merged?.model).not.toContain('createObjEnumOrString');
    const mergedNames = merged?.imports.map((i) => i.name) ?? [];
    expect(mergedNames).toContain('createRefTarget');
    expect(mergedNames).not.toContain('createObjEnumOrString');
    expect(mergedNames).not.toContain('ObjEnumOrString');

    const alone = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/ObjEnumOrString' }],
      } as OpenApiSchemaObject,
      'Alias',
      createMockContext(),
    );
    expect(alone?.model).toContain('return createObjEnumOrString();');
  });

  it('expands a $ref to a union reached through an allOf chain', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/ExtendsObjEnumOrString' },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Chained',
      createMockContext(),
    );
    expect(result?.model).toContain('{ ...createRefTarget(), ...{');
    expect(result?.model).not.toContain('...{ ...createRefTarget()');
    expect(result?.model).not.toContain('createExtendsObjEnumOrString');
    expect(result?.model).toContain(' as unknown as Chained;');
  });

  it('expands a nullable object union $ref', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/ObjOrNull' },
          {
            type: 'object',
            required: ['label'],
            properties: { label: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Extended',
      createMockContext(),
    );
    expect(result?.model).toContain('...createRefTarget()');
    expect(result?.model).not.toContain('createObjOrNull');
    expect(result?.model).toContain(' as unknown as Extended;');
  });

  it('expands $ref members that are nullable objects', () => {
    const own: OpenApiSchemaObject = {
      type: 'object',
      required: ['label'],
      properties: { label: { type: 'string' } },
    };
    const nullableFlag = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/NullableTarget' }, own],
      } as OpenApiSchemaObject,
      'ExtendedFlag',
      createMockContext(),
    );
    expect(nullableFlag?.model).not.toContain('createNullableTarget');
    expect(nullableFlag?.model).toContain(' as unknown as ExtendedFlag;');
    expect(nullableFlag?.model).toContain("label: ''");

    const nullableType = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/TypeArrayTarget' }, own],
      } as OpenApiSchemaObject,
      'ExtendedType',
      createMockContext(),
    );
    expect(nullableType?.model).not.toContain('createTypeArrayTarget');
    expect(nullableType?.model).toContain(' as unknown as ExtendedType;');
    expect(nullableType?.model).toContain("label: ''");
  });

  it('expands refs whose type admits non-object values', () => {
    const own: OpenApiSchemaObject = {
      type: 'object',
      required: ['label'],
      properties: { label: { type: 'string' } },
    };
    for (const name of ['ObjOrList', 'ObjOrObjectString', 'ObjOrAny']) {
      const result = generateFactory(
        {
          allOf: [{ $ref: `#/components/schemas/${name}` }, own],
        } as OpenApiSchemaObject,
        'Extended',
        createMockContext(),
      );
      expect(result?.model).not.toContain(`create${name}`);
      expect(result?.model).toContain(' as unknown as Extended;');
      expect(result?.model).toContain("label: ''");
      if (name !== 'ObjOrObjectString') {
        expect(result?.model).toContain('...createRefTarget()');
      }
    }
  });

  it('does not expand plain object refs or allOf chains of them', () => {
    const own: OpenApiSchemaObject = {
      type: 'object',
      required: ['label'],
      properties: { label: { type: 'string' } },
    };
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/RefTarget' },
          { $ref: '#/components/schemas/PlainChain' },
          own,
        ],
      } as OpenApiSchemaObject,
      'Extended',
      createMockContext(),
    );
    expect(result?.model).toContain('...createRefTarget()');
    expect(result?.model).toContain('...createPlainChain()');
    expect(result?.model).not.toContain(' as unknown as ');
  });

  it('returns an empty object for a constraint-only allOf on an object schema', () => {
    const result = generateFactory(
      {
        type: 'object',
        allOf: [{ required: ['a'] }, { description: 'x' }],
      } as OpenApiSchemaObject,
      'Constrained',
      createMockContext(),
    );
    expect(result?.model).toContain('return {} as unknown as Constrained;');
  });

  it('expands a string-first union $ref in a multi-member allOf', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/StringOrObj' },
          {
            type: 'object',
            required: ['label'],
            properties: { label: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Extended',
      createMockContext(),
    );
    expect(result?.model).toContain('...createRefTarget()');
    expect(result?.model).toContain("label: ''");
    expect(result?.model).not.toContain('createStringOrObj');
    const names = result?.imports.map((i) => i.name) ?? [];
    expect(names).not.toContain('createStringOrObj');
    expect(names).not.toContain('StringOrObj');
  });

  it('builds the first object-like option of an inline union in a spread', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            oneOf: [
              { type: 'string' },
              { $ref: '#/components/schemas/RefTarget' },
            ],
          },
          {
            type: 'object',
            required: ['label'],
            properties: { label: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'InlineUnion',
      createMockContext(),
    );
    expect(result?.model).toContain('...createRefTarget()');

    const withOwn = generateFactory(
      {
        type: 'object',
        anyOf: [{ type: 'null' }, { $ref: '#/components/schemas/RefTarget' }],
        required: ['own'],
        properties: { own: { type: 'string' } },
      } as OpenApiSchemaObject,
      'NullFirst',
      createMockContext(),
    );
    expect(withOwn?.model).toContain('...createRefTarget()');
    expect(withOwn?.model).toContain("own: ''");
  });

  it('keeps first-option behaviour for a standalone string-first oneOf', () => {
    const result = generateFactory(
      {
        oneOf: [{ type: 'string' }, { $ref: '#/components/schemas/RefTarget' }],
      } as OpenApiSchemaObject,
      'Standalone',
      createMockContext(),
    );
    expect(result?.model).toContain("return '';");
  });

  it('expands a ref to an allOf with a nullable member', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/NullableMember' },
          {
            type: 'object',
            required: ['label'],
            properties: { label: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Extended',
      createMockContext(),
    );
    expect(result?.model).toContain('...createRefTarget()');
    expect(result?.model).not.toContain('createNullableMember');
    expect(result?.model).toContain(' as unknown as Extended;');
  });

  it('does not import the type of a ref called through its factory', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/RefTarget' },
          {
            type: 'object',
            required: ['label'],
            properties: { label: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Extended',
      createMockContext(),
    );
    const names = result?.imports.map((i) => i.name) ?? [];
    expect(names).toContain('createRefTarget');
    expect(names).not.toContain('RefTarget');
  });

  it('imports the type of a circular placeholder', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/CircularChild' },
          {
            type: 'object',
            required: ['x'],
            properties: { x: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'CircularParent',
      createMockContext(),
    );
    expect(result?.imports.map((i) => i.name)).toContain('CircularChild');
  });

  it('promotes a member required list to properties of a ref member', () => {
    const schema = {
      allOf: [
        { $ref: '#/components/schemas/BaseWithAlt' },
        { required: ['alt'] },
      ],
    } as OpenApiSchemaObject;
    const result = generateFactory(schema, 'Promoted', createMockContext());
    expect(result?.model).toContain(
      "{ ...createBaseWithAlt(), ...{\n    alt: ''\n  } }",
    );

    const withOptional = generateFactory(
      schema,
      'Promoted',
      createMockContext({
        factoryMethods: {
          ...baseFactoryMethods,
          includeOptionalProperty: true,
        },
      }),
    );
    expect(withOptional?.model).toContain(
      "{ ...createBaseWithAlt(), ...{\n    alt: ''\n  } }",
    );
  });

  it('promotes the owner required list to properties of allOf members', () => {
    const result = generateFactory(
      {
        required: ['alt', 'label'],
        allOf: [
          { $ref: '#/components/schemas/BaseWithAlt' },
          { type: 'object', properties: { label: { type: 'string' } } },
        ],
      } as OpenApiSchemaObject,
      'OwnerPromoted',
      createMockContext(),
    );
    expect(result?.model).toContain("alt: ''");
    expect(result?.model).toContain("label: ''");
    expect(result?.model).not.toContain('url:');
  });

  it('picks the strongest constraint in a primitive allOf', () => {
    const enumPick = generateFactory(
      {
        allOf: [{ type: 'string' }, { enum: ['A', 'B'] }],
      } as OpenApiSchemaObject,
      'Constrained',
      createMockContext(),
    );
    expect(enumPick?.model).toContain('return "A";');

    const constPick = generateFactory(
      {
        allOf: [{ enum: ['A', 'B'] }, { const: 'B' }, { type: 'string' }],
      } as OpenApiSchemaObject,
      'ConstWins',
      createMockContext(),
    );
    expect(constPick?.model).toContain('return "B";');
  });

  it('promotes names required by one ref member and defined optional by another', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/RequiresX' },
          { $ref: '#/components/schemas/OptionalX' },
        ],
      } as OpenApiSchemaObject,
      'Split',
      createMockContext(),
    );
    expect(result?.model).toContain("...{\n    x: ''\n  }");
  });

  it('finds promoted properties through the first object-like union option', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/UnionWithAlt' },
          { required: ['alt'] },
        ],
      } as OpenApiSchemaObject,
      'ViaUnion',
      createMockContext(),
    );
    expect(result?.model).toContain("...{\n    alt: ''\n  }");
    expect(result?.model).toContain('...createBaseWithAlt()');
  });

  it('prefers a $ref over a type-less default in a primitive allOf', () => {
    const result = generateFactory(
      {
        allOf: [{ default: 'x' }, { $ref: '#/components/schemas/StatusEnum' }],
      } as OpenApiSchemaObject,
      'RefWins',
      createMockContext(),
    );
    expect(result?.model).toContain(
      'return createStatusEnum() as unknown as RefWins;',
    );
  });

  it('emits a promoted key once, from its last definer', () => {
    const result = generateFactory(
      {
        required: ['kind'],
        allOf: [
          { $ref: '#/components/schemas/KindBase' },
          {
            type: 'object',
            properties: { kind: { type: 'string', enum: ['child'] } },
          },
        ],
      } as OpenApiSchemaObject,
      'KindChild',
      createMockContext(),
    );
    expect(result?.model).toContain('kind: "child"');
    expect(result?.model).not.toContain("kind: ''");
    expect(result?.model.match(/kind:/g)).toHaveLength(1);
  });

  it('emits owner-required keys of an inline member exactly once', () => {
    const schema = {
      required: ['organizationId', 'priority'],
      allOf: [
        { $ref: '#/components/schemas/RefTarget' },
        {
          type: 'object',
          properties: {
            organizationId: { type: 'string' },
            priority: { type: 'integer', enum: [1, 2] },
          },
        },
      ],
    } as OpenApiSchemaObject;
    for (const includeOptionalProperty of [true, false]) {
      const result = generateFactory(
        schema,
        'OuterRequired',
        createMockContext({
          factoryMethods: { ...baseFactoryMethods, includeOptionalProperty },
        }),
      );
      expect(result?.model.match(/organizationId:/g)).toHaveLength(1);
      expect(result?.model.match(/priority:/g)).toHaveLength(1);
    }
  });

  it('emits a key required by a member but defined only in the owner properties', () => {
    const result = generateFactory(
      {
        type: 'object',
        properties: { extra: { type: 'string' } },
        allOf: [
          { $ref: '#/components/schemas/RefTarget' },
          { required: ['extra'] },
        ],
      } as OpenApiSchemaObject,
      'OwnerDefined',
      createMockContext(),
    );
    expect(result?.model.match(/extra:/g)).toHaveLength(1);
    expect(result?.model).toContain("extra: ''");
  });

  it('promotes an optional readOnly property required by another member', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/ReadOnlyBase' },
          { required: ['stamp'] },
        ],
      } as OpenApiSchemaObject,
      'ReadOnlyPromoted',
      createMockContext(),
    );
    expect(result?.model).toContain("stamp: ''");
  });

  it('clears forced required keys after a member build throws', () => {
    const member: OpenApiSchemaObject = {
      type: 'object',
      properties: { price: { type: 'string', format: 'money' } },
    };
    const direct = { ...member, required: ['price'] } as OpenApiSchemaObject;
    expect(() =>
      generateFactory(
        {
          allOf: [{ $ref: '#/components/schemas/RefTarget' }, direct],
        } as OpenApiSchemaObject,
        'Failing',
        createMockContext({
          override: { formatType: { money: { type: 'Big' } } },
        }),
      ),
    ).toThrow('factory methods need `decode`');

    const result = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/RefTarget' }, member],
      } as OpenApiSchemaObject,
      'Rebuilt',
      createMockContext(),
    );
    expect(result?.model).not.toContain('price:');
  });

  it('skips empty object operands when merging allOf members', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/RefTarget' },
          { type: 'object', properties: { opt: { type: 'string' } } },
        ],
      } as OpenApiSchemaObject,
      'SkipsEmpty',
      createMockContext(),
    );
    expect(result?.model).toContain('return { ...createRefTarget() };');
    expect(result?.model).not.toContain('...{}');
  });

  it('flattens a nested allOf with one surviving operand', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            allOf: [
              { $ref: '#/components/schemas/RefTarget' },
              { type: 'object', properties: { opt: { type: 'string' } } },
            ],
          },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Flattened',
      createMockContext(),
    );
    expect(result?.model).toContain(
      "return { ...createRefTarget(), ...{\n    b: ''\n  } } as unknown as Flattened;",
    );
  });

  it('wraps a single survivor at the top level when empty operands were dropped', () => {
    const result = generateFactory(
      {
        type: 'object',
        additionalProperties: true,
        allOf: [{ $ref: '#/components/schemas/RefTarget' }],
        properties: { note: { type: 'string' } },
      } as OpenApiSchemaObject,
      'WithOptionalExtras',
      createMockContext(),
    );
    expect(result?.model).toContain('return { ...createRefTarget() };');
  });

  it('does not wrap an own-properties literal when the combiner is empty', () => {
    const result = generateFactory(
      {
        type: 'object',
        allOf: [{ type: 'object' }],
        required: ['a'],
        properties: { a: { type: 'string' } },
      } as OpenApiSchemaObject,
      'OwnOnly',
      createMockContext(),
    );
    expect(result?.model).toContain("return {\n    a: ''\n  };");
    expect(result?.model).not.toContain('...');
  });

  it('merges an overlapping object key into one payload', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['meta'],
            properties: {
              meta: {
                type: 'object',
                required: ['a'],
                properties: { a: { type: 'string' } },
              },
            },
          },
          {
            type: 'object',
            required: ['meta'],
            properties: {
              meta: {
                type: 'object',
                required: ['b'],
                properties: { b: { type: 'string' } },
              },
            },
          },
        ],
      } as OpenApiSchemaObject,
      'MergedObjectKey',
      createMockContext(),
    );
    expect(result?.model).toContain("a: ''");
    expect(result?.model).toContain("b: ''");
    expect(result?.model.match(/meta:/g)).toHaveLength(1);
    expect(result?.model).toContain('return {\n    meta:');
    expect(result?.model).toContain(' as unknown as MergedObjectKey;');
  });

  it('merges an overlapping key defined by two ref members', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/HasKeyA' },
          { $ref: '#/components/schemas/HasKeyB' },
        ],
      } as OpenApiSchemaObject,
      'BothRefs',
      createMockContext(),
    );
    expect(result?.model).toContain(
      'k: { ...createRefTarget(), ...createBaseWithAlt() }',
    );
    expect(result?.model).toContain(' as unknown as BothRefs;');
  });

  it('merges a nullable and a non-null definition of the same key', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['k'],
            properties: { k: { type: 'string', nullable: true } },
          },
          {
            type: 'object',
            required: ['k'],
            properties: { k: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'NullableKey',
      createMockContext(),
    );
    expect(result?.model).toContain("k: ''");
    expect(result?.model.match(/k:/g)).toHaveLength(1);
    expect(result?.model).toContain(' as unknown as NullableKey;');
  });

  it('narrows an overlapping enum key to the common value', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/PetBase' },
          {
            type: 'object',
            properties: { kind: { type: 'string', enum: ['dog'] } },
          },
        ],
      } as OpenApiSchemaObject,
      'Dog',
      createMockContext(),
    );
    expect(result?.model).toContain('kind: "dog"');
    expect(result?.model).not.toContain(' as Dog');

    const direct = generateFactory(
      { allOf: [{ enum: ['A', 'B', 'X'] }, { enum: ['X'] }] },
      'DirectEnum',
      createMockContext(),
    );
    expect(direct?.model).toContain('return "X" as unknown as DirectEnum;');

    const numeric = generateFactory(
      {
        allOf: [
          { type: 'integer', enum: [1, 2, 3] },
          { type: 'integer', enum: [3] },
        ],
      },
      'NumericEnum',
      createMockContext(),
    );
    expect(numeric?.model).toContain('return 3;');
  });

  it('merges array definitions with merged items and the largest minItems', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            type: 'array',
            items: { type: 'string', enum: ['a', 'b'] },
            minItems: 1,
          },
          {
            type: 'array',
            items: { type: 'string', enum: ['b'] },
            minItems: 2,
          },
        ],
      },
      'MergedArray',
      createMockContext(),
    );
    expect(result?.model).toContain(
      'return ["b", "b"] as unknown as MergedArray;',
    );
  });

  it('does not merge identical or cosmetically different definitions', () => {
    const sameRef = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['owner'],
            properties: { owner: { $ref: '#/components/schemas/RefTarget' } },
          },
          {
            type: 'object',
            required: ['owner'],
            properties: { owner: { $ref: '#/components/schemas/RefTarget' } },
          },
        ],
      } as OpenApiSchemaObject,
      'SharedRefKey',
      createMockContext(),
    );
    expect(sameRef?.model).toContain('owner: createRefTarget()');
    expect(sameRef?.model.match(/owner:/g)).toHaveLength(1);
    expect(sameRef?.model).not.toContain('owner: { ...');

    const described = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['k'],
            properties: { k: { type: 'string', description: 'a' } },
          },
          {
            type: 'object',
            required: ['k'],
            properties: { k: { description: 'b', type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Described',
      createMockContext(),
    );
    expect(described?.model.match(/k:/g)).toHaveLength(1);
    expect(described?.model).not.toContain('...{');
    expect(described?.model).not.toContain(' as unknown as ');
  });

  it('narrows a union key to the kind of the overlapping definition', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/UnionValueBase' },
          {
            type: 'object',
            properties: { value: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'UnionValueChild',
      createMockContext(),
    );
    expect(result?.model).toContain("value: ''");
    expect(result?.model).not.toContain('value: 0');
    expect(result?.model).toContain(' as unknown as UnionValueChild;');

    const direct = generateFactory(
      {
        allOf: [
          { oneOf: [{ type: 'number' }, { type: 'string' }] },
          { type: 'string' },
        ],
      },
      'UnionAndString',
      createMockContext(),
    );
    expect(direct?.model).toContain("return '' as unknown as UnionAndString;");
  });

  it('emits an identical key once when an earlier ref already requires it', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/PetBase' },
          {
            type: 'object',
            properties: { kind: { type: 'string', enum: ['cat', 'dog'] } },
          },
        ],
      } as OpenApiSchemaObject,
      'RedundantKey',
      createMockContext(),
    );
    expect(result?.model).toContain('return { ...createPetBase() };');
    expect(result?.model).not.toContain('kind:');
  });

  it('keeps a type-less default over a typed sibling when its kind fits', () => {
    const kept = generateFactory(
      { allOf: [{ type: 'string' }, { default: 'x' }] },
      'KeptDefault',
      createMockContext(),
    );
    expect(kept?.model).toContain('return "x";');

    const swapped = generateFactory(
      { allOf: [{ type: 'string' }, { default: 1 }] },
      'SwappedDefault',
      createMockContext(),
    );
    expect(swapped?.model).toContain("return '';");
  });

  it('keeps the inline definer when the requiring ref is a circular placeholder', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/CircularKeyOwner' },
          {
            type: 'object',
            properties: { k: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'CircularParent',
      createMockContext(),
    );
    expect(result?.model).toContain('{} as CircularKeyOwner');
    expect(result?.model).toContain("k: ''");
  });

  it.each(['oneOf', 'anyOf'] as const)(
    'merges own properties with the chosen %s option',
    (keyword) => {
      const schema = {
        type: 'object',
        required: ['petType'],
        properties: { petType: { type: 'string' } },
        [keyword]: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
      } as OpenApiSchemaObject;
      for (const includeOptionalProperty of [true, false]) {
        const result = generateFactory(
          schema,
          'PetUnion',
          createMockContext({
            factoryMethods: { ...baseFactoryMethods, includeOptionalProperty },
          }),
        );
        expect(result?.model).toContain('...createCat()');
        expect(result?.model).toContain('petType: "cat"');
        expect(result?.model).not.toContain(' as unknown as ');
      }
    },
  );

  it('picks the option whose merge with the own properties is satisfiable', () => {
    const result = generateFactory(
      {
        type: 'object',
        required: ['petType'],
        properties: { petType: { type: 'string', enum: ['dog'] } },
        oneOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
      } as OpenApiSchemaObject,
      'DogUnion',
      createMockContext(),
    );
    expect(result?.model).toContain('...createDog()');
    expect(result?.model).not.toContain('createCat');
    expect(result?.model).not.toContain(' as unknown as ');
  });

  it('casts once when the only option conflicts with the own properties', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        type: 'object',
        required: ['c'],
        properties: { c: { type: 'boolean' } },
        oneOf: [
          {
            type: 'object',
            required: ['c'],
            properties: { c: { type: 'string', enum: ['y', 'z'] } },
          },
        ],
      } as OpenApiSchemaObject,
      'ConflictingOption',
      createMockContext(),
    );
    expect(result?.model).toMatch(/ as unknown as ConflictingOption;\n/);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('spreads a $ref to an unsatisfiable schema through an object cast', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/BrokenBase' },
          {
            type: 'object',
            required: ['d'],
            properties: { d: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'UsesBrokenBase',
      createMockContext(),
    );
    expect(result?.model).toContain(
      '...(createBrokenBase() as unknown as object)',
    );
    expect(result?.model).toMatch(/ as unknown as UsesBrokenBase;\n/);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('keeps enclosing promotions when an option trial runs', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['petType'],
            properties: {
              petType: { type: 'string' },
              extra: { type: 'string' },
            },
            oneOf: [
              { $ref: '#/components/schemas/Cat' },
              { $ref: '#/components/schemas/Dog' },
            ],
          },
          { type: 'object', required: ['extra'] },
        ],
      } as OpenApiSchemaObject,
      'NestedOwnerReq',
      createMockContext(),
    );
    expect(result?.model).toContain("extra: ''");
    expect(result?.model).toContain('petType: "cat"');
    expect(result?.model).not.toContain(' as unknown ');
  });

  it('plans against the option that the build picks', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['petType'],
            properties: {
              petType: { type: 'string', enum: ['dog'] },
              extra: { type: 'string' },
            },
            oneOf: [
              { $ref: '#/components/schemas/Cat' },
              { $ref: '#/components/schemas/Dog' },
            ],
          },
          {
            type: 'object',
            required: ['extra'],
            properties: { petType: { type: 'string', enum: ['dog'] } },
          },
        ],
      } as OpenApiSchemaObject,
      'NestedDog',
      createMockContext(),
    );
    expect(result?.model).toContain('...createDog()');
    expect(result?.model).not.toContain('createCat');
    expect(result?.model).toContain("extra: ''");
    expect(result?.model.match(/petType:/g)?.length ?? 0).toBeLessThanOrEqual(
      1,
    );
    expect(result?.model).not.toContain(' as unknown ');
  });

  it('keeps promotions when a ref probe re-enters the schema being built', () => {
    const context = createMockContext();
    const cycSelf = context.spec.components?.schemas?.CycSelf;
    const result = generateFactory(
      cycSelf as OpenApiSchemaObject,
      'CycSelf',
      context,
    );
    expect(result?.model).toContain("k: ''");
  });

  describe('optional overlapping keys that are not emitted', () => {
    const optBase = { $ref: '#/components/schemas/OptBase' };
    const optNarrow = { $ref: '#/components/schemas/OptNarrow' };
    const narrowProps = {
      status: { type: 'string', enum: ['x', 'y'] },
    };

    it.each([
      ['RefNarrow', { allOf: [optBase, optNarrow] }],
      [
        'InlineNarrow',
        {
          allOf: [
            optBase,
            {
              type: 'object',
              required: ['n'],
              properties: { n: { type: 'string' }, ...narrowProps },
            },
          ],
        },
      ],
      [
        'OwnNarrow',
        {
          type: 'object',
          allOf: [optBase],
          properties: narrowProps,
        },
      ],
      [
        'OneOfNarrow',
        {
          type: 'object',
          oneOf: [optBase],
          properties: narrowProps,
        },
      ],
    ])('leaves the key out and casts for %s', (name, schema) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const result = generateFactory(
        schema as OpenApiSchemaObject,
        name,
        createMockContext(),
      );
      expect(result?.model).not.toContain('status');
      expect(result?.model).not.toContain('undefined');
      expect(result?.model).toContain(` as unknown as ${name};`);
      expect(warn).not.toHaveBeenCalled();
    });

    it('does not cast identical definitions', () => {
      const result = generateFactory(
        {
          allOf: [
            optBase,
            {
              type: 'object',
              properties: { status: { type: 'string' } },
            },
          ],
        } as OpenApiSchemaObject,
        'Identical',
        createMockContext(),
      );
      expect(result?.model).not.toContain('undefined');
      expect(result?.model).not.toContain(' as unknown ');
    });

    it('leaves the key out and casts for two optional refs with incompatible types', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const result = generateFactory(
        {
          allOf: [optBase, { $ref: '#/components/schemas/OptNumber' }],
        } as OpenApiSchemaObject,
        'Incompatible',
        createMockContext(),
      );
      expect(result?.model).not.toContain('status');
      expect(result?.model).not.toContain('undefined');
      expect(result?.model).toContain(' as unknown as Incompatible;');
      expect(warn).not.toHaveBeenCalled();
    });

    it('emits the merged value when a sibling requires the key', () => {
      const result = generateFactory(
        {
          allOf: [optBase, optNarrow, { required: ['status'] }],
        } as OpenApiSchemaObject,
        'Required',
        createMockContext(),
      );
      expect(result?.model).toContain('status: "x"');
      expect(result?.model).not.toContain('undefined');
    });

    it('leaves out an optional readOnly conflicting key and casts', () => {
      const result = generateFactory(
        {
          allOf: [
            { $ref: '#/components/schemas/OptReadOnlyA' },
            { $ref: '#/components/schemas/OptReadOnlyB' },
          ],
        } as OpenApiSchemaObject,
        'ReadOnlyConflict',
        createMockContext({
          factoryMethods: {
            ...baseFactoryMethods,
            includeOptionalProperty: true,
          },
        }),
      );
      expect(result?.model).not.toContain('stamp');
      expect(result?.model).not.toContain('undefined');
      expect(result?.model).toContain(' as unknown as ReadOnlyConflict;');
    });
  });

  it('casts circular $ref members inside a multi-member allOf', () => {
    const own: OpenApiSchemaObject = {
      type: 'object',
      required: ['x'],
      properties: { x: { type: 'string' } },
    };
    const plain = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/CircularChild' }, own],
      } as OpenApiSchemaObject,
      'CircularParent',
      createMockContext(),
    );
    expect(plain?.model).toContain('...{} as CircularChild');

    const union = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/CircularUnion' }, own],
      } as OpenApiSchemaObject,
      'CircularParent',
      createMockContext(),
    );
    expect(union?.model).not.toContain('Exclude<');
    expect(union?.model).not.toContain('CircularUnion');
    expect(union?.model).toContain(' as unknown as CircularParent;');
  });

  it('flattens nested allOf and ignores boolean schema members', () => {
    const nested = generateFactory(
      {
        allOf: [
          {
            allOf: [
              { $ref: '#/components/schemas/RefTarget' },
              {
                type: 'object',
                required: ['a'],
                properties: { a: { type: 'string' } },
              },
            ],
          },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'Nested',
      createMockContext(),
    );
    expect(nested?.model).toContain(
      "{ ...{ ...createRefTarget(), ...{\n    a: ''\n  } }, ...{\n    b: ''\n  } }",
    );

    const withBoolean = generateFactory(
      {
        allOf: [
          true,
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
        ],
      } as unknown as OpenApiSchemaObject,
      'WithBoolean',
      createMockContext(),
    );
    expect(withBoolean?.model).toContain(
      "return {\n    a: ''\n  } as unknown as WithBoolean;",
    );
  });

  it('does not import dropped oneOf members', () => {
    const result = generateFactory(
      {
        type: 'object',
        oneOf: [{ $ref: '#/components/schemas/StatusEnum' }],
        required: ['own'],
        properties: { own: { type: 'string' } },
      } as OpenApiSchemaObject,
      'DroppedOneOf',
      createMockContext(),
    );
    const names = result?.imports.map((i) => i.name) ?? [];
    expect(names).not.toContain('createStatusEnum');
    expect(names).not.toContain('StatusEnum');
  });
});

describe('generateFactory with schemas.importPath', () => {
  it('uses importPath for $ref imports in split mode', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['target'],
      properties: {
        target: { $ref: '#/components/schemas/RefTarget' },
      },
    };

    const result = generateFactory(
      schema,
      'WithRef',
      createMockContext({
        factoryMethods: { ...baseFactoryMethods, mode: 'split' },
        schemas: {
          path: '/libs/models',
          type: 'typescript',
          importPath: '@acme/models',
          splitByTags: false,
        },
      }),
    );
    expect(result?.imports).toContainEqual({
      name: 'createRefTarget',
      importPath: '@acme/models/refTarget.factory',
      isConstant: true,
    });
    expect(result?.imports.map((i) => i.name)).not.toContain('RefTarget');
  });

  it('uses importPath for circular reference casts in split mode', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['child'],
      properties: {
        child: { $ref: '#/components/schemas/CircularChild' },
      },
    };

    const result = generateFactory(
      schema,
      'CircularParent',
      createMockContext({
        factoryMethods: { ...baseFactoryMethods, mode: 'split' },
        schemas: {
          path: '/libs/models',
          type: 'typescript',
          importPath: '@acme/models',
          splitByTags: false,
        },
      }),
    );
    expect(result?.model).toContain('child: {} as CircularChild');
    expect(result?.imports).toContainEqual({
      name: 'CircularChild',
      importPath: '@acme/models/circularChild',
    });
    expect(result?.imports).toContainEqual({
      name: 'CircularParent',
      importPath: '@acme/models/circularParent',
    });
  });

  it('uses importPath for factory function imports in single mode', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['target'],
      properties: {
        target: { $ref: '#/components/schemas/RefTarget' },
      },
    };

    const result = generateFactory(
      schema,
      'WithRef',
      createMockContext({
        factoryMethods: { ...baseFactoryMethods, mode: 'single' },
        schemas: {
          path: '/libs/models',
          type: 'typescript',
          importPath: '@acme/models',
          splitByTags: false,
        },
      }),
    );
    expect(result?.imports).toContainEqual({
      name: 'createRefTarget',
      importPath: '@acme/models/refTarget',
      isConstant: true,
    });
  });

  it('uses importPath for type imports in single-split mode (factory combined into single file)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['target'],
      properties: {
        target: { $ref: '#/components/schemas/RefTarget' },
      },
    };

    const result = generateFactory(
      schema,
      'WithRefCombined',
      createMockContext({
        factoryMethods: { ...baseFactoryMethods, mode: 'single-split' },
        schemas: {
          path: '/libs/models',
          type: 'typescript',
          importPath: '@acme/models',
          splitByTags: false,
        },
      }),
    );
    expect(result?.imports).not.toContainEqual(
      expect.objectContaining({ name: 'createRefTarget' }),
    );
    expect(result?.imports.map((i) => i.name)).not.toContain('RefTarget');
    expect(result?.imports).toContainEqual({
      name: 'WithRefCombined',
      importPath: '@acme/models/withRefCombined',
    });
  });

  it('bypasses factoryMethods.outputDirectory when importPath is set (split mode)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['target'],
      properties: {
        target: { $ref: '#/components/schemas/RefTarget' },
      },
    };

    const result = generateFactory(
      schema,
      'WithRef',
      createMockContext({
        factoryMethods: {
          ...baseFactoryMethods,
          mode: 'split',
          outputDirectory: '/libs/factories',
        },
        schemas: {
          path: '/libs/models',
          type: 'typescript',
          importPath: '@acme/models',
          splitByTags: false,
        },
      }),
    );

    const factoryImport = result?.imports.find(
      (i) => i.name === 'createRefTarget',
    );
    expect(factoryImport?.importPath).toBe('@acme/models/refTarget.factory');
    expect(factoryImport?.importPath).not.toContain('factories');

    expect(result?.imports.map((i) => i.name)).not.toContain('RefTarget');
  });
});

describe('generateFactory (formatType)', () => {
  const dayjs = {
    type: 'Dayjs',
    decode: 'dayjs',
    decodeImport: { name: 'dayjs', importPath: 'dayjs', default: true },
    factoryDefault: '2000-01-01T00:00:00Z',
  };

  it('decodes the default and the placeholder of a mapped format', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startsAt', 'endsAt'],
      properties: {
        startsAt: { type: 'string', format: 'date-time' },
        endsAt: {
          type: 'string',
          format: 'date-time',
          default: '2026-01-01T00:00:00Z',
        },
      },
    };

    const result = generateFactory(
      schema,
      'Event',
      createMockContext({
        override: { formatType: { 'date-time': dayjs } },
      }),
    );

    expect(result?.model).toContain('startsAt: dayjs("2000-01-01T00:00:00Z")');
    expect(result?.model).toContain('endsAt: dayjs("2026-01-01T00:00:00Z")');
    expect(result?.imports).toContainEqual({
      ...dayjs.decodeImport,
      values: true,
    });
  });

  it('fails for a value without a default when the entry has no factoryDefault', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['at'],
      properties: { at: { type: 'string', format: 'time' } },
    };

    expect(() =>
      generateFactory(
        schema,
        'Event',
        createMockContext({
          override: {
            formatType: {
              time: {
                type: 'Temporal.PlainTime',
                decode: 'Temporal.PlainTime.from',
              },
            },
          },
        }),
      ),
    ).toThrow(
      'override.formatType.time (Temporal.PlainTime): factory methods need `factoryDefault` for a value without a default',
    );
  });

  it('treats a Date mapping like useDates', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startsAt'],
      properties: { startsAt: { type: 'string', format: 'date-time' } },
    };

    const result = generateFactory(
      schema,
      'Event',
      createMockContext({
        override: { formatType: { 'date-time': { type: 'Date' } } },
      }),
    );

    expect(result?.model).toContain('startsAt: new Date(0)');
  });

  it('fails when a mapped format has no decode', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['price'],
      properties: { price: { type: 'string', format: 'money' } },
    };

    expect(() =>
      generateFactory(
        schema,
        'Product',
        createMockContext({
          override: { formatType: { money: { type: 'Big' } } },
        }),
      ),
    ).toThrow('override.formatType.money (Big): factory methods need `decode`');
  });

  it('decodes a composed mapped string and keeps a null default', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startsAt', 'endsAt'],
      properties: {
        startsAt: {
          type: 'string',
          format: 'date-time',
          allOf: [{ minLength: 1 }],
        },
        endsAt: {
          type: ['string', 'null'],
          format: 'date-time',
          default: null,
        },
      },
    };

    const result = generateFactory(
      schema,
      'Event',
      createMockContext({ override: { formatType: { 'date-time': dayjs } } }),
    );

    expect(result?.model).toContain('startsAt: dayjs("2000-01-01T00:00:00Z")');
    expect(result?.model).toContain('endsAt: null');
  });

  it('fails for a default holding mapped values', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['reminders'],
      properties: {
        reminders: {
          type: 'array',
          items: { type: 'string', format: 'date-time' },
          default: ['2026-01-01T00:00:00Z'],
        },
      },
    };

    expect(() =>
      generateFactory(
        schema,
        'Event',
        createMockContext({ override: { formatType: { 'date-time': dayjs } } }),
      ),
    ).toThrow(
      "override.formatType.date-time (Dayjs): factory methods can't decode it inside a default",
    );
  });

  it('keeps a default that holds no mapped value', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['reminders', 'byName', 'meta'],
      properties: {
        reminders: {
          type: 'array',
          items: { type: 'string', format: 'date-time' },
          default: [],
        },
        byName: {
          type: 'object',
          additionalProperties: { type: 'string', format: 'date-time' },
          default: {},
        },
        meta: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              at: { type: 'string', format: 'date-time' },
              note: { type: 'string' },
            },
          },
          default: { first: { note: 'n' } },
        },
      },
    };

    const result = generateFactory(
      schema,
      'Event',
      createMockContext({ override: { formatType: { 'date-time': dayjs } } }),
    );

    expect(result?.model).toContain('reminders: []');
    expect(result?.model).toContain('byName: {}');
    expect(result?.model).toContain('meta: {"first":{"note":"n"}}');
  });

  it('fails for a default holding a mapped value in a nested object', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['meta'],
      properties: {
        meta: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: { at: { type: 'string', format: 'date-time' } },
          },
          default: { first: { at: '2026-01-01T00:00:00Z' } },
        },
      },
    };

    expect(() =>
      generateFactory(
        schema,
        'Event',
        createMockContext({ override: { formatType: { 'date-time': dayjs } } }),
      ),
    ).toThrow(
      "override.formatType.date-time (Dayjs): factory methods can't decode it inside a default",
    );
  });
});

describe('generateFactory unsatisfiable schemas', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const cases: [string, OpenApiSchemaObject][] = [
    [
      'ObjectAndString',
      {
        allOf: [{ $ref: '#/components/schemas/RefTarget' }, { type: 'string' }],
      } as OpenApiSchemaObject,
    ],
    ['StringAndNumber', { allOf: [{ type: 'string' }, { type: 'number' }] }],
    [
      'DisjointEnums',
      {
        allOf: [
          { type: 'string', enum: ['A', 'B'] },
          { type: 'string', enum: ['C'] },
        ],
      },
    ],
    [
      'ConstVsEnum',
      {
        allOf: [
          { type: 'string', const: 'Z' },
          { type: 'string', enum: ['A', 'B'] },
        ],
      } as OpenApiSchemaObject,
    ],
    [
      'ArrayAndObject',
      {
        allOf: [
          { type: 'array', items: { type: 'string' } },
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
        ],
      },
    ],
    [
      'TypelessArrayAndObject',
      {
        allOf: [
          { items: { type: 'string' } },
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
    ],
    [
      'PropsAndPrimitiveOneOf',
      {
        type: 'object',
        required: ['a'],
        properties: { a: { type: 'string' } },
        oneOf: [{ type: 'string' }, { type: 'number' }],
      },
    ],
    [
      'ConflictingKeyTypes',
      {
        allOf: [
          {
            type: 'object',
            required: ['k'],
            properties: { k: { type: 'string' } },
          },
          {
            type: 'object',
            required: ['k'],
            properties: { k: { type: 'number' } },
          },
        ],
      },
    ],
  ];

  it.each(cases)('casts %s and warns', (name, schema) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(schema, name, createMockContext());
    expect(result?.model).toMatch(new RegExp(` as unknown as ${name};\\n`));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(name);
  });

  it('casts silently when string formats map to different types', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [{ type: 'string' }, { type: 'string', format: 'date-time' }],
      },
      'MixedFormats',
      createMockContext({ override: { useDates: true } }),
    );
    expect(result?.model).toMatch(/ as unknown as MixedFormats;\n/);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, OpenApiSchemaObject]>([
    ['MixedEnum', { allOf: [{ enum: [1, 'a'] }, { type: 'string' }] }],
    [
      'ArrayAndArray',
      {
        allOf: [
          { type: 'array', items: { type: 'string' } },
          { type: 'array', items: { type: 'string' }, minItems: 1 },
        ],
      },
    ],
  ])('does not cast or warn for %s', (name, schema) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(schema, name, createMockContext());
    expect(result?.model).not.toContain(` as ${name}`);
    expect(warn).not.toHaveBeenCalled();
  });

  it('builds a value of the common kind for a multi-type member', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      { allOf: [{ type: ['string', 'number'] }, { type: 'number' }] },
      'MultiType',
      createMockContext(),
    );
    expect(result?.model).toContain('return 0 as unknown as MultiType;');
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not cast or warn for a satisfiable schema', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [{ type: 'string' }, { type: 'string', enum: ['A', 'B'] }],
      } as OpenApiSchemaObject,
      'Satisfiable',
      createMockContext(),
    );
    expect(result?.model).not.toContain(' as Satisfiable');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('generateFactory object owner next to a combiner', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['oneOf', 'anyOf', 'allOf'] as const)(
    'spreads a lone ref of %s next to an empty object',
    (keyword) => {
      const result = generateFactory(
        {
          type: 'object',
          properties: {},
          [keyword]: [{ $ref: '#/components/schemas/RefTarget' }],
        } as OpenApiSchemaObject,
        'EmptyObjectRef',
        createMockContext(),
      );
      expect(result?.model).toContain('{ ...createRefTarget() }');
    },
  );

  it('chooses the first object-like option for an object owner', () => {
    const result = generateFactory(
      {
        type: 'object',
        properties: {},
        oneOf: [{ type: 'string' }, { $ref: '#/components/schemas/RefTarget' }],
      } as OpenApiSchemaObject,
      'ObjectOwnerOption',
      createMockContext(),
    );
    expect(result?.model).toContain('{ ...createRefTarget() }');
    expect(result?.model).not.toContain("''");
  });

  it.each([
    ['anyOf', [{ type: 'number' }]],
    ['allOf', [{ $ref: '#/components/schemas/NumEnum' }]],
  ] as const)(
    'casts and warns for an object owner whose %s has no object member',
    (keyword, members) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const result = generateFactory(
        {
          type: 'object',
          properties: {},
          [keyword]: members,
        } as OpenApiSchemaObject,
        'ObjectOwnerPrimitiveOnly',
        createMockContext(),
      );
      expect(result?.model).toMatch(
        /return .+ as unknown as ObjectOwnerPrimitiveOnly;/,
      );
      expect(result?.model).not.toContain('return {} as');
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a constraint-only allOf on an object owner as an empty object', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        type: 'object',
        properties: {},
        allOf: [{ required: ['a'] }],
      } as OpenApiSchemaObject,
      'ConstraintOnly',
      createMockContext(),
    );
    expect(result?.model).toContain('return {} as unknown as ConstraintOnly;');
    expect(warn).not.toHaveBeenCalled();
  });

  it('applies the same rules to a property value', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        type: 'object',
        required: ['a', 'b'],
        properties: {
          a: {
            type: 'object',
            properties: {},
            oneOf: [{ $ref: '#/components/schemas/RefTarget' }],
          },
          b: { type: 'object', properties: {}, anyOf: [{ type: 'boolean' }] },
        },
      } as OpenApiSchemaObject,
      'PropertyOwner',
      createMockContext(),
    );
    expect(result?.model).toContain('a: { ...createRefTarget() }');
    expect(result?.model).toContain('b: false');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('generateFactory repeated refs and constraint ranks', () => {
  it('collects repeated refs in spread order', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            allOf: [
              { $ref: '#/components/schemas/KindBase' },
              {
                type: 'object',
                properties: { kind: { type: 'string', enum: ['x', 'y'] } },
              },
            ],
          },
          { $ref: '#/components/schemas/KindBase' },
          { $ref: '#/components/schemas/KindBase' },
        ],
      } as OpenApiSchemaObject,
      'RepeatedRefNarrowed',
      createMockContext(),
    );
    const lastSpread = result?.model.lastIndexOf('...createKindBase()') ?? -1;
    expect(lastSpread).toBeGreaterThan(-1);
    expect(result?.model).not.toContain('kind:');
    expect(result?.model).toContain(' as unknown as RepeatedRefNarrowed;');
    expect(result?.model.match(/\.\.\.createKindBase\(\)/g)).toHaveLength(3);
  });

  it('ranks a nested enum above an unconstrained type', () => {
    const result = generateFactory(
      {
        allOf: [{ type: 'number' }, { allOf: [{ enum: [1, 2] }] }],
      } as OpenApiSchemaObject,
      'NestedEnumKey',
      createMockContext(),
    );
    expect(result?.model).toContain('return 1;');
  });

  it('ranks a ref to an enum above a type-less default', () => {
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/NumEnum' },
          { type: 'number', default: 7 },
        ],
      } as OpenApiSchemaObject,
      'RefEnumRank',
      createMockContext(),
    );
    expect(result?.model).toContain(
      'return createNumEnum() as unknown as RefEnumRank;',
    );
  });
});

describe('generateFactory recursion guards', () => {
  const schemaOf = (name: string): OpenApiSchemaObject =>
    createMockContext().spec.components?.schemas?.[name] as OpenApiSchemaObject;

  it('terminates for a key that refers back to its own component', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/OvS16' }],
        properties: { own: { type: 'string' } },
      } as OpenApiSchemaObject,
      'OvS25',
      createMockContext(),
    );
    expect(result?.model).toContain('createOvS25(): OvS25');
    for (const name of ['OvS12', 'OvS16', 'OvS10']) {
      expect(
        generateFactory(schemaOf(name), name, createMockContext())?.model,
      ).toContain(`create${name}(): ${name}`);
    }
    warn.mockRestore();
  });

  it('terminates for a valid recursive node', () => {
    for (const name of [
      'TreeNode',
      'TreeNodeBase',
      'TreeHolder',
      'TreeOuter',
    ]) {
      const result = generateFactory(schemaOf(name), name, createMockContext());
      expect(result?.model).toContain(`create${name}(): ${name}`);
    }
  });

  it('terminates for self-referencing pure combiners', () => {
    for (const name of ['SelfAllOf', 'SelfUnion', 'SelfViaUnion']) {
      const result = generateFactory(schemaOf(name), name, createMockContext());
      expect(result?.model).toContain(`create${name}(): ${name}`);
    }
    const wrapped = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/SelfAllOf' },
          { type: 'object', properties: { a: { type: 'string' } } },
        ],
      } as OpenApiSchemaObject,
      'WrapsSelf',
      createMockContext(),
    );
    expect(wrapped?.model).toContain('WrapsSelf');
  });
});

describe('generateFactory safety casts', () => {
  const inProperty = (value: unknown) => ({
    type: 'object',
    required: ['v'],
    properties: { v: value },
  });
  const generate = (schema: unknown, name = 'Shape') => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      schema as OpenApiSchemaObject,
      name,
      createMockContext(),
    );
    return { model: result?.model ?? '', warn };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [
      'an object with properties',
      { type: 'object', properties: { a: { type: 'string' } } },
    ],
    ['an array', { type: 'array', items: { type: 'string' } }],
    ['a string enum', { type: 'string', enum: ['a', 'b'] }],
    [
      'a nullable enum',
      { type: ['string', 'null'], default: null, enum: ['a', null] },
    ],
    [
      'an allOf of plain refs and inline objects',
      {
        allOf: [
          { $ref: '#/components/schemas/RefTarget' },
          { type: 'object', properties: { n: { type: 'string' } } },
        ],
      },
    ],
    [
      'an allOf with a constraint member',
      {
        allOf: [
          { $ref: '#/components/schemas/RefTarget' },
          { required: ['id'] },
        ],
      },
    ],
    [
      'an allOf of one shared primitive kind',
      { allOf: [{ type: 'string' }, { enum: ['A', 'B'] }] },
    ],
    ['a plain oneOf', { oneOf: [{ type: 'string' }, { type: 'number' }] }],
    [
      'a plain anyOf of objects',
      {
        anyOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
      },
    ],
    [
      'a union of plain refs with own properties',
      {
        type: 'object',
        required: ['petType'],
        properties: { petType: { type: 'string' } },
        oneOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
      },
    ],
  ])('does not cast %s', (_label, schema) => {
    const { model, warn } = generate(schema);
    expect(model).not.toContain(' as unknown as ');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a string default on a number',
      inProperty({ type: 'number', default: 'x' }),
    ],
    [
      'an enum value of another type',
      inProperty({ type: 'number', enum: ['x'] }),
    ],
    [
      'a mismatching object default',
      inProperty({
        type: 'object',
        additionalProperties: { type: 'string' },
        default: { a: 1 },
      }),
    ],
    [
      'null on a non-nullable type',
      inProperty({ type: 'string', default: null }),
    ],
    [
      'two combiner keywords',
      {
        oneOf: [{ $ref: '#/components/schemas/Cat' }],
        anyOf: [{ $ref: '#/components/schemas/Dog' }],
      },
    ],
    [
      'a string type next to an allOf of objects',
      { type: 'string', allOf: [{ $ref: '#/components/schemas/RefTarget' }] },
    ],
    [
      'an object union with an inline chosen option',
      {
        type: 'object',
        properties: { petType: { type: 'string' } },
        oneOf: [
          { type: 'object', properties: { a: { type: 'string' } } },
          { $ref: '#/components/schemas/Dog' },
        ],
      },
    ],
  ])('casts silently for %s', (_label, schema) => {
    const { model, warn } = generate(schema);
    expect(model).toContain(' as unknown as Shape;');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['an allOf of only a required member', { allOf: [{ required: ['a'] }] }],
    ['an empty allOf', { allOf: [] }],
  ])('returns an uncast empty object for %s', (_label, schema) => {
    const { model, warn } = generate(schema);
    expect(model).toContain('return {};');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an allOf with a union member',
      {
        allOf: [
          { $ref: '#/components/schemas/UnionWithAlt' },
          { type: 'object', properties: { n: { type: 'string' } } },
        ],
      },
      '{ ...createBaseWithAlt() }',
    ],
    [
      'an allOf with a nullable member',
      {
        allOf: [
          { $ref: '#/components/schemas/NullableTarget' },
          { type: 'object', properties: { n: { type: 'string' } } },
        ],
      },
      '{}',
    ],
  ])('casts the value of %s', (_label, schema, value) => {
    const { model, warn } = generate(schema);
    expect(model).toContain(`return ${value} as unknown as Shape;`);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a union with own type', { type: 'string', oneOf: [{ type: 'string' }] }],
  ])('emits no cast for %s', (_label, schema) => {
    const { model, warn } = generate(schema);
    expect(model).not.toContain(' as unknown ');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('generateFactory root-cause fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const schemaOf = (name: string): OpenApiSchemaObject =>
    createMockContext().spec.components?.schemas?.[name] as OpenApiSchemaObject;

  const withOptional = createMockContext({
    factoryMethods: { ...baseFactoryMethods, includeOptionalProperty: true },
  });

  it('terminates without branching on mutually recursive merged keys', () => {
    for (const name of ['HangS0', 'HangS5']) {
      expect(
        generateFactory(schemaOf(name), name, withOptional)?.model,
      ).toContain(`create${name}(): ${name}`);
    }
  });

  it('terminates for the wide recursive spec', () => {
    for (const name of ['WideS4', 'WideS13', 'WideS16']) {
      expect(
        generateFactory(schemaOf(name), name, withOptional)?.model,
      ).toContain(`create${name}(): ${name}`);
    }
  });

  it('merges the non-circular definers of a recursive key', () => {
    const result = generateFactory(
      schemaOf('TreeNode'),
      'TreeNode',
      withOptional,
    );
    expect(result?.model).toContain("x: ''");
    expect(result?.model).not.toContain('createTreeNode();');
  });

  it('chooses the object option for a union with a list option', () => {
    for (const name of ['Category', 'CategoryPage']) {
      const result = generateFactory(schemaOf(name), name, createMockContext());
      expect(result?.model).toContain('createCategoryLeaf()');
      expect(result?.model).not.toContain('createCategoryList');
      expect(result?.model).toContain("name: ''");
    }
    expect(
      generateFactory(
        schemaOf('CategoryPage'),
        'CategoryPage',
        createMockContext(),
      )?.model,
    ).toContain('page: 0');
  });

  it('emits an empty payload and a silent cast for a circular non-plain ref', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/CircularUnion' },
          { type: 'object', properties: { x: { type: 'string' } } },
        ],
      } as OpenApiSchemaObject,
      'CircularParent',
      createMockContext(),
    );
    expect(result?.model).not.toContain('Exclude<');
    expect(result?.model).toContain(' as unknown as CircularParent;');
    expect(result?.imports.map((i) => i.name)).not.toContain('CircularUnion');
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives the same output for either component order', () => {
    const schemas = {
      A0: {
        type: 'object',
        properties: {
          k2: {
            type: 'object',
            properties: { k4: { type: 'string' } },
            oneOf: [{ $ref: '#/components/schemas/A3' }],
          },
        },
      },
      A1: {
        type: 'object',
        properties: {
          k1: { allOf: [{ $ref: '#/components/schemas/A0' }] },
        },
      },
      A3: {
        allOf: [
          { $ref: '#/components/schemas/A1' },
          { type: 'object', properties: { k1: { type: 'string' } } },
        ],
      },
    };
    const run = (entries: [string, unknown][]) => {
      const context = createTestContextSpec({
        target: 'test',
        workspace: 'test',
        spec: {
          components: { schemas: Object.fromEntries(entries) },
        } as never,
        output: {
          client: OutputClient.AXIOS,
          httpClient: OutputHttpClient.AXIOS,
          factoryMethods: {
            ...baseFactoryMethods,
            includeOptionalProperty: true,
          },
        },
        override: { useDates: false },
      });
      return Object.fromEntries(
        entries.map(([name, schema]) => [
          name,
          generateFactory(schema as OpenApiSchemaObject, name, context)?.model,
        ]),
      );
    };
    const entries = Object.entries(schemas);
    expect(run([...entries].reverse())).toEqual(run(entries));
  });

  it('emits a Blob for a binary string', () => {
    const result = generateFactory(
      {
        type: 'object',
        required: ['file', 'other', 'fixed'],
        properties: {
          file: { type: 'string', format: 'binary', default: 'x' },
          other: {
            type: 'string',
            contentMediaType: 'application/octet-stream',
          },
          fixed: { type: 'string', format: 'binary', enum: ['a'] },
        },
      } as OpenApiSchemaObject,
      'BinaryHolder',
      createMockContext(),
    );
    expect(result?.model.match(/new Blob\(\[\]\)/g)).toHaveLength(2);
    expect(result?.model).toContain('fixed: "a"');
    expect(result?.model).not.toContain(' as unknown as ');
  });

  it('casts a binary string next to a plain string silently', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [{ type: 'string', format: 'binary' }, { type: 'string' }],
      } as OpenApiSchemaObject,
      'BinaryAndString',
      createMockContext(),
    );
    expect(result?.model).toContain(' as unknown as BinaryAndString;');
    expect(warn).not.toHaveBeenCalled();
  });

  it('casts a union option that is an allOf with an undefined required key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        oneOf: [
          {
            allOf: [{ $ref: '#/components/schemas/RefTarget' }],
            required: ['ghost'],
          },
        ],
      } as OpenApiSchemaObject,
      'GhostRequired',
      createMockContext(),
    );
    expect(result?.model).toContain(' as unknown as GhostRequired;');
    expect(warn).not.toHaveBeenCalled();
  });

  it('treats null as a kind of its own', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const generate = (members: unknown[], name: string) =>
      generateFactory(
        { allOf: members } as OpenApiSchemaObject,
        name,
        createMockContext(),
      )?.model;

    expect(
      generate([{ type: 'number' }, { type: 'null' }], 'NumberAndNull'),
    ).toContain(' as unknown as NumberAndNull;');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockClear();

    expect(
      generate(
        [{ type: ['string', 'null'] }, { type: 'string' }],
        'StringOrNull',
      ),
    ).toContain("return '' as unknown as StringOrNull;");
    expect(
      generate([{ type: ['string', 'null'] }, { type: 'null' }], 'NullOnly'),
    ).toContain('return null as unknown as ');
    expect(
      generate(
        [{ type: 'string', nullable: true }, { const: null }],
        'NullConst',
      ),
    ).toContain('return null as unknown as ');
    expect(warn).not.toHaveBeenCalled();
  });

  it('merges conflicting null and number keys into an unsatisfiable key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'number' } },
          },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'null' } },
          },
        ],
      } as OpenApiSchemaObject,
      'NullVsNumber',
      createMockContext(),
    );
    expect(result?.model).toContain(' as unknown as NullVsNumber;');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('filters literals by the common kinds', () => {
    const generate = (members: unknown[], name: string) =>
      generateFactory(
        { allOf: members } as OpenApiSchemaObject,
        name,
        createMockContext(),
      )?.model;
    expect(
      generate([{ enum: ['x', 1] }, { type: 'number' }], 'LitNumber'),
    ).toContain('return 1;');
    expect(
      generate([{ enum: ['x', 1] }, { type: 'string' }], 'LitString'),
    ).toContain('return "x";');
    expect(
      generate([{ enum: [1, 'x'] }, { type: 'number' }], 'LitFirst'),
    ).toContain('return 1;');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(
      generate([{ enum: ['x'] }, { type: 'number' }], 'LitNone'),
    ).toContain(' as unknown as LitNone;');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('applies the object owner rule to a type-less owner', () => {
    for (const owner of [
      { properties: {} },
      { additionalProperties: true },
      { unevaluatedProperties: true },
    ]) {
      const result = generateFactory(
        {
          ...owner,
          oneOf: [
            { type: 'string' },
            { $ref: '#/components/schemas/RefTarget' },
          ],
        } as OpenApiSchemaObject,
        'TypelessOwner',
        createMockContext(),
      );
      expect(result?.model).toContain('{ ...createRefTarget() }');
    }
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const primitive = generateFactory(
      { properties: {}, anyOf: [{ type: 'number' }] } as OpenApiSchemaObject,
      'TypelessPrimitive',
      createMockContext(),
    );
    expect(primitive?.model).toContain(' as unknown as TypelessPrimitive;');
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves a lone allOf ref to a union uncast', () => {
    const result = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/UnionWithAlt' }],
      } as OpenApiSchemaObject,
      'UnionAlias',
      createMockContext(),
    );
    expect(result?.model).not.toContain(' as unknown ');
  });
});

describe('generateFactory leftover failure classes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const objectWith = (key: string, property: unknown) => ({
    type: 'object',
    required: [key],
    properties: { [key]: property },
  });

  it.each(['AliasUnsat', 'AliasUnsatDeep'])(
    'spreads an alias %s of an unsatisfiable schema through an object cast',
    (alias) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const result = generateFactory(
        {
          allOf: [
            { $ref: `#/components/schemas/${alias}` },
            objectWith('d', { type: 'string' }),
          ],
        } as OpenApiSchemaObject,
        'UsesAlias',
        createMockContext(),
      );
      expect(result?.model).toContain(
        `...(create${alias}() as unknown as object)`,
      );
      expect(result?.model).toContain(' as unknown as UsesAlias;');
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('keeps the alias factory itself a plain call', () => {
    const result = generateFactory(
      {
        allOf: [{ $ref: '#/components/schemas/BrokenBase' }],
      } as OpenApiSchemaObject,
      'AliasUnsat',
      createMockContext(),
    );
    expect(result?.model).toContain('createBrokenBase()');
  });

  it('keeps the outer override when a nested allOf plans the same key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const nested = (outer: unknown[]) =>
      ({
        allOf: [
          objectWith('kind', { enum: outer }),
          {
            allOf: [
              objectWith('kind', { enum: ['y', 'z'] }),
              objectWith('kind', { type: 'string' }),
            ],
          },
        ],
      }) as OpenApiSchemaObject;

    const unsatisfiable = generateFactory(
      nested([1, 2]),
      'NestedUnsat',
      createMockContext(),
    );
    expect(unsatisfiable?.model).toContain(' as unknown as NestedUnsat;');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockClear();

    const satisfiable = generateFactory(
      nested(['z']),
      'NestedSat',
      createMockContext(),
    );
    expect(satisfiable?.model).toContain('kind: "z"');
    expect(satisfiable?.model).not.toContain(' as unknown as ');
    expect(warn).not.toHaveBeenCalled();
  });

  it('treats binary and dates as kinds of their own', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const binary = generateFactory(
      {
        allOf: [{ type: 'string', format: 'binary' }, { enum: ['x', 1] }],
      } as OpenApiSchemaObject,
      'BinaryEnum',
      createMockContext(),
    );
    expect(binary?.model).toContain(' as unknown as BinaryEnum;');

    const dated = generateFactory(
      {
        allOf: [{ type: 'string', format: 'date-time' }, { enum: ['x'] }],
      } as OpenApiSchemaObject,
      'DateEnum',
      createMockContext({ override: { useDates: true } }),
    );
    expect(dated?.model).toContain(' as unknown as DateEnum;');
    expect(warn).not.toHaveBeenCalled();

    const plain = generateFactory(
      {
        allOf: [{ type: 'string', format: 'date-time' }, { enum: ['x'] }],
      } as OpenApiSchemaObject,
      'PlainDateEnum',
      createMockContext(),
    );
    expect(plain?.model).not.toContain(' as unknown as ');
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns the member value uncast for a typed owner with a single member', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        type: 'object',
        additionalProperties: { type: 'number' },
        allOf: [objectWith('a', { type: 'string' })],
      } as OpenApiSchemaObject,
      'Closed',
      createMockContext(),
    );
    expect(result?.model).toContain("return {\n    a: ''\n  };");
    expect(warn).not.toHaveBeenCalled();
  });

  it('uses the tuple member of an allOf of arrays', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [
          { type: 'array' },
          {
            type: 'array',
            prefixItems: [{ type: 'string' }, { type: 'number' }],
          },
        ],
      } as OpenApiSchemaObject,
      'TupleMerge',
      createMockContext(),
    );
    expect(result?.model).toContain("return ['', 0] as unknown as TupleMerge;");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('generateFactory final fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never spreads a ref that is unsatisfiable through a cycle bare', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        allOf: [
          { $ref: '#/components/schemas/CycA' },
          {
            type: 'object',
            required: ['z'],
            properties: { z: { type: 'string' } },
          },
        ],
      } as OpenApiSchemaObject,
      'UsesCycA',
      createMockContext(),
    );
    expect(result?.model).not.toContain('...createCycA()');
    expect(result?.model).toContain(' as unknown as UsesCycA;');
  });

  it('merges the union of a node that also has an allOf', () => {
    const result = generateFactory(
      {
        allOf: [
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
        ],
        oneOf: [{ $ref: '#/components/schemas/RefTarget' }],
      } as OpenApiSchemaObject,
      'AllOfAndOneOf',
      createMockContext(),
    );
    expect(result?.model).toContain('...createRefTarget()');
    expect(result?.model).toContain("a: ''");
    expect(result?.model).toContain(' as unknown as AllOfAndOneOf;');
  });

  it('casts silently when the first union option is null only', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(
      {
        anyOf: [{ const: null }, { enum: ['y', null] }],
      } as OpenApiSchemaObject,
      'NullFirst',
      createMockContext(),
    );
    expect(result?.model).toContain('return null as unknown as NullFirst;');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('generateFactory invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const closed = {
    type: 'object',
    required: ['a'],
    properties: { a: { type: 'string' } },
    additionalProperties: { type: 'string' },
  };
  const extra = {
    type: 'object',
    required: ['d'],
    properties: { d: { type: 'string' } },
  };
  const mismatched = { ...closed, additionalProperties: { type: 'number' } };
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

  const generate = (name: string, schemas: Record<string, unknown>) =>
    generateFactory(
      schemas[name] as OpenApiSchemaObject,
      name,
      createTestContextSpec({
        target: 'test',
        workspace: 'test',
        spec: { components: { schemas } } as never,
        output: {
          client: OutputClient.FETCH,
          httpClient: OutputHttpClient.FETCH,
          factoryMethods: baseFactoryMethods,
        },
      }),
    )?.model;

  it('spreads a ref with a clean factory bare', () => {
    const model = generate('Owner', {
      Clean: extra,
      Owner: { allOf: [ref('Clean'), extra] },
    });
    expect(model).toContain('...createClean()');
    expect(model).not.toContain(' as unknown ');
  });

  it.each([
    ['typed additionalProperties', closed],
    ['mismatched additionalProperties', mismatched],
  ])('spreads a ref with %s through an object cast', (_, silent) => {
    const model = generate('Owner', {
      Silent: { allOf: [silent, extra] },
      Owner: { allOf: [ref('Silent'), extra] },
    });
    expect(model).toContain('...(createSilent() as unknown as object)');
    expect(model).toContain(' as unknown as Owner;');
  });

  it.each([
    ['additionalProperties false', { ...extra, additionalProperties: false }],
  ])('spreads a ref with %s bare', (_, silent) => {
    const model = generate('Owner', {
      Silent: { allOf: [silent, extra] },
      Owner: { allOf: [ref('Silent'), extra] },
    });
    expect(model).toContain('...createSilent()');
    expect(model).not.toContain('as unknown as object');
  });

  it('casts the spread of a ref whose model may be never', () => {
    const model = generate('Owner', {
      Silent: { allOf: [extra, { type: 'string' }] },
      Owner: { allOf: [ref('Silent'), extra] },
    });
    expect(model).toContain('...(createSilent() as unknown as object)');
    expect(model).toContain(' as unknown as Owner;');
  });

  it('keeps a clean cycle uncast independent of generation order', () => {
    const schemas = {
      A: { allOf: [ref('B'), extra] },
      B: { allOf: [ref('A'), extra] },
    };
    const first = generate('A', schemas);
    expect(first).not.toContain(' as unknown ');
    expect(generate('B', schemas)).not.toContain(' as unknown ');
    expect(generate('A', schemas)).toBe(first);
  });

  const text = { type: 'string' };
  const merge = (member: unknown, owner: Record<string, unknown> = {}) =>
    generate('Merged', {
      Text: text,
      Texts: { allOf: [ref('Text'), text] },
      Choice: { oneOf: [text] },
      Merged: { ...owner, allOf: [text, member] },
    });

  it.each([
    ['a ref to a primitive allOf', ref('Texts'), 'createTexts()'],
    ['a combiner member', { oneOf: [text] }, "''"],
    ['a nested combiner', { allOf: [ref('Choice')] }, "''"],
  ])('casts the value of a primitive allOf with %s', (_, member, value) => {
    expect(merge(member)).toContain(`return ${value} as unknown as Merged;`);
  });

  it.each([
    ['a primitive', text],
    ['a ref to a primitive', ref('Text')],
    ['an inline primitive allOf', { allOf: [text, ref('Text')] }],
  ])('keeps a primitive allOf with %s uncast', (_, member) => {
    expect(merge(member)).not.toContain(' as unknown ');
  });

  // An equal inline schema elsewhere is not an option of the referenced union.
  it('casts a primitive allOf with a ref to a combiner', () => {
    expect(merge(ref('Choice'))).toContain(' as unknown as Merged;');
  });

  it.each([
    ['properties', { type: 'string', properties: {} }],
    ['a null default', { type: 'string', default: null }],
    ['a null const', { const: null }],
  ])('casts a primitive allOf with %s', (_, member) => {
    expect(merge(member)).toContain(' as unknown as Merged;');
  });

  it.each([
    ['required', { type: 'string', required: ['a'] }, "''"],
    [
      'additionalProperties',
      { type: 'string', additionalProperties: false },
      "''",
    ],
    ['a null enum value', { enum: ['a', null] }, '"a"'],
  ])('keeps a primitive allOf with %s uncast', (_, member, value) => {
    expect(merge(member)).toContain(`return ${value};`);
  });

  it('casts a primitive allOf whose owner requires a key', () => {
    expect(merge(text, { required: ['a'] })).toContain(
      ' as unknown as Merged;',
    );
  });
});

describe('generateFactory review findings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const text = { type: 'string' };
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const object = (
    properties: Record<string, unknown>,
    required?: string[],
    rest: Record<string, unknown> = {},
  ) => ({
    type: 'object',
    properties,
    ...(required ? { required } : {}),
    ...rest,
  });
  const nullableRef = (name: string) => ({
    ...ref(name),
    type: ['object', 'null'],
  });

  const factories = (
    schemas: Record<string, unknown>,
    override: TestOverride = {},
    includeOptionalProperty = true,
  ): Record<string, string> => {
    const context = createTestContextSpec({
      target: 'test',
      workspace: 'test',
      spec: { components: { schemas } } as never,
      override,
      output: {
        factoryMethods: { ...baseFactoryMethods, includeOptionalProperty },
      } as never,
    });
    return Object.fromEntries(
      generateSchemasDefinition(schemas as never, context, '').map((entry) => [
        entry.name,
        entry.model
          .slice(entry.model.indexOf('export function'))
          .replaceAll(/\s+/g, ' '),
      ]),
    );
  };

  it('generates a ring of 30 types without falling back', () => {
    const schemas = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [
        `R${index}`,
        object({
          next: {
            allOf: [ref(`R${(index + 1) % 30}`), object({ extra: text })],
          },
          other: { allOf: [ref(`R${(index + 7) % 30}`), { description: 'x' }] },
        }),
      ]),
    );
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = factories(schemas);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    expect(result.R29).toContain('...');
  });

  it('gives the same output for a cycle in either schema order', () => {
    const schemas = {
      A: object({ b: { allOf: [ref('B'), object({ x: text })] } }, ['b']),
      B: object({ a: { allOf: [ref('A'), { description: 'x' }] } }, ['a']),
    };
    const reversed = Object.fromEntries(Object.entries(schemas).toReversed());
    expect(factories(reversed)).toEqual(factories(schemas));
  });

  it('handles a ref with a type sibling that points back to itself', () => {
    const result = factories({
      A: object({ k: text }, ['k'], {
        anyOf: [nullableRef('A'), object({ z: text })],
      }),
    });
    expect(result.A).toContain("k: ''");
  });

  it('inlines a ref whose factory is never generated', () => {
    const result = factories({
      UserId: { type: 'string', format: 'uuid' },
      Base: object({ n: text, id: { ...ref('UserId'), readOnly: true } }, [
        'n',
      ]),
      Child: { allOf: [ref('Base'), object({ id: text }, ['id'])] },
      List: object(
        { ids: { type: 'array', items: ref('UserId'), minItems: 1 } },
        ['ids'],
      ),
    });
    expect(result.Child).toContain("id: ''");
    expect(result.List).toContain("ids: ['']");
    expect(Object.values(result).join()).not.toContain('createUserId');
  });

  it('does not abort for a mapped format the old factory never built', () => {
    const at = { type: 'string', format: 'uuid' };
    const result = factories(
      {
        A: object({ at }),
        B: { allOf: [ref('A'), object({ at: text }, ['at'])] },
        C: { allOf: [ref('A'), { required: ['at'] }] },
      },
      { formatType: { uuid: { type: 'URL' } } },
      false,
    );
    expect(result.B).toContain("at: ''");
    expect(result.B).toContain(' as unknown as B;');
    expect(result.C).toContain(' as unknown as C;');
  });

  it('casts the spread of a factory with an unknown model', () => {
    const result = factories({
      E: { allOf: [object({}), { description: 'd' }] },
      C: { allOf: [ref('E'), object({ a: text }, ['a'])] },
    });
    expect(result.C).toContain('...(createE() as unknown as object)');
  });

  it('casts a union owner next to a typed additionalProperties option', () => {
    const result = factories({
      Counts: { type: 'object', additionalProperties: { type: 'number' } },
      U: object({ kind: text }, ['kind'], { oneOf: [ref('Counts')] }),
    });
    expect(result.U).toContain(' as unknown as U;');
  });

  it('keeps a narrowed key when the same base is reached twice', () => {
    const result = factories({
      A: object({ p: object({ q: text, r: { type: 'number' } }) }),
      B: { allOf: [ref('A'), object({ b: text })] },
      C: { allOf: [ref('A'), object({ c: text })] },
      D: {
        allOf: [
          ref('B'),
          object({ p: object({ q: { type: 'string', enum: ['x'] } }, ['q']) }, [
            'p',
          ]),
          ref('C'),
        ],
      },
    });
    expect(result.D).toContain('q: "x"');
  });

  it('prefers the last default, and the last definition on a conflict', () => {
    const kind = (value: string) => ({
      type: 'string',
      enum: ['a', 'b'],
      default: value,
    });
    const result = factories({
      A: object({ d: { type: 'integer', default: 5 }, e: kind('a') }, [
        'd',
        'e',
      ]),
      B: {
        allOf: [
          ref('A'),
          object({ d: { type: 'integer', default: 7 }, e: kind('b') }),
        ],
      },
      U: {
        allOf: [
          object({ k: { type: 'string', enum: ['a'] } }, ['k']),
          object({ k: { type: 'string', enum: ['b'] } }),
        ],
      },
    });
    expect(result.B).toContain('d: 7');
    expect(result.B).toContain('e: "b"');
    expect(result.U).toContain('k: "b"');
  });

  it('takes the child discriminator value silently', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = factories({
      Pet: object({ petType: text }, ['petType'], {
        discriminator: {
          propertyName: 'petType',
          mapping: {
            pet: '#/components/schemas/Pet',
            dog: '#/components/schemas/Dog',
            puppy: '#/components/schemas/Puppy',
          },
        },
      }),
      Dog: { allOf: [ref('Pet'), object({ bark: text })] },
      Puppy: { allOf: [ref('Dog'), object({ toy: text })] },
    });
    expect(result.Dog).toContain('petType: "dog"');
    expect(result.Puppy).toContain('petType: "puppy"');
    expect(warn).not.toHaveBeenCalled();
  });

  it('emits the enum value of a binary enum', () => {
    const file = { type: 'string', format: 'binary', enum: ['a'] };
    const result = factories({
      H: object({ p: file }, ['p']),
      U: object({ one: { oneOf: [file, { type: 'number' }] } }, ['one']),
    });
    expect(result.H).toContain('p: "a" }');
    expect(result.H).not.toContain(' as unknown ');
    expect(result.U).toContain(' as unknown as U;');
  });

  it('promotes keys that only a constraint member requires', () => {
    const result = factories(
      {
        Own: object({ b: text }, undefined, { allOf: [{ required: ['b'] }] }),
        One: object({ a: text, b: text }, undefined, {
          oneOf: [{ required: ['a'] }, { required: ['b'] }],
        }),
      },
      {},
      false,
    );
    expect(result.Own).toContain("return { b: '' }; }");
    expect(result.One).toContain("a: ''");
    expect(result.One).not.toContain('b:');
  });

  it('keeps matching array and object defaults uncast', () => {
    const result = factories({
      D: object(
        {
          a: { type: 'array', items: text, default: [] },
          b: { type: 'array', items: { type: 'integer' }, default: [1] },
          c: { type: 'object', default: {} },
          d: { type: 'object', default: { a: 1 } },
        },
        ['a', 'b', 'c', 'd'],
      ),
      Bad: object({ a: { type: 'array', items: text, default: [1] } }, ['a']),
    });
    expect(result.D).not.toContain(' as unknown ');
    expect(result.Bad).toContain(' as unknown as Bad;');
  });

  it('emits bigint literals and casts TypeScript enums', () => {
    const big = { type: 'integer', format: 'int64' };
    const bigints = factories(
      { A: object({ n: big }), B: { allOf: [ref('A'), object({}, ['n'])] } },
      { useBigInt: true },
      false,
    );
    expect(bigints.B).toContain('n: BigInt(0)');
    const enums = factories(
      { F: object({ e: { type: 'string', enum: ['z'] } }, ['e']) },
      { enumGenerationType: 'enum' },
    );
    expect(enums.F).toContain(' as unknown as F;');
  });

  it('casts a tuple property that a union option redefines', () => {
    const result = factories({
      S: object({ b: text }, ['b']),
      T: object(
        { b: { type: 'array', prefixItems: [{ type: 'number' }] } },
        ['b'],
        { anyOf: [ref('S')] },
      ),
    });
    expect(result.T).toContain(' as unknown as T;');
  });
});

describe('generateFactory recursion and value rules', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const object = (
    properties: Record<string, unknown>,
    required = Object.keys(properties),
  ) => ({ type: 'object', properties, required });
  const list = (name: string, extra: Record<string, unknown> = {}) => ({
    type: 'array',
    items: ref(name),
    ...extra,
  });
  const text = { type: 'string' };

  const factories = (
    schemas: Record<string, unknown>,
    override: TestOverride = {},
    includeOptionalProperty = true,
  ): Record<string, string> => {
    const context = createTestContextSpec({
      spec: { components: { schemas } } as never,
      override,
      output: {
        factoryMethods: { ...baseFactoryMethods, includeOptionalProperty },
      },
    });
    const definitions = generateSchemasDefinition(
      schemas as never,
      context,
      '',
    );
    return Object.fromEntries(
      definitions.map(({ name, model }) => [
        name,
        model.slice(model.indexOf('export function')),
      ]),
    );
  };

  const format: TestOverride = {
    formatType: { uuid: { factoryDefault: "'u'", decode: 'String' } },
  };

  it('terminates for required recursion with a formatType override', () => {
    const models = factories(
      {
        Node: object({ id: text, next: { allOf: [ref('LinkedNode')] } }),
        LinkedNode: { allOf: [ref('Node'), { required: ['next'] }] },
        HttpError: object({
          cause: { allOf: [ref('HttpError')], required: ['cause'] },
        }),
      },
      format,
    );
    expect(Object.keys(models)).toHaveLength(3);
  });

  it('gives arrays for a recursive key redefined by a child', () => {
    const models = factories({
      Node: object({ children: list('Node') }),
      Folder: { allOf: [ref('Node'), object({ children: list('Folder') })] },
      Named: { allOf: [ref('Folder'), object({ name: text })] },
      Kids: list('Node'),
      Holder: object({ kids: ref('Kids') }),
      Kid: object({ self: list('Kid', { minItems: 1 }) }),
    });
    expect(models.Folder).toContain('children: []');
    expect(models.Folder).not.toContain(' as unknown ');
    expect(models.Named).toContain('...createFolder()');
    expect(models.Named).not.toContain('children');
    expect(models.Kid).toContain('self: [');
    expect(models.Kid).not.toContain('self: {}');
  });

  it('keeps the array default of a child', () => {
    const tags = { type: 'array', items: text };
    const models = factories({
      Base: object({ tags }),
      Child: {
        allOf: [ref('Base'), object({ tags: { ...tags, default: ['x'] } })],
      },
      Top: { allOf: [tags, { ...tags, default: ['x'] }] },
    });
    expect(models.Child).toContain('tags: ["x"]');
    expect(models.Top).toContain('["x"]');
  });

  it.each([
    [{ type: 'string', allOf: [{ pattern: 'a' }, { pattern: 'b' }] }, "''"],
    [{ type: 'integer', allOf: [{ minimum: 3 }], default: 4 }, '4'],
    [{ type: 'array', items: text, allOf: [{ minItems: 1 }] }, "['']"],
    [{ type: 'string', enum: ['q'], allOf: [{ maxLength: 3 }] }, '"q"'],
    [
      { type: 'string', oneOf: [{ format: 'ipv4' }, { format: 'ipv6' }] },
      "'' as unknown as Value",
    ],
  ])('uses the owner value next to constraints %#', (schema, value) => {
    expect(factories({ Value: schema }).Value).toContain(`return ${value};`);
  });

  it('gives an empty object for a required key of unknown type', () => {
    const models = factories({
      Holder: object({ id: { allOf: [{ description: 'd' }] } }),
    });
    expect(models.Holder).toContain('id: {}');
  });

  it('prefers a default next to a wrapped ref', () => {
    const models = factories({
      Status: { type: 'string', enum: ['a', 'b', 'c'] },
      Holder: object({
        all: { allOf: [ref('Status')], default: 'c' },
        any: { anyOf: [ref('Status')], default: 'b' },
      }),
    });
    expect(models.Holder).toContain('all: "c"');
    expect(models.Holder).toContain('any: "b"');
  });

  it('leaves correct values uncast', () => {
    const nullable = { type: 'string', nullable: true };
    const models = factories({
      Closed: { ...object({ a: text }), additionalProperties: false },
      Sealed: {
        allOf: [ref('Closed'), object({ b: text })],
        unevaluatedProperties: false,
      },
      Cat: object({ meow: text }),
      Dog: object({ bark: text }),
      Pet: { type: 'object', oneOf: [ref('Cat'), ref('Dog')] },
      Kitten: { allOf: [ref('Pet'), object({ n: text })] },
      Base: object({ a: nullable, b: text }),
      Child: { allOf: [ref('Base'), object({ a: text, b: nullable }, [])] },
      Wrapped: object({ s: { allOf: [text], nullable: true } }),
      Either: {
        ...object({ a: text, b: text }, []),
        anyOf: [{ required: ['a'] }, { required: ['b'] }],
      },
      Negated: { allOf: [ref('Base'), { not: { required: ['z'] } }] },
    });
    for (const [name, model] of Object.entries(models)) {
      if (name !== 'Kitten' && name !== 'Child') {
        expect(model, name).not.toContain(' as unknown ');
      }
    }
    expect(models.Kitten).toContain(
      "return { ...createCat(), ...{\n    n: ''\n  } } as unknown as Kitten;",
    );
    expect(models.Child).toContain(
      "return { ...createBase(), ...{\n    a: '',\n    b: ''\n  } } as unknown as Child;",
    );
  });

  it('emits no undefined entry for a key that no spread emits', () => {
    const models = factories(
      {
        Base: object({ n: text }, []),
        Child: {
          allOf: [ref('Base'), object({ n: { ...text, maxLength: 3 } }, [])],
        },
      },
      {},
      false,
    );
    expect(models.Child).not.toContain('undefined');
  });

  it('casts values of a primitive merge without warning', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const models = factories({
      Required: { allOf: [text], required: ['id'] },
      Keyed: { allOf: [text], properties: { a: text } },
      Open: { ...object({ a: text }), anyOf: [{ enum: [1, 2] }, {}] },
    });
    for (const model of Object.values(models)) {
      expect(model).toContain(' as unknown as ');
    }
    expect(warn).not.toHaveBeenCalled();
  });

  const union = (...options: unknown[]) => ({ oneOf: options });
  const narrowed = { type: 'string', enum: ['x', 'y'] };
  const either = union(object({ a: text }, []), text);

  it.each([
    ['an inline union', either],
    ['a ref to a union', ref('Either')],
    ['a nested union', union(union(object({ a: text }, [])), text)],
    ['a type array', { type: ['object', 'string'] }],
    ['a nullable union', { ...either, nullable: true }],
  ])('takes the narrower value of a key defined by %s', (_, kind) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const child = object({ kind: narrowed }, []);
    const models = factories({
      Either: either,
      Base: object({ kind }),
      Child: { allOf: [ref('Base'), child] },
      Reversed: { allOf: [child, ref('Base')] },
      Own: { ...child, anyOf: [ref('Base')] },
    });
    for (const name of ['Child', 'Reversed', 'Own']) {
      expect(models[name]).toContain('kind: "x"');
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes the option that fits the other definition of a key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const tagged = (value: string) =>
      object({ k: { type: 'string', enum: [value] } });
    const models = factories({
      Base: object({ p: union(tagged('a'), tagged('b')) }),
      Child: { allOf: [ref('Base'), object({ p: tagged('b') })] },
    });
    expect(models.Child).toContain('k: "b"');
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the own definition of a key when no option fits', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const models = factories({
      Base: object({ v: union({ type: 'number' }, { type: 'boolean' }) }),
      Child: { allOf: [ref('Base'), object({ v: text })] },
    });
    expect(models.Child).toContain("v: ''");
    expect(models.Child).toContain(' as unknown as Child');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('casts a literal that another union option widens', () => {
    const models = factories({
      Value: union(
        object({ a: { type: 'string', enum: ['x'] } }),
        object({ a: text }),
      ),
      Object: { allOf: [ref('Value'), { type: 'object', default: { a: 1 } }] },
    });
    expect(models.Object).toContain(' as unknown as ');
  });

  it('does not spread an inlined primitive as an object', () => {
    const models = factories({
      Either: { anyOf: [object({ a: text }), text] },
      Text: { allOf: [ref('Either'), text] },
      Twice: { allOf: [ref('Text'), ref('Text')] },
    });
    expect(models.Twice).not.toContain("...''");
    expect(models.Twice).toContain(" '' as unknown as Twice;");
  });

  it('casts a merge that inlines an object default', () => {
    const models = factories({
      Preset: { oneOf: [{ type: 'object', default: { a: 1 } }] },
      Other: object({ a: text }, []),
      Merged: { allOf: [ref('Preset'), ref('Other')] },
      Owner: { ...object({ a: text }, []), anyOf: [ref('Preset')] },
    });
    expect(models.Merged).toContain(' as unknown as Merged;');
    expect(models.Owner).toContain(' as unknown as Owner;');
  });

  it('emits a required key that a spread factory only has as optional', () => {
    const models = factories({
      Base: {
        ...object({ kind: { type: 'number' } }, []),
        allOf: [object({ kind: { type: 'number' } }, [])],
      },
      Child: {
        allOf: [ref('Base'), object({ c: text }, ['c', 'kind'])],
      },
    });
    expect(models.Child).toContain('kind: 0');
  });

  const flat = (model: string) => model.replaceAll(/\s+/g, ' ');

  it('casts the spread of a child that redeclares a TS enum', () => {
    const state = (values: string[]) => ({ type: 'string', enum: values });
    const models = factories(
      {
        A: object({ st: state(['x', 'y']) }),
        B: { allOf: [ref('A'), object({ st: state(['y']) })] },
        C: { allOf: [ref('B'), object({ z: text })] },
        W: { allOf: [ref('B')], description: 'w' },
        D: { allOf: [ref('W'), object({ z: text })] },
        Dog: object({ kind: state(['dog']) }),
        Own: { ...object({ kind: state(['dog']) }), oneOf: [ref('Dog')] },
      },
      { enumGenerationType: 'enum' },
    );
    expect(models.C).toContain(' as unknown as C;');
    expect(models.C).not.toContain('...createB(),');
    expect(models.D).toContain(' as unknown as D;');
    expect(models.Own).toContain(' as unknown as Own;');
  });

  it('skips a union option that cannot be built', () => {
    const mapped = { type: 'string', format: 'uuid' };
    const models = factories(
      {
        O: {
          ...object({ k: text }),
          oneOf: [
            object({ k: { type: 'integer' } }),
            object({ k: text, at: mapped }),
          ],
        },
        P: { oneOf: [object({ id: mapped }), text] },
      },
      { formatType: { uuid: { type: 'URL' } } },
      false,
    );
    expect(models.O).toContain("k: ''");
    expect(models.P).toContain("return ''");
  });

  it('prefers the callable ref of the last definer in a recursion', () => {
    const models = factories({
      C: object({ id: text, parent: ref('C') }, ['id']),
      D: { allOf: [ref('C'), object({ x: { type: 'integer' } })] },
      F: { allOf: [ref('C'), object({ parent: ref('D') })] },
    });
    expect(models.F).toContain('parent: createD()');
  });

  it('narrows a union to the option another member refers to', () => {
    const models = factories({
      Addr: object({ street: text }),
      Geo: object({ lat: { type: 'number' } }),
      P: object({ loc: { oneOf: [ref('Addr'), ref('Geo')] } }),
      G: { allOf: [ref('P'), object({ loc: ref('Geo') }, [])] },
    });
    expect(flat(models.G)).toContain('loc: createGeo()');
    expect(models.G).not.toContain('createAddr');
  });

  it('treats an object option as a conflict with a scalar owner key', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const models = factories({
      O: {
        ...object({ k: text }),
        oneOf: [
          object({ k: object({ a: text }, []) }),
          object({ k: text, z: text }),
        ],
      },
    });
    expect(flat(models.O)).toContain("z: ''");
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps one element of a recursive array override with minItems', () => {
    const models = factories({
      N: object({ kids: list('N') }),
      F: { allOf: [ref('N'), object({ kids: list('F', { minItems: 1 }) })] },
    });
    expect(models.F).toContain('[{} as F]');
  });

  it('does not cast a factory call in a nullable or ref union', () => {
    const person = object({ status: { type: 'string', enum: ['a', 'b'] } });
    const nullable = { anyOf: [ref('Person'), { type: 'null' }] };
    const models = factories({
      Person: person,
      Other: object({ status: text }),
      W: object({ p: nullable }),
      T: nullable,
      U: { oneOf: [ref('Person'), ref('Other')] },
    });
    for (const name of ['W', 'T', 'U']) {
      expect(models[name]).toContain('createPerson()');
      expect(models[name]).not.toContain(' as unknown as ');
    }
  });

  it('does not fall back to a recursive definer for an unbuildable key', () => {
    const id = { type: 'string', format: 'uuid' };
    expect(() =>
      factories(
        {
          A: { allOf: [ref('B'), object({ m: id }, [])] },
          B: object({ m: { allOf: [ref('A')] } }),
        },
        { formatType: { uuid: { type: 'URL' } } },
        false,
      ),
    ).not.toThrow();
  });

  it('narrows a discriminated union to a deeper target', () => {
    const kind = { kind: text };
    const models = factories({
      Animal: {
        ...object(kind),
        discriminator: {
          propertyName: 'kind',
          mapping: {
            cat: '#/components/schemas/Cat',
            lion: '#/components/schemas/Lion',
            dog: '#/components/schemas/Dog',
          },
        },
      },
      Cat: { allOf: [ref('Animal'), object({ c: text })] },
      Lion: { allOf: [ref('Cat'), object({ l: text })] },
      Dog: {
        allOf: [ref('Animal'), object({ d: { type: 'string', enum: ['z'] } })],
      },
      Zoo: object({ star: { oneOf: [ref('Dog'), ref('Lion')] } }),
      Other: { allOf: [ref('Zoo'), object({ star: ref('Lion') }, [])] },
    });
    expect(models.Other).toContain('createLion()');
    expect(models.Other).not.toContain('createDog()');
  });

  it('narrows a union to the option an inline object covers', () => {
    const number = { type: 'number' };
    const models = factories({
      Addr: object({ street: text }),
      Geo: object({ lat: number }),
      P: object({ loc: { oneOf: [ref('Addr'), ref('Geo')] } }),
      K: {
        allOf: [
          ref('P'),
          object({ loc: object({ lat: number, lng: number }) }, []),
        ],
      },
    });
    expect(models.K).toContain('createGeo()');
    expect(models.K).toContain('lng: 0');
    expect(models.K).not.toContain('createAddr');
  });

  it('checks enum clashes in a densely linked union graph within the limit', () => {
    const schemas = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [
        `T${index}`,
        {
          ...object({ [`p${index}`]: { type: 'string', enum: ['a'] } }),
          oneOf: [ref(`T${(index + 1) % 200}`), ref(`T${(index + 2) % 200}`)],
        },
      ]),
    );
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    factories(schemas, { enumGenerationType: 'enum' });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('calls a wrapped ref like a bare ref in a recursive override', () => {
    const wrapped = (name: string) => ({
      allOf: [ref(name)],
      description: 'w',
    });
    const models = factories({
      C: object({ id: text, parent: ref('C') }, ['id']),
      D: { allOf: [ref('C'), object({ x: { type: 'integer' } })] },
      F: { allOf: [ref('C'), object({ parent: wrapped('D') })] },
    });
    expect(models.F).toContain('parent: createD()');
  });

  it('does not overflow on unions reached through options and allOf', () => {
    const models = factories({
      A: {
        oneOf: [
          {
            properties: {
              k: { allOf: [{ properties: { m: {} } }, ref('D')] },
            },
          },
        ],
      },
      D: { oneOf: [{ type: 'string' }, ref('A')] },
    });
    expect(models.A).toContain('createA');
    expect(models.D).toContain('createD');
  });

  it('calls a wrapped ref override inside a two-schema cycle', () => {
    const models = factories({
      X3: object({ id: text, y: ref('Y2') }, ['id']),
      Y2: object({ x: ref('X3') }),
      D: {
        allOf: [
          ref('X3'),
          object({ y: { allOf: [ref('Y2')], description: 'w' } }),
        ],
      },
    });
    expect(models.D).toContain('y: createY2()');
  });

  it.each([
    ['allOf with a description', { allOf: [ref('D'), { description: 'w' }] }],
    ['a description first', { allOf: [{ description: 'w' }, ref('D')] }],
    ['allOf with a title', { allOf: [ref('D'), { title: 'w' }] }],
    ['allOf with an example', { allOf: [ref('D'), { example: {} }] }],
    ['allOf with nullable', { allOf: [ref('D'), { nullable: true }] }],
    ['allOf with a type', { allOf: [ref('D'), { type: 'object' }] }],
    ['a nested allOf', { allOf: [{ allOf: [ref('D')] }] }],
    ['oneOf', { oneOf: [ref('D')], description: 'w' }],
    ['a nullable allOf', { allOf: [ref('D')], nullable: true }],
    ['anyOf with null', { anyOf: [ref('D'), { type: 'null' }] }],
    ['allOf with more keys', { allOf: [ref('D'), object({ z: text }, ['z'])] }],
  ])('calls the narrowed factory through %s', (_, parent) => {
    const models = factories({
      C: object({ id: text, parent: ref('C') }, ['id']),
      D: { allOf: [ref('C'), object({ x: { type: 'integer' } }, ['x'])] },
      F: { allOf: [ref('C'), object({ parent }, ['parent'])] },
    });
    expect(models.F).toContain('createD()');
    expect(models.F).not.toContain('parent: null');
  });

  it('calls a narrowed factory across a two-schema cycle', () => {
    const models = factories({
      X: object({ y: ref('Y') }),
      Y: object({ x: ref('X'), n: text }),
      Y2: { allOf: [ref('Y'), object({ m: text })] },
      X3: {
        allOf: [
          ref('X'),
          object({ y: { allOf: [ref('Y2'), { description: 'w' }] } }),
        ],
      },
    });
    expect(models.X3).toContain('createY2()');
  });

  it('keeps a key required beside a union when it narrows the union', () => {
    const union = {
      anyOf: [object({ a: text, c: text }), object({ d: text }, ['b'])],
      required: ['c'],
    };
    const models = factories({
      U: union,
      S: { allOf: [object({ b: text }, ['b']), ref('U')] },
    });
    expect(models.S).toContain('c: ');
  });

  it('prefers the union option whose required keys the owner declares', () => {
    const models = factories({
      U: {
        anyOf: [
          object({ c: { type: 'string', enum: ['x'] } }, ['c']),
          object({ c: { type: 'boolean' } }, ['b']),
        ],
        required: ['c'],
      },
      S: {
        allOf: [object({ b: text }, ['b']), ref('U')],
        type: 'object',
        properties: { c: text },
      },
    });
    expect(models.S).toContain('c: "x"');
    expect(models.S).not.toContain('false');
  });

  it('casts a union ref when the owner requires a key one option lacks', () => {
    const models = factories({
      U: {
        anyOf: [object({ c: text }, ['c']), object({ d: text }, ['d'])],
      },
      S: { allOf: [ref('U')], required: ['c'] },
    });
    expect(models.S).toContain('createU() as unknown as S');
  });

  it('casts when a member requires a key only a union option declares', () => {
    const models = factories({
      U: { anyOf: [object({ b: text, c: text }), object({ d: text })] },
      S: { allOf: [{ type: 'object', required: ['b'] }, ref('U')] },
    });
    expect(models.S).toContain(' as unknown as S');
  });

  it('casts when a member redeclares a key only one union option requires', () => {
    const models = factories({
      U: {
        anyOf: [object({ kind: text }), object({ b: text }, [])],
      },
      S: { allOf: [ref('U'), object({ kind: { type: 'integer' } }, [])] },
    });
    expect(models.S).toContain(' as unknown as S');
  });

  it('keeps the union option that declares a key the owner requires', () => {
    const models = factories({
      U: {
        oneOf: [object({ c: text }), object({ a: text }, ['a'])],
      },
      S: {
        allOf: [ref('U'), object({ b: text })],
        type: 'object',
        properties: { a: text },
        required: ['c'],
      },
    });
    expect(models.S).toContain("c: ''");
  });

  it('does not depend on the schema order', () => {
    const schemas = {
      A: object({ m: { allOf: [ref('A'), ref('B')] } }),
      B: { allOf: [ref('A'), object({ k: { allOf: [ref('B')] } })] },
      C: { allOf: [ref('B'), object({ x: text })] },
    };
    const reversed = Object.fromEntries(Object.entries(schemas).reverse());
    expect(factories(reversed)).toEqual(factories(schemas));
  });
});

describe('generateFactory basic fallback', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const text = { type: 'string' };
  const schemas = {
    A: { type: 'object', properties: { a: text }, required: ['a'] },
    B: {
      allOf: [ref('A'), { type: 'string' }],
      properties: { b: text },
    },
  };
  const createContext = (
    components: Record<string, unknown> = schemas,
    override: TestOverride = {},
    includeOptionalProperty = true,
  ) =>
    createTestContextSpec({
      spec: { components: { schemas: components } } as never,
      override,
      output: {
        factoryMethods: { ...baseFactoryMethods, includeOptionalProperty },
      },
    });
  const flat = (model?: string) => model?.replaceAll(/\s+/g, ' ');

  it('spreads allOf operands and casts when the work limit is exceeded', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const context = createContext();
    const limited = generateFactory(schemas.B as never, 'B', context, 1);
    expect(flat(limited?.model)).toContain(
      "return { ...(createA() as unknown as object), ...{ b: '' } } as unknown as B;",
    );
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Factory for B: Factory work limit exceeded; using a simplified factory.',
    );
    expect(generateFactory(schemas.B as never, 'B', context)).toEqual(
      generateFactory(schemas.B as never, 'B', createContext()),
    );
    warn.mockRestore();
  });

  it('does not throw for a mapped value only another member requires', () => {
    const components = {
      E: {
        allOf: [{ required: ['m'] }],
        properties: { m: { type: 'string', format: 'uuid' } },
      },
    };
    const context = createContext(
      components,
      { formatType: { uuid: { type: 'URL' } } },
      false,
    );
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(components.E as never, 'E', context);
    expect(result?.model).toContain(' as unknown as E;');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toMatch(
      /^Factory for E: .*factory methods need `decode`.*; using a simplified factory\.$/s,
    );
    warn.mockRestore();
  });

  it('throws for a mapped value the schema itself requires', () => {
    const components = {
      E: {
        type: 'object',
        properties: { m: { type: 'string', format: 'uuid' } },
        required: ['m'],
      },
    };
    const context = createContext(components, {
      formatType: { uuid: { type: 'URL' } },
    });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(() => generateFactory(components.E as never, 'E', context)).toThrow(
      'factory methods need `decode`',
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('leaves out a mapped value of a component without its own factory', () => {
    const components = {
      Id: { type: 'string', format: 'uuid' },
      B: {
        type: 'object',
        properties: { id: { $ref: '#/components/schemas/Id' } },
        required: ['id'],
      },
    };
    const context = createContext(components, {
      formatType: { uuid: { type: 'URL' } },
    });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateFactory(components.B as never, 'B', context);
    expect(result?.model).toContain('id: {}');
    expect(result?.model).toContain(' as unknown as B;');
    expect(result?.model).not.toContain('createId');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain('factory methods need `decode`');
    warn.mockRestore();
  });

  it('treats one schema object in several places like equal copies', () => {
    const o = { type: 'object', properties: { k: text }, required: ['k'] };
    const b = {
      type: 'object',
      properties: { k: { type: 'string', enum: ['x'] } },
      required: ['k'],
    };
    const list = (items: unknown) => ({ type: 'array', items });
    const schemas = {
      T: { allOf: [list(o), list(b), { ...list(o), minItems: 2 }] },
      U: { allOf: [o, b, o] },
      V: { allOf: [o, { allOf: [b, o] }] },
    };
    const models = (components: Record<string, unknown>) => {
      const context = createContext(components);
      return Object.entries(components).map(
        ([name, schema]) =>
          generateFactory(schema as never, name, context)?.model,
      );
    };
    const before = structuredClone(schemas);
    expect(models(schemas)).toEqual(
      models(JSON.parse(JSON.stringify(schemas)) as typeof schemas),
    );
    expect(models(schemas).join()).not.toContain("k: ''");
    expect(schemas).toEqual(before);
  });

  const minItemsModel = (minItems: number, items: unknown = text) => {
    const components = { A: { type: 'array', minItems, items } };
    return generateFactory(
      components.A as never,
      'A',
      createContext(components),
    )?.model;
  };

  it('fills an array to its full minItems', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(minItemsModel(1200)).toContain(
      "return Array.from({ length: 1200 }, () => '');",
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('writes the items out up to 50 and uses Array.from above', () => {
    expect(minItemsModel(50)).toContain(
      `return [${Array.from({ length: 50 }).fill("''").join(', ')}];`,
    );
    expect(minItemsModel(51)).toContain(
      "return Array.from({ length: 51 }, () => '');",
    );
  });

  it('parenthesizes an object literal item of Array.from', () => {
    expect(
      minItemsModel(51, {
        type: 'object',
        properties: { a: text },
        required: ['a'],
      }),
    ).toMatch(/Array\.from\(\{ length: 51 \}, \(\) => \(\{\s+a: '',?\s+\}\)\)/);
  });

  it('generates a huge minItems without building the items', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(minItemsModel(2_147_483_647)).toContain(
      "return Array.from({ length: 2147483647 }, () => '');",
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    [1.5, 'BigInt(1)'],
    [-1.5, 'BigInt(-1)'],
    [Number.POSITIVE_INFINITY, 'BigInt(0)'],
  ])('builds an integer BigInt from the default %s', (value, expected) => {
    const components = {
      A: { type: 'integer', format: 'int64', default: value },
    };
    const schema = { type: 'object', properties: { n: ref('A') } };
    const context = createContext(
      { ...components, B: { ...schema, required: ['n'] } },
      { useBigInt: true },
    );
    expect(
      generateFactory(
        { ...schema, properties: { n: components.A } } as never,
        'B',
        context,
      )?.model,
    ).toContain(`n: ${expected}`);
  });
});

describe('generateFactory shapes that need no cast', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const text = { type: 'string' };
  const object = (properties: Record<string, unknown>, required: string[]) => ({
    type: 'object',
    properties,
    required,
  });
  const pet = {
    type: 'object',
    required: ['id'],
    oneOf: [ref('Dog'), ref('Cat')],
    properties: { id: { type: 'integer' } },
  };
  const components = {
    Lab: object({ breed: text }, ['breed']),
    Dog: {
      type: 'object',
      required: ['type'],
      oneOf: [ref('Lab')],
      properties: { type: { type: 'string', enum: ['dog'] } },
    },
    Cat: object({ type: { type: 'string', enum: ['cat'] } }, ['type']),
    Nullable: { ...object({ a: text }, ['a']), type: ['object', 'null'] },
  };
  const model = (schema: unknown) => {
    const context = createTestContextSpec({
      spec: {
        components: { schemas: { ...components, Shape: schema } },
      } as never,
      output: {
        factoryMethods: {
          ...baseFactoryMethods,
          includeOptionalProperty: true,
        },
      },
    });
    return generateFactory(schema as never, 'Shape', context)?.model;
  };

  it.each([
    ['a discriminated union next to own properties', pet],
    [
      'an allOf over such a union',
      { allOf: [pet, object({ n: text }, ['n'])] },
    ],
    [
      'a nullable object property',
      object({ n: { anyOf: [object({ a: text }, ['a']), { type: 'null' }] } }, [
        'n',
      ]),
    ],
    ['a wrapper of a nullable schema', { allOf: [ref('Nullable')] }],
    ['a null enum', { enum: [null] }],
  ])('emits no cast for %s', (_, schema) => {
    expect(model(schema)).not.toContain(' as unknown ');
  });

  it.each([
    ['a string or null', { type: ['string', 'null'], anyOf: [text] }, "''"],
    [
      'an object closed beside an allOf member',
      { allOf: [ref('Cat'), { additionalProperties: false }] },
      '{ ...createCat() }',
    ],
    [
      'a nullable union beside an allOf',
      {
        allOf: [ref('Cat')],
        oneOf: [object({ left: text }, []), { type: 'null' }],
      },
      "{ ...createCat(), ...{\n    left: ''\n  } }",
    ],
  ])('casts the value of %s', (_, schema, value) => {
    expect(model(schema)).toContain(`return ${value} as unknown as Shape;`);
  });

  it.each([
    [
      'a later union option whose literal a spread widens',
      {
        type: 'object',
        required: ['c'],
        properties: { a: { type: 'number', enum: [1, 2] } },
        anyOf: [
          object({ c: { type: 'number' } }, ['z']),
          object({ c: { const: 'x' } }, []),
        ],
      },
    ],
    [
      'a tuple spread into a union whose other arm does not type it',
      {
        type: 'object',
        properties: { b: text, kind: { type: 'boolean', enum: [true] } },
        oneOf: [
          object({ a: text, kind: { type: 'string' } }, ['a']),
          object(
            {
              a: { type: 'array', prefixItems: [text, { type: 'number' }] },
              kind: { type: 'boolean', enum: [true] },
            },
            ['a', 'kind'],
          ),
        ],
      },
    ],
  ])('keeps the cast for %s', (_, schema) => {
    expect(model(schema)).toContain(' as unknown as Shape;');
  });

  it('returns an uncast empty object for a wrapper that hoists a required key from a nullable schema', () => {
    expect(
      model({ allOf: [{ type: ['object', 'null'], required: ['b'] }] }),
    ).toContain('return {};');
  });
});

describe('generateFactory casts for unrecognised compositions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const text = { type: 'string' };
  const object = (
    properties: Record<string, unknown>,
    required?: string[],
    rest: Record<string, unknown> = {},
  ) => ({
    type: 'object',
    properties,
    ...(required ? { required } : {}),
    ...rest,
  });
  const map = (value: unknown) => ({
    type: 'object',
    additionalProperties: value,
  });
  const nullable = { ...object({ a: text }, ['a']), type: ['object', 'null'] };
  const parent = (kind: unknown, mapping: string) =>
    object({ kind }, ['kind'], {
      discriminator: {
        propertyName: 'kind',
        mapping: { [mapping]: '#/components/schemas/Target' },
      },
    });

  const factory = (
    name: string,
    schemas: Record<string, unknown>,
    enumGenerationType: 'const' | 'enum' = 'const',
  ) => {
    const warn = vi.spyOn(logger, 'warn').mockReturnValue();
    const context = createTestContextSpec({
      spec: { components: { schemas } } as never,
      override: { enumGenerationType },
      output: {
        factoryMethods: {
          functionNamePrefix: 'create',
          mode: 'split',
          outputDirectory: '',
          includeOptionalProperty: true,
        },
      },
    });
    const model = generateFactory(
      schemas[name] as OpenApiSchemaObject,
      name,
      context,
    )?.model;
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('simplified'),
    );
    return model;
  };

  it.each<[string, Record<string, unknown>]>([
    [
      'a required key hoisted through a wrapper of a nullable ref',
      {
        Nullable: nullable,
        Wrapper: { allOf: [ref('Nullable')] },
        Shape: { allOf: [ref('Wrapper')], required: ['a'] },
      },
    ],
    [
      'a required key hoisted through a repeated nullable ref',
      {
        Nullable: nullable,
        Wrapper: { allOf: [ref('Nullable'), ref('Nullable')] },
        Shape: { allOf: [ref('Wrapper')], required: ['a'] },
      },
    ],
    [
      'a key two members type as different maps',
      {
        A: object({ meta: map(text) }, ['meta']),
        B: object({ meta: { type: 'object' } }, ['meta']),
        Shape: { allOf: [ref('A'), ref('B')] },
      },
    ],
    [
      'a typed map beside a named key',
      {
        Labels: map({ type: 'string', enum: ['a'] }),
        Shape: object({ a: text }, ['a'], { oneOf: [ref('Labels')] }),
      },
    ],
    [
      'a discriminator key the child redeclares with another type',
      {
        Base: parent(text, 'x'),
        Shape: {
          allOf: [ref('Base'), object({ kind: { type: 'integer' } }, ['kind'])],
        },
      },
    ],
    [
      'a discriminator on a union whose key is redeclared',
      {
        Base: { type: 'object' },
        Union: {
          anyOf: [ref('Base'), object({ at: text }, ['at'])],
          discriminator: { propertyName: 'kind' },
        },
        Shape: object({ kind: text }, ['kind'], { allOf: [ref('Union')] }),
      },
    ],
  ])('casts for %s', (_, schemas) => {
    expect(factory('Shape', schemas)).toContain(' as unknown as Shape;');
  });

  it('converts the placeholder of a circular ref that holds only null', () => {
    const model = factory('B', {
      B: { allOf: [ref('D')] },
      D: {
        allOf: [
          {
            anyOf: [
              { properties: { k: { properties: { k: ref('B') } }, t: text } },
            ],
          },
        ],
        properties: { t: ref('E') },
      },
      E: {
        allOf: [{ properties: { t: { properties: { k: ref('D') } } } }],
        type: ['null'],
      },
    });

    expect(model).toContain('{} as unknown as E');
  });

  it('casts an object built for a model that holds only null', () => {
    const schemas = {
      E: { allOf: [object({ t: text })], type: ['null'] },
    };

    expect(factory('E', schemas)).toContain(' as unknown as E;');
  });

  it('judges a deeply shared union without running out of budget', () => {
    const schemas: Record<string, unknown> = {
      S0: object({ k: { type: 'number' } }, ['k']),
    };
    for (let level = 1; level <= 40; level++) {
      const previous = ref(`S${level - 1}`);
      schemas[`S${level}`] = object(
        { k: { type: 'string', enum: [`v${level}`] } },
        ['k'],
        { oneOf: [previous, { allOf: [previous, object({ z: text })] }] },
      );
    }

    expect(factory('S40', schemas)).toContain('k: "v40"');
  });

  const unions = {
    A: object({ a: text }, ['a']),
    B: object({ b: text }, ['b']),
    C: object({ c: text }, ['c']),
    First: { oneOf: [ref('A'), ref('B')] },
    Second: { oneOf: [ref('A'), ref('C')] },
    Closed: { type: 'object', unevaluatedProperties: false },
    Wrapped: { oneOf: [ref('Closed')] },
    Keyed: { type: 'object', propertyNames: { enum: ['k'] } },
    Letters: { type: 'array', items: { type: 'string', enum: ['x'] } },
  };

  it.each<[string, unknown]>([
    [
      'two unions that collapse into one call',
      { allOf: [ref('First'), ref('Second')] },
    ],
    [
      'a closed empty member declared through unevaluatedProperties',
      object({ b: text }, ['b'], { oneOf: [ref('Wrapped')] }),
    ],
    ['a member keyed by propertyNames', { allOf: [ref('A'), ref('Keyed')] }],
  ])('casts for %s', (_, shape) => {
    expect(factory('Shape', { ...unions, Shape: shape })).toContain(
      ' as unknown as Shape;',
    );
  });

  const letters = { type: 'string', enum: ['x', 'y'] };
  const empty = { type: 'null' };

  it.each<[string, unknown]>([
    ['oneOf', { oneOf: [empty, letters, { enum: [null, 'x'] }] }],
    ['anyOf', { anyOf: [empty, letters] }],
  ])('casts a null that a TS enum merged from %s drops', (_, shape) => {
    const schemas = { Shape: shape };

    expect(factory('Shape', schemas, 'enum')).toContain(
      'return null as unknown as Shape;',
    );
    expect(factory('Shape', schemas, 'const')).toContain('return null;');
  });

  it('keeps null where the model keeps it', () => {
    const shape = { oneOf: [empty, letters] };
    const holder = object({ p: shape, q: { type: 'array', items: shape } }, [
      'p',
      'q',
    ]);

    expect(factory('Holder', { Holder: holder }, 'enum')).not.toContain(
      'as unknown',
    );
    expect(
      factory(
        'Shape',
        { Shape: { oneOf: [empty, { type: 'string' }] } },
        'enum',
      ),
    ).toContain('return null;');
  });

  it('converts the placeholder of a circular ref that composes down to null', () => {
    const holder = object({ t: ref('E') }, ['t']);
    const e = {
      type: ['object', 'null'],
      allOf: [
        { type: 'string' },
        object({ h: ref('Holder') }, []),
        { type: 'number' },
      ],
    };

    expect(factory('Holder', { Holder: holder, E: e })).toContain(
      't: {} as unknown as E',
    );
  });

  it('keeps the placeholder of a circular nullable object', () => {
    const node = object({ next: ref('Node') }, ['next']);
    const schemas = { Node: { ...node, type: ['object', 'null'] } };

    expect(factory('Node', schemas)).toContain('next: {} as unknown as Node');
  });

  it('spreads a model that reduces to never as an object', () => {
    const keyed = {
      allOf: [
        {
          propertyNames: { enum: ['b'] },
          additionalProperties: { type: 'null' },
        },
      ],
      properties: { b: { enum: [2] } },
      required: ['b'],
    };

    expect(
      factory('Shape', { Keyed: keyed, Shape: { allOf: [ref('Keyed'), {}] } }),
    ).toContain('...(createKeyed() as unknown as object)');
  });

  it.each<[string, unknown, string]>([
    ['the array itself', { allOf: [ref('Tags')], description: 'd' }, '[]'],
    ['a oneOf wrapper', { oneOf: [ref('Tags')] }, '[]'],
    ['a minItems wrapper', { allOf: [ref('Tags'), { minItems: 1 }] }, '["x"]'],
  ])('merges a list narrowed behind %s', (_, tags, value) => {
    const items = { type: 'string', enum: ['x', 'y'] };
    const narrowed = object({ tags: { type: 'array', items } }, ['tags']);
    const schemas = {
      Tags: { type: 'array', items: { type: 'string' } },
      Base: object({ tags }, ['tags']),
      Shape: { allOf: [ref('Base'), narrowed] },
    };

    const result = factory('Shape', schemas);

    expect(result).not.toContain('createTags');
    expect(result).toContain(`tags: ${value}\n  } } as unknown as Shape;`);
  });

  it('does not cast one schema composed with a wrapper of itself', () => {
    const schemas = {
      Text: { allOf: [{ type: ['string', 'null'] }] },
      Shape: {
        allOf: [ref('Text'), { allOf: [ref('Text')], description: 'd' }],
      },
    };

    expect(factory('Shape', schemas)).toContain(
      'return createText() as unknown as Shape;',
    );
  });

  const tup = { type: 'array', prefixItems: [{ type: 'string' }] };
  const nullableTags = { type: ['array', 'null'], items: { type: 'string' } };
  const numbers = { type: 'array', items: { type: 'number' }, minItems: 1 };

  it.each<[string, unknown]>([
    [
      'a list type beside a nullable list',
      { type: 'array', allOf: [ref('NullableTags')] },
    ],
    [
      'a tuple wrapped after a plain list',
      { allOf: [{ type: 'array', minItems: 2 }, { allOf: [ref('Tup')] }] },
    ],
    [
      'a tuple behind a nullable wrapper',
      { allOf: [{ oneOf: [ref('Tup'), { type: 'null' }] }, numbers] },
    ],
    [
      'a default that the items reject',
      {
        type: 'array',
        allOf: [
          { type: 'array', items: { type: 'string' }, default: ['q'] },
          { type: 'array', items: object({ a: { type: 'string' } }, ['a']) },
        ],
      },
    ],
  ])('casts %s', (_, shape) => {
    const schemas = { Tup: tup, NullableTags: nullableTags, Shape: shape };

    expect(factory('Shape', schemas)).toContain(' as unknown as Shape;');
  });

  it('keeps a nullable call that a required key narrows uncast', () => {
    const text = { type: ['string', 'null'], required: ['b'] };

    expect(
      factory('Shape', { Text: text, Shape: { allOf: [ref('Text')] } }),
    ).toContain("return '';");
  });

  it('casts a call of a model with no possible value', () => {
    const contradiction = {
      type: ['object', 'null'],
      allOf: [{ type: 'string', enum: ['a'] }],
    };
    const shape = { allOf: [ref('Never'), { required: ['a'] }] };

    expect(factory('Shape', { Never: contradiction, Shape: shape })).toContain(
      ' as unknown as Shape;',
    );
  });

  it('inlines a ref into a property of another schema', () => {
    const pet = object({ meta: object({ a: { type: 'string' } }, ['a']) }, [
      'meta',
    ]);
    const shape = object({ m: ref('Pet/properties/meta') }, ['m']);

    const result = factory('Shape', { Pet: pet, Shape: shape });

    expect(result).not.toContain('createMeta');
    expect(result).toContain("a: ''");
  });

  it('casts a called list factory that another member narrows', () => {
    const schemas = {
      List: { type: 'array' },
      Wrapped: { allOf: [ref('List')], description: 'd' },
      Strings: { type: 'array', items: { type: 'string' } },
      Shape: { allOf: [ref('Wrapped'), ref('Strings')] },
    };

    expect(factory('Shape', schemas)).toContain(
      'createWrapped() as unknown as Shape;',
    );
  });

  it('does not cast a list that other members only type', () => {
    const schemas = {
      Tags: { type: 'array', items: { type: 'string' } },
      Shape: { allOf: [ref('Tags'), { type: 'array' }, { minItems: 1 }] },
    };

    expect(factory('Shape', schemas)).not.toContain('as unknown');
  });

  it('spreads a never map as an object when the property is the literal', () => {
    const keyed = {
      allOf: [
        {
          propertyNames: { enum: ['b'] },
          additionalProperties: { type: 'number' },
        },
      ],
      properties: { b: { type: 'string', enum: ['x'] } },
      required: ['b'],
    };

    expect(
      factory('Shape', { Keyed: keyed, Shape: { allOf: [ref('Keyed'), {}] } }),
    ).toContain('...(createKeyed() as unknown as object)');
  });

  it('spreads a closed empty model with a required key as an object', () => {
    const closed = {
      properties: {},
      required: ['a'],
      additionalProperties: false,
    };
    const schemas = {
      Closed: closed,
      List: { type: 'array', items: { type: 'string' } },
      Shape: object({ b: { type: 'string' } }, ['b'], {
        allOf: [ref('List'), ref('Closed'), ref('List')],
      }),
    };

    expect(factory('Shape', schemas)).toContain(
      '...(createClosed() as unknown as object)',
    );
  });

  it('ignores a string default of a binary value', () => {
    const file = { type: 'string', format: 'binary' };
    const holder = object({ file: { ...file, default: 'x' } }, ['file']);
    const shape = { allOf: [ref('Holder'), object({ file: ref('File') }, [])] };

    expect(
      factory('Shape', { File: file, Holder: holder, Shape: shape }),
    ).toContain('file: new Blob([])');
  });

  it('takes the item type from an array behind a wrapper', () => {
    const shape = {
      allOf: [
        { type: 'array', items: {}, minItems: 2 },
        { allOf: [ref('Letters')] },
      ],
    };

    expect(factory('Shape', { ...unions, Shape: shape })).toContain(
      'return ["x", "x"] as unknown as Shape;',
    );
  });

  it('emits a non-null member of a nullable enum on a non-nullable type', () => {
    const model = factory('Shape', {
      Shape: object({ v: { oneOf: [{ enum: [null, 'x'] }] } }, ['v']),
    });

    expect(model).toContain('v: "x"');
    expect(model).not.toContain(' as unknown ');
  });

  it('walks an allOf that refers to itself without recursing forever', () => {
    expect(
      factory('Shape', {
        Shape: {
          allOf: [ref('Shape')],
          oneOf: [{ type: 'null' }, ref('Shape')],
        },
      }),
    ).toBeDefined();
  });
});

describe('generateFactory combiners that are not lists', () => {
  const text = { type: 'string' };
  const A = { type: 'object', properties: { a: text }, required: ['a'] };
  const ref = { $ref: '#/components/schemas/A' };

  const model = (Shape: Record<string, unknown>) =>
    generateFactory(
      Shape as OpenApiSchemaObject,
      'Shape',
      createTestContextSpec({
        target: 'test',
        workspace: 'test',
        spec: { components: { schemas: { A, Shape } } } as never,
        output: {
          client: OutputClient.FETCH,
          httpClient: OutputHttpClient.FETCH,
          factoryMethods: baseFactoryMethods,
        },
      }),
    )?.model;

  it.each([{}, 5, true, 0, false, '', null])(
    'generates with a %j combiner',
    (bad) => {
      expect(model({ ...A, oneOf: bad })).toContain('createShape');
      expect(model({ allOf: [ref, { ...text, anyOf: bad }] })).toContain(
        'createShape',
      );
    },
  );

  it('builds a $ref component that the import marked', () => {
    expect(model(ref)).toBeUndefined();
    expect(model({ ...ref, 'x-orval-factory': true })).toContain(
      'return createA();',
    );
  });

  it.each([false, 'true', 1])(
    'does not take %j for the marker of the import',
    (value) => {
      expect(model({ ...ref, 'x-orval-factory': value })).toBeUndefined();
      expect(model({ ...text, 'x-orval-factory': value })).toBeUndefined();
    },
  );

  it.each(['oneOf', 'anyOf'])(
    'does not let a broken %s hide the other',
    (key) => {
      const other = key === 'oneOf' ? 'anyOf' : 'oneOf';

      expect(model({ [key]: {}, [other]: [ref] })).toContain('createA()');
    },
  );
});
