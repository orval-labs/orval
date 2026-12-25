import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils/context';
import type { OpenApiSchemaObject } from '../types';
import { getObject } from './object';

describe('getObject', () => {
  it('keeps only the outer const tuple readonly for an explicitly readOnly property', () => {
    const result = getObject({
      item: {
        type: 'object',
        required: ['items'],
        properties: {
          items: {
            type: 'array',
            readOnly: true,
            items: { type: 'array', items: { type: 'string' } },
            const: [['x']],
          },
        },
      },
      name: 'Model',
      context: createTestContextSpec({
        override: { useReadonly: true, useReadonlyArrays: false },
      }),
      nullable: '',
    });
    expect(result.value).toContain('readonly items: readonly [["x"]]');
    expect(result.constObjectValue).toContain(
      'items: [["x"]] as readonly [["x"]]',
    );
  });

  it('does not treat a boolean schema as a reference', () => {
    const context = createTestContextSpec({});

    expect(() =>
      getObject({
        item: true,
        name: 'Any',
        context,
        nullable: '',
      }),
    ).not.toThrow();
  });

  it('suffixes inline object property schema names that collide with component schemas', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            UserDetails: { type: 'object' },
          },
        },
      },
    });

    const result = getObject({
      item: {
        type: 'object',
        properties: {
          details: {
            type: 'object',
            properties: {
              name: { type: 'string' },
            },
          },
        },
      },
      name: 'User',
      context,
      nullable: '',
    });

    expect(result.value).toContain('details?: UserDetailsProperty');
    expect(result.schemas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'UserDetailsProperty' }),
      ]),
    );
  });

  it('uses the same PascalCase collision semantics for differently cased or separated schema names', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            'user-details': { type: 'object' },
            user_details: { type: 'object' },
          },
        },
      },
    });

    const result = getObject({
      item: {
        type: 'object',
        properties: {
          details: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
            },
          },
        },
      } satisfies OpenApiSchemaObject,
      name: 'User',
      context,
      nullable: '',
    });

    expect(result.value).toContain('details?: UserDetailsProperty');
    expect(result.schemas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'UserDetailsProperty' }),
      ]),
    );
  });

  it('keeps non-Latin property names distinct when generating inline types', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Order: { type: 'object' },
          },
        },
      },
    });

    const result = getObject({
      item: {
        type: 'object',
        properties: {
          状态: { type: 'string', enum: ['open', 'closed'] },
          类型: { type: 'string', enum: ['retail', 'wholesale'] },
          доставка: {
            type: 'object',
            properties: { city: { type: 'string' } },
          },
        },
      },
      name: 'Order',
      context,
      nullable: '',
    });

    expect(result.value).toContain('状态?: Order状态');
    expect(result.value).toContain('类型?: Order类型');
    expect(result.value).toContain('доставка?: OrderДоставка');
    expect(result.schemas.map((schema) => schema.name)).toEqual(
      expect.arrayContaining(['Order状态', 'Order类型', 'OrderДоставка']),
    );
  });

  it('keeps inline object property schema names unchanged when component schemas do not collide', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            AccountDetails: { type: 'object' },
          },
        },
      },
    });

    const result = getObject({
      item: {
        type: 'object',
        properties: {
          details: {
            type: 'object',
            properties: {
              name: { type: 'string' },
            },
          },
        },
      },
      name: 'User',
      context,
      nullable: '',
    });

    expect(result.value).toContain('details?: UserDetails');
    expect(result.value).not.toContain('UserDetailsProperty');
    expect(result.schemas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'UserDetails' }),
      ]),
    );
  });

  it.each([false, true])(
    'keeps required-only anyOf branches with legacy aliasing and union filling set to %s',
    (legacyOptions) => {
      const context = createTestContextSpec({
        output: { unionAddMissingProperties: legacyOptions },
        override: {
          aliasCombinedTypes: legacyOptions,
          enumGenerationType: 'enum',
          namingConvention: { properties: 'camelCase' },
          useNullForOptional: true,
        },
      });

      const result = getObject({
        item: {
          type: 'object',
          properties: {
            external_id: { type: 'string', enum: ['external'], readOnly: true },
            first_name: { type: 'string' },
            firstName: { type: 'integer' },
          },
          anyOf: [
            { required: ['external_id'] },
            { required: ['first_name', 'firstName'] },
          ],
        },
        name: 'Lookup',
        context,
        nullable: '',
      });

      expect(result.value).toContain(
        'readonly externalId?: LookupExternalId | null;',
      );
      expect(result.value).toContain(
        '& ({ readonly externalId: LookupExternalId; } | { first_name: string; firstName: number; })',
      );
      expect(result.schemas.map((schema) => schema.name)).toEqual([
        'LookupExternalId',
      ]);
    },
  );

  it('leaves mixed anyOf alternatives on the general composition path', () => {
    const result = getObject({
      item: {
        type: 'object',
        properties: { email: { type: 'string' } },
        anyOf: [
          { required: ['email'] },
          { type: 'object', properties: { externalId: { type: 'string' } } },
        ],
      },
      context: createTestContextSpec({}),
      nullable: '',
    });

    expect(result.value).toBe(
      '(unknown & {\n  email?: string;\n}) | ({\n  externalId?: string;\n} & {\n  email?: string;\n})',
    );
  });

  it('leaves nullable objects on the general composition path', () => {
    const result = getObject({
      item: {
        type: ['object', 'null'],
        properties: { email: { type: 'string' } },
        anyOf: [{ required: ['email'] }],
      },
      context: createTestContextSpec({}),
      nullable: ' | null',
    });

    expect(result.value).toBe(
      '(unknown & ({\n  email?: string;\n} | null)) | null',
    );
  });

  describe('minProperties: 1', () => {
    const closedSchema = {
      type: 'object',
      additionalProperties: false,
      properties: { label: { type: 'string' } },
    } satisfies OpenApiSchemaObject;

    const render = (item: OpenApiSchemaObject, useNullForOptional = false) =>
      getObject({
        item,
        name: 'Selection',
        context: createTestContextSpec({ override: { useNullForOptional } }),
        nullable: '',
      }).value;

    it.each([false, true])(
      'requires at least one declared property with useNullForOptional set to %s',
      (useNullForOptional) => {
        const value = render(
          {
            ...closedSchema,
            minProperties: 1,
            properties: {
              enabled: { type: 'boolean' },
              label: { type: 'string' },
            },
          },
          useNullForOptional,
        );

        const nullable = useNullForOptional ? ' | null' : '';
        expect(value).toContain(
          `& ({ enabled: boolean${nullable}; } | { label: string${nullable}; })`,
        );
      },
    );

    it('keeps the existing rendering for a closed object without declared properties', () => {
      expect(
        render({
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
        }),
      ).toBe('{ [key: string]: never }');
    });

    it.each([
      { additionalProperties: undefined },
      { additionalProperties: true },
      { additionalProperties: { type: 'string' as const } },
      { additionalProperties: undefined, unevaluatedProperties: false },
      { patternProperties: { '^x-': { type: 'string' as const } } },
      { required: ['label'] },
    ])('leaves the existing type alone with %j', (constraints) => {
      const schema = { ...closedSchema, ...constraints };

      expect(render({ ...schema, minProperties: 1 })).toBe(render(schema));
    });

    it.each([0, 2])('leaves minProperties: %s unchanged', (minProperties) => {
      expect(render({ ...closedSchema, minProperties })).toBe(
        render(closedSchema),
      );
    });
  });

  it('renders unevaluatedProperties as an index signature like additionalProperties', () => {
    const context = createTestContextSpec({ spec: {} });

    const result = getObject({
      item: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
        unevaluatedProperties: { type: 'string', maxLength: 10 },
      },
      name: 'WithExtras',
      context,
      nullable: '',
    });

    // Falls back to unknown because named key types can't be proven equal
    // to the index value type without propertyNames constraint — same as
    // additionalProperties. See object.ts line 563–575.
    expect(result.value).toContain('[key: string]: unknown;');
  });

  it('renders unevaluatedProperties: true as unknown index signature', () => {
    const context = createTestContextSpec({ spec: {} });

    const result = getObject({
      item: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        unevaluatedProperties: true,
      },
      name: 'OpenObject',
      context,
      nullable: '',
    });

    expect(result.value).toContain('[key: string]: unknown;');
  });

  // https://github.com/orval-labs/orval/issues/4429
  describe('closed empty object', () => {
    const render = (item: OpenApiSchemaObject, nullable = '') =>
      getObject({
        item,
        name: 'ClosedEmpty',
        context: createTestContextSpec({ spec: {} }),
        nullable,
      }).value;

    it('renders additionalProperties: false with empty properties as a never index signature', () => {
      expect(
        render({
          type: 'object',
          properties: {},
          additionalProperties: false,
        }),
      ).toBe('{ [key: string]: never }');
    });

    it('renders additionalProperties: false with omitted properties as a never index signature', () => {
      expect(render({ type: 'object', additionalProperties: false })).toBe(
        '{ [key: string]: never }',
      );
    });

    it('renders unevaluatedProperties: false as a never index signature', () => {
      expect(render({ type: 'object', unevaluatedProperties: false })).toBe(
        '{ [key: string]: never }',
      );
    });

    it('keeps the permissive type when a conditional applicator can evaluate properties', () => {
      expect(
        render({
          type: 'object',
          unevaluatedProperties: false,
          if: { required: ['kind'] },
          else: { properties: { a: { type: 'string' } } },
        }),
      ).toBe('{ [key: string]: unknown }');
      expect(
        render({
          type: 'object',
          unevaluatedProperties: false,
          dependentSchemas: {
            a: { properties: { b: { type: 'string' } } },
          },
        }),
      ).toBe('{ [key: string]: unknown }');
    });

    it('treats an empty patternProperties map as closed', () => {
      expect(
        render({
          type: 'object',
          additionalProperties: false,
          patternProperties: {},
        }),
      ).toBe('{ [key: string]: never }');
    });

    it('ignores propertyNames and still emits a string never index signature', () => {
      expect(
        render({
          type: 'object',
          additionalProperties: false,
          propertyNames: { enum: ['allowed'] },
        }),
      ).toBe('{ [key: string]: never }');
    });

    it('keeps the nullable suffix', () => {
      expect(
        render({ type: 'object', additionalProperties: false }, ' | null'),
      ).toBe('{ [key: string]: never } | null');
    });

    it('keeps the permissive type for additionalProperties: true', () => {
      expect(
        render({
          type: 'object',
          properties: {},
          additionalProperties: true,
        }),
      ).toBe('{ [key: string]: unknown }');
    });

    it('keeps the permissive type for an unconstrained object', () => {
      expect(render({ type: 'object' })).toBe('{ [key: string]: unknown }');
    });

    it('keeps the permissive type when patternProperties allows keys', () => {
      expect(
        render({
          type: 'object',
          additionalProperties: false,
          patternProperties: { '^x-': { type: 'string' } },
        }),
      ).toBe('{ [key: string]: unknown }');
    });

    it('does not affect closed objects with declared properties', () => {
      const value = render({
        type: 'object',
        properties: { id: { type: 'string' } },
        additionalProperties: false,
      });
      expect(value).toContain('id?: string');
      expect(value).not.toContain('never');
    });

    it('does not intersect allOf siblings with a never index signature', () => {
      const value = getObject({
        item: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            { type: 'object', additionalProperties: false },
          ],
        },
        name: 'Extended',
        context: createTestContextSpec({
          spec: {
            components: {
              schemas: {
                Base: {
                  type: 'object',
                  properties: { a: { type: 'string' } },
                },
              },
            },
          },
        }),
        nullable: '',
      }).value;
      expect(value).toBe('Base & { [key: string]: unknown }');
    });

    it.each([
      ['unevaluatedProperties', 'allOf'],
      ['additionalProperties', 'allOf'],
      ['unevaluatedProperties', 'oneOf'],
    ] as const)(
      'does not intersect a closed empty %s parent with its %s members as never',
      (closedKey, separator) => {
        const value = getObject({
          item: {
            type: 'object',
            properties: {},
            [closedKey]: false,
            [separator]: [
              {
                type: 'object',
                properties: { a: { type: 'string' } },
                required: ['a'],
              },
            ],
          },
          name: 'Parent',
          context: createTestContextSpec({ spec: {} }),
          nullable: '',
        }).value;
        expect(value).toContain('a: string');
        expect(value).not.toContain('never');
      },
    );

    it('opens a referenced closed empty component inside allOf but keeps it closed standalone', () => {
      const context = createTestContextSpec({
        spec: {
          components: {
            schemas: {
              Base: {
                type: 'object',
                properties: { a: { type: 'string' } },
              },
              ClosedEmpty: { type: 'object', additionalProperties: false },
            },
          },
        },
      });
      const extended = getObject({
        item: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            { $ref: '#/components/schemas/ClosedEmpty' },
          ],
        },
        name: 'Extended',
        context,
        nullable: '',
      }).value;
      expect(extended).toBe('Base & { [key: string]: unknown }');

      const standalone = getObject({
        item: { type: 'object', additionalProperties: false },
        name: 'ClosedEmpty',
        context,
        nullable: '',
      }).value;
      expect(standalone).toBe('{ [key: string]: never }');
    });

    it('applies to oneOf members', () => {
      const value = getObject({
        item: {
          oneOf: [
            { type: 'object', additionalProperties: false },
            { type: 'string' },
          ],
        },
        name: 'Choice',
        context: createTestContextSpec({ spec: {} }),
        nullable: '',
      }).value;
      expect(value).toContain('{ [key: string]: never }');
    });
  });
});
