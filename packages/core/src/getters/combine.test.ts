import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec, type TestOverride } from '../test-utils';
import { parseTypeScript, typeCheck } from '../test-utils/typescript';
import type {
  ContextSpec,
  OpenApiPrimitiveSchemaType,
  OpenApiSchemaObject,
} from '../types';
import { combineSchemas } from './combine';
import { getObject } from './object';

const petSchema = {
  type: 'object',
  required: ['id', 'name', 'petType'],
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    petType: { type: 'string' },
  },
} satisfies OpenApiSchemaObject;

const baseSchemas = {
  Pet: petSchema,
  Base: {
    type: 'object',
    properties: {
      baseProp: { type: 'string' },
    },
  },
  Status: {
    type: 'string',
    enum: ['new', 'in_progress'],
  },
  // A constraint-only overlay: carries `required` but no properties of its
  // own. Used to exercise the sparse-fieldset pattern from #3663 where the
  // required lives in a sibling that references another member's props.
  RequiredOverlay: {
    required: ['baseProp'],
  },
} satisfies Record<string, OpenApiSchemaObject>;

const createCombineContext = ({
  schemas,
  override,
  output,
}: {
  schemas?: Record<string, OpenApiSchemaObject>;
  override?: TestOverride;
  output?: Partial<ContextSpec['output']>;
} = {}) =>
  createTestContextSpec({
    target: 'spec',
    output: {
      unionAddMissingProperties: false,
      ...output,
    },
    override: {
      enumGenerationType: 'const',
      components: {
        schemas: { suffix: '', itemSuffix: 'Item' },
        responses: { suffix: '' },
        parameters: { suffix: '' },
        requestBodies: { suffix: 'RequestBody' },
      },
      ...override,
    },
    spec: {
      components: {
        schemas: {
          ...baseSchemas,
          ...schemas,
        },
      },
    },
  });

const context = createCombineContext();

describe('combineSchemas (allOf required handling)', () => {
  const combineCamelCase = (
    schema: OpenApiSchemaObject,
    schemas: Record<string, OpenApiSchemaObject>,
  ) =>
    combineSchemas({
      schema,
      name: 'Request',
      separator: 'allOf',
      context: createCombineContext({
        schemas,
        override: { namingConvention: { properties: 'camelCase' } },
      }),
      nullable: '',
    }).value;

  const snakeBase = {
    type: 'object',
    properties: { pet_name: { type: 'string' } },
  } satisfies OpenApiSchemaObject;

  it('treats a type array with a nullable anyOf member as a union', () => {
    const value = combineCamelCase(
      {
        allOf: [
          { $ref: '#/components/schemas/Clash' },
          {
            type: ['string', 'object'],
            anyOf: [{ type: 'null' }, snakeBase],
          },
        ],
        required: ['pet_name'],
      },
      {
        Clash: {
          type: 'object',
          properties: {
            pet_name: { type: 'string' },
            'pet-name': { type: 'string' },
          },
        },
      },
    );

    expect(value).toContain("'pet_name'");
    expect(value).not.toContain("'petName'");
  });

  it('keeps a required key of a nullable object member that has an enum', () => {
    const value = combineCamelCase(
      {
        allOf: [
          { $ref: '#/components/schemas/Other' },
          { anyOf: [{ type: 'null' }, { ...snakeBase, enum: ['a'] }] },
        ],
        required: ['pet_name'],
      },
      { Other: { type: 'object', properties: { z: { type: 'string' } } } },
    );

    expect(value).toContain("'petName'");
    expect(value).not.toContain("'pet_name'");
  });

  it('picks renamed keys under namingConvention.properties', () => {
    const value = combineCamelCase(
      {
        allOf: [{ $ref: '#/components/schemas/Snake' }],
        required: ['pet_name'],
      },
      { Snake: snakeBase },
    );

    expect(value).toBe("Snake & Required<Pick<Snake, 'petName'>>");
  });

  it('renames a key required inside an inline allOf member', () => {
    const value = combineCamelCase(
      {
        allOf: [
          { $ref: '#/components/schemas/Snake' },
          { type: 'object', required: ['pet_name'] },
        ],
      },
      { Snake: snakeBase },
    );

    expect(value).toContain("'petName'");
    expect(value).not.toContain("'pet_name'");
  });

  it('renames a key declared behind a nested composition', () => {
    const value = combineCamelCase(
      {
        allOf: [{ $ref: '#/components/schemas/Outer' }],
        required: ['pet_name'],
      },
      {
        Snake: snakeBase,
        Outer: {
          oneOf: [{ allOf: [{ $ref: '#/components/schemas/Snake' }] }],
        },
      },
    );

    expect(value).toContain("'petName'");
    expect(value).not.toContain("'pet_name'");
  });

  it('keeps a key whose converted name would collide', () => {
    const value = combineCamelCase(
      {
        allOf: [{ $ref: '#/components/schemas/Clash' }],
        required: ['pet_name'],
      },
      {
        Clash: {
          type: 'object',
          properties: {
            pet_name: { type: 'string' },
            petName: { type: 'number' },
          },
        },
      },
    );

    expect(value).toBe("Clash & Required<Pick<Clash, 'pet_name'>>");
  });

  it('takes names from the merged allOf shape the model has', () => {
    const value = combineCamelCase(
      {
        allOf: [{ $ref: '#/components/schemas/Merged' }],
        required: ['pet_name'],
      },
      {
        Id: { type: 'object', properties: { id: { type: 'string' } } },
        Merged: {
          allOf: [
            { $ref: '#/components/schemas/Id' },
            { type: 'object', properties: { pet_name: { type: 'string' } } },
            { type: 'object', properties: { petName: { type: 'number' } } },
          ],
        },
      },
    );

    expect(value).toBe("Merged & Required<Pick<Merged, 'pet_name'>>");
  });

  it('does not take a second name from a union branch', () => {
    const value = combineCamelCase(
      {
        allOf: [
          { $ref: '#/components/schemas/Clash' },
          { $ref: '#/components/schemas/Choice' },
        ],
        required: ['pet_name'],
      },
      {
        Clash: {
          type: 'object',
          properties: {
            pet_name: { type: 'string' },
            'pet-name': { type: 'string' },
          },
        },
        Snake: snakeBase,
        Other: { type: 'object', properties: { z: { type: 'string' } } },
        Choice: {
          oneOf: [
            { $ref: '#/components/schemas/Snake' },
            { $ref: '#/components/schemas/Other' },
          ],
        },
      },
    );

    expect(value).toBe(
      "Clash & Choice & Required<Pick<Clash & Choice, 'pet_name'>>",
    );
  });

  const clash = {
    type: 'object',
    properties: {
      pet_name: { type: 'string' },
      'pet-name': { type: 'string' },
    },
  } satisfies OpenApiSchemaObject;

  it.each<[string, Record<string, unknown>]>([
    ['a scalar', { type: 'string' }],
    ['a nullable scalar', { type: ['string', 'null'] }],
    ['an enum', { type: 'string', enum: ['a'] }],
    ['an untyped enum', { enum: ['a'] }],
  ])('takes no name from the properties of %s', (_, scalar) => {
    const value = combineCamelCase(
      {
        allOf: [
          { $ref: '#/components/schemas/Clash' },
          { $ref: '#/components/schemas/Scalar' },
        ],
        required: ['pet_name'],
      },
      {
        Clash: clash,
        Scalar: { ...scalar, properties: snakeBase.properties },
      },
    );

    expect(value).not.toContain("'petName'");
  });

  it('does not take a second name from a multi-type member', () => {
    const value = combineCamelCase(
      {
        allOf: [
          { $ref: '#/components/schemas/Clash' },
          { $ref: '#/components/schemas/Multi' },
        ],
        required: ['pet_name'],
      },
      {
        Clash: clash,
        Multi: {
          type: ['string', 'object'],
          properties: snakeBase.properties,
        },
      },
    );

    expect(value).not.toContain("'petName'");
  });

  it.each(['oneOf', 'anyOf'] as const)(
    'takes names from the object a nullable %s emits',
    (composition) => {
      // The resolver caches by ref, so each case needs its own schema name.
      const ref = composition === 'oneOf' ? 'NullableOne' : 'NullableAny';
      const value = combineCamelCase(
        {
          allOf: [
            { $ref: `#/components/schemas/${ref}` },
            { $ref: '#/components/schemas/Snake' },
          ],
          required: ['pet_name'],
        },
        {
          Snake: snakeBase,
          [ref]: {
            // Not emitted: only the object member and `null` are.
            properties: clash.properties,
            [composition]: [snakeBase, { type: 'null' }],
          },
        },
      );

      const type = composition === 'oneOf' ? ref : `(${ref} | null)`;
      expect(value).toBe(
        `${type} & Snake & Required<Pick<${type} & Snake, 'petName'>>`,
      );
    },
  );

  it('keeps a required key that no schema declares', () => {
    const value = combineCamelCase(
      {
        allOf: [{ $ref: '#/components/schemas/Snake' }, true],
        required: ['not_there'],
      },
      { Snake: snakeBase },
    );

    expect(value).toContain("'not_there'");
  });

  it('does not add Required<Pick> when required properties are defined on parent', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['name', 'sound'],
      properties: {
        name: { type: 'string' },
        sound: { type: 'string' },
      },
      allOf: [{ $ref: '#/components/schemas/Pet' }],
    };

    const result = combineSchemas({
      schema,
      name: 'Dog',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toContain('Pet &');
    expect(result.value).not.toContain('Required<Pick');
  });

  it('keeps Required<Pick> when parent requires properties defined only in subschemas', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['baseProp'],
      allOf: [{ $ref: '#/components/schemas/Base' }],
    };

    const result = combineSchemas({
      schema,
      name: 'PetWrapper',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toContain('Required<Pick');
  });

  it('keeps plain Required<Pick> for required keys nested in composed members', () => {
    const contextWithWrapper = createCombineContext({
      schemas: {
        MidWrapper: {
          allOf: [{ $ref: '#/components/schemas/Base' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['baseProp'],
      allOf: [{ $ref: '#/components/schemas/MidWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'WrappedItem',
      separator: 'allOf',
      context: contextWithWrapper,
      nullable: '',
    });

    expect(result.value).toContain("Required<Pick<MidWrapper, 'baseProp'>>");
    expect(result.value).not.toContain('Extract<');
  });

  // #3750: a constraint-only allOf member can require properties declared on
  // the parent schema itself. Those properties are part of the emitted
  // intersection and must therefore use a plain Required<Pick>. With an index
  // signature, Extract<keyof T, K> collapses to never and loses requiredness.
  it('keeps plain Required<Pick> for required keys declared on parent properties (#3750)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
      },
      additionalProperties: true,
      allOf: [
        {
          type: 'object',
          required: ['id', 'name'],
          additionalProperties: true,
        },
      ],
    };

    const result = combineSchemas({
      schema,
      name: 'ItemDetail',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toContain('Required<Pick<');
    expect(result.value).toContain(", 'id' | 'name'>>");
    expect(result.value).not.toContain('Extract<');
  });

  it('keeps plain Required<Pick> when an allOf object removes the nullable parent branch (#3750)', () => {
    const schema: OpenApiSchemaObject = {
      type: ['object', 'null'],
      properties: {
        id: { type: 'string' },
      },
      additionalProperties: true,
      allOf: [
        {
          type: 'object',
          required: ['id'],
          additionalProperties: true,
        },
      ],
    };

    const result = combineSchemas({
      schema,
      name: 'NullableItemDetail',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toContain(", 'id'>>");
    expect(result.value).not.toContain('Extract<');
  });

  it('keeps plain Required<Pick> when a nested allOf $ref removes the nullable parent branch (#3750)', () => {
    const contextWithObjectWrapper = createCombineContext({
      schemas: {
        ObjectWrapper: {
          allOf: [{ type: 'object' }],
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: ['object', 'null'],
      properties: {
        id: { type: 'string' },
      },
      additionalProperties: true,
      allOf: [
        { $ref: '#/components/schemas/ObjectWrapper' },
        { required: ['id'] },
      ],
    };

    const result = combineSchemas({
      schema,
      name: 'NestedNullableItemDetail',
      separator: 'allOf',
      context: contextWithObjectWrapper,
      nullable: '',
    });

    expect(result.value).toContain(", 'id'>>");
    expect(result.value).not.toContain('Extract<');
  });

  it.each<{ label: string; wrapper: OpenApiSchemaObject }>([
    {
      label: 'anyOf null member',
      wrapper: {
        allOf: [{ type: 'object' }],
        anyOf: [{ type: 'object' }, { type: 'null' }],
      },
    },
    {
      label: "type: ['object', 'null']",
      wrapper: {
        type: ['object', 'null'],
        allOf: [{ type: 'object' }],
      },
    },
    {
      label: "type: 'null'",
      wrapper: {
        type: 'null',
        allOf: [{ type: 'object' }],
      },
    },
  ])(
    'keeps Extract guard when a nested object allOf cannot remove ref-propagated null ($label)',
    ({ wrapper }) => {
      const contextWithNullableObjectWrapper = createCombineContext({
        schemas: {
          NullableObjectWrapper: wrapper,
        },
      });
      const schema: OpenApiSchemaObject = {
        type: ['object', 'null'],
        properties: {
          id: { type: 'string' },
        },
        additionalProperties: true,
        allOf: [
          { $ref: '#/components/schemas/NullableObjectWrapper' },
          { required: ['id'] },
        ],
      };

      const result = combineSchemas({
        schema,
        name: 'RefPropagatedNullableItemDetail',
        separator: 'allOf',
        context: contextWithNullableObjectWrapper,
        nullable: '',
      });

      expect(result.value).toContain('Extract<keyof T, ');
      expect(result.value).not.toMatch(/Required<Pick<.+, 'id'>>$/s);
      expect(result.value).toContain('& (Required<Pick<NonNullable<');
      expect(result.value).toContain(", 'id'>> | null)");
    },
  );

  it('preserves the non-null object guarantee when allOf normalization merges its member (#3750)', () => {
    const schema: OpenApiSchemaObject = {
      type: ['object', 'null'],
      properties: {
        id: { type: 'string' },
      },
      additionalProperties: true,
      allOf: [
        {
          type: 'object',
          properties: {
            marker: { type: 'string' },
          },
        },
        {
          required: ['id'],
          additionalProperties: true,
        },
      ],
    };

    const result = combineSchemas({
      schema,
      name: 'NormalizedNullableItemDetail',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toContain(", 'id'>>");
    expect(result.value).not.toContain('Extract<');
  });

  it('keeps Extract guard when parent properties are not emitted by its type', () => {
    const schema = {
      type: 'string' as const,
      properties: {
        id: { type: 'string' as const },
      },
      allOf: [
        {
          type: 'object' as const,
          required: ['id'],
          additionalProperties: true,
        },
      ],
    } satisfies OpenApiSchemaObject;

    const result = combineSchemas({
      schema,
      name: 'InvalidParent',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toContain('Extract<keyof T, ');
    expect(result.value).not.toMatch(/Required<Pick<.+, 'id'>>$/s);
  });

  // #3748: required keys whose properties live two $ref hops away (the
  // referenced schema is itself an allOf composition) must resolve to a plain
  // Required<Pick>. The Extract guard is not equivalent here: with
  // `additionalProperties: true` the index signature collapses
  // `Extract<keyof T, K>` to `never`, silently dropping the required override.
  it('resolves required keys defined in a nested allOf $ref composition (#3748)', () => {
    const contextWithNestedComposition = createCombineContext({
      schemas: {
        Contents: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
          },
          additionalProperties: true,
        },
        ItemBase: {
          allOf: [
            { $ref: '#/components/schemas/Contents' },
            {
              type: 'object',
              properties: {
                status: { type: 'string' },
              },
              required: ['status'],
              additionalProperties: true,
            },
          ],
          additionalProperties: true,
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/ItemBase' },
        {
          type: 'object',
          properties: {
            extra: { type: 'number' },
          },
          required: ['id', 'name'],
          additionalProperties: true,
        },
      ],
      additionalProperties: true,
    };

    const result = combineSchemas({
      schema,
      name: 'ItemDetail',
      separator: 'allOf',
      context: contextWithNestedComposition,
      nullable: '',
    });

    expect(result.value).toContain("'id' | 'name'>>");
    expect(result.value).toContain('Required<Pick<');
    expect(result.value).not.toContain('Extract<');
  });

  // Keys reached through a nullable node must stay Extract-guarded: the
  // emitted type unions `| null`, so `keyof` is `never` and a plain
  // Required<Pick> would fail with TS2344.
  it('keeps Extract guard when the nested composition member is nullable', () => {
    const contextWithNullableBase = createCombineContext({
      schemas: {
        NullableBase: {
          type: ['object', 'null'],
          properties: {
            id: { type: 'string' },
          },
        },
        NullableWrapper: {
          allOf: [{ $ref: '#/components/schemas/NullableBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/NullableWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'NullableItem',
      separator: 'allOf',
      context: contextWithNullableBase,
      nullable: '',
    });

    expect(result.value).toContain("Extract<keyof T, 'id'>");
    expect(result.value).not.toContain("Pick<NullableWrapper, 'id'>>");
  });

  // Same reasoning for enum-bearing nodes: the emission is a literal union,
  // so property keys collected from the node are not in `keyof`.
  it('keeps Extract guard when the nested composition member carries an enum', () => {
    const contextWithEnumBase = createCombineContext({
      schemas: {
        EnumBase: {
          type: 'object',
          enum: [{ id: 'a' }, { id: 'b' }],
          properties: {
            id: { type: 'string' },
          },
        },
        EnumWrapper: {
          allOf: [{ $ref: '#/components/schemas/EnumBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/EnumWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'EnumItem',
      separator: 'allOf',
      context: contextWithEnumBase,
      nullable: '',
    });

    expect(result.value).toContain("Extract<keyof T, 'id'>");
    expect(result.value).not.toContain("Pick<EnumWrapper, 'id'>>");
  });

  // OAS 3.1 allows a `$ref` to carry siblings, and a union-producing one
  // (`type: ['object', 'null']`) is merged into the emission by the resolver
  // (`Wrapper = Base | null`), so the ref-site object must pass the same
  // union guard as inline nodes before dereferencing.
  it('keeps Extract guard when a nested $ref member carries a nullable sibling', () => {
    const contextWithNullableRefSite = createCombineContext({
      schemas: {
        RefSiteBase: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
        },
        RefSiteWrapper: {
          allOf: [
            {
              $ref: '#/components/schemas/RefSiteBase',
              type: ['object', 'null'],
            },
          ],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/RefSiteWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'RefSiteItem',
      separator: 'allOf',
      context: contextWithNullableRefSite,
      nullable: '',
    });

    expect(result.value).toContain("Extract<keyof T, 'id'>");
    expect(result.value).not.toContain("Pick<RefSiteWrapper, 'id'>>");
  });

  // A multi-entry type array unions its branches even without `null`
  // (`type: ['object', 'string']` emits `{...} | string`), so keys from such
  // nodes are not guaranteed in `keyof` either.
  it('keeps Extract guard when the nested composition member has a non-null type array union', () => {
    const contextWithMixedType = createCombineContext({
      schemas: {
        MixedBase: {
          type: ['object', 'string'],
          properties: {
            id: { type: 'string' },
          },
        },
        MixedWrapper: {
          allOf: [{ $ref: '#/components/schemas/MixedBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/MixedWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'MixedItem',
      separator: 'allOf',
      context: contextWithMixedType,
      nullable: '',
    });

    expect(result.value).toContain("Extract<keyof T, 'id'>");
    expect(result.value).not.toContain("Pick<MixedWrapper, 'id'>>");
  });

  it.each<{
    label: string;
    type: OpenApiPrimitiveSchemaType | OpenApiPrimitiveSchemaType[];
  }>([
    { label: "type: 'string'", type: 'string' },
    { label: "type: ['string']", type: ['string'] },
  ])(
    'keeps Extract guard for properties on a deep non-object node ($label)',
    ({ type }) => {
      const contextWithScalarBase = createCombineContext({
        schemas: {
          ScalarBase: {
            type,
            properties: {
              id: { type: 'string' },
            },
          },
          ScalarWrapper: {
            allOf: [{ $ref: '#/components/schemas/ScalarBase' }],
          },
        },
      });

      const schema: OpenApiSchemaObject = {
        type: 'object',
        required: ['id'],
        allOf: [{ $ref: '#/components/schemas/ScalarWrapper' }],
      };

      const result = combineSchemas({
        schema,
        name: 'ScalarItem',
        separator: 'allOf',
        context: contextWithScalarBase,
        nullable: '',
      });

      expect(result.value).toContain("Extract<keyof T, 'id'>");
      expect(result.value).not.toContain("Pick<ScalarWrapper, 'id'>>");
    },
  );

  // Top-level properties on an anyOf/oneOf schema are intersected into every
  // emitted branch. They therefore remain in `keyof` of the union and must be
  // collected even though properties declared inside union members are not.
  it.each(['anyOf', 'oneOf'] as const)(
    'collects top-level properties shared by emitted %s branches',
    (unionKeyword) => {
      const contextWithUnion = createCombineContext({
        schemas: {
          UnionBase: {
            type: 'object',
            properties: {
              id: { type: 'string' },
            },
            additionalProperties: true,
            [unionKeyword]: [
              {
                type: 'object',
                properties: { left: { type: 'string' } },
              },
              {
                type: 'object',
                properties: { right: { type: 'string' } },
              },
            ],
          },
          UnionWrapper: {
            allOf: [{ $ref: '#/components/schemas/UnionBase' }],
          },
        },
      });

      const schema: OpenApiSchemaObject = {
        type: 'object',
        required: ['id'],
        allOf: [{ $ref: '#/components/schemas/UnionWrapper' }],
      };

      const result = combineSchemas({
        schema,
        name: 'UnionItem',
        separator: 'allOf',
        context: contextWithUnion,
        nullable: '',
      });

      expect(result.value).toContain("Pick<UnionWrapper, 'id'>>");
      expect(result.value).not.toContain('Extract<');
    },
  );

  it('does not repeat discriminator parent fields in every oneOf $ref branch (#3826)', () => {
    const animalSchema = {
      type: 'object',
      required: ['id', 'name', 'animalType'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        animalType: { $ref: '#/components/schemas/AnimalType' },
      },
      discriminator: { propertyName: 'animalType' },
      oneOf: [
        { $ref: '#/components/schemas/Dog' },
        { $ref: '#/components/schemas/Cat' },
      ],
    } satisfies OpenApiSchemaObject;
    const contextWithAnimal = createCombineContext({
      schemas: {
        AnimalType: { type: 'string', enum: ['DOG', 'CAT'] },
        Animal: animalSchema,
        Dog: {
          required: ['barkVolume'],
          allOf: [
            { $ref: '#/components/schemas/Animal' },
            {
              type: 'object',
              properties: { barkVolume: { type: 'number' } },
            },
          ],
        },
        Cat: {
          required: ['livesLeft'],
          allOf: [
            { $ref: '#/components/schemas/Animal' },
            {
              type: 'object',
              properties: { livesLeft: { type: 'integer' } },
            },
          ],
        },
      },
    });

    const result = combineSchemas({
      schema: animalSchema,
      name: 'Animal',
      separator: 'oneOf',
      context: contextWithAnimal,
      nullable: '',
    });

    // The parent's own fields (id, name, animalType) are inherited by each
    // variant through allOf, so they must not be intersected onto every
    // branch again — the union stays `Dog | Cat`.
    expect(result.value).toContain('Dog | Cat');
    expect(result.value).not.toMatch(/&\s*\{\s*id:\s*string/);
  });

  it.each([
    ['anyOf', true],
    ['oneOf', false],
  ] as const)(
    'guards only propagated nullability from a direct %s member',
    (unionKeyword, propagatesNullability) => {
      const nestedUnionBase = {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        additionalProperties: true,
        [unionKeyword]: [
          {
            type: ['object', 'null'],
            properties: { left: { type: 'string' } },
          },
          {
            type: 'object',
            properties: { right: { type: 'string' } },
          },
        ],
      } satisfies OpenApiSchemaObject;
      const contextWithNestedUnion = createCombineContext({
        schemas: {
          NestedUnionBase: nestedUnionBase,
          NestedUnionWrapper: {
            allOf: [{ $ref: '#/components/schemas/NestedUnionBase' }],
          },
        },
      });

      const schema: OpenApiSchemaObject = {
        type: 'object',
        required: ['id'],
        allOf: [{ $ref: '#/components/schemas/NestedUnionWrapper' }],
      };

      const result = combineSchemas({
        schema,
        name: 'NestedUnionItem',
        separator: 'allOf',
        context: contextWithNestedUnion,
        nullable: '',
      });

      if (propagatesNullability) {
        expect(result.value).toContain("Extract<keyof T, 'id'>");
        expect(result.value).not.toContain("Pick<NestedUnionWrapper, 'id'>>");
      } else {
        expect(result.value).toContain("Pick<NestedUnionWrapper, 'id'>>");
        expect(result.value).not.toContain('Extract<');
      }

      const unionBase = combineSchemas({
        schema: nestedUnionBase,
        name: 'NestedUnionBase',
        separator: unionKeyword,
        context: contextWithNestedUnion,
        nullable: '',
      });

      expect(unionBase.value).toContain(' | null) & {');
      expect(unionBase.value).not.toContain(' | null & {');
    },
  );

  it.each(['anyOf', 'oneOf'] as const)(
    'collects top-level properties when a %s member contains a nested nullable union',
    (unionKeyword) => {
      const nestedComposedUnionBase = {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        additionalProperties: true,
        [unionKeyword]: [
          {
            anyOf: [
              {
                type: 'object',
                properties: { left: { type: 'string' } },
              },
              { type: 'null' },
            ],
          },
          {
            type: 'object',
            properties: { right: { type: 'string' } },
          },
        ],
      } satisfies OpenApiSchemaObject;
      const contextWithNestedComposedUnion = createCombineContext({
        schemas: {
          NestedComposedUnionBase: nestedComposedUnionBase,
          NestedComposedUnionWrapper: {
            allOf: [{ $ref: '#/components/schemas/NestedComposedUnionBase' }],
          },
        },
      });

      const schema: OpenApiSchemaObject = {
        type: 'object',
        required: ['id'],
        allOf: [{ $ref: '#/components/schemas/NestedComposedUnionWrapper' }],
      };

      const result = combineSchemas({
        schema,
        name: 'NestedComposedUnionItem',
        separator: 'allOf',
        context: contextWithNestedComposedUnion,
        nullable: '',
      });

      expect(result.value).toContain("Pick<NestedComposedUnionWrapper, 'id'>>");
      expect(result.value).not.toContain('Extract<');

      const unionBase = combineSchemas({
        schema: nestedComposedUnionBase,
        name: 'NestedComposedUnionBase',
        separator: unionKeyword,
        context: contextWithNestedComposedUnion,
        nullable: '',
      });

      expect(unionBase.value).toContain(' | null) & {');
      expect(unionBase.value).not.toContain(' | null & {');
    },
  );

  it.each(['anyOf', 'oneOf'] as const)(
    'collects top-level properties when a %s member is a non-null scalar',
    (unionKeyword) => {
      const directScalarUnionBase = {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        additionalProperties: true,
        [unionKeyword]: [
          { type: 'string' },
          {
            type: 'object',
            properties: { right: { type: 'string' } },
          },
        ],
      } satisfies OpenApiSchemaObject;
      const contextWithDirectScalarUnion = createCombineContext({
        schemas: {
          DirectScalarUnionBase: directScalarUnionBase,
          DirectScalarUnionWrapper: {
            allOf: [{ $ref: '#/components/schemas/DirectScalarUnionBase' }],
          },
        },
      });

      const schema: OpenApiSchemaObject = {
        type: 'object',
        required: ['id'],
        allOf: [{ $ref: '#/components/schemas/DirectScalarUnionWrapper' }],
      };

      const result = combineSchemas({
        schema,
        name: 'DirectScalarUnionItem',
        separator: 'allOf',
        context: contextWithDirectScalarUnion,
        nullable: '',
      });

      expect(result.value).toContain("Pick<DirectScalarUnionWrapper, 'id'>>");
      expect(result.value).not.toContain('Extract<');

      const unionBase = combineSchemas({
        schema: directScalarUnionBase,
        name: 'DirectScalarUnionBase',
        separator: unionKeyword,
        context: contextWithDirectScalarUnion,
        nullable: '',
      });

      expect(unionBase.value).toContain('(string & {');
    },
  );

  it('collects top-level properties when a nullable anyOf member is a $ref', () => {
    const refMemberUnionBase = {
      type: 'object',
      properties: {
        id: { type: 'string' },
      },
      additionalProperties: true,
      anyOf: [
        {
          $ref: '#/components/schemas/RefNullableBase',
          type: ['object', 'null'],
        },
        {
          type: 'object',
          properties: { right: { type: 'string' } },
        },
      ],
    } satisfies OpenApiSchemaObject;
    const contextWithNullableRefUnion = createCombineContext({
      schemas: {
        RefNullableBase: {
          type: 'object',
          properties: { left: { type: 'string' } },
        },
        RefMemberUnionBase: refMemberUnionBase,
        RefMemberUnionWrapper: {
          allOf: [{ $ref: '#/components/schemas/RefMemberUnionBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/RefMemberUnionWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'RefMemberUnionItem',
      separator: 'allOf',
      context: contextWithNullableRefUnion,
      nullable: '',
    });

    expect(result.value).toContain("Pick<RefMemberUnionWrapper, 'id'>>");
    expect(result.value).not.toContain('Extract<');

    const unionBase = combineSchemas({
      schema: refMemberUnionBase,
      name: 'RefMemberUnionBase',
      separator: 'anyOf',
      context: contextWithNullableRefUnion,
      nullable: '',
    });

    expect(unionBase.value).toContain('(RefNullableBase | null) & {');
  });

  it('keeps Extract guard when all union members are enums', () => {
    const enumUnionBase = {
      type: 'object',
      properties: {
        id: { type: 'string' },
      },
      additionalProperties: true,
      anyOf: [
        { type: 'string', enum: ['a'] },
        { type: 'string', enum: ['b'] },
      ],
    } satisfies OpenApiSchemaObject;
    const contextWithEnumUnion = createCombineContext({
      override: { enumGenerationType: 'union' },
      schemas: {
        EnumUnionBase: enumUnionBase,
        EnumUnionWrapper: {
          allOf: [{ $ref: '#/components/schemas/EnumUnionBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/EnumUnionWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'EnumUnionItem',
      separator: 'allOf',
      context: contextWithEnumUnion,
      nullable: '',
    });

    expect(result.value).toContain("Extract<keyof T, 'id'>");
    expect(result.value).not.toContain("Pick<EnumUnionWrapper, 'id'>>");

    const unionBase = combineSchemas({
      schema: enumUnionBase,
      name: 'EnumUnionBase',
      separator: 'anyOf',
      context: contextWithEnumUnion,
      nullable: '',
    });

    expect(unionBase.value).toContain("'a' | 'b' | {");
  });

  it.each(['anyOf', 'oneOf'] as const)(
    'keeps Extract guard when an all-enum %s is a sibling composition',
    (unionKeyword) => {
      const siblingEnumBase = {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        additionalProperties: true,
        allOf: [
          {
            type: 'object',
            properties: { base: { type: 'string' } },
          },
        ],
        [unionKeyword]: [
          { type: 'string', enum: ['a'] },
          { type: 'string', enum: ['b'] },
        ],
      } satisfies OpenApiSchemaObject;
      const contextWithSiblingEnumUnion = createCombineContext({
        override: { enumGenerationType: 'union' },
        schemas: {
          SiblingEnumBase: siblingEnumBase,
          SiblingEnumWrapper: {
            allOf: [{ $ref: '#/components/schemas/SiblingEnumBase' }],
          },
        },
      });

      const schema: OpenApiSchemaObject = {
        type: 'object',
        required: ['id'],
        allOf: [{ $ref: '#/components/schemas/SiblingEnumWrapper' }],
      };

      const result = combineSchemas({
        schema,
        name: 'SiblingEnumItem',
        separator: 'allOf',
        context: contextWithSiblingEnumUnion,
        nullable: '',
      });

      expect(result.value).toContain("Extract<keyof T, 'id'>");
      expect(result.value).not.toContain("Pick<SiblingEnumWrapper, 'id'>>");

      const unionBase = combineSchemas({
        schema: siblingEnumBase,
        name: 'SiblingEnumBase',
        separator: 'allOf',
        context: contextWithSiblingEnumUnion,
        nullable: '',
      });

      expect(unionBase.value).toContain("'a' | 'b' | {");
    },
  );

  it('keeps Extract guard for a canonical nullable oneOf object', () => {
    const contextWithNullableOneOf = createCombineContext({
      schemas: {
        CanonicalNullableOneOfBase: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          additionalProperties: true,
          oneOf: [
            {
              type: 'object',
              properties: { left: { type: 'string' } },
            },
            { type: 'null' },
          ],
        },
        CanonicalNullableOneOfWrapper: {
          allOf: [{ $ref: '#/components/schemas/CanonicalNullableOneOfBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/CanonicalNullableOneOfWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'CanonicalNullableOneOfItem',
      separator: 'allOf',
      context: contextWithNullableOneOf,
      nullable: '',
    });

    expect(result.value).toContain("Extract<keyof T, 'id'>");
    expect(result.value).not.toContain(
      "Pick<CanonicalNullableOneOfWrapper, 'id'>>",
    );
  });

  it('collects allOf properties beside a canonical nullable oneOf object', () => {
    const contextWithNullableOneOfSibling = createCombineContext({
      schemas: {
        NullableOneOfObjectBase: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          additionalProperties: true,
        },
        NullableOneOfSiblingBase: {
          allOf: [{ $ref: '#/components/schemas/NullableOneOfObjectBase' }],
          oneOf: [
            {
              type: 'object',
              properties: { left: { type: 'string' } },
            },
            { type: 'null' },
          ],
        },
        NullableOneOfSiblingWrapper: {
          allOf: [{ $ref: '#/components/schemas/NullableOneOfSiblingBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/NullableOneOfSiblingWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'NullableOneOfSiblingItem',
      separator: 'allOf',
      context: contextWithNullableOneOfSibling,
      nullable: '',
    });

    expect(result.value).toContain("Pick<NullableOneOfSiblingWrapper, 'id'>>");
    expect(result.value).not.toContain('Extract<');
  });

  it('collects allOf properties beside an inline nullable anyOf member', () => {
    const inlineNullableAnyOfWrapper = {
      allOf: [
        {
          allOf: [
            {
              $ref: '#/components/schemas/InlineNullableAnyOfObjectBase',
            },
          ],
          anyOf: [
            {
              type: 'object',
              properties: { left: { type: 'string' } },
            },
            { type: 'null' },
          ],
        },
      ],
    } satisfies OpenApiSchemaObject;
    const contextWithInlineNullableAnyOf = createCombineContext({
      schemas: {
        InlineNullableAnyOfObjectBase: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          additionalProperties: true,
        },
        InlineNullableAnyOfWrapper: inlineNullableAnyOfWrapper,
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/InlineNullableAnyOfWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'InlineNullableAnyOfItem',
      separator: 'allOf',
      context: contextWithInlineNullableAnyOf,
      nullable: '',
    });

    expect(result.value).toContain("Pick<InlineNullableAnyOfWrapper, 'id'>>");
    expect(result.value).not.toContain('Extract<');

    const wrapper = combineSchemas({
      schema: inlineNullableAnyOfWrapper,
      name: 'InlineNullableAnyOfWrapper',
      separator: 'allOf',
      context: contextWithInlineNullableAnyOf,
      nullable: '',
    });

    expect(wrapper.value).toContain('InlineNullableAnyOfObjectBase & (');
  });

  it('collects nullable member properties when an object allOf sibling removes null', () => {
    const nullableAllOfMemberWrapper = {
      allOf: [
        {
          $ref: '#/components/schemas/NullableAllOfMemberBase',
          type: ['object', 'null'],
        },
        {
          type: 'object',
          properties: { marker: { type: 'string' } },
        },
      ],
    } satisfies OpenApiSchemaObject;
    const contextWithNullableAllOfMember = createCombineContext({
      schemas: {
        NullableAllOfMemberBase: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          additionalProperties: true,
        },
        NullableAllOfMemberWrapper: nullableAllOfMemberWrapper,
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/NullableAllOfMemberWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'NullableAllOfMemberItem',
      separator: 'allOf',
      context: contextWithNullableAllOfMember,
      nullable: '',
    });

    expect(result.value).toContain("Pick<NullableAllOfMemberWrapper, 'id'>>");
    expect(result.value).not.toContain('Extract<');

    const wrapper = combineSchemas({
      schema: nullableAllOfMemberWrapper,
      name: 'NullableAllOfMemberWrapper',
      separator: 'allOf',
      context: contextWithNullableAllOfMember,
      nullable: '',
    });

    expect(wrapper.value).toContain('(NullableAllOfMemberBase | null) & {');
  });

  it('collects nullable member properties when the parent object removes null', () => {
    const nullableParentWrapper = {
      type: 'object',
      properties: { marker: { type: 'string' } },
      allOf: [
        {
          $ref: '#/components/schemas/NullableParentBase',
          type: ['object', 'null'],
        },
      ],
    } satisfies OpenApiSchemaObject;
    const contextWithObjectParent = createCombineContext({
      schemas: {
        NullableParentBase: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          additionalProperties: true,
        },
        NullableParentWrapper: nullableParentWrapper,
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/NullableParentWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'NullableParentItem',
      separator: 'allOf',
      context: contextWithObjectParent,
      nullable: '',
    });

    expect(result.value).toContain("Pick<NullableParentWrapper, 'id'>>");
    expect(result.value).not.toContain('Extract<');

    const wrapper = combineSchemas({
      schema: nullableParentWrapper,
      name: 'NullableParentWrapper',
      separator: 'allOf',
      context: contextWithObjectParent,
      nullable: '',
    });

    expect(wrapper.value).toContain('(NullableParentBase | null) & {');
  });

  it('collects allOf properties beside an all-enum composition', () => {
    const contextWithAllEnumSibling = createCombineContext({
      override: { enumGenerationType: 'union' },
      schemas: {
        AllEnumObjectBase: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          additionalProperties: true,
        },
        AllEnumSiblingBase: {
          allOf: [{ $ref: '#/components/schemas/AllEnumObjectBase' }],
          anyOf: [
            { type: 'string', enum: ['a'] },
            { type: 'string', enum: ['b'] },
          ],
        },
        AllEnumSiblingWrapper: {
          allOf: [{ $ref: '#/components/schemas/AllEnumSiblingBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/AllEnumSiblingWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'AllEnumSiblingItem',
      separator: 'allOf',
      context: contextWithAllEnumSibling,
      nullable: '',
    });

    expect(result.value).toContain("Pick<AllEnumSiblingWrapper, 'id'>>");
    expect(result.value).not.toContain('Extract<');
  });

  it('does not collect properties declared only inside oneOf members', () => {
    const contextWithOneOf = createCombineContext({
      schemas: {
        OneOfBase: {
          oneOf: [
            {
              type: 'object',
              properties: { id: { type: 'string' } },
            },
            { type: 'string' },
          ],
        },
        OneOfWrapper: {
          allOf: [{ $ref: '#/components/schemas/OneOfBase' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['id'],
      allOf: [{ $ref: '#/components/schemas/OneOfWrapper' }],
    };

    const result = combineSchemas({
      schema,
      name: 'OneOfItem',
      separator: 'allOf',
      context: contextWithOneOf,
      nullable: '',
    });

    expect(result.value).toContain("Extract<keyof T, 'id'>");
    expect(result.value).not.toContain("Pick<OneOfWrapper, 'id'>>");
  });

  it('terminates on cyclic allOf $ref compositions', () => {
    const contextWithCycle = createCombineContext({
      schemas: {
        CycleA: {
          properties: {
            aProp: { type: 'string' },
          },
          allOf: [{ $ref: '#/components/schemas/CycleB' }],
        },
        CycleB: {
          properties: {
            bProp: { type: 'string' },
          },
          allOf: [{ $ref: '#/components/schemas/CycleA' }],
        },
      },
    });

    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['bProp'],
      allOf: [{ $ref: '#/components/schemas/CycleA' }],
    };

    const result = combineSchemas({
      schema,
      name: 'CycleItem',
      separator: 'allOf',
      context: contextWithCycle,
      nullable: '',
    });

    expect(result.value).toContain("'bProp'>>");
    expect(result.value).not.toContain('Extract<');
  });

  it('uses Extract guard for required ghost keys missing from all subschema properties', () => {
    const schema: OpenApiSchemaObject = {
      type: ['object', 'null'],
      allOf: [{ $ref: '#/components/schemas/TagMetadataItem' }],
    };

    const contextWithTagMetadata = createCombineContext({
      schemas: {
        TagMetadataItem: {
          type: 'object',
          required: ['tagId', 'label', 'color'],
          properties: {
            id: { type: 'integer' },
            label: { type: 'string' },
            color: { type: 'string' },
          },
        },
      },
    });

    const result = combineSchemas({
      schema,
      name: 'TagMetadata',
      separator: 'allOf',
      context: contextWithTagMetadata,
      nullable: ' | null',
    });

    expect(result.value).toContain("Extract<keyof T, 'tagId'>");
    expect(result.value).not.toMatch(
      /Required<Pick<TagMetadataItem, 'tagId'>>/,
    );
  });

  // OAS 3.1's `{type: 'null'}` variant inside an anyOf/oneOf is the
  // nullable-enum spelling used by code generators like FastAPI. The result
  // should be flagged as an enum so the caller can extract a named type,
  // matching the equivalent `{type: ['string','null'], enum: [...]}` form.
  // See issue #2710.
  describe('nullable enum composition (#2710)', () => {
    it('flags anyOf [enum, null] as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        anyOf: [{ enum: ['new', 'in_progress'] }, { type: 'null' }],
      };

      const result = combineSchemas({
        schema,
        name: 'Status',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(true);
      expect(result.value).toContain(`'new' | 'in_progress'`);
      expect(result.value).toContain('null');
    });

    it('flags oneOf [enum, null] as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        oneOf: [{ enum: ['new', 'in_progress'] }, { type: 'null' }],
      };

      const result = combineSchemas({
        schema,
        name: 'Status',
        separator: 'oneOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(true);
      expect(result.value).toContain(`'new' | 'in_progress'`);
      expect(result.value).toContain('null');
    });

    // Detection must not depend on the order of subschemas — `{type: 'null'}`
    // can appear before or after the enum.
    it('flags anyOf [null, enum] (null first) as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        anyOf: [{ type: 'null' }, { enum: ['new', 'in_progress'] }],
      };

      const result = combineSchemas({
        schema,
        name: 'Status',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(true);
    });

    // The pattern is type-agnostic: numeric enums combined with null should
    // also be recognized.
    it('flags anyOf [numeric enum, null] as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        anyOf: [{ type: 'integer', enum: [1, 2, 3] }, { type: 'null' }],
      };

      const result = combineSchemas({
        schema,
        name: 'Code',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(true);
      expect(result.value).toContain('1 | 2 | 3');
      expect(result.value).toContain('null');
    });

    // Pin behavior for the multi-enum + null variant. Each enum branch
    // contributes its values; the result is still a nullable enum union.
    it('flags multiple inline enums + null as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        anyOf: [{ enum: ['a', 'b'] }, { enum: ['c', 'd'] }, { type: 'null' }],
      };

      const result = combineSchemas({
        schema,
        name: 'Status',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(true);
      expect(result.value).toContain(`'a' | 'b'`);
      expect(result.value).toContain(`'c' | 'd'`);
      expect(result.value).toContain('null');
    });

    // Negative: a plain nullable string (no enum) must stay a generic union
    // and not be flagged as an enum. This is the case the existing
    // query-params.test.ts:169 test already pins at the integration level.
    it('does not flag anyOf [non-enum scalar, null] as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }],
      };

      const result = combineSchemas({
        schema,
        name: 'AffiliationId',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(false);
    });

    // Negative: a `$ref` branch already resolves to an existing named enum
    // schema. Treating this composition as an inline-enum would route the
    // caller through `getEnum`, which emits a parallel const that nests the
    // original ref (e.g. `{Status: Status}`) instead of reusing it.
    it('does not flag anyOf [$ref enum, null] as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        anyOf: [{ $ref: '#/components/schemas/Status' }, { type: 'null' }],
      };

      const result = combineSchemas({
        schema,
        name: 'Status',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(false);
    });

    // Negative: `allOf` is an intersection, not a union. `allOf: [{enum}, {null}]`
    // is semantically empty (no value can satisfy both); regardless, it must
    // not be misclassified as a nullable enum union.
    it('does not flag allOf [enum, null] as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        allOf: [{ enum: ['new', 'in_progress'] }, { type: 'null' }],
      };

      const result = combineSchemas({
        schema,
        name: 'Status',
        separator: 'allOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(false);
    });

    // Negative: an enum combined with a non-null scalar is a genuine union,
    // not a nullable enum. Extracting it as a named enum would change the
    // semantics (the other branch's values would be lost).
    it('does not flag anyOf [enum, non-null scalar] as a nullable enum', () => {
      const schema: OpenApiSchemaObject = {
        anyOf: [{ enum: ['new', 'in_progress'] }, { type: 'string' }],
      };

      const result = combineSchemas({
        schema,
        name: 'Status',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.isEnum).toBe(false);
    });
  });

  it('promotes required field to Required<Pick> when field is defined on $ref parent but required in inline allOf sibling', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/Base' },
        {
          type: 'object',
          required: ['baseProp'],
          properties: {
            url: { type: 'string' },
          },
        },
      ],
    };

    const result = combineSchemas({
      schema,
      name: 'Child',
      separator: 'allOf',
      context,
      nullable: '',
    });

    // Assert the exact Pick argument so a duplicate-union regression
    // (e.g. `Required<Pick<..., 'baseProp' | 'baseProp'>>`) is caught.
    expect(result.value).toMatch(/Required<Pick<[^,]+, 'baseProp'>>/);
  });

  // #3663: the sparse-fieldset pattern splits a model into a base (all props
  // optional) and a constraint-only overlay that only lists `required`. When the
  // overlay is a `$ref`, its `required` lives inside the referenced schema and
  // must still be promoted onto the base's properties.
  it('promotes required from a $ref constraint-only overlay (#3663)', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/Base' },
        { $ref: '#/components/schemas/RequiredOverlay' },
      ],
    };

    const result = combineSchemas({
      schema,
      name: 'Foo',
      separator: 'allOf',
      context,
      nullable: '',
    });

    // Assert the exact Pick argument so a duplicate-union regression
    // (e.g. `Required<Pick<..., 'baseProp' | 'baseProp'>>`) is caught.
    expect(result.value).toMatch(/Required<Pick<[^,]+, 'baseProp'>>/);
  });

  // #3663: the same overlay written inline without `type: object` fails the
  // `isSchema` gate (no type/properties/composition), so its `required` was
  // dropped. It must be promoted just like the `$ref` and `type: object` forms.
  it('promotes required from an inline constraint-only overlay without type (#3663)', () => {
    const schema: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/Base' },
        { required: ['baseProp'] },
      ],
    };

    const result = combineSchemas({
      schema,
      name: 'Foo',
      separator: 'allOf',
      context,
      nullable: '',
    });

    // Assert the exact Pick argument so a duplicate-union regression
    // (e.g. `Required<Pick<..., 'baseProp' | 'baseProp'>>`) is caught.
    expect(result.value).toMatch(/Required<Pick<[^,]+, 'baseProp'>>/);
  });

  it('normalizes inline object in allOf to match parent object form', () => {
    const variantA: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/Pet' },
        {
          type: 'object',
          required: ['name', 'sound'],
          properties: {
            name: { type: 'string' },
            sound: { type: 'string' },
          },
        },
      ],
    };

    const variantB: OpenApiSchemaObject = {
      type: 'object',
      required: ['name', 'sound'],
      properties: {
        name: { type: 'string' },
        sound: { type: 'string' },
      },
      allOf: [{ $ref: '#/components/schemas/Pet' }],
    };

    const resultA = combineSchemas({
      schema: variantA,
      name: 'DogA',
      separator: 'allOf',
      context,
      nullable: '',
    });

    const resultB = combineSchemas({
      schema: variantB,
      name: 'DogB',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(resultA.value).toBe(resultB.value);
  });
});

describe('combineSchemas (unionAddMissingProperties)', () => {
  it.each(['anyOf', 'oneOf'] as const)(
    'preserves additional properties only in the explicitly open %s member',
    (separator) => {
      const result = combineSchemas({
        schema: {
          [separator]: [
            {
              type: 'object',
              required: ['kind'],
              properties: {
                kind: { type: 'string', const: 'open' },
                openOnly: { type: 'string' },
              },
              additionalProperties: true,
            },
            {
              type: 'object',
              required: ['kind'],
              properties: {
                kind: { type: 'string', const: 'closed' },
                closedOnly: { type: 'string' },
              },
              additionalProperties: false,
            },
          ],
        },
        name: 'MixedUnion',
        separator,
        context: createCombineContext({
          output: { unionAddMissingProperties: true },
        }),
        nullable: '',
      });

      expect(result.value).toContain('[key: string]: unknown');
      expect(result.value).toContain('openOnly?: never');
      expect(result.value).not.toContain('closedOnly?: never');
    },
  );
});

describe('combineSchemas — GHSA-6h9g-hcv4-66p6: type-literal injection via schema names', () => {
  // Schema-derived names land in the key position of `Pick`/`Extract`, which is
  // a TS *string literal type* — always quoted, so always in need of escaping.
  // Emitted raw, a `'` in a name closed the literal and the rest was written as
  // sibling top-level source in `export type X = …;`. A value statement there
  // survives type erasure and runs when the module is imported.
  const payload =
    "id'>>>;\nexport const pwned=(()=>{globalThis.__PWNED=1;})();\ntype _Dummy = Array<Array<Array<'id";

  // The property that actually matters: whatever the name contains, the emitted
  // type must stay a single `export type X = …;` statement. A breakout shows up
  // as a second top-level statement, which is what carried the payload. Parsing
  // with TypeScript checks that directly rather than pattern-matching source —
  // the escaped payload legitimately still contains the text `export const`
  // *inside* a string literal, where it is inert.
  const expectSingleStatement = (value: string) => {
    const { program, errors } = parseTypeScript(`export type Evil = ${value};`);
    expect(errors).toEqual([]);
    expect(program.body).toHaveLength(1);
    const [statement] = program.body;
    expect(
      statement.type === 'ExportNamedDeclaration' &&
        statement.declaration?.type,
    ).toBe('TSTypeAliasDeclaration');
  };

  const contextWithEvilBase = createCombineContext({
    schemas: {
      // Owns the property but does not require it, so the parent's
      // `required` drives the Pick/Extract emission.
      EvilBase: {
        type: 'object',
        properties: { [payload]: { type: 'string' } },
      },
    },
  });

  it('escapes the name in the Extract<keyof …> branch', () => {
    // The required name is not a known member key, so it takes the
    // Extract-guarded path — reachable under default config.
    const result = combineSchemas({
      schema: {
        required: [payload],
        allOf: [{ $ref: '#/components/schemas/Base' }],
      } satisfies OpenApiSchemaObject,
      name: 'Evil',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toContain('Extract<keyof T, ');
    expectSingleStatement(result.value);
  });

  it('escapes the name in the Required<Pick<…>> branch', () => {
    // Same name is a real member key here, so it is pickable directly.
    const result = combineSchemas({
      schema: {
        required: [payload],
        allOf: [{ $ref: '#/components/schemas/EvilBase' }],
      } satisfies OpenApiSchemaObject,
      name: 'Evil',
      separator: 'allOf',
      context: contextWithEvilBase,
      nullable: '',
    });

    expect(result.value).toContain('Required<Pick<EvilBase,');
    expect(result.value).not.toContain('Extract<');
    expectSingleStatement(result.value);
  });

  it('escapes the name in the unionAddMissingProperties `?: never` keys', () => {
    const contextWithUnionFill = createCombineContext({
      output: { unionAddMissingProperties: true },
    });

    const result = combineSchemas({
      schema: {
        oneOf: [
          { type: 'object', properties: { [payload]: { type: 'string' } } },
          { type: 'object', properties: { other: { type: 'string' } } },
        ],
      } satisfies OpenApiSchemaObject,
      name: 'Evil',
      separator: 'oneOf',
      context: contextWithUnionFill,
      nullable: '',
    });

    expect(result.value).toContain('?: never');
    expectSingleStatement(result.value);
  });

  it('leaves ordinary names byte-identical', () => {
    // The escaper must be a no-op for every name that does not need it, so no
    // generated output churns.
    const result = combineSchemas({
      schema: {
        required: ['baseProp'],
        allOf: [{ $ref: '#/components/schemas/Base' }],
      } satisfies OpenApiSchemaObject,
      name: 'Plain',
      separator: 'allOf',
      context,
      nullable: '',
    });

    expect(result.value).toBe("Base & Required<Pick<Base, 'baseProp'>>");
  });
});

describe('combineSchemas — OAS 3.0 null-only enum branch', () => {
  it('keeps the runtime const for a $ref enum combined with {enum: [null]}', () => {
    const result = combineSchemas({
      schema: {
        oneOf: [{ $ref: '#/components/schemas/Status' }, { enum: [null] }],
      },
      name: 'StatusOrNull',
      separator: 'oneOf',
      context,
      nullable: '',
    });

    expect(result.value).toBe(
      'typeof StatusOrNull[keyof typeof StatusOrNull] | null',
    );
    expect(result.schemas.map((schema) => schema.model)).toContain(
      'export const StatusOrNull = {...Status,} as const',
    );
  });

  it('keeps | null for an inline enum combined with {enum: [null]} under enumGenerationType enum', () => {
    const enumContext = {
      ...context,
      output: {
        ...context.output,
        override: { ...context.output.override, enumGenerationType: 'enum' },
      },
    } as ContextSpec;

    const result = combineSchemas({
      schema: {
        anyOf: [{ type: 'string', enum: ['a', 'b'] }, { enum: [null] }],
      },
      name: 'LetterOrNull',
      separator: 'anyOf',
      context: enumContext,
      nullable: '',
    });

    expect(result.value).toBe(
      'typeof LetterOrNull[keyof typeof LetterOrNull] | null',
    );
  });

  it('unions null onto a non-enum $ref combined with {enum: [null]}', () => {
    const result = combineSchemas({
      schema: {
        anyOf: [{ $ref: '#/components/schemas/Base' }, { enum: [null] }],
      },
      name: 'BaseOrNull',
      separator: 'anyOf',
      context,
      nullable: '',
    });

    expect(result.value).toBe('Base | null');
    expect(result.schemas).toEqual([]);
  });
});

describe('combineSchemas — annotated const branches (#4239)', () => {
  it('keeps a non-enum branch instead of merging into an annotated enum', () => {
    const result = combineSchemas({
      schema: {
        anyOf: [
          { type: 'string', const: '*', description: 'all' },
          { type: 'string', enum: ['a', 'b'] },
          { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
        ],
      },
      name: 'GetXPopulate',
      separator: 'anyOf',
      context,
      nullable: '',
    });

    expect(result.value).toBe("'*' | 'a' | 'b' | ('a' | 'b')[]");
    expect(result.schemas).toEqual([]);
  });

  it.each([
    ['object', { kind: 'all' }, `{"kind":"all"} | 'a' | 'b'`],
    ['array', ['x', 'y'], `["x","y"] | 'a' | 'b'`],
  ])(
    'keeps an annotated %s const as a literal type instead of an enum member',
    (_kind, value, expected) => {
      const result = combineSchemas({
        schema: {
          anyOf: [
            { const: value, description: 'not scalar' },
            { type: 'string', enum: ['a', 'b'] },
          ],
        },
        name: 'Mixed',
        separator: 'anyOf',
        context,
        nullable: '',
      });

      expect(result.value).toBe(expected);
      expect(result.schemas).toEqual([]);
    },
  );

  it('still merges annotated const and enum branches with null', () => {
    const result = combineSchemas({
      schema: {
        anyOf: [
          { type: 'string', const: '*', description: 'all' },
          { type: 'string', enum: ['a'] },
          { type: 'null' },
        ],
      },
      name: 'GetXPopulate',
      separator: 'anyOf',
      context,
      nullable: '',
    });

    expect(result.value).toBe(
      'typeof GetXPopulate[keyof typeof GetXPopulate] | null',
    );
    expect(result.schemas.map((schema) => schema.model).join('\n')).toContain(
      '/** all */',
    );
  });
});

describe('combineSchemas — inline enum branches that share values or keys', () => {
  const getModel = (schema: OpenApiSchemaObject, name: string) =>
    combineSchemas({ schema, name, separator: 'anyOf', context, nullable: '' })
      .schemas.map((item) => item.model)
      .join('\n');

  it('writes each value once when every type of a type array has the enum', () => {
    // `type: ['string', 'integer']` reaches combineSchemas as one branch per
    // type, each carrying the whole enum.
    const result = getObject({
      item: { type: ['string', 'integer'], enum: ['auto', 1, 2] },
      name: 'Size',
      context,
      nullable: '',
    });

    expect(result.value).toBe('typeof Size[keyof typeof Size]');
    expect(result.schemas.map((schema) => schema.model)).toEqual([
      `export const Size = {  auto: 'auto',
  NUMBER_1: 1,
  NUMBER_2: 2,
} as const`,
    ]);
  });

  it('writes a value shared by two branches once', () => {
    expect(
      getModel(
        {
          anyOf: [
            { type: 'string', enum: ['a', 'b'] },
            { type: 'string', enum: ['b', 'c'] },
          ],
        },
        'Letter',
      ),
    ).toBe(`export const Letter = {  a: 'a',
  b: 'b',
  c: 'c',
} as const`);
  });

  it('keeps the keys of distinct values from different branches apart', () => {
    expect(
      getModel(
        {
          anyOf: [
            { type: 'string', enum: ['1'] },
            { type: 'integer', enum: [1] },
          ],
        },
        'Level',
      ),
    ).toBe(`export const Level = {  STRING_1: '1',
  NUMBER_1: 1,
} as const`);
  });

  it('keeps the output of branches without shared values or keys', () => {
    expect(
      getModel(
        {
          anyOf: [
            { type: 'string', enum: ['a', 'b'] },
            { type: 'integer', enum: [1, 2] },
          ],
        },
        'Mixed',
      ),
    ).toBe(`export const Mixed = {  a: 'a',
  b: 'b',
  NUMBER_1: 1,
  NUMBER_2: 2,
} as const`);
  });

  it('writes each named value once when every type of a type array has the enum', () => {
    const result = getObject({
      item: {
        type: ['string', 'integer'],
        enum: ['auto', 1, 2],
        'x-enumNames': ['Auto', 'One', 'Two'],
      },
      name: 'Size',
      context,
      nullable: '',
    });

    expect(result.schemas.map((schema) => schema.model)).toEqual([
      `export const Size = {
  Auto: 'auto',
  One: 1,
  Two: 2,
} as const`,
    ]);
  });

  it('writes each described value once when every type of a type array has the enum', () => {
    const result = getObject({
      item: {
        type: ['string', 'integer'],
        enum: ['low', 5],
        'x-enum-descriptions': ['Low level', 'Five'],
      },
      name: 'Level',
      context,
      nullable: '',
    });

    expect(result.schemas.map((schema) => schema.model)).toEqual([
      `export const Level = {
  /** Low level */
  low: 'low',
  /** Five */
  NUMBER_5: 5,
} as const`,
    ]);
  });

  it('writes a value two branches share under one name once', () => {
    expect(
      getModel(
        {
          anyOf: [
            {
              type: 'string',
              enum: ['a', 'b'],
              'x-enumNames': ['Alpha', 'Bravo'],
            },
            {
              type: 'string',
              enum: ['b', 'c'],
              'x-enumNames': ['Bravo', 'Charlie'],
            },
          ],
        },
        'Letter',
      ),
    ).toBe(`export const Letter = {
  Alpha: 'a',
  Bravo: 'b',
  Charlie: 'c',
} as const`);
  });

  it('keeps both names of a value two branches name differently', () => {
    expect(
      getModel(
        {
          anyOf: [
            { type: 'string', enum: ['a', 'b'], 'x-enumNames': ['A', 'B'] },
            { type: 'string', enum: ['b', 'c'], 'x-enumNames': ['Bee', 'C'] },
          ],
        },
        'Letter',
      ),
    ).toBe(`export const Letter = {
  A: 'a',
  B: 'b',
  Bee: 'b',
  C: 'c',
} as const`);
  });
});

describe('combineSchemas (required next to a union)', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const object = (properties: object, required?: string[]) =>
    ({
      type: 'object',
      properties,
      ...(required && { required }),
    }) as OpenApiSchemaObject;
  const string = { type: 'string' };
  const number = { type: 'number' };
  const combine = (
    schema: OpenApiSchemaObject,
    separator: 'oneOf' | 'anyOf' | 'allOf' = 'oneOf',
  ) =>
    combineSchemas({
      schema,
      name: 'Contact',
      separator,
      context: createCombineContext({
        schemas: {
          Email: object({ id: string, email: string }),
          Phone: object({ id: number, phone: string }),
          Ready: object({ id: string }, ['id']),
          Other: object({ other: string }),
          Maybe: {
            type: ['object', 'null'],
            properties: { id: { type: 'string' } },
          },
          Either: { oneOf: [ref('Email'), ref('Other')] },
          Nested: { anyOf: [ref('Either'), { type: 'null' }] },
          Merged: { allOf: [ref('Either'), object({ name: string })] },
        },
      }),
      nullable: '',
    }).value;

  it.each(['oneOf', 'anyOf'] as const)(
    'requires the key in each %s member and keeps the named types',
    (separator) => {
      expect(
        combine(
          { required: ['id'], [separator]: [ref('Email'), ref('Phone')] },
          separator,
        ),
      ).toBe(
        "Email & Required<Pick<Email, 'id'>> | Phone & Required<Pick<Phone, 'id'>>",
      );
    },
  );

  it('leaves members alone that require the key or do not declare it', () => {
    expect(
      combine({ required: ['id'], oneOf: [ref('Ready'), ref('Other')] }),
    ).toBe('Ready | Other');
  });

  it('requires the key in inline members', () => {
    const value = combine({
      required: ['id'],
      oneOf: [object({ id: string }), object({ id: number })],
    });
    expect(value).toContain('id: string');
    expect(value).toContain('id: number');
    expect(value).not.toContain('id?');
  });

  it('requires the key in the only object of a nullable union', () => {
    const value = getObject({
      item: {
        required: ['id'],
        oneOf: [object({ id: string }), { type: 'null' }],
      },
      name: 'Contact',
      context: createCombineContext(),
      nullable: '',
    }).value;
    expect(value).toContain('id: string');
    expect(value).not.toContain('id?');
  });

  it('requires the key in a referenced nullable object', () => {
    expect(
      combine({ required: ['id'], oneOf: [ref('Maybe'), ref('Phone')] }),
    ).toContain(
      "(Maybe | null) & (Required<Pick<NonNullable<(Maybe | null)>, 'id'>> | null)",
    );
  });

  it.each(['Either', 'Nested', 'Merged'])(
    'requires the key in each member of the referenced union %s',
    (name) => {
      const contact = combine({
        required: ['id'],
        oneOf: [ref(name), ref('Phone')],
      });
      expect(
        typeCheck(
          {
            'contact.ts': `
type Email = { id?: string; email?: string };
type Phone = { id?: number; phone?: string };
type Other = { other: string };
type Either = Email | Other;
type Nested = Either | null;
type Merged = Either & { name?: string };
type Contact = ${contact};

export const valid: Contact[] = [
  { id: 'a', email: 'b' },
  { id: 1, phone: 'c' },
  { other: 'd' },
];
// @ts-expect-error The email needs its id.
export const email: Contact = { email: 'b' };
// @ts-expect-error The phone needs its id.
export const phone: Contact = { phone: 'c' };
export const nullable: null extends Contact ? true : false = ${name === 'Nested'};
`,
          },
          { compilerOptions: { strict: true } },
        ),
      ).toEqual([]);
    },
  );

  it('requires the key in a union next to an allOf', () => {
    expect(
      combine(
        {
          required: ['id'],
          allOf: [ref('Other')],
          oneOf: [ref('Email'), ref('Other')],
        },
        'allOf',
      ),
    ).toContain("Email & Required<Pick<Email, 'id'>> | Other");
  });
});
