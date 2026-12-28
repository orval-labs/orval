import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { createTestContextSpec, type TestOverride } from '../test-utils';
import {
  parseTypeScript,
  toScript,
  typeCheckDiagnostics,
  type TypeCheckDiagnostic,
} from '../test-utils/typescript';
import { type GeneratorSchema, NamingConvention } from '../types';
import { logger } from '../utils';
import {
  createGeneratedFileCheck,
  withGeneratedFileCheck,
} from '../writers/file';
import { writeSchemas } from '../writers/schemas';
import { generateSchemasDefinition } from './schema-definition';

type Schemas = Record<string, unknown>;

interface Case {
  schemas: Schemas;
  override?: TestOverride;
  /** Factory name to (part of) the value it returns. */
  values?: Record<string, unknown>;
  /** Factory name to the keys it leaves out without optional properties. */
  omitted?: Record<string, string[]>;
  /** Schemas whose factory has to do without `as unknown as`. */
  uncast?: string[];
  /** Schemas no value satisfies. */
  unsatisfiable?: string[];
  /** The picked union option conflicts, although another one would fit. */
  mayWarnNeedlessly?: boolean;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const text = { type: 'string' };
const num = { type: 'number' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const nul = { type: 'null' };
const uuid = { type: 'string', format: 'uuid' };
const binaryEnum = { type: 'string', format: 'binary', enum: ['a'] };
const oneOfStrings = (...values: unknown[]) => ({
  type: 'string',
  enum: values,
});
const object = (
  properties: Record<string, unknown>,
  required: string[] = Object.keys(properties),
  rest: Record<string, unknown> = {},
) => ({ type: 'object', properties, required, ...rest });
const allOf = (...members: unknown[]) => ({ allOf: members });
const oneOf = (...options: unknown[]) => ({ oneOf: options });
const anyOf = (...options: unknown[]) => ({ anyOf: options });
const list = (items: unknown, rest: Record<string, unknown> = {}) => ({
  type: 'array',
  items,
  ...rest,
});
const map = (values: unknown) => ({
  type: 'object',
  additionalProperties: values,
});
const discriminated = (
  kind: unknown,
  mapping: Record<string, string>,
  rest: Record<string, unknown> = {},
) =>
  object({ kind, ...rest }, ['kind'], {
    discriminator: {
      propertyName: 'kind',
      mapping: Object.fromEntries(
        Object.entries(mapping).map(([value, name]) => [
          value,
          `#/components/schemas/${name}`,
        ]),
      ),
    },
  });

const nullableObject = {
  type: ['object', 'null'],
  properties: { a: text, o: text },
  required: ['a'],
};
const unionMembers = {
  A: object({ a: text }),
  B: object({ b: text }),
  K: object({ c: text }),
  U1: oneOf(ref('A'), ref('B')),
  U2: oneOf(ref('A'), ref('K')),
};
const pets = {
  Cat: object({ petType: oneOfStrings('cat'), name: text }, ['petType']),
  Dog: object({ petType: oneOfStrings('dog') }),
};
const petStore = {
  Pet: object({ petType: text, name: text }, ['petType', 'name'], {
    discriminator: {
      propertyName: 'petType',
      mapping: {
        cat: '#/components/schemas/Cat',
        dog: '#/components/schemas/Dog',
      },
    },
  }),
  Cat: allOf(
    ref('Pet'),
    object({ huntingSkill: oneOfStrings('clueless', 'lazy') }),
  ),
  Dog: allOf(ref('Pet'), object({ packSize: int })),
  Holder: object({ pet: oneOf(ref('Cat'), ref('Dog')), all: list(ref('Pet')) }),
};
const redeclaredKind = (kind: unknown, parent: unknown = text) => ({
  schemas: {
    Base: discriminated(parent, { x: 'Child' }),
    Child: allOf(ref('Base'), object({ kind })),
  },
});

const described = (...members: unknown[]) => ({
  description: 'd',
  allOf: members,
});
const xy = oneOfStrings('x', 'y');
/** A child narrowing the array its parent holds behind a wrapper. */
const narrowedArray = (
  wrapper: unknown,
  narrowed: unknown = list(xy),
  extra: Schemas = {},
): Case => ({
  schemas: {
    Tags: list(text),
    ...extra,
    Base: object({ tags: wrapper }),
    Child: allOf(ref('Base'), object({ tags: narrowed })),
  },
});
const narrowedScalar = (target: unknown, values: unknown): Case => ({
  schemas: {
    Target: target,
    Wrapper: described(ref('Target')),
    Base: object({ v: described(ref('Target')), w: ref('Wrapper') }),
    Child: allOf(ref('Base'), object({ v: values, w: values })),
    Before: allOf(ref('Wrapper'), values),
    After: allOf(values, ref('Wrapper')),
  },
});

const repeated = (value: unknown) => Array.from({ length: 60 }, () => value);
// One object in two places, as a YAML anchor produces it.
const anchored = object({ k: text });
const narrowing = object({ k: oneOfStrings('x') });
const anchoredKind = oneOfStrings('x');
const anchoredChoice = oneOf(anchored, narrowing);
const selfRef = ref('A');

const tags = ref('Tags');
const nullableTags = { type: ['array', 'null'], items: text };
const tuple = { type: 'array', prefixItems: [text, int] };
/** `{ type: array }` around a ref that also allows null. */
const narrowedNullable = (rest: Schemas, ...members: unknown[]): Case => ({
  schemas: {
    Tags: nullableTags,
    T: { type: 'array', allOf: [tags, ...members], ...rest },
    Holder: object({ t: ref('T') }),
  },
});
const wrappedTuple = (first: unknown, second?: unknown): Case => ({
  schemas: {
    Tup: tuple,
    T: allOf(first, second ?? allOf(ref('Tup'))),
    Many: list(allOf(first, second ?? allOf(ref('Tup'))), { minItems: 1 }),
  },
});
/** A merged key that refers into a property of another schema. */
const deepRef = (meta: unknown, narrowed: unknown): Case => ({
  schemas: {
    Pet: object({ meta }),
    Child: allOf(
      object({ m: { $ref: '#/components/schemas/Pet/properties/meta' } }),
      object({ m: narrowed }),
    ),
  },
});

const topics: Record<string, Record<string, Case>> = {
  'enum narrowing in allOf': {
    'an inline enum beside a parent ref': {
      schemas: {
        Event: object({ id: text }),
        Images: allOf(
          ref('Event'),
          object({
            purpose: oneOfStrings('VIEW', 'REFERENCES'),
            priority: { type: 'integer', enum: [1, 2] },
            targets: list(ref('Event')),
          }),
        ),
      },
      values: {
        createImages: { id: '', purpose: 'VIEW', priority: 1, targets: [] },
      },
      uncast: ['Images'],
    },
    'required declared beside the allOf': {
      schemas: {
        Event: object({ id: text }),
        Images: {
          required: ['purpose'],
          ...allOf(ref('Event'), object({ purpose: oneOfStrings('VIEW') }, [])),
        },
      },
      values: { createImages: { id: '', purpose: 'VIEW' } },
      uncast: ['Images'],
    },
    'const beside a parent ref': {
      schemas: {
        Event: object({ id: text }),
        Child: allOf(ref('Event'), object({ tag: { const: 'x' } })),
      },
      values: { createChild: { id: '', tag: 'x' } },
      uncast: ['Child'],
    },
  },
  'keys defined by several members': {
    'the child narrows a string to an enum': {
      schemas: {
        Base: object({ id: text, kind: text }, ['id']),
        Child: {
          required: ['kind'],
          ...allOf(ref('Base'), object({ kind: oneOfStrings('child') }, [])),
        },
      },
      values: { createChild: { id: '', kind: 'child' } },
    },
    'the child narrows a required enum with an optional key': {
      schemas: {
        Pet: object({ kind: oneOfStrings('cat', 'dog') }),
        Dog: allOf(ref('Pet'), object({ kind: oneOfStrings('dog') }, [])),
      },
      values: { createDog: { kind: 'dog' } },
      uncast: ['Dog'],
    },
    'the last default wins': {
      schemas: {
        Base: object({
          count: { ...int, default: 5 },
          mode: { ...oneOfStrings('a', 'b'), default: 'a' },
        }),
        Child: allOf(
          ref('Base'),
          object(
            {
              count: { ...int, default: 7 },
              mode: { ...oneOfStrings('a', 'b'), default: 'b' },
            },
            [],
          ),
        ),
      },
      values: { createChild: { count: 7, mode: 'b' } },
    },
    'the child narrows the item type': {
      schemas: {
        Base: object({ tags: list(text, { minItems: 1 }) }),
        Child: allOf(ref('Base'), object({ tags: list(oneOfStrings('t')) })),
      },
      values: { createChild: { tags: ['t'] } },
    },
    'an array default of the child': {
      schemas: {
        Base: object({ tags: list(text) }, []),
        Child: allOf(
          ref('Base'),
          object({ tags: { ...list(text), default: ['x'] } }),
        ),
      },
      values: { createChild: { tags: ['x'] } },
    },
    'two objects under one key are merged': {
      schemas: {
        Merged: allOf(
          object({ meta: object({ a: text }) }),
          object({ meta: object({ b: text }) }),
        ),
      },
      values: { createMerged: { meta: { a: '', b: '' } } },
    },
    'two members sharing a ref under one key': {
      schemas: {
        Target: object({ url: text }),
        Shape: allOf(
          object({ owner: ref('Target') }),
          object({ owner: ref('Target') }),
        ),
      },
      values: { createShape: { owner: { url: '' } } },
    },
    'a union key narrowed by the child': {
      schemas: {
        Base: object({ value: oneOf(num, text) }),
        Child: allOf(ref('Base'), object({ value: text }, [])),
      },
      values: { createChild: { value: '' } },
    },
    'an enum defined by a type array, a nullable union and a ref union': {
      schemas: {
        Either: oneOf(object({ a: text }, []), text),
        Base: object({
          one: ref('Either'),
          two: { type: ['object', 'string'] },
          three: { ...oneOf(object({ a: text }, []), text), nullable: true },
        }),
        Child: allOf(
          ref('Base'),
          object(
            {
              one: oneOfStrings('x'),
              two: oneOfStrings('y'),
              three: oneOfStrings('z'),
            },
            [],
          ),
        ),
      },
      values: { createChild: { one: 'x', two: 'y', three: 'z' } },
    },
    'the option that fits the other definition': {
      schemas: {
        Base: object({
          p: oneOf(
            object({ k: oneOfStrings('a') }),
            object({ k: oneOfStrings('b') }),
          ),
        }),
        Child: allOf(
          ref('Base'),
          object({ p: object({ k: oneOfStrings('b') }) }),
        ),
      },
      values: { createChild: { p: { k: 'b' } } },
    },
    'an open object narrowed to a typed map': {
      schemas: {
        Labels: map(text),
        Base: object({ meta: { type: 'object' } }),
        Child: allOf(ref('Base'), object({ meta: ref('Labels') })),
      },
    },
    'a typed map widened to an open or null object': {
      schemas: {
        Labels: map(text),
        Open: { type: 'object' },
        Base: object({ meta: ref('Labels') }),
        Child: allOf(ref('Base'), object({ meta: oneOf(ref('Open'), nul) })),
      },
    },
    'the same ref reached twice through allOf': {
      schemas: {
        Base: object({ id: text, kind: text }, ['id']),
        Child: allOf(
          allOf(ref('Base'), object({ kind: oneOfStrings('x', 'y') }, [])),
          ref('Base'),
          ref('Base'),
        ),
      },
    },
    'a diamond that narrows a nested key': {
      schemas: {
        Root: object({ p: object({ q: text, r: num }, []) }, []),
        Left: allOf(ref('Root'), object({ b: text }, [])),
        Right: allOf(ref('Root'), object({ c: text }, [])),
        Narrowed: allOf(
          ref('Left'),
          object({ p: object({ q: oneOfStrings('x') }) }),
          ref('Right'),
        ),
      },
      values: { createNarrowed: { p: { q: 'x' } } },
    },
    'an optional narrowed key': {
      schemas: {
        Base: object({ id: text, status: text }, ['id']),
        Narrow: object({ status: oneOfStrings('x', 'y') }, []),
        FromRefs: allOf(ref('Base'), ref('Narrow')),
        Inline: allOf(
          ref('Base'),
          object({ n: text, status: oneOfStrings('x') }, ['n']),
        ),
      },
      values: { createFromRefs: { id: '' }, createInline: { id: '', n: '' } },
    },
    'an optional key narrowed by the child': {
      schemas: {
        Base: object({ id: text, status: text }, ['id']),
        Child: allOf(
          ref('Base'),
          object({ status: oneOfStrings('x', 'y') }, []),
        ),
      },
      values: { createChild: { id: '' } },
      omitted: { createChild: ['status'] },
    },
    'an optional key widened by the child': {
      schemas: {
        Base: object({ id: text, status: oneOfStrings('x', 'y') }, ['id']),
        Child: allOf(ref('Base'), object({ status: text }, [])),
      },
      values: { createChild: { id: '' } },
      omitted: { createChild: ['status'] },
    },
    'optional readOnly keys with different types': {
      schemas: {
        A: object({ stamp: { ...text, readOnly: true } }, []),
        B: object({ stamp: { ...num, readOnly: true } }, []),
        Both: allOf(ref('A'), ref('B')),
      },
    },
  },
  'required declared elsewhere': {
    'a constraint-only member requires a ref property': {
      schemas: {
        Base: object({ url: text, alt: text }, ['url']),
        Child: allOf(ref('Base'), { required: ['alt'] }),
        Owner: { required: ['alt'], ...allOf(ref('Base')) },
      },
      values: {
        createChild: { url: '', alt: '' },
        createOwner: { url: '', alt: '' },
      },
      uncast: ['Child', 'Owner'],
    },
    'the owner requires a key of its own properties': {
      schemas: {
        Holder: {
          type: 'object',
          ...allOf({ required: ['value'] }),
          properties: { value: text },
        },
      },
      values: { createHolder: { value: '' } },
    },
    'a required key only optional on the spread factory': {
      schemas: {
        Base: {
          ...object({ kind: num }, []),
          allOf: [object({ kind: num }, [])],
        },
        Child: allOf(ref('Base'), object({ c: text }, ['c', 'kind'])),
      },
      values: { createChild: { c: '', kind: 0 } },
    },
  },
  'primitives in allOf': {
    'a lone enum ref': {
      schemas: {
        Status: oneOfStrings('A', 'B'),
        Alias: allOf(ref('Status')),
        Holder: object({ s: ref('Alias') }),
      },
      values: { createAlias: 'A', createHolder: { s: 'A' } },
    },
    'a type and an enum in two members': {
      schemas: { Value: allOf(text, { enum: ['A', 'B'] }) },
      values: { createValue: 'A' },
      uncast: ['Value'],
    },
    'a nested numeric enum': {
      schemas: { Value: allOf(num, allOf({ ...num, enum: [1, 2] })) },
      values: { createValue: 1 },
    },
    'constraints beside an owner value': {
      schemas: {
        Str: { ...text, allOf: [{ pattern: 'a' }, { pattern: 'b' }] },
        Int: { ...int, default: 4, allOf: [{ minimum: 3 }] },
        Arr: { ...list(text), allOf: [{ minItems: 1 }] },
        Holder: object({ s: ref('Str'), i: ref('Int'), a: ref('Arr') }),
      },
      values: { createHolder: { s: '', i: 4, a: [''] } },
    },
    'a multi-type member': {
      schemas: { Value: allOf({ type: ['string', 'number'] }, num) },
      values: { createValue: 0 },
    },
    'primitive refs as properties and items': {
      schemas: {
        Id: uuid,
        Holder: object({
          one: ref('Id'),
          many: list(ref('Id'), { minItems: 1 }),
          either: oneOf(ref('Id'), text),
        }),
        Child: allOf(ref('Id'), object({ z: text })),
      },
      unsatisfiable: ['Child'],
    },
  },
  'unions beside own properties and in allOf': {
    'own enum selects the option': {
      schemas: {
        ...pets,
        OnlyDog: object({ petType: oneOfStrings('dog') }, ['petType'], {
          oneOf: [ref('Cat'), ref('Dog')],
        }),
      },
      values: { createOnlyDog: { petType: 'dog' } },
    },
    'own string beside oneOf and anyOf': {
      schemas: {
        ...pets,
        One: object({ petType: text }, ['petType'], {
          oneOf: [ref('Cat'), ref('Dog')],
        }),
        Any: object({ petType: text }, ['petType'], {
          anyOf: [ref('Cat'), ref('Dog')],
        }),
      },
      values: { createOne: { petType: 'cat' }, createAny: { petType: 'cat' } },
    },
    'a union nested in allOf with a required member': {
      schemas: {
        ...pets,
        Nested: allOf(
          object({ petType: text, extra: text }, ['petType'], {
            oneOf: [ref('Cat'), ref('Dog')],
          }),
          { type: 'object', required: ['extra'] },
        ),
      },
      values: { createNested: { petType: 'cat', extra: '' } },
    },
    'a string-or-object union spread with other members': {
      schemas: {
        Target: object({ url: text }),
        ObjectFirst: oneOf(ref('Target'), text),
        StringFirst: oneOf(text, ref('Target')),
        ListOr: oneOf(ref('Target'), list(ref('Target'))),
        A: allOf(ref('ObjectFirst'), object({ label: text })),
        B: allOf(ref('StringFirst'), object({ label: text })),
        C: allOf(ref('ListOr'), object({ label: text })),
        D: allOf(ref('A'), object({ note: text })),
      },
      values: {
        createA: { url: '', label: '' },
        createB: { url: '', label: '' },
        createD: { url: '', label: '', note: '' },
      },
    },
    'plain unions whose options have different keys': {
      schemas: {
        Addr: object({ street: text }),
        Geo: object({ lat: num }),
        Loc: oneOf(ref('Addr'), ref('Geo')),
        Place: object({ loc: ref('Loc') }),
        Narrow: allOf(ref('Place'), object({ loc: ref('Geo') }, [])),
        Covered: allOf(
          ref('Place'),
          object({ loc: object({ lat: num, lng: num }) }, []),
        ),
        Total: {
          type: 'object',
          required: ['total'],
          ...oneOf(object({ total: text }), object({ total: text, tip: text })),
        },
      },
      values: {
        createNarrow: { loc: { lat: 0 } },
        createCovered: { loc: { lat: 0, lng: 0 } },
        createTotal: { total: '' },
      },
    },
    'two unions sharing an option': {
      schemas: {
        ...unionMembers,
        Both: allOf(ref('U1'), ref('U2')),
        Holder: object({ p: allOf(ref('U1'), ref('U2')) }),
      },
    },
    'two unions with no shared option': {
      schemas: {
        ...unionMembers,
        U3: oneOf(ref('K')),
        Both: allOf(ref('U1'), ref('U3')),
      },
    },
    'two tagged unions sharing an option': {
      schemas: {
        Cat: object({ name: text }),
        Dog: object({ name: text, bark: text }),
        Bird: object({ name: text, wings: int }),
        Pets: oneOf(ref('Cat'), ref('Dog')),
        Fly: oneOf(ref('Cat'), ref('Bird')),
        MaybeCat: oneOf(text, ref('Cat')),
        A: allOf(ref('Pets'), ref('Fly')),
        B: allOf(ref('Pets'), ref('MaybeCat')),
        H: object({ pet: allOf(ref('Pets'), ref('Fly')) }),
      },
    },
    'a union repeated through wrappers': {
      schemas: {
        ...unionMembers,
        W: allOf(ref('U1')),
        T: allOf(ref('W'), ref('U1'), object({ n: text })),
        Twice: allOf(ref('T'), ref('T')),
      },
    },
    'a union beside an allOf ref and null': {
      schemas: {
        Base: object({ petType: text }),
        Left: object({ left: text }, []),
        A: { allOf: [ref('Base')], oneOf: [ref('Left'), nul] },
        B: { allOf: [ref('Base')], anyOf: [nul, ref('Left')] },
      },
      values: { createA: { petType: '' }, createB: { petType: '' } },
    },
    'primitive options beside properties': {
      schemas: {
        Shape: object({ a: text }, ['a'], { oneOf: [text, num] }),
      },
      unsatisfiable: ['Shape'],
    },
    'a list option in a recursive union': {
      schemas: {
        Leaf: object({ v: text }),
        CategoryList: list(ref('Category')),
        Category: object({ name: text }, ['name'], {
          oneOf: [ref('CategoryList'), ref('Leaf')],
        }),
        Page: allOf(ref('Category'), object({ page: int })),
      },
      values: {
        createCategory: { name: '', v: '' },
        createPage: { name: '', v: '', page: 0 },
      },
    },
    'an empty object owner beside a ref union': {
      schemas: {
        Target: object({ url: text }),
        A: { type: 'object', properties: {}, oneOf: [ref('Target')] },
        B: { type: 'object', properties: {}, oneOf: [text, ref('Target')] },
        C: { type: 'object', properties: {}, anyOf: [num] },
      },
      unsatisfiable: ['C'],
    },
    'an empty object owner beside an allOf ref': {
      schemas: {
        Target: object({ url: text }),
        Numbers: { ...num, enum: [1, 2] },
        A: { type: 'object', properties: {}, allOf: [ref('Target')] },
        B: { type: 'object', properties: {}, allOf: [ref('Numbers')] },
      },
      values: { createA: { url: '' } },
      unsatisfiable: ['B'],
    },
    'an inline primitive spread out of a union': {
      schemas: {
        Either: anyOf(object({ a: text }), text),
        Text: allOf(ref('Either'), text),
        Twice: allOf(ref('Text'), ref('Text')),
      },
    },
  },
  discriminators: {
    'the petstore Pet': {
      schemas: petStore,
      values: {
        createCat: { petType: 'cat', name: '', huntingSkill: 'clueless' },
        createDog: { petType: 'dog', name: '', packSize: 0 },
      },
      uncast: ['Pet', 'Cat', 'Dog', 'Holder'],
    },
    'a mapped hierarchy': {
      schemas: {
        Animal: discriminated(text, {
          animal: 'Animal',
          hound: 'Hound',
          puppy: 'Puppy',
        }),
        Hound: allOf(ref('Animal'), object({ bark: text }, [])),
        Puppy: allOf(ref('Hound'), object({ toy: text }, [])),
        Zoo: object({ star: oneOf(ref('Hound'), ref('Puppy')) }),
      },
      values: {
        createHound: { kind: 'hound' },
        createPuppy: { kind: 'puppy' },
      },
    },
    'a child redeclaring the key as the same string': redeclaredKind(text),
    'a child redeclaring the key as an integer': redeclaredKind(int),
    'a child redeclaring the key as a boolean': redeclaredKind(bool),
    'a child redeclaring the key as an enum': redeclaredKind(oneOfStrings('X')),
    'a child redeclaring the key as a const': redeclaredKind({ const: 'z' }),
    'a child redeclaring the key as an array': redeclaredKind(list(text)),
    'a child redeclaring the key as a binary string': redeclaredKind(
      { type: 'string', format: 'binary' },
      {},
    ),
    'a child redeclaring the key as a ref': {
      schemas: {
        Other: object({ a: text }),
        Base: discriminated(text, { x: 'Child' }),
        Child: allOf(ref('Base'), object({ kind: ref('Other') })),
      },
      unsatisfiable: ['Child'],
    },
    'a child redeclaring the key as a ref to its parent': {
      schemas: {
        Base: discriminated({}, { cat: 'Cat', dog: 'Dog' }),
        Cat: {},
        Dog: allOf(ref('Cat'), ref('Base'), object({ kind: ref('Base') })),
      },
    },
    'an integer discriminator': {
      schemas: {
        Base: discriminated(int, { 1: 'Cat' }),
        Cat: allOf(ref('Base'), object({ c: text })),
      },
    },
    'a boolean discriminator': {
      schemas: {
        Base: discriminated(bool, { true: 'Cat' }),
        Cat: allOf(ref('Base'), object({ kind: bool })),
      },
    },
    'a discriminated union with an inherited key': {
      schemas: {
        ...petStore,
        Any: {
          ...oneOf(ref('Cat'), ref('Dog')),
          discriminator: { propertyName: 'petType' },
        },
        Narrow: allOf(ref('Any'), object({ n: text })),
      },
    },
    'a discriminator on a union with an object default member': {
      schemas: {
        Base: { type: 'object' },
        Union: {
          anyOf: [ref('Base'), object({ at: {} })],
          discriminator: { propertyName: 'kind' },
        },
        Item: object({ kind: uuid }, ['kind'], { allOf: [ref('Union')] }),
      },
    },
    'a narrowed union reaching a deeper target': {
      schemas: {
        Animal: discriminated(text, { cat: 'Cat', lion: 'Lion', dog: 'Dog' }),
        Cat: allOf(ref('Animal'), object({ c: text })),
        Lion: allOf(ref('Cat'), object({ l: text })),
        Dog: allOf(ref('Animal'), object({ d: oneOfStrings('z') })),
        Zoo: object({ star: oneOf(ref('Dog'), ref('Lion')) }),
        Other: allOf(ref('Zoo'), object({ star: ref('Lion') }, [])),
      },
      values: { createOther: { star: { kind: 'lion', c: '', l: '' } } },
    },
  },
  'nullable parents': {
    'a direct nullable parent': {
      schemas: {
        N: nullableObject,
        C: allOf(ref('N'), object({ x: text })),
      },
      values: { createC: { a: '', x: '' } },
    },
    'a nullable 3.0 parent': {
      schemas: {
        N: { ...object({ url: text }), nullable: true },
        C: allOf(ref('N'), object({ label: text })),
      },
      values: { createC: { url: '', label: '' } },
    },
    'a nullable parent behind a wrapper': {
      schemas: {
        N: nullableObject,
        W: allOf(ref('N')),
        C: allOf(ref('W'), object({ x: text })),
        Required: { allOf: [ref('W')], required: ['a'] },
      },
      values: { createC: { a: '', x: '' }, createRequired: { a: '' } },
    },
    'a repeated nullable parent': {
      schemas: {
        N: nullableObject,
        W: allOf(ref('N'), ref('N')),
        Required: { allOf: [ref('W')], required: ['a'] },
      },
      values: { createRequired: { a: '' } },
    },
    'required hoisted onto a nullable parent': {
      schemas: {
        N: nullableObject,
        Same: { allOf: [ref('N')], required: ['a'] },
        Optional: { allOf: [ref('N')], required: ['o'] },
        Member: allOf(ref('N'), { required: ['o'] }),
        Unknown: { allOf: [ref('N')], required: ['zz'] },
        Own: {
          allOf: [ref('N')],
          properties: { o: text },
          required: ['o'],
        },
        Holder: object({ p: { allOf: [ref('N')], required: ['a'] } }),
        Either: oneOf(ref('N'), text),
        FromUnion: { allOf: [ref('Either')], required: ['a'] },
      },
      values: { createSame: { a: '' }, createHolder: { p: { a: '' } } },
    },
    'null added by a member': {
      schemas: {
        Target: object({ id: text }),
        Nullable: allOf(ref('Target'), { nullable: true }),
        Child: allOf(ref('Nullable'), object({ x: text })),
        Union: oneOf(ref('Target'), nul),
        FromUnion: allOf(ref('Union'), object({ x: text })),
      },
      values: { createChild: { id: '', x: '' } },
    },
    'a nullable allOf over a typed map': {
      schemas: {
        Labels: map(oneOfStrings('a', 'b')),
        Typed: {
          type: ['object', 'null'],
          allOf: [ref('Labels'), object({ n: text })],
        },
        Plain: {
          type: 'object',
          allOf: [ref('Labels'), object({ n: text })],
        },
      },
    },
    'a nullable owner with allOf and properties': {
      schemas: {
        B: object({ a: text }),
        I: {
          type: 'object',
          nullable: true,
          allOf: [ref('B')],
          properties: { b: text },
        },
        J: { nullable: true, ...allOf(ref('B'), object({ c: text }, [])) },
        K: allOf(ref('I'), object({ d: text })),
      },
      values: { createK: { a: '', d: '' } },
    },
    'an allOf whose model holds only null': {
      schemas: {
        E: { ...allOf(object({ t: text })), type: ['null'] },
        D: allOf(object({ t: ref('E') })),
      },
    },
  },
  'enums containing null': {
    'in unions, items, refs and defaults': {
      schemas: {
        E: { enum: [null, 'x'] },
        W: object({
          a: { enum: [null, 'x'] },
          b: oneOf({ enum: [null, 'x'] }),
          c: anyOf({ enum: [null, 'x'] }, num),
          d: oneOf({ ...text, enum: [null, 'x'] }),
          e: oneOf({ const: null }, text),
          f: allOf({ enum: [null, 'x'] }, { description: 'd' }),
          g: oneOf(ref('E')),
          h: ref('E'),
          i: list({ enum: [null, 'x'] }, { minItems: 1 }),
          j: oneOf({ ...int, enum: [null, 1] }),
          k: { ...text, const: null },
          l: { ...bool, enum: [null, true] },
          m: { type: 'object', enum: [null] },
          n: { type: 'array', enum: [null] },
          o: { ...text, format: 'date-time', enum: [null] },
          p: { ...text, enum: [null, 'x'], default: null },
          q: { ...num, const: null, default: null },
          r: oneOf({ enum: [null] }, text),
        }),
        Child: allOf(ref('W'), object({ a: { enum: ['x'] } }, [])),
      },
    },
    'a type array with a null member': {
      schemas: {
        W: object({
          a: { type: ['string', 'null'], enum: ['x', null] },
          b: { type: ['string', 'null'], anyOf: [text] },
          c: { enum: [null] },
        }),
      },
    },
  },
  'maps, open objects and keys': {
    'a typed map and an open object': {
      schemas: {
        Labels: map(text),
        Open: { type: 'object' },
        T: allOf(ref('Open'), ref('Labels')),
      },
    },
    'a typed map and named keys': {
      schemas: {
        Counts: map(int),
        T: allOf(ref('Counts'), object({ name: text })),
      },
    },
    'open additionalProperties beside an allOf ref': {
      schemas: {
        Event: object({ id: text }),
        Extras: allOf(ref('Event'), { additionalProperties: true }),
        Owner: {
          type: 'object',
          additionalProperties: true,
          allOf: [ref('Event')],
          properties: { note: text },
        },
      },
      values: { createExtras: { id: '' }, createOwner: { id: '' } },
    },
    'a typed map option beside own keys': {
      schemas: {
        Labels: map(text),
        LabelEnum: map(oneOfStrings('a')),
        A: object({ count: num }, ['count'], { oneOf: [ref('Labels')] }),
        B: object({ a: text }, ['a'], { oneOf: [ref('LabelEnum')] }),
        C: object({ a: text }, ['a'], {
          oneOf: [oneOf(ref('LabelEnum'), nul)],
        }),
      },
    },
    'a typed map beside a nullable union': {
      schemas: {
        Labels: map(text),
        Opt: object({ b: num }, []),
        T: { allOf: [ref('Labels')], anyOf: [ref('Opt'), nul] },
      },
    },
    'two members typing one key as different maps': {
      schemas: {
        A: object({ meta: map(text) }),
        B: object({ meta: { type: 'object' } }),
        Shape: allOf(ref('A'), ref('B')),
      },
    },
    'additionalProperties false': {
      schemas: {
        P: object({ a: num }),
        CA: { type: 'object', additionalProperties: false },
        CAo: oneOf(ref('CA')),
        A: allOf(ref('P'), ref('CAo')),
        B: object({ b: text }, ['b'], { allOf: [ref('CAo')] }),
        C: object({ b: text }, ['b'], { oneOf: [ref('CA')] }),
        D: allOf(ref('P'), { additionalProperties: false }),
      },
    },
    'unevaluatedProperties false': {
      schemas: {
        P: object({ a: num }),
        CU: { type: 'object', unevaluatedProperties: false },
        CUo: oneOf(ref('CU')),
        Open: { type: 'object' },
        A: allOf(ref('P'), oneOf(ref('CU'))),
        B: object({ b: text }, ['b'], { allOf: [ref('CUo')] }),
        C: object({ b: text }, ['b'], { oneOf: [ref('CU')] }),
        D: allOf(ref('P'), ref('CU')),
        E: object({ b: text }, ['b'], { oneOf: [ref('CU'), ref('P')] }),
        F: object({ b: text }, ['b'], { oneOf: [ref('CUo')] }),
        G: allOf(ref('CUo'), ref('P')),
        H: allOf(ref('P'), ref('CUo')),
        I: allOf(ref('Open'), ref('CUo')),
        J: allOf(ref('CUo')),
      },
    },
    'a closed empty option behind wrappers': {
      schemas: {
        Mapx: { type: 'object', unevaluatedProperties: false },
        Leaf: anyOf(ref('Mapx')),
        Pet: {
          oneOf: [ref('Leaf')],
          properties: { 'x-y': { default: 2 } },
        },
        Uni: oneOf(ref('Mapx')),
        Wrap: {
          allOf: [ref('Uni')],
          properties: { b: bool },
          required: ['b'],
        },
        Base: { type: 'object' },
        Both: allOf(ref('Base'), ref('Uni')),
      },
    },
    'propertyNames beside other members': {
      schemas: {
        PN: { type: 'object', propertyNames: { enum: ['a', 'b'] } },
        P: object({ a: num }),
        Po: object({ a: num }, []),
        Str: object({ a: text }),
        A: allOf(ref('P'), ref('PN')),
        B: allOf(ref('PN'), ref('P')),
        C: allOf(ref('Po'), ref('PN')),
        D: allOf(ref('PN'), object({ a: num })),
        E: object({ a: num }, ['a'], { oneOf: [ref('PN')] }),
        F: allOf(ref('Str'), ref('PN')),
      },
    },
    'propertyNames with refs, defaults and recursion': {
      schemas: {
        Base: object({ a: { const: null } }, []),
        Mapx: { type: 'object', propertyNames: { enum: ['a'] } },
        A: allOf(ref('Base'), ref('Mapx')),
        Wrap: object({ a: { type: 'object' } }, []),
        B: allOf(ref('Mapx'), ref('Wrap')),
        C: { oneOf: [{}, ref('Mapx')], properties: { a: num } },
        Pet: object({ a: ref('Pet'), b: allOf(ref('Mapx'), ref('Pet')) }, [
          'b',
        ]),
      },
    },
    'propertyNames with a null additionalProperties': {
      schemas: {
        Mapx: allOf(
          {
            propertyNames: { enum: ['b'] },
            additionalProperties: { const: null },
          },
          object({ b: { items: {} } }),
        ),
        Uni: { allOf: [ref('Mapx')], type: 'object' },
        Inner: {
          ...allOf({
            propertyNames: { enum: ['b'] },
            additionalProperties: nul,
          }),
          properties: { b: { enum: [2] } },
          required: ['b'],
        },
        Wrap: allOf(ref('Inner'), {}),
      },
    },
    'a map with mixed additionalProperties on a property': {
      schemas: {
        Base: { type: 'object' },
        Cat: {
          properties: { val: oneOf(ref('Base'), nul) },
        },
        Item: { properties: { val: map(text) } },
        Holder: { allOf: [ref('Item'), ref('Cat')], type: 'object' },
      },
    },
  },
  'tuples and arrays': {
    'a tuple option in a union': {
      schemas: {
        Shape: {
          type: 'object',
          properties: { b: text, kind: { ...bool, enum: [true] } },
          oneOf: [
            object({ a: text, kind: text }, ['a']),
            object(
              {
                a: { type: 'array', prefixItems: [text, num] },
                kind: { ...bool, enum: [true] },
              },
              ['a', 'kind'],
            ),
          ],
        },
      },
    },
    'a tuple redefined by a child': {
      schemas: {
        Base: object({ t: { type: 'array', prefixItems: [text, int] } }),
        Child: allOf(
          ref('Base'),
          object({
            t: { type: 'array', prefixItems: [oneOfStrings('x'), int] },
          }),
        ),
      },
    },
    'arrays of unknown items beside a typed array': {
      schemas: {
        L: list(oneOfStrings('x')),
        A: allOf(list({}, { minItems: 2 }), ref('L')),
        B: allOf(list({}, { minItems: 2 }), allOf(ref('L'))),
        C: allOf(ref('L'), list({}, { minItems: 2 })),
        D: allOf(list(text, { minItems: 1 }), ref('L')),
        E: allOf({ items: {}, minItems: 2 }, ref('L')),
        F: allOf({ type: 'array', minItems: 2 }, ref('L')),
        G: allOf(ref('L'), { minItems: 1 }),
      },
    },
    'two arrays in allOf': {
      schemas: {
        T: allOf(list(text), list(text, { minItems: 1 })),
      },
      values: { createT: [''] },
      uncast: ['T'],
    },
    'an array override in a child with minItems': {
      schemas: {
        N: object({ kids: list(ref('N')) }),
        F: allOf(ref('N'), object({ kids: list(ref('F'), { minItems: 1 }) })),
      },
    },
  },
  'circular schemas': {
    'self references': {
      schemas: {
        Node: object({
          id: text,
          children: list(ref('Node')),
          next: ref('Node'),
        }),
        Folder: allOf(ref('Node'), object({ children: list(ref('Folder')) })),
        Named: allOf(ref('Folder'), object({ name: text })),
        Kid: object({ self: list(ref('Kid'), { minItems: 1 }) }),
      },
      values: {
        createFolder: { id: '', children: [] },
        createNamed: { children: [], name: '' },
      },
      uncast: ['Folder'],
    },
    'a two-type cycle': {
      schemas: {
        Parent: object({ child: ref('Child') }),
        Child: object({ parent: ref('Parent') }),
        Sub: allOf(ref('Parent'), object({ x: text })),
      },
      values: { createSub: { x: '' } },
    },
    'a ring of three wrapped refs': {
      schemas: Object.fromEntries(
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'A'],
        ].map(([name, next]) => [
          name,
          object({ next: allOf(ref(next), object({ extra: text }, [])) }, []),
        ]),
      ),
      values: { createA: {}, createB: {}, createC: {} },
    },
    'a child redefining a recursive key inline': {
      schemas: {
        Base: object({ child: ref('Node') }, []),
        Node: allOf(ref('Base'), object({ child: object({ x: text }, []) })),
        Holder: allOf(ref('Base'), object({ h: text }, [])),
      },
      values: { createNode: { child: {} }, createHolder: {} },
    },
    'a wrapped ref gives the factory of the target': {
      schemas: {
        C: object({ id: text, parent: ref('C') }, ['id']),
        D: allOf(ref('C'), object({ x: int })),
        F: allOf(
          ref('C'),
          object({ parent: { allOf: [ref('D')], description: 'w' } }),
        ),
        G: allOf(ref('C'), object({ parent: ref('D') })),
      },
      values: {
        createF: { parent: { id: '', x: 0 } },
        createG: { parent: { id: '', x: 0 } },
      },
    },
    'a ref with a type sibling': {
      schemas: {
        Node: object({ id: uuid, parent: { ...ref('Node'), type: 'object' } }, [
          'id',
        ]),
      },
    },
    'a key merging its own component': {
      schemas: {
        A: object({ x: uuid }, []),
        D: object({ x: allOf(ref('A'), ref('D')) }),
        Base: object({ id: uuid }, []),
        N: allOf(ref('Base'), object({ parent: allOf(ref('Base'), ref('N')) })),
      },
    },
    'a required key that narrows itself': {
      schemas: {
        HttpError: object(
          { fooBar: { allOf: [ref('HttpError')], required: ['fooBar'] } },
          [],
        ),
        B: object({ x: ref('C') }, []),
        C: allOf(ref('B'), { required: ['x'] }),
      },
    },
    'a null-typed placeholder': {
      schemas: {
        B: allOf(ref('D')),
        D: {
          ...allOf(
            anyOf({
              properties: { k: { properties: { k: ref('B') } }, t: text },
            }),
          ),
          properties: { t: ref('E') },
        },
        E: {
          ...allOf({ properties: { t: { properties: { k: ref('D') } } } }),
          type: ['null'],
        },
      },
    },
    'an allOf that refers to itself': {
      schemas: {
        Shape: { allOf: [ref('Shape')], oneOf: [nul, ref('Shape')] },
      },
    },
    'two refs in allOf around a cycle': {
      schemas: {
        B: allOf(ref('Self'), object({ z: text }, [])),
        Self: allOf(ref('B'), object({ k: text }, []), { required: ['k'] }),
      },
    },
    'unions reached through options and allOf': {
      schemas: {
        A: oneOf({
          properties: { k: allOf({ properties: { m: {} } }, ref('D')) },
        }),
        D: oneOf(text, ref('A')),
      },
    },
    'unions and primitives in one cycle': {
      schemas: {
        A: allOf({ properties: { x: text } }, text),
        C: {
          properties: {
            k: { oneOf: [ref('A'), ref('C')], properties: { m: text } },
          },
        },
        D: allOf(ref('C'), text),
      },
      unsatisfiable: ['A', 'D'],
    },
    'a required recursive anyOf on itself': {
      schemas: {
        A: object(
          {
            a: {
              type: 'object',
              anyOf: [ref('A')],
              properties: { t: oneOfStrings('y', 'z') },
              required: ['b'],
            },
            b: oneOf({ enum: [null, 'x'] }),
          },
          ['a'],
        ),
      },
    },
    'a discriminated base referencing its children': {
      schemas: {
        Base: discriminated({}, { cat: 'Cat' }, { sub: {} }),
        Cat: allOf(
          object({ kind: { type: 'string', format: 'binary' } }, []),
          ref('Base'),
        ),
      },
    },
  },
  'casts that the whitelist must keep': {
    'a spread of an unknown model': {
      schemas: {
        E: allOf(object({}), { description: 'd' }),
        C: allOf(ref('E'), object({ a: text })),
      },
      values: { createC: { a: '' } },
    },
    'a binary enum combined with other schemas': {
      schemas: {
        Named: { required: ['a'] },
        Option: object({ one: oneOf(binaryEnum, num) }),
        Key: allOf(object({ k: binaryEnum }), object({ k: ref('Named') })),
      },
      values: { createOption: { one: 'a' }, createKey: { k: 'a' } },
    },
    'a null default on a binary': {
      schemas: {
        Typed: { type: ['string', 'null'], format: 'binary', default: null },
        Flagged: { ...text, nullable: true, format: 'binary', default: null },
        Plain: { ...text, format: 'binary', default: null },
        Holder: object({
          typed: {
            type: ['string', 'null'],
            format: 'binary',
            default: null,
          },
          flagged: {
            ...text,
            nullable: true,
            format: 'binary',
            default: null,
          },
          plain: { ...text, format: 'binary', default: null },
        }),
        TypedMember: allOf(ref('Typed')),
        PlainMember: allOf(ref('Plain')),
        Members: object({
          typed: allOf(ref('Typed')),
          flagged: allOf(ref('Flagged')),
          plain: allOf(ref('Plain')),
        }),
      },
      values: {
        createTypedMember: null,
        createPlainMember: null,
        createHolder: { typed: null, flagged: null, plain: null },
        createMembers: { typed: null, flagged: null, plain: null },
      },
      uncast: ['TypedMember'],
    },
    'a binary default behind a wrapper': {
      schemas: {
        File: { type: 'string', format: 'binary', default: 'a' },
        Wrapped: allOf(ref('File')),
        Twice: allOf(ref('Wrapped'), {}),
      },
      values: { createTwice: 'a' },
    },
    'a first option that is null only': {
      schemas: {
        Holder: object({
          k: oneOf({ const: null }, { type: 'integer', enum: [1, 2] }),
        }),
      },
      values: { createHolder: { k: null } },
    },
    'an owner type that the member does not share': {
      schemas: {
        File: { type: 'string', format: 'binary' },
        Nothing: { const: null },
        Text: { type: 'string', allOf: [ref('File')] },
        Count: { type: 'integer', allOf: [ref('Nothing')] },
      },
      values: { createCount: null },
    },
    'an owner enum that the member does not share': {
      schemas: {
        Text: text,
        Letter: { enum: ['a'], allOf: [ref('Text')] },
      },
      values: { createLetter: '' },
    },
  },
  'contradictory schemas': {
    'disjoint enums and types': {
      schemas: {
        Enums: allOf(oneOfStrings('A', 'B'), oneOfStrings('C')),
        Types: allOf(text, num),
        Const: allOf({ ...text, const: 'Z' }, oneOfStrings('A')),
        Holder: object({ e: ref('Enums'), t: ref('Types') }),
      },
      unsatisfiable: ['Enums', 'Types', 'Const'],
    },
    'an object next to a string': {
      schemas: {
        Target: object({ url: text }),
        Both: allOf(ref('Target'), text),
        Uses: allOf(ref('Both'), object({ d: text })),
        Deeper: allOf(ref('Uses'), object({ e: text })),
      },
      unsatisfiable: ['Both'],
    },
    'an array next to an object': {
      schemas: {
        T: allOf(list(text), object({ a: text })),
      },
      unsatisfiable: ['T'],
    },
    'one key with two types': {
      schemas: {
        T: allOf(object({ k: text }), object({ k: num })),
        U: allOf(ref('T'), object({ z: text })),
      },
      unsatisfiable: ['T'],
    },
    'an owner no option fits': {
      schemas: {
        T: object({ c: bool }, ['c'], {
          oneOf: [object({ c: oneOfStrings('y', 'z') })],
        }),
        Base: object({ v: oneOf(num, bool) }),
        Child: allOf(ref('Base'), object({ v: text })),
      },
      unsatisfiable: ['T', 'Child'],
    },
  },
  'refs to components without a factory': {
    'redeclared in a child': {
      schemas: {
        ExternalId: uuid,
        Anything: {},
        Base: object(
          {
            id: { allOf: [ref('ExternalId')], readOnly: true },
            ref: ref('ExternalId'),
            any: ref('Anything'),
            n: text,
          },
          ['n'],
        ),
        Child: allOf(ref('Base'), object({ id: text, ref: text }, [])),
        Required: allOf(ref('Base'), { required: ['id', 'ref', 'any'] }),
      },
    },
    'a default next to a wrapped ref': {
      schemas: {
        Status: oneOfStrings('a', 'b', 'c'),
        Holder: object({ s: allOf(ref('Status'), { default: 'b' }) }),
      },
      values: { createHolder: { s: 'b' } },
    },
  },
  'formats, dates and bigint': {
    'binary with defaults and enums': {
      schemas: {
        File: { type: 'string', format: 'binary' },
        Holder: object({
          file: { ...text, format: 'binary', default: 'x' },
          other: { ...text, contentMediaType: 'application/octet-stream' },
          fixed: { ...text, format: 'binary', enum: ['a'] },
          ref: ref('File'),
        }),
        Both: allOf({ ...text, format: 'binary' }, text),
        Child: allOf(ref('Holder'), object({ file: ref('File') }, [])),
      },
    },
    'date formats as strings': {
      schemas: {
        Base: object({ at: { ...text, format: 'date-time' } }),
        Child: allOf(ref('Base'), object({ at: text })),
      },
    },
    'date formats with useDates': {
      override: { useDates: true },
      schemas: {
        Base: object({
          at: { ...text, format: 'date-time' },
          day: { ...text, format: 'date', default: "2020-01-01'" },
        }),
        Child: allOf(ref('Base'), object({ at: text }, [])),
        Mixed: allOf(text, { ...text, format: 'date-time' }),
      },
    },
    'int64 with useBigInt': {
      override: { useBigInt: true },
      schemas: {
        N: object({
          n: { ...int, format: 'int64', default: 3 },
          m: allOf({ ...int, format: 'int64' }, int),
          e: { ...int, format: 'int64', enum: [1, 2] },
        }),
        Child: allOf(ref('N'), object({ n: { ...int, format: 'int64' } })),
      },
    },
    'formatType with decode': {
      override: {
        formatType: {
          uuid: { type: 'number', decode: 'Number', factoryDefault: '5' },
        },
      },
      schemas: {
        Id: uuid,
        Base: object({ id: uuid, ref: ref('Id') }),
        Child: allOf(ref('Base'), object({ id: uuid })),
      },
      values: { createChild: { id: 5 } },
    },
    'useTypeOverInterfaces and aliased combined types': {
      override: { useTypeOverInterfaces: true, aliasCombinedTypes: true },
      schemas: {
        ...pets,
        Pet: oneOf(ref('Cat'), ref('Dog')),
        Owner: object({ n: text }, ['n'], {
          oneOf: [ref('Cat'), object({ z: text })],
        }),
        All: allOf(ref('Pet'), object({ at: text })),
      },
    },
  },
  'enum generation as union': {
    'a child narrowing a ref enum': {
      override: { enumGenerationType: 'union' },
      schemas: {
        Role: oneOfStrings('admin', 'user'),
        B: object({ role: ref('Role'), tags: list(oneOfStrings('t', 'v')) }),
        C: allOf(ref('B'), object({ role: oneOfStrings('user') })),
        D: allOf(ref('C'), object({ y: int })),
      },
      values: { createC: { role: 'user' }, createD: { role: 'user', y: 0 } },
    },
  },
  'arrays narrowed through wrappers': {
    'a described wrapper': narrowedArray(described(ref('Tags'))),
    'a wrapper adding minItems': narrowedArray(
      allOf(ref('Tags'), { minItems: 1 }),
    ),
    'a oneOf wrapper': narrowedArray(oneOf(ref('Tags'))),
    'a ref to a wrapper component': narrowedArray(ref('Wrapper'), list(xy), {
      Wrapper: described(ref('Tags')),
    }),
    'a wrapped child': narrowedArray(
      described(ref('Tags')),
      described(list(xy)),
    ),
    'a wrapped child with minItems': narrowedArray(
      described(ref('Tags')),
      described(list(xy, { minItems: 1 })),
    ),
    'object items': {
      schemas: {
        Item: object({ a: text }),
        Big: allOf(ref('Item'), object({ b: text })),
        Items: list(ref('Item')),
        Page: object({ items: described(ref('Items')) }),
        BigPage: allOf(ref('Page'), object({ items: list(ref('Big')) })),
        Full: allOf(
          ref('Page'),
          object({ items: list(ref('Big'), { minItems: 1 }) }),
        ),
      },
      values: { createFull: { items: [{ a: '', b: '' }] } },
    },
    'a component narrowing a wrapper in both orders': {
      schemas: {
        Tags: list(text),
        TagsD: described(ref('Tags')),
        T: allOf(ref('TagsD'), list(xy)),
        R: allOf(list(xy), ref('TagsD')),
        Holder: object({ t: ref('T'), r: ref('R') }),
      },
    },
    'untyped items beside a wrapped untyped array': {
      schemas: {
        Pet: allOf({ type: 'array' }),
        T: allOf({ items: { enum: [2] } }, ref('Pet')),
        R: allOf(ref('Pet'), { items: { enum: [2] } }),
      },
    },
    'a string behind wrappers': narrowedScalar(text, xy),
    'a number behind wrappers': narrowedScalar(num, {
      type: 'number',
      enum: [1, 2],
    }),
    'an empty schema behind wrappers, narrowed to strings': narrowedScalar(
      {},
      xy,
    ),
    'an empty schema behind wrappers, narrowed to numbers': narrowedScalar(
      {},
      { type: 'integer', enum: [1, 2] },
    ),
  },
  'array wrappers of another type': {
    'a nullable array ref': narrowedNullable({}),
    'a nullable array ref with an items sibling': narrowedNullable({
      items: xy,
    }),
    'a nullable array ref with minItems': narrowedNullable({}, { minItems: 1 }),
    'a nullable array ref as a required property': {
      schemas: {
        Tags: nullableTags,
        Holder: object({ t: { type: 'array', allOf: [tags] } }),
      },
    },
    'a wrapped tuple after a plain array': wrappedTuple({
      type: 'array',
      minItems: 2,
    }),
    'a wrapped tuple after a unique array': wrappedTuple({
      type: 'array',
      uniqueItems: true,
    }),
    'a wrapped tuple after a typed array': wrappedTuple(list(text)),
    'a defaulted tuple before enum items': wrappedTuple(
      { allOf: [ref('Tup')], default: [] },
      list(xy),
    ),
    'a defaulted tuple after enum items': wrappedTuple(list(xy), {
      allOf: [ref('Tup')],
      default: [],
    }),
    'a defaulted string array beside an array of objects': {
      schemas: {
        T: allOf({ ...list(text), default: ['q'] }, list(object({ a: text }))),
        R: allOf(list(object({ a: text })), { ...list(text), default: ['q'] }),
      },
    },
    'a ref into an object property of another schema': deepRef(
      object({ a: text }),
      object({ z: text }),
    ),
    'a ref into an array property of another schema': deepRef(
      list(text),
      list(xy),
    ),
    'a ref into a string property of another schema': deepRef(text, xy),
  },
  'enum refs': {
    'a union of null and enums whose TS enum drops the null': {
      schemas: {
        One: oneOf(nul, oneOfStrings('x', 'y'), { enum: [null, 'x'] }),
        Any: anyOf(nul, oneOfStrings('x', 'y'), { enum: [null, 'x'] }),
        Holder: object({ one: ref('One'), any: ref('Any') }),
      },
    },
    'members with quoted and odd names': {
      schemas: {
        Odd: oneOfStrings('x-y', "it's", '1st', 'a b', 'back\\slash', 'é'),
        Code: { type: 'integer', enum: [-1, 2] },
        Holder: object({
          first: ref('Odd'),
          quote: allOf(ref('Odd'), { default: "it's" }),
          slash: oneOfStrings('back\\slash'),
          code: ref('Code'),
        }),
      },
      values: {
        createHolder: {
          first: 'x-y',
          quote: "it's",
          slash: 'back\\slash',
          code: -1,
        },
      },
    },
    'narrowed through a chain of children and unions': {
      schemas: {
        Role: oneOfStrings('admin', 'user'),
        B: object({
          role: ref('Role'),
          st: oneOfStrings('on', 'off'),
          nest: object({ lv: oneOfStrings('l', 'h') }),
          tags: list(oneOfStrings('t', 'v'), { minItems: 1 }),
        }),
        C: allOf(ref('B'), object({ role: oneOfStrings('admin') })),
        C2: allOf(ref('C'), object({ y: int })),
        NN: allOf(
          ref('B'),
          object({ nest: object({ lv: oneOfStrings('h') }) }),
        ),
        Same: allOf(ref('B'), object({ role: ref('Role') })),
        Un: oneOf(ref('C2'), ref('Same')),
        Un2: allOf(ref('Un'), object({ e: text })),
        H: object({
          c: ref('C2'),
          l: list(ref('Un'), { minItems: 1 }),
          o: anyOf(ref('C'), nul),
        }),
        Own: object({ st: oneOfStrings('on') }, ['st'], {
          oneOf: [ref('B')],
        }),
      },
      values: { createC: { role: 'admin' }, createC2: { role: 'admin', y: 0 } },
    },
  },
  'reduced from random specs': {
    'properties under empty and allOf options': {
      schemas: {
        C: {
          oneOf: [
            { properties: { x: {} } },
            { properties: { x: { allOf: [ref('D')] } } },
          ],
          properties: { x: { type: 'string' } },
        },
        D: { oneOf: [ref('C')], properties: {} },
      },
    },
    'a ref property redefined by an option': {
      schemas: {
        A: {
          oneOf: [
            { properties: { m: { type: 'string' } } },
            { properties: { k: ref('C') } },
          ],
          properties: { m: ref('B') },
        },
        B: { type: 'object' },
        C: { oneOf: [ref('A')], properties: {} },
      },
    },
    'three unions in a ring': {
      mayWarnNeedlessly: true,
      schemas: {
        A: { oneOf: [{ properties: { k: { type: 'string' } } }, ref('D')] },
        B: {
          oneOf: [ref('A'), { properties: { x: {} } }],
          properties: { k: { items: { type: 'string' } } },
        },
        D: { oneOf: [ref('B')], properties: {} },
      },
    },
    'a union that lists itself beside an impossible allOf': {
      schemas: {
        B: {
          anyOf: [ref('E'), ref('B')],
          properties: { m: { type: 'string' } },
        },
        D: { allOf: [ref('B')] },
        E: { allOf: [{ type: 'string' }, { properties: { m: {} } }] },
      },
      unsatisfiable: ['E'],
    },
    'unions of unions with a primitive allOf': {
      schemas: {
        B: {
          oneOf: [ref('D'), ref('C')],
          properties: { x: { type: 'string' } },
        },
        C: { oneOf: [ref('B')] },
        D: { allOf: [{ type: 'string' }], properties: { x: {} } },
        E: { allOf: [ref('C')] },
      },
    },
    'an inline anyOf inside a union property': {
      mayWarnNeedlessly: true,
      schemas: {
        B: {
          anyOf: [
            {
              properties: {
                m: {
                  anyOf: [ref('D')],
                  properties: { x: { type: 'boolean' } },
                },
              },
            },
            { type: 'object' },
          ],
          properties: { x: { type: 'string' } },
        },
        D: { anyOf: [ref('B')], properties: {} },
      },
    },
    'a cycle of allOf and anyOf': {
      schemas: {
        A: {
          type: 'object',
          properties: { x: { type: 'string', format: 'uuid' } },
        },
        B: { allOf: [ref('D'), ref('C')] },
        C: {
          anyOf: [
            ref('D'),
            {
              type: 'object',
              properties: {
                m: { $ref: '#/components/schemas/C', type: ['object', 'null'] },
              },
            },
            { type: ['string', 'null'] },
          ],
          type: 'object',
          properties: {},
        },
        D: {
          type: 'object',
          properties: {
            k: {
              allOf: [ref('C'), ref('B')],
              type: 'object',
              properties: {
                k: { type: 'string', default: 'b' },
                x: { type: 'string', format: 'uuid' },
              },
            },
            m: ref('D'),
            x: { allOf: [ref('B'), ref('A'), ref('D')] },
          },
          required: ['x'],
        },
      },
    },
    'a discriminated object under its own key': {
      schemas: {
        Base: {
          type: 'object',
          discriminator: {
            propertyName: 'kind',
            mapping: { cat: '#/components/schemas/Cat' },
          },
        },
        Cat: {
          type: 'object',
          properties: {
            kind: {
              type: 'object',
              properties: { kind: { type: 'array' } },
              required: ['kind'],
              oneOf: [{ type: 'object' }],
              nullable: true,
            },
          },
          required: ['val'],
        },
      },
    },
    'a discriminator mapping to an unrelated object': {
      schemas: {
        Base: {
          discriminator: {
            propertyName: 'kind',
            mapping: { dog: '#/components/schemas/Dog' },
          },
        },
        Cat: {},
        Dog: {
          type: 'object',
          properties: {
            kind: {
              type: ['object', 'null'],
              properties: { list: { enum: [1, 2] } },
              anyOf: [{}],
            },
          },
        },
      },
    },
    'a discriminated union wrapping an allOf': {
      schemas: {
        Base: { type: 'object' },
        Cat: {
          anyOf: [
            ref('Base'),
            {
              oneOf: [
                { type: 'object', properties: { at: {} }, required: ['at'] },
              ],
            },
          ],
          discriminator: { propertyName: 'kind' },
        },
        Item: {
          type: 'object',
          properties: { kind: { type: 'string', format: 'uuid' } },
          required: ['kind'],
          allOf: [ref('Cat')],
        },
      },
    },
  },
  'minItems above the inline limit': {
    'string enum items': {
      schemas: {
        Tags: list(xy, { minItems: 60 }),
        Holder: object({ tags: list(xy, { minItems: 60 }) }),
      },
      values: {
        createTags: repeated('x'),
        createHolder: { tags: repeated('x') },
      },
      uncast: ['Tags', 'Holder'],
    },
    'inline object items with an enum': {
      schemas: {
        Holder: object({
          list: list(object({ kind: xy }), { minItems: 60 }),
        }),
      },
      values: { createHolder: { list: repeated({ kind: 'x' }) } },
      uncast: ['Holder'],
    },
    'ref items': {
      schemas: {
        Item: object({ a: text }),
        Items: list(ref('Item'), { minItems: 60 }),
      },
      values: { createItems: repeated({ a: '' }) },
      uncast: ['Items'],
    },
    'nested arrays': {
      schemas: { Grid: list(list(xy, { minItems: 60 }), { minItems: 60 }) },
      values: { createGrid: repeated(repeated('x')) },
      uncast: ['Grid'],
    },
    'constant items': {
      schemas: {
        Constants: list({ const: 'x' }, { minItems: 60 }),
        Objects: list({ type: 'object', const: { a: 'x' } }, { minItems: 60 }),
      },
      values: { createConstants: repeated('x') },
    },
    'an array narrowed inside an allOf': {
      schemas: {
        Base: object({ tags: list(text) }),
        Child: allOf(ref('Base'), object({ tags: list(xy, { minItems: 60 }) })),
      },
      values: { createChild: { tags: repeated('x') } },
    },
    'an allOf of literal arrays': {
      schemas: {
        Numbers: allOf(list(int), list(int, { minItems: 60 })),
        Grid: allOf(list(list(int, { minItems: 60 }), { minItems: 2 })),
        Objects: allOf(list({ type: 'object' }, { minItems: 60 })),
      },
      values: {
        createNumbers: repeated(0),
        createGrid: [repeated(0), repeated(0)],
        createObjects: repeated({}),
      },
      // Only the written out outer array is proven; `Array.from` ones are cast.
      uncast: ['Grid'],
    },
    // Inference widens the item against the intersection, so these need a cast.
    'an enum array narrowed by a wider allOf member': {
      schemas: {
        Strings: allOf(list(xy), list(text, { minItems: 60 })),
        Constants: allOf(list({ const: 'x' }, { minItems: 60 }), list(text)),
        Nullable: allOf(list(xy), {
          type: ['array', 'null'],
          items: text,
          minItems: 60,
        }),
      },
      values: {
        createStrings: repeated('x'),
        createConstants: repeated('x'),
        createNullable: repeated('x'),
      },
    },
    'a whole-schema array of objects': {
      schemas: {
        Root: list(object({ kind: xy, n: int }), { minItems: 60 }),
      },
      values: { createRoot: repeated({ kind: 'x', n: 0 }) },
      uncast: ['Root'],
    },
  },
  'one schema object in several places': {
    'a member repeated in an allOf': {
      schemas: { T: allOf(anchored, narrowing, anchored) },
      values: { createT: { k: 'x' } },
    },
    'a member repeated in a nested allOf': {
      schemas: { T: allOf(anchored, allOf(narrowing, anchored)) },
      values: { createT: { k: 'x' } },
    },
    'shared items': {
      schemas: {
        T: allOf(
          list(anchored),
          list(narrowing),
          list(anchored, { minItems: 2 }),
        ),
      },
      values: { createT: [{ k: 'x' }, { k: 'x' }] },
    },
    'one array component reached twice': {
      schemas: {
        A: list(anchored, { minItems: 1 }),
        T: allOf(selfRef, list(narrowing), selfRef),
      },
      values: { createT: [{ k: 'x' }] },
    },
    'a shared property schema': {
      schemas: {
        T: allOf(
          object({ k: anchoredKind, l: anchoredKind }),
          object({ l: text }),
          object({ k: anchoredKind }),
        ),
      },
      values: { createT: { k: 'x', l: 'x' } },
    },
    'a shared properties map': {
      schemas: {
        T: allOf(
          { type: 'object', properties: anchored.properties },
          narrowing,
          { type: 'object', properties: anchored.properties, required: ['k'] },
        ),
      },
      values: { createT: { k: 'x' } },
    },
    'the same ref object twice': {
      schemas: { A: anchored, T: allOf(selfRef, narrowing, selfRef) },
      values: { createT: { k: 'x' } },
    },
    'an enum shared across components': {
      schemas: {
        A: object({ k: anchoredKind }),
        T: allOf(ref('A'), object({ k: anchoredKind }), ref('A')),
      },
      values: { createT: { k: 'x' } },
    },
    'shared oneOf options': {
      schemas: {
        C: oneOf(anchored, narrowing),
        D: oneOf(narrowing, anchored),
        T: allOf(ref('C'), ref('D')),
        U: allOf(anchoredChoice, anchoredChoice),
      },
    },
    'a circular ref': {
      schemas: {
        A: object({ self: selfRef, v: anchored }, ['v']),
        T: allOf(
          selfRef,
          object({ v: narrowing }),
          selfRef,
          object({ v: anchored }),
        ),
      },
      values: { createT: { v: { k: 'x' } } },
    },
  },
};

const variants = [true, false].flatMap((includeOptionalProperty) =>
  (['const', 'enum'] as const).map((enumGenerationType) => ({
    label: `optional=${includeOptionalProperty} enum=${enumGenerationType}`,
    includeOptionalProperty,
    enumGenerationType,
  })),
);
type Variant = (typeof variants)[number];

interface Generated {
  /** Every model and factory of one schema set, in a single module. */
  source: string;
  models: Record<string, string>;
  entries: GeneratorSchema[];
  warnings: string[];
}

let contexts = 0;

const generate = (
  schemas: Schemas,
  variant: Variant,
  override: TestOverride = {},
  mode: 'single' | 'split' | 'off' = 'single',
): Generated => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  try {
    const input = structuredClone(schemas) as never;
    const context = createTestContextSpec({
      target: 'test',
      workspace: 'test',
      spec: { components: { schemas: input } },
      override: {
        enumGenerationType: variant.enumGenerationType,
        components: { schemas: { itemSuffix: 'Item' } },
        ...override,
      },
      output: {
        factoryMethods:
          mode === 'off'
            ? undefined
            : {
                functionNamePrefix: 'create',
                mode,
                outputDirectory: '',
                includeOptionalProperty: variant.includeOptionalProperty,
              },
      },
    });
    // The type generator caches resolved objects per project name, so specs
    // sharing one would get each other's types.
    context.projectName = `spec-${(contexts += 1)}`;
    const entries = generateSchemasDefinition(input, context, '');
    return {
      source: `${entries.map((entry) => entry.model).join('\n')}\nexport {};\n`,
      models: Object.fromEntries(
        entries.map((entry) => [entry.name, entry.model]),
      ),
      entries,
      warnings: warn.mock.calls.map(([message]) => String(message)),
    };
  } finally {
    warn.mockRestore();
  }
};

const factoryPattern = /^export function (\w+)\(\)[^]*?^}$/gm;

/** The factory a line belongs to, `undefined` for a line of a model. */
const factoryAt = (source: string, line: number): string | undefined => {
  for (const match of source.matchAll(factoryPattern)) {
    const first = source.slice(0, match.index).split('\n').length;
    if (line >= first && line < first + match[0].split('\n').length) {
      return match[0];
    }
  }
  return undefined;
};

/** The files split mode writes for one schema set, under `<id>/`. */
const write = async (
  id: string,
  entries: GeneratorSchema[],
): Promise<Record<string, string>> => {
  const written = createGeneratedFileCheck();
  await withGeneratedFileCheck(written, () =>
    writeSchemas({
      schemaPath: '/schemas',
      schemas: entries,
      target: '/api.ts',
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      header: '',
      indexFiles: false,
    }),
  );
  return Object.fromEntries(
    [...written.files].map(([file, content]) => [
      `${id}/${path.basename(file)}`,
      content,
    ]),
  );
};

/**
 * Type-checks all files in one compiler run and returns, by schema set, the
 * errors in factories: in factory files, and in the factory functions of a
 * single-mode module. Errors in the models (a circular alias, for one) come
 * from the type generator and are not reported.
 */
const compile = (files: Record<string, string>): Map<string, string[]> => {
  const failures = new Map<string, string[]>();
  const report = (file: string, message: string) => {
    const [id] = file.split(/[/.]/);
    const known = failures.get(id) ?? [];
    if (!known.includes(message)) failures.set(id, [...known, message]);
  };
  // tsc skips all type errors when one file fails to parse.
  const parsable = Object.fromEntries(
    Object.entries(files).filter(([file, source]) => {
      const { errors } = parseTypeScript(source);
      if (errors.length > 0) {
        report(file, `${file}: ${errors[0].message}\n${source}`);
      }
      return errors.length === 0;
    }),
  );
  const checked = {
    ...Object.fromEntries(
      Object.entries(parsable).map(([file, source]) => [
        `generated/${file}`,
        source,
      ]),
    ),
    // Proves that the compiler got as far as type errors.
    'generated/sentinel.ts': 'export const sentinel: number = "";\n',
  };
  const at = (diagnostic: TypeCheckDiagnostic) =>
    diagnostic.file?.split('generated/').at(-1) ?? '';
  // Both settings: the flag rejects more, but not strictly everything.
  for (const exactOptionalPropertyTypes of [false, true]) {
    const diagnostics = typeCheckDiagnostics(checked, {
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes,
        noUnusedLocals: true,
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022', 'dom'],
        types: [],
        skipLibCheck: true,
      },
    });
    if (!diagnostics.some((diagnostic) => at(diagnostic) === 'sentinel.ts')) {
      throw new Error(
        diagnostics.map((d) => `${at(d)}(${d.line}): ${d.message}`).join('\n'),
      );
    }
    for (const diagnostic of diagnostics) {
      const file = at(diagnostic);
      if (!(file in parsable)) continue;
      if (file.endsWith('.factory.ts')) {
        report(file, `${file}: ${diagnostic.message}\n${parsable[file]}`);
      } else if (!file.includes('/')) {
        const factory = factoryAt(parsable[file], diagnostic.line ?? 0);
        if (factory) report(file, `${diagnostic.message}\n${factory}`);
      }
    }
  }
  return failures;
};

// `toScript` may only strip types, so TS enums are turned into objects first.
const withoutEnums = (source: string): string => {
  let script = source;
  for (const statement of parseTypeScript(source).program.body.toReversed()) {
    if (statement.type !== 'ExportNamedDeclaration') continue;
    const { declaration } = statement;
    if (declaration?.type !== 'TSEnumDeclaration') continue;
    const text = (node: { start: number; end: number }) =>
      source.slice(node.start, node.end);
    const members = declaration.body.members.map(
      ({ id, initializer }) =>
        `${text(id)}: ${initializer ? text(initializer) : 'undefined'}`,
    );
    script =
      script.slice(0, declaration.start) +
      `const ${declaration.id.name} = { ${members.join(', ')} };` +
      script.slice(declaration.end);
  }
  return script;
};

/** Calls every factory of a module. */
const run = (source: string, globals: object = {}): Record<string, unknown> => {
  const names = [...source.matchAll(factoryPattern)].map((match) => match[1]);
  const results = runInNewContext(
    `${toScript(withoutEnums(source.replace('export {};', '')))}
    ;({ ${names.map((name) => `${name}: () => ${name}()`).join(', ')} })`,
    Object.assign(globals, { Blob, URL }),
    { timeout: 1000 },
  ) as Record<string, () => unknown>;
  return Object.fromEntries(
    names.map((name) => [name, structuredClone(results[name]())]),
  );
};

const isRecord = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const table = Object.entries(topics).flatMap(([topic, cases]) =>
  Object.entries(cases).map(([name, testCase]) => ({
    key: `${topic}: ${name}`,
    testCase,
  })),
);

describe('generated factories', () => {
  const generated = new Map<string, Generated | Error>();
  const split = new Map<string, Error>();
  let failures = new Map<string, string[]>();

  beforeAll(async () => {
    const files: Record<string, string> = {};
    for (const [index, { key, testCase }] of table.entries()) {
      for (const [v, variant] of variants.entries()) {
        const id = `c${index}_${v}`;
        try {
          const result = generate(testCase.schemas, variant, testCase.override);
          generated.set(`${key} ${v}`, result);
          files[`${id}.ts`] = result.source;
        } catch (error) {
          generated.set(`${key} ${v}`, error as Error);
        }
        try {
          const { entries } = generate(
            testCase.schemas,
            variant,
            testCase.override,
            'split',
          );
          Object.assign(files, await write(`${id}_split`, entries));
        } catch (error) {
          split.set(`${id}_split`, error as Error);
        }
      }
    }
    failures = compile(files);
  }, 120_000);

  describe.each(Object.entries(topics))('%s', (topic, cases) => {
    it.each(Object.entries(cases))('%s', (name, testCase) => {
      const index = table.findIndex(({ key }) => key === `${topic}: ${name}`);
      const problems: string[] = [];
      for (const [v, variant] of variants.entries()) {
        const result = generated.get(`${topic}: ${name} ${v}`);
        const report = (message: string) =>
          problems.push(`[${variant.label}] ${message}`);
        if (!result || result instanceof Error) {
          report(`generation failed: ${result?.stack}`);
          continue;
        }
        for (const failure of failures.get(`c${index}_${v}`) ?? []) {
          report(failure);
        }
        for (const warning of result.warnings) {
          const expected = testCase.unsatisfiable?.some((schema) =>
            warning.startsWith(`Factory for ${schema}: schema has no value`),
          );
          if (warning.includes('simplified')) report(warning);
          if (
            warning.includes('has no value') &&
            !expected &&
            !testCase.mayWarnNeedlessly
          ) {
            // A schema built on an unsatisfiable one is unsatisfiable too.
            if (!testCase.unsatisfiable) report(warning);
          }
        }
        for (const schema of testCase.unsatisfiable ?? []) {
          if (
            !result.warnings.some((warning) =>
              warning.startsWith(`Factory for ${schema}:`),
            )
          ) {
            report(`no warning for ${schema}`);
          }
        }
        // A literal is not assignable to a TS enum, so those factories cast.
        const uncast =
          variant.enumGenerationType === 'enum' ? [] : (testCase.uncast ?? []);
        for (const schema of uncast) {
          if (result.models[schema]?.includes(' as unknown as ')) {
            report(`needless cast\n${result.models[schema]}`);
          }
        }
        try {
          const values = run(result.source);
          for (const [factory, keys] of Object.entries(
            testCase.omitted ?? {},
          )) {
            if (variant.includeOptionalProperty) continue;
            for (const key of keys) {
              if (key in (values[factory] as object)) {
                report(`${factory}() has the key ${key}`);
              }
            }
          }
          for (const [factory, value] of Object.entries(
            testCase.values ?? {},
          )) {
            try {
              if (isRecord(value)) {
                expect(values[factory]).toMatchObject(value as object);
              } else {
                expect(values[factory]).toEqual(value);
              }
            } catch {
              report(
                `${factory}() returned ${JSON.stringify(values[factory])}, expected ${JSON.stringify(value)}`,
              );
            }
          }
        } catch (error) {
          report(`a factory threw: ${String(error)}\n${result.source}`);
        }
      }
      expect(problems.join('\n\n')).toBe('');
    });
  });

  describe.each(Object.entries(topics))('in split mode, %s', (topic, cases) => {
    it.each(Object.keys(cases))('%s', (name) => {
      const index = table.findIndex(({ key }) => key === `${topic}: ${name}`);
      const problems = variants.flatMap((variant, v) => {
        const id = `c${index}_${v}_split`;
        const error = split.get(id);
        return [
          ...(error ? [`generation failed: ${error.stack}`] : []),
          ...(failures.get(id) ?? []),
        ].map((problem) => `[${variant.label}] ${problem}`);
      });
      expect(problems.join('\n\n')).toBe('');
    });
  });
});

/** Makes equal non-empty subtrees one object. */
const intern = (
  value: unknown,
  known = new Map<string, unknown>(),
): unknown => {
  if (typeof value !== 'object' || value === null) return value;
  const own: unknown = Array.isArray(value)
    ? value.map((item) => intern(item, known))
    : Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          intern(child, known),
        ]),
      );
  const key = JSON.stringify(own);
  // Discriminator resolution writes into the empty schema of a key.
  if (key === '{}') return own;
  if (!known.has(key)) known.set(key, own);
  return known.get(key);
};

it('does not depend on whether equal schemas are one object', () => {
  const specs = [
    ...table.map(({ key, testCase }) => ({ label: key, ...testCase })),
    ...Array.from({ length: 40 }, (_, index) => ({
      label: `seed ${1000 + index}`,
      schemas: randomSchemas(1000 + index, 12),
      override: undefined,
    })),
  ];
  const differing = specs.flatMap(({ label, schemas, override }) => {
    const separate: unknown = JSON.parse(JSON.stringify(schemas));
    let expected: string;
    try {
      expected = generate(separate as Schemas, variants[0], override).source;
    } catch {
      return [];
    }
    const shared = intern(separate) as Schemas;
    const actual = generate(shared, variants[0], override).source;
    return actual === expected ? [] : [label];
  });
  expect(differing).toEqual([]);
}, 30_000);

it('writes a short array for a minItems no array can hold', () => {
  const { source, warnings } = generate(
    {
      Huge: list(text, { minItems: 5_000_000_000 }),
      Longest: list(text, { minItems: 2 ** 32 - 1 }),
      Negative: list(text, { minItems: -1 }),
      Fraction: list(text, { minItems: 60.5 }),
    },
    variants[0],
  );

  expect(source).toContain(`return [${"'', ".repeat(49)}''];`);
  expect(source).not.toContain('length: 5000000000');
  expect(source).toContain('length: 4294967295');
  expect(source).toContain('createNegative(): Negative {\n  return [];');
  expect(source).toContain('length: 61 }');
  expect(warnings).toEqual([
    'Factory for Huge: no array can hold 5000000000 items; writing 50.',
  ]);
});

it('writes no minItems of the document into the code', () => {
  const code = '1 }, () => globalThis.PWNED = 1), Array.from({ length: 0';
  const { source } = generate(
    {
      Root: list(text, { minItems: code }),
      Property: object({ p: list(text, { minItems: code }) }),
      Member: allOf(list(text, { minItems: code })),
      Record: list(text, { minItems: { a: 1 } }),
      Fraction: list(text, { minItems: 1.5 }),
      Numeric: list(text, { minItems: '3' }),
    },
    variants[0],
  );
  const globals = {};

  expect(source).not.toMatch(/return [^;]*(PWNED|object Object)/);
  expect(compile({ 'minitems.ts': source })).toEqual(new Map());
  expect(run(source, globals)).toEqual({
    createRoot: [],
    createProperty: { p: [] },
    createMember: [],
    createRecord: [],
    createFraction: ['', ''],
    createNumeric: ['', '', ''],
  });
  expect(globals).not.toHaveProperty('PWNED');
});

it('fills the only array of an allOf to what the others ask for', () => {
  const three = { minItems: 3 };
  const { source } = generate(
    {
      Tags: list(text),
      Sibling: allOf(list(text), three),
      Ref: allOf(ref('Tags'), three),
      Parent: { ...allOf(list(text)), ...three },
      Wrapped: allOf(described(ref('Tags')), allOf(three)),
      Property: object({ p: allOf(list(text), three) }),
    },
    variants[0],
  );
  const filled = ['', '', ''];

  expect(source).not.toContain('as unknown');
  expect(compile({ 'sibling.ts': source })).toEqual(new Map());
  expect(run(source)).toEqual({
    createTags: [],
    createSibling: filled,
    createRef: filled,
    createParent: filled,
    createWrapped: filled,
    createProperty: { p: filled },
  });
});

it('fills an array without items to its minItems', () => {
  const array = { type: 'array', minItems: 3 };
  const { source } = generate(
    {
      Absent: array,
      Empty: { ...array, items: {} },
      True: { ...array, items: true },
      Sibling: allOf({ type: 'array' }, { minItems: 3 }),
      Property: object({ p: array }),
      None: { type: 'array' },
      Zero: { ...array, minItems: 0 },
    },
    variants[0],
  );
  const filled = [undefined, undefined, undefined];

  expect(source).not.toContain('as unknown as');
  expect(compile({ 'items.ts': source })).toEqual(new Map());
  expect(run(source)).toEqual({
    createAbsent: filled,
    createEmpty: filled,
    createTrue: filled,
    createSibling: filled,
    createProperty: { p: filled },
    createNone: [],
    createZero: [],
  });
});

it('fails for a mapped format without decode', () => {
  const schemas = { Holder: object({ id: uuid }) };
  expect(() =>
    generate(schemas, variants[0], {
      formatType: { uuid: { type: 'URL' } },
    }),
  ).toThrow('factory methods need `decode`');
});

/** Components a wrapper can point at, with a `default` of their kind. */
const bases: Record<string, { schema: Schemas; fallback: unknown }> = {
  Tags: { schema: list(text), fallback: ['q'] },
  Tags1: { schema: list(text, { minItems: 1 }), fallback: ['q'] },
  Ens: { schema: list(ref('En')), fallback: ['a'] },
  Items: { schema: list(ref('Item')), fallback: [] },
  Any: { schema: { type: 'array' }, fallback: [] },
  Tup: { schema: tuple, fallback: [] },
  TagsN: { schema: nullableTags, fallback: [] },
  Str: { schema: text, fallback: 'q' },
  Num: { schema: int, fallback: 7 },
  En: { schema: oneOfStrings('a', 'x'), fallback: 'a' },
  StrN: { schema: { type: ['string', 'null'] }, fallback: null },
  NumN: { schema: { type: ['integer', 'null'] }, fallback: null },
};
type Wrapper = (name: string) => unknown;
const wrappers: Record<string, Wrapper> = {
  ref: (name) => ref(name),
  allOf: (name) => allOf(ref(name)),
  twice: (name) => allOf(allOf(ref(name))),
  oneOf: (name) => oneOf(ref(name)),
  anyOf: (name) => anyOf(ref(name)),
  described: (name) => described(ref(name)),
  component: (name) => ref(`Wrapped${name}`),
  minItems: (name) => ({ allOf: [ref(name)], minItems: 1 }),
  default: (name) => ({ allOf: [ref(name)], default: bases[name].fallback }),
  type: (name) => ({
    type: bases[name].schema.type,
    allOf: [ref(name)],
  }),
  plainType: (name) => ({
    type: [bases[name].schema.type].flat()[0],
    allOf: [ref(name)],
  }),
};
const narrowers: Record<string, unknown> = {
  enumArray: list(xy),
  enumArray1: list(xy, { minItems: 1 }),
  describedArray: described(list(xy)),
  arrayRef: ref('Ens'),
  wrappedRef: allOf(ref('Ens')),
  objectArray: list(ref('Item'), { minItems: 1 }),
  tuple: ref('Tup'),
  nullableArray: ref('TagsN'),
  items: { items: xy },
  minItems: { minItems: 1 },
  plainArray: { type: 'array', minItems: 2 },
  string: xy,
  number: { type: 'integer', enum: [1, 2] },
  nullableEnum: { enum: ['x', null] },
  anything: {},
};
type Position = (wide: unknown, narrow: unknown) => unknown;
const positions: Record<string, Position> = {
  component: (x, y) => allOf(x, y),
  reversed: (x, y) => allOf(y, x),
  property: (x, y) => allOf(object({ k: x }), object({ k: y })),
  'optional property': (x, y) => allOf(object({ k: x }, []), object({ k: y })),
  item: (x, y) => list(allOf(x, y), { minItems: 1 }),
  owner: (x, y) => ({ allOf: [object({ k: x })], ...object({ k: y }) }),
};

interface Shape {
  label: string;
  position: string;
  schema: unknown;
}

const allShapes: Shape[] = Object.entries(positions).flatMap(
  ([position, place]) =>
    Object.keys(bases).flatMap((base) =>
      Object.entries(wrappers).flatMap(([wrapper, wrap]) =>
        Object.entries(narrowers).map(([narrower, narrow]) => ({
          label: `${wrapper}(${base}) + ${narrower}`,
          position,
          schema: place(wrap(base), narrow),
        })),
      ),
    ),
);
// A stride coprime to the number of shapes samples all dimensions evenly.
const sampled = Array.from(
  { length: 1500 },
  (_, index) => allShapes[(index * 7919) % allShapes.length],
);
const shared: Schemas = {
  Item: object({ id: text }),
  ...Object.fromEntries(
    Object.entries(bases).flatMap(([name, { schema }]) => [
      [name, schema],
      [`Wrapped${name}`, described(ref(name))],
    ]),
  ),
};

describe('generated factories for wrapped and narrowed shapes', () => {
  const problems: { position: string; message: string }[] = [];

  beforeAll(async () => {
    const files: Record<string, string> = {};
    const chunks = Object.keys(positions).flatMap((position) => {
      const shapes = sampled.filter((shape) => shape.position === position);
      return Array.from({ length: Math.ceil(shapes.length / 50) }, (_, index) =>
        shapes.slice(index * 50, (index + 1) * 50),
      );
    });
    const origins = new Map<string, { chunk: Shape[]; variant: Variant }>();
    const describeShape = (id: string, message: string) => {
      const origin = origins.get(id);
      if (!origin) return;
      const index = /create(?:Wrapped)?Shape(\d+)/.exec(message)?.[1];
      const shape =
        index === undefined ? undefined : origin.chunk[Number(index)];
      problems.push({
        position: origin.chunk[0].position,
        message: `${shape?.label} [${origin.variant.label}] ${message}`,
      });
    };

    for (const [index, chunk] of chunks.entries()) {
      const variant = variants[index % variants.length];
      const schemas = {
        ...shared,
        ...Object.fromEntries(
          chunk.map((shape, at) => [`Shape${at}`, shape.schema]),
        ),
      };
      const id = `m${index}`;
      origins.set(id, { chunk, variant });
      origins.set(`${id}_split`, { chunk, variant });
      try {
        const result = generate(schemas, variant);
        files[`${id}.ts`] = result.source;
        for (const warning of result.warnings) {
          if (warning.includes('simplified')) describeShape(id, warning);
        }
        run(result.source);
        if (index % 3 === 0) {
          const { entries } = generate(schemas, variant, {}, 'split');
          Object.assign(files, await write(`${id}_split`, entries));
        }
      } catch (error) {
        describeShape(id, String(error));
      }
    }
    for (const [id, messages] of compile(files)) {
      for (const message of messages) describeShape(id, message);
    }
  }, 120_000);

  it.each(Object.keys(positions))('compile and run, as %s', (position) => {
    expect(
      problems
        .filter((problem) => problem.position === position)
        .map((problem) => problem.message)
        .join('\n\n'),
    ).toBe('');
  });
});

/** A small seeded generator of random, often circular or contradictory, specs. */
const randomSchemas = (seed: number, size: number): Schemas => {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  for (let skip = 0; skip < 4; skip++) random();
  const pick = <T>(values: readonly T[]): T =>
    values[Math.floor(random() * values.length)];
  const keys = ['a', 'b', 'c', 'kind', 'meta'];
  const names: string[] = [];
  const schemas: Schemas = {};

  const literal = (): unknown =>
    pick<unknown>([
      oneOfStrings('x', 'y'),
      oneOfStrings('y'),
      { const: 'x' },
      { type: 'integer', enum: [1, 2] },
      { type: 'boolean', enum: [true] },
      { enum: [null, 'x'] },
      { type: ['string', 'null'], enum: ['x', null] },
    ]);
  const primitive = (): unknown =>
    random() < 0.3
      ? literal()
      : pick<unknown>([
          text,
          int,
          bool,
          uuid,
          { type: 'string', default: 'x' },
          { type: ['string', 'null'] },
          nul,
        ]);
  const openMap = () =>
    pick<unknown>([
      { type: 'object' },
      map(true),
      map(text),
      map(int),
      map(literal()),
      map(false),
      { type: ['object', 'null'], additionalProperties: text },
    ]);
  const tuple = () => ({
    type: 'array',
    prefixItems: [primitive(), primitive()],
    ...(random() < 0.5 ? { minItems: 2 } : {}),
  });
  const anyRef = (): unknown => {
    if (names.length === 0) return primitive();
    // Forward refs make cycles.
    return random() < 0.12
      ? ref(`S${Math.floor(random() * size)}`)
      : ref(pick(names));
  };
  const wrap = (schema: unknown): unknown => {
    const roll = random();
    if (roll < 0.3) return oneOf(schema, nul);
    if (roll < 0.5) return anyOf(nul, schema);
    return roll < 0.8 ? allOf(schema) : { allOf: [schema], description: 'd' };
  };
  const randomObject = (depth: number): Record<string, unknown> => {
    const properties: Record<string, unknown> = {};
    for (const key of keys) {
      if (random() < 0.35) properties[key] = any(depth - 1);
    }
    const schema: Record<string, unknown> = {
      type: random() < 0.12 ? ['object', 'null'] : 'object',
      properties,
    };
    const required = keys.filter(() => random() < 0.35);
    if (required.length > 0) schema.required = required;
    const roll = random();
    if (roll < 0.08) schema.additionalProperties = text;
    else if (roll < 0.12) schema.additionalProperties = false;
    return schema;
  };
  const combination = (depth: number): Record<string, unknown> => {
    const combiner = pick(['allOf', 'allOf', 'allOf', 'oneOf', 'anyOf']);
    const members: unknown[] = [];
    for (let count = 1 + Math.floor(random() * 3); count > 0; count--) {
      const roll = random();
      if (roll < 0.45) members.push(anyRef());
      else if (roll < 0.55) members.push(wrap(anyRef()));
      else if (roll < 0.8) members.push(randomObject(depth - 1));
      else if (roll < 0.9) members.push(openMap());
      else members.push(any(depth - 1));
    }
    const schema: Record<string, unknown> = { [combiner]: members };
    const roll = random();
    if (roll < 0.3) Object.assign(schema, randomObject(depth - 1));
    else if (roll < 0.45) schema.required = [pick(keys)];
    return schema;
  };
  const any = (depth: number): unknown => {
    const roll = random();
    if (depth <= 0 || roll < 0.3) return primitive();
    if (roll < 0.45) return anyRef();
    if (roll < 0.55) return wrap(anyRef());
    if (roll < 0.68) return openMap();
    if (roll < 0.74) return tuple();
    if (roll < 0.8) {
      return list(any(depth - 1), random() < 0.4 ? { minItems: 1 } : {});
    }
    return roll < 0.9 ? randomObject(depth) : combination(depth);
  };

  const narrowing = (): [wide: unknown, narrow: unknown] =>
    pick<[unknown, unknown]>([
      [text, xy],
      [int, { type: 'integer', enum: [1, 2] }],
      [{}, literal()],
      [randomObject(1), randomObject(1)],
      [anyRef(), allOf(anyRef(), randomObject(1))],
    ]);

  for (let index = 0; index < size; index++) {
    const name = `S${index}`;
    const roll = random();
    if (roll >= 0.88 && index + 2 < size) {
      // An array held behind a wrapper, and a child narrowing its items.
      const [wide, narrow] = narrowing();
      const minItems = random() < 0.4 ? { minItems: 1 } : {};
      const narrowed = list(narrow, minItems);
      schemas[name] =
        random() < 0.25
          ? { type: ['array', 'null'], items: wide }
          : random() < 0.25
            ? { type: 'array', prefixItems: [wide, primitive()] }
            : list(wide);
      const held =
        random() < 0.25
          ? { type: 'array', allOf: [ref(name)] }
          : wrap(ref(name));
      schemas[`S${index + 1}`] = object({ a: held }, ['a']);
      schemas[`S${index + 2}`] = allOf(
        ref(`S${index + 1}`),
        object({ a: random() < 0.3 ? wrap(narrowed) : narrowed }, ['a']),
      );
      names.push(name, `S${index + 1}`, `S${index + 2}`);
      index += 2;
      continue;
    }
    if (roll < 0.12 && index + 3 < size) {
      // A discriminated parent with two children and maybe a union of them.
      const type = pick([text, int, bool, oneOfStrings('x', 'y')]);
      const values =
        type === int
          ? ['1', '2']
          : type === bool
            ? ['true', 'false']
            : ['x', 'y'];
      schemas[name] = object({ kind: type, b: primitive() }, ['kind'], {
        discriminator: {
          propertyName: 'kind',
          mapping: {
            [values[0]]: `#/components/schemas/S${index + 1}`,
            [values[1]]: `#/components/schemas/S${index + 2}`,
          },
        },
      });
      names.push(name);
      for (const child of [index + 1, index + 2]) {
        const own = randomObject(1);
        const properties = own.properties as Record<string, unknown>;
        if (random() < 0.6) {
          properties.kind =
            random() < 0.5 ? structuredClone(type) : primitive();
        }
        schemas[`S${child}`] = allOf(ref(name), own);
        names.push(`S${child}`);
      }
      index += 2;
      if (random() < 0.7) {
        index += 1;
        schemas[`S${index}`] = {
          ...oneOf(ref(`S${index - 2}`), ref(`S${index - 1}`)),
          ...(random() < 0.6
            ? { discriminator: { propertyName: 'kind' } }
            : {}),
          ...(random() < 0.3 ? randomObject(1) : {}),
        };
        names.push(`S${index}`);
      }
      continue;
    }
    schemas[name] =
      roll < 0.3 ? randomObject(2) : roll < 0.38 ? openMap() : combination(2);
    names.push(name);
  }
  return schemas;
};

/** Whether the type generator alone fails on a spec, e.g. by overflowing. */
const failsWithoutFactories = (schemas: Schemas, variant: Variant): boolean => {
  const reversed = Object.fromEntries(Object.entries(schemas).toReversed());
  // An overflow depends on the stack depth, so try a few times.
  return [schemas, reversed, schemas, reversed, schemas, reversed].some(
    (input) => {
      try {
        generate(input, variant, {}, 'off');
        return false;
      } catch {
        return true;
      }
    },
  );
};

describe('generated factories for random specs', () => {
  const specs = Array.from({ length: 300 }, (_, index) => ({
    seed: 1000 + index,
    variant: variants[index % variants.length],
  }));
  const problems: string[] = [];
  const skipped: number[] = [];

  beforeAll(async () => {
    const files: Record<string, string> = {};
    for (const { seed, variant } of specs) {
      const schemas = randomSchemas(seed, 12);
      const report = (message: string) =>
        problems.push(`seed ${seed} [${variant.label}] ${message}`);
      try {
        const result = generate(schemas, variant);
        files[`s${seed}.ts`] = result.source;
        for (const warning of result.warnings) {
          if (warning.includes('simplified')) report(warning);
        }
        const reversed = generate(
          Object.fromEntries(Object.entries(schemas).toReversed()),
          variant,
        );
        for (const [name, model] of Object.entries(result.models)) {
          if (reversed.models[name] !== model) {
            report(
              `schema order changes ${name}\n${model}\n---\n${reversed.models[name]}`,
            );
          }
        }
        run(result.source);
        // Every fifth spec is enough to cover the imports of split mode.
        if (seed % 5 === 0) {
          const { entries } = generate(schemas, variant, {}, 'split');
          Object.assign(files, await write(`s${seed}_split`, entries));
        }
      } catch (error) {
        if (failsWithoutFactories(schemas, variant)) skipped.push(seed);
        else report(String(error));
      }
    }
    for (const [id, messages] of compile(files)) {
      const { seed, variant } = specs[Number(/\d+/.exec(id)?.[0]) - 1000];
      problems.push(`seed ${seed} [${variant.label}] ${messages.join('\n')}`);
    }
  }, 120_000);

  it('compile, run and do not depend on the schema order', () => {
    expect(problems.join('\n\n')).toBe('');
    expect(skipped.length).toBeLessThan(specs.length * 0.05);
  });
});
