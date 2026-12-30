import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import { parseTypeScript } from '../test-utils/typescript';
import type { OpenApiSchemaObject } from '../types';
import { mergeDeep } from '../utils/merge-deep';
import {
  emitRequestBodyValidation,
  emitResponseValidation,
  composesArraySchema,
  getArrayResponseSchema,
  getSchemaLibrary,
  getSchemaNamespaceImport,
  getStandardSchemaLibrary,
  resolveErrorSchemaAlias,
  resolveStandardSchema,
  getSchemaOutputTypeRef,
  getSchemaValueRef,
  getUnionSchema,
  hasSchemaImport,
  isPrimitiveResponseSchema,
  isPrimitiveResponseType,
  normalizeAngularRuntimeValidation,
  normalizeRuntimeValidation,
  rewriteImportsForResponseValidation,
} from './runtime-validation';
import { getStandardSchemaHelper } from './standard-schema-helper';

describe('schema library helpers', () => {
  const output = (type: 'typescript' | 'zod' | 'valibot' | 'effect') => ({
    schemas: { path: './model', type, splitByTags: false },
  });

  it('names the validator library of the schemas output', () => {
    expect(getSchemaLibrary({ schemas: undefined })).toBeUndefined();
    expect(getSchemaLibrary({ schemas: './model' })).toBeUndefined();
    expect(getSchemaLibrary(output('typescript'))).toBeUndefined();
    expect(getSchemaLibrary(output('zod'))).toBe('zod');
    expect(getSchemaLibrary(output('valibot'))).toBe('valibot');
    expect(getSchemaLibrary(output('effect'))).toBe('effect');
  });

  it('names the library of schemas that validate through Standard Schema', () => {
    expect(getStandardSchemaLibrary(output('typescript'))).toBeUndefined();
    expect(getStandardSchemaLibrary(output('zod'))).toBeUndefined();
    expect(getStandardSchemaLibrary(output('valibot'))).toBe('valibot');
    expect(getStandardSchemaLibrary(output('effect'))).toBe('effect');
  });

  it('keeps standardSchema as configured for zod', () => {
    expect(resolveStandardSchema(output('zod'), {})).toBeUndefined();
    expect(
      resolveStandardSchema(output('zod'), { standardSchema: false }),
    ).toBe(false);
  });

  it.each(['valibot', 'effect'] as const)(
    'turns standardSchema on for %s and rejects an explicit false',
    (type) => {
      expect(resolveStandardSchema(output(type), {})).toBe(true);
      expect(() =>
        resolveStandardSchema(output(type), { standardSchema: false }),
      ).toThrow(
        new RegExp(`cannot be used with \`schemas\\.type: "${type}"\``),
      );
    },
  );

  it('composes an array with the library of the schemas', () => {
    const imports = [{ name: 'Item' }];
    expect(
      getArrayResponseSchema(imports, 'Item[]', undefined, output('valibot'))
        ?.schemaRef,
    ).toBe('valibot.array(Item)');
    expect(getArrayResponseSchema(imports, 'Item[]')?.schemaRef).toBe(
      'zod.array(Item)',
    );
  });

  describe('union', () => {
    const imports = [{ name: 'Cat' }, { name: 'Error' }];
    const resolve = (
      definition: string,
      schemas: Parameters<typeof getUnionSchema>[3],
    ) => getUnionSchema(imports, definition, getSchemaValueRef, schemas);

    it('composes the member schemas with the library of the schemas', () => {
      expect(resolve('Cat | Error', output('zod'))).toEqual({
        memberNames: ['Cat', 'Error'],
        schemaRef: 'zod.union([Cat, ErrorSchema])',
        outputTypeRef: 'CatOutput | ErrorOutput',
      });
      expect(resolve('Cat | Error', output('valibot'))?.schemaRef).toBe(
        'valibot.union([Cat, ErrorSchema])',
      );
      expect(
        resolve('Cat | Error', {
          ...output('effect'),
          override: { effect: { version: 4 } },
        })?.schemaRef,
      ).toBe(
        'effectSchema.toStandardSchemaV1(effectSchema.Union([Cat, ErrorSchema]))',
      );
    });

    it.each([
      'Cat',
      'Cat | null',
      'Cat | string',
      'Cat | Dog',
      'Cat[] | Error',
    ])('leaves %s alone', (definition) => {
      expect(resolve(definition, output('zod'))).toBeUndefined();
    });
  });

  describe('union array', () => {
    const imports = [{ name: 'Cat' }, { name: 'Dog' }];
    const effect = (version: 3 | 4) => ({
      ...output('effect'),
      override: { effect: { version } },
    });

    it('composes the union of its member schemas', () => {
      expect(getArrayResponseSchema(imports, '(Cat | Dog)[]')).toEqual({
        elementNames: ['Cat', 'Dog'],
        schemaRef: 'zod.array(zod.union([Cat, Dog]))',
        outputTypeRef: '(CatOutput | DogOutput)[]',
      });
      expect(
        getArrayResponseSchema(
          imports,
          '(Cat | Dog)[]',
          undefined,
          output('valibot'),
        )?.schemaRef,
      ).toBe('valibot.array(valibot.union([Cat, Dog]))');
    });

    it('passes the members of an Effect union the way its major takes them', () => {
      expect(
        getArrayResponseSchema(imports, '(Cat | Dog)[]', undefined, effect(3))
          ?.schemaRef,
      ).toBe(
        'effectSchema.standardSchemaV1(effectSchema.mutable(effectSchema.Array(effectSchema.Union(Cat, Dog))))',
      );
      expect(
        getArrayResponseSchema(imports, '(Cat | Dog)[]', undefined, effect(4))
          ?.schemaRef,
      ).toBe(
        'effectSchema.toStandardSchemaV1(effectSchema.mutable(effectSchema.Array(effectSchema.Union([Cat, Dog]))))',
      );
    });

    it('maps each member to its value binding', () => {
      expect(
        getArrayResponseSchema(
          [{ name: 'Error' }, { name: 'Dog' }],
          '(Error | Dog)[]',
          getSchemaValueRef,
        )?.schemaRef,
      ).toBe('zod.array(zod.union([ErrorSchema, Dog]))');
    });

    it('leaves a union with a member that has no schema unvalidated', () => {
      expect(
        getArrayResponseSchema(imports, '(Cat | string)[]'),
      ).toBeUndefined();
      expect(getArrayResponseSchema(imports, '(Cat | Bird)[]')).toBeUndefined();
      expect(
        getArrayResponseSchema(imports, '(Cat | Dog)[][]'),
      ).toBeUndefined();
      expect(getArrayResponseSchema(imports, 'Cat | Dog')).toBeUndefined();
    });
  });

  describe('effect array', () => {
    const imports = [{ name: 'Item' }];
    const schemaRef = (
      version: 3 | 4 | 'auto',
      packageJson?: { dependencies: Record<string, string> },
    ) =>
      getArrayResponseSchema(imports, 'Item[]', undefined, {
        ...output('effect'),
        override: { effect: { version } },
        packageJson,
      })?.schemaRef;

    it('wraps for a pinned major', () => {
      expect(schemaRef(3)).toBe(
        'effectSchema.standardSchemaV1(effectSchema.mutable(effectSchema.Array(Item)))',
      );
      expect(schemaRef(4)).toBe(
        'effectSchema.toStandardSchemaV1(effectSchema.mutable(effectSchema.Array(Item)))',
      );
    });

    it('wraps for the major of the installed effect', () => {
      expect(schemaRef('auto', { dependencies: { effect: '3.21.2' } })).toBe(
        schemaRef(3),
      );
      expect(schemaRef('auto', { dependencies: { effect: '4.0.0' } })).toBe(
        schemaRef(4),
      );
    });

    it('wraps for Effect 4 when no effect is installed', () => {
      expect(schemaRef('auto')).toBe(schemaRef(4));
    });
  });

  it('detects a composed array of the library only', () => {
    expect(
      composesArraySchema('parse(valibot.array(Item), x)', 'valibot'),
    ).toBe(true);
    expect(composesArraySchema('devalibot.array(Item)', 'valibot')).toBe(false);
    expect(composesArraySchema('a.valibot.array(Item)', 'valibot')).toBe(false);
    expect(composesArraySchema('zod.array(Item).parse(x)')).toBe(true);
    expect(composesArraySchema('zod.array(Item)', 'valibot')).toBe(false);
    expect(
      composesArraySchema(
        'wrap(effectSchema.mutable(effectSchema.Array(Item)))',
        'effect',
      ),
    ).toBe(true);
    expect(composesArraySchema('a.effectSchema.Array(Item)', 'effect')).toBe(
      false,
    );
    expect(composesArraySchema('S.Array(Item)', 'effect')).toBe(false);
    expect(composesArraySchema('valibot.array(Item)', 'effect')).toBe(false);
  });

  it('imports the valibot namespace for valibot schemas', () => {
    expect(getSchemaNamespaceImport(output('valibot'))).toEqual({
      name: 'valibot',
      values: true,
      namespaceImport: true,
      importPath: 'valibot',
    });
  });

  it('imports Schema under an alias no component can be named', () => {
    expect(getSchemaNamespaceImport(output('effect'))).toEqual({
      name: 'Schema',
      alias: 'effectSchema',
      values: true,
      importPath: 'effect',
    });
  });
});

describe('isPrimitiveResponseSchema', () => {
  it.each<OpenApiSchemaObject>([
    { type: 'string', minLength: 2 },
    { type: 'integer', format: 'int64', minimum: 1 },
    { type: 'number' },
    { type: 'boolean', enum: [true] },
    { type: ['string', 'null'], enum: ['ready', 'done', null] },
    { anyOf: [{ type: 'integer' }, { type: 'null' }] },
    { enum: ['ready', 'done'] },
    { const: false },
  ])('recognizes a scalar source schema: %j', (schema) => {
    expect(isPrimitiveResponseSchema(schema)).toBe(true);
  });

  it.each<OpenApiSchemaObject>([
    true,
    false,
    {},
    { $ref: '#/components/schemas/Count' },
    { type: 'array', items: { type: 'string' } },
    { type: 'object', properties: { count: { type: 'integer' } } },
    { anyOf: [{ type: 'string' }, { type: 'object' }] },
    { const: { count: 1 } },
  ])('does not guess a scalar schema: %j', (schema) => {
    expect(isPrimitiveResponseSchema(schema)).toBe(false);
  });
});

describe('emitResponseValidation', () => {
  describe('rxjs-map context', () => {
    it('emits a byte-identical parse pipe for the throw strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'throw',
          context: 'rxjs-map',
        }),
      ).toBe('.pipe(map(data => PetsSchema.parse(data)))');
    });

    it('emits a safeParse + console.error + throw pipe for the both strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'both',
          context: 'rxjs-map',
        }),
      ).toBe(
        ".pipe(map(data => { const result = PetsSchema.safeParse(data); if (!result.success) { console.error('[orval] listPets response validation failed', result.error); throw result.error; } return result.data; }))",
      );
    });
  });

  describe('clone-expression context', () => {
    it('emits a byte-identical parse call for the throw strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'throw',
          context: 'clone-expression',
          inputExpression: 'response.body',
        }),
      ).toBe('PetsSchema.parse(response.body)');
    });

    it('IIFE-wraps the safeParse guard for the both strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'both',
          context: 'clone-expression',
          inputExpression: 'response.body',
        }),
      ).toBe(
        "(() => { const result = PetsSchema.safeParse(response.body); if (!result.success) { console.error('[orval] listPets response validation failed', result.error); throw result.error; } return result.data; })()",
      );
    });
  });

  describe('fetch-assign context', () => {
    it('emits a byte-identical parse call for the throw strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'throw',
          context: 'fetch-assign',
          inputExpression: 'parsedBody',
        }),
      ).toBe('PetsSchema.parse(parsedBody)');
    });

    it('IIFE-wraps the safeParse guard for the both strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'both',
          context: 'fetch-assign',
          inputExpression: 'parsedBody',
        }),
      ).toBe(
        "(() => { const result = PetsSchema.safeParse(parsedBody); if (!result.success) { console.error('[orval] listPets response validation failed', result.error); throw result.error; } return result.data; })()",
      );
    });
  });

  describe('parse-fn context', () => {
    it('emits a byte-identical bare method reference for the throw strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'throw',
          context: 'parse-fn',
        }),
      ).toBe('PetsSchema.parse');
    });

    it('emits an arrow function with the safeParse guard for the both strategy', () => {
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: 'listPets',
          strategy: 'both',
          context: 'parse-fn',
        }),
      ).toBe(
        "(raw) => { const result = PetsSchema.safeParse(raw); if (!result.success) { console.error('[orval] listPets response validation failed', result.error); throw result.error; } return result.data; }",
      );
    });
  });

  describe('operationName escaping', () => {
    it('escapes single quotes and backslashes so the log literal stays valid', () => {
      // `override.operationName` can return arbitrary strings, so a name with a
      // single quote or backslash must not break the generated string literal.
      expect(
        emitResponseValidation({
          schemaRef: 'PetsSchema',
          operationName: "list\\Pets's",
          strategy: 'both',
          context: 'rxjs-map',
        }),
      ).toBe(
        ".pipe(map(data => { const result = PetsSchema.safeParse(data); if (!result.success) { console.error('[orval] list\\\\Pets\\'s response validation failed', result.error); throw result.error; } return result.data; }))",
      );
    });
  });
});

describe('normalizeRuntimeValidation', () => {
  it('treats undefined as disabled with the throw strategy', () => {
    expect(normalizeRuntimeValidation(undefined)).toEqual({
      enabled: false,
      strategy: 'throw',
    });
  });

  it('treats false as disabled with the throw strategy', () => {
    expect(normalizeRuntimeValidation(false)).toEqual({
      enabled: false,
      strategy: 'throw',
    });
  });

  it('treats true as enabled with the throw strategy', () => {
    expect(normalizeRuntimeValidation(true)).toEqual({
      enabled: true,
      strategy: 'throw',
    });
  });

  it('treats { strategy: "throw" } as enabled with the throw strategy', () => {
    expect(normalizeRuntimeValidation({ strategy: 'throw' })).toEqual({
      enabled: true,
      strategy: 'throw',
    });
  });

  it('treats { strategy: "both" } as enabled with the both strategy', () => {
    expect(normalizeRuntimeValidation({ strategy: 'both' })).toEqual({
      enabled: true,
      strategy: 'both',
    });
  });

  it('is idempotent: returns an already-normalized object unchanged', () => {
    // Guards the per-operation query inheritance path, which can hand an
    // already-normalized global value back into normalization.
    expect(
      normalizeRuntimeValidation({ enabled: false, strategy: 'throw' }),
    ).toEqual({ enabled: false, strategy: 'throw' });
    expect(
      normalizeRuntimeValidation({ enabled: true, strategy: 'both' }),
    ).toEqual({ enabled: true, strategy: 'both' });
  });
});

describe('emitRequestBodyValidation', () => {
  it('emits a bare parse call for the throw strategy', () => {
    expect(
      emitRequestBodyValidation({
        schemaRef: 'CreatePetsBody',
        operationName: 'createPets',
        strategy: 'throw',
        inputExpression: 'createPetsBody',
      }),
    ).toBe('CreatePetsBody.parse(createPetsBody)');
  });

  it('IIFE-wraps a request-body safeParse guard for the both strategy', () => {
    expect(
      emitRequestBodyValidation({
        schemaRef: 'CreatePetsBody',
        operationName: 'createPets',
        strategy: 'both',
        inputExpression: 'createPetsBody',
      }),
    ).toBe(
      "(() => { const result = CreatePetsBody.safeParse(createPetsBody); if (!result.success) { console.error('[orval] createPets request body validation failed', result.error); throw result.error; } return result.data; })()",
    );
  });

  it('skips parsing an omitted optional body', () => {
    expect(
      emitRequestBodyValidation({
        schemaRef: 'Pet',
        operationName: 'patchPet',
        strategy: 'throw',
        inputExpression: 'pet',
        isOptional: true,
      }),
    ).toBe('pet === undefined ? undefined : Pet.parse(pet)');
  });

  it('encodes the parsed body back through the schema', () => {
    expect(
      emitRequestBodyValidation({
        schemaRef: 'Pet',
        operationName: 'patchPet',
        strategy: 'throw',
        inputExpression: 'pet',
        isOptional: true,
        encode: true,
      }),
    ).toBe('pet === undefined ? undefined : zod.encode(Pet, Pet.parse(pet))');
    expect(
      emitRequestBodyValidation({
        schemaRef: 'Pet',
        operationName: 'patchPet',
        strategy: 'throw',
        inputExpression: 'pet',
        standardSchema: true,
        encode: true,
      }),
    ).toBe('zod.encode(Pet, orvalParseStandardSchema(Pet, pet))');
  });
});

describe('normalizeAngularRuntimeValidation', () => {
  it('leaves request bodies off for the boolean and strategy forms', () => {
    expect(normalizeAngularRuntimeValidation(undefined)).toEqual({
      enabled: false,
      strategy: 'throw',
      requestBodies: false,
    });
    expect(normalizeAngularRuntimeValidation(true)).toEqual({
      enabled: true,
      strategy: 'throw',
      requestBodies: false,
    });
    expect(normalizeAngularRuntimeValidation({ strategy: 'both' })).toEqual({
      enabled: true,
      strategy: 'both',
      requestBodies: false,
    });
  });

  it('enables request bodies with the throw strategy when no strategy is given', () => {
    expect(normalizeAngularRuntimeValidation({ requestBodies: true })).toEqual({
      enabled: true,
      strategy: 'throw',
      requestBodies: true,
    });
  });

  it('keeps the configured strategy alongside request bodies', () => {
    expect(
      normalizeAngularRuntimeValidation({
        strategy: 'both',
        requestBodies: true,
      }),
    ).toEqual({ enabled: true, strategy: 'both', requestBodies: true });
  });

  it('is idempotent on an already-normalized value', () => {
    const normalized = {
      enabled: true,
      strategy: 'throw',
      requestBodies: true,
    } as const;
    expect(normalizeAngularRuntimeValidation(normalized)).toEqual(normalized);
  });
});

describe('isPrimitiveResponseType', () => {
  it('treats primitives, void and unknown as primitive', () => {
    for (const t of ['string', 'number', 'boolean', 'void', 'unknown']) {
      expect(isPrimitiveResponseType(t)).toBe(true);
    }
  });

  it('treats schema names and undefined as non-primitive', () => {
    expect(isPrimitiveResponseType('Pets')).toBe(false);
    expect(isPrimitiveResponseType(undefined)).toBe(false);
  });
});

describe('hasSchemaImport', () => {
  const imports = [{ name: 'Pets' }, { name: 'Error' }];

  it('finds an import by exact name', () => {
    expect(hasSchemaImport(imports, 'Pets')).toBe(true);
  });

  it('misses absent names and undefined', () => {
    expect(hasSchemaImport(imports, 'Pet')).toBe(false);
    expect(hasSchemaImport(imports, undefined)).toBe(false);
  });
});

describe('getSchemaValueRef', () => {
  it('renames Error to ErrorSchema by default, respects a custom alias, and leaves other names untouched', () => {
    expect(getSchemaValueRef('Error')).toBe('ErrorSchema');
    expect(getSchemaValueRef('Error', 'ErrorSchema2')).toBe('ErrorSchema2');
    expect(getSchemaValueRef('Pets', 'ErrorSchema2')).toBe('Pets');
  });
});

describe('resolveErrorSchemaAlias', () => {
  it('returns ErrorSchema when no schema or reserved name collides', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: { Error: { type: 'object' }, Pet: { type: 'object' } },
        },
      },
    });
    expect(resolveErrorSchemaAlias(context)).toBe('ErrorSchema');
  });

  it('picks ErrorSchema2 when components.schemas defines ErrorSchema', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Error: { type: 'object' },
            ErrorSchema: { type: 'object' },
          },
        },
      },
    });
    expect(resolveErrorSchemaAlias(context)).toBe('ErrorSchema2');
  });

  it('avoids collisions with reservedSchemaNames and extra local identifiers', () => {
    const context = {
      ...createTestContextSpec(),
      reservedSchemaNames: new Set(['ErrorSchema']),
    };
    expect(resolveErrorSchemaAlias(context, ['ErrorSchema2'])).toBe(
      'ErrorSchema3',
    );
  });

  it('recomputes when caller-owned reservedSchemaNames or spec schemas are mutated', () => {
    const reservedSchemaNames = new Set(['ErrorSchema']);
    const context = { ...createTestContextSpec(), reservedSchemaNames };
    expect(resolveErrorSchemaAlias(context)).toBe('ErrorSchema2');

    reservedSchemaNames.add('ErrorSchema2');
    expect(resolveErrorSchemaAlias(context)).toBe('ErrorSchema3');

    const schemas: Record<string, { type: 'object' }> = {
      Error: { type: 'object' },
    };
    const mutableSpecContext = createTestContextSpec({
      spec: { components: { schemas } },
    });
    expect(resolveErrorSchemaAlias(mutableSpecContext)).toBe('ErrorSchema');
    schemas.ErrorSchema = { type: 'object' };
    expect(resolveErrorSchemaAlias(mutableSpecContext)).toBe('ErrorSchema2');
  });
});

describe('getSchemaOutputTypeRef', () => {
  it('appends the Output suffix', () => {
    expect(getSchemaOutputTypeRef('Pets')).toBe('PetsOutput');
    expect(getSchemaOutputTypeRef('PetsSchema')).toBe('PetsSchemaOutput');
  });
});

describe('rewriteImportsForResponseValidation', () => {
  const imports = [
    { name: 'Pets', schemaName: 'Pets' },
    { name: 'Error', schemaName: 'Error' },
  ];

  it('flips the schema import to a value import and appends the Output alias', () => {
    expect(rewriteImportsForResponseValidation(imports, 'Pets')).toEqual([
      { name: 'Pets', schemaName: 'Pets', values: true },
      { name: 'Error', schemaName: 'Error' },
      { name: 'PetsOutput', zodBaseName: 'Pets' },
    ]);
  });

  it('skips the Output alias when includeOutputType is false', () => {
    expect(
      rewriteImportsForResponseValidation(imports, 'Pets', {
        includeOutputType: false,
      }),
    ).toEqual([
      { name: 'Pets', schemaName: 'Pets', values: true },
      { name: 'Error', schemaName: 'Error' },
    ]);
  });

  it('flips every member of a union array and appends each Output alias', () => {
    expect(
      rewriteImportsForResponseValidation(
        [...imports, { name: 'Cat' }],
        ['Pets', 'Cat'],
      ),
    ).toEqual([
      { name: 'Pets', schemaName: 'Pets', values: true },
      { name: 'Error', schemaName: 'Error' },
      { name: 'Cat', values: true },
      { name: 'PetsOutput', zodBaseName: 'Pets' },
      { name: 'CatOutput', zodBaseName: 'Cat' },
    ]);
  });

  it('does not mutate the input array', () => {
    const before = structuredClone(imports);
    rewriteImportsForResponseValidation(imports, 'Pets');
    expect(imports).toEqual(before);
  });
});

describe('standardSchema', () => {
  it('emits orvalParseStandardSchema for throw and orvalSafeParseStandardSchema for both', () => {
    const base = {
      schemaRef: 'Pets',
      operationName: 'listPets',
      context: 'fetch-assign' as const,
      inputExpression: 'parsedBody',
      standardSchema: true,
    };
    expect(emitResponseValidation({ ...base, strategy: 'throw' })).toBe(
      'orvalParseStandardSchema(Pets, parsedBody)',
    );
    expect(emitResponseValidation({ ...base, strategy: 'both' })).toContain(
      'orvalSafeParseStandardSchema(Pets, parsedBody)',
    );
  });

  it('keeps the zod emission when the flag is off', () => {
    expect(
      emitResponseValidation({
        schemaRef: 'Pets',
        operationName: 'listPets',
        strategy: 'throw',
        context: 'fetch-assign',
        inputExpression: 'parsedBody',
      }),
    ).toBe('Pets.parse(parsedBody)');
  });

  it('normalizes the flag only when set', () => {
    expect(normalizeRuntimeValidation({ strategy: 'throw' })).toEqual({
      enabled: true,
      strategy: 'throw',
    });
    expect(
      normalizeRuntimeValidation({ strategy: 'throw', standardSchema: true }),
    ).toEqual({ enabled: true, strategy: 'throw', standardSchema: true });
  });

  it('declares only the helpers a file calls', () => {
    expect(getStandardSchemaHelper('Pets.parse(x)')).toBe('');
    const both = getStandardSchemaHelper('orvalSafeParseStandardSchema(P, x)');
    expect(both).toContain('function orvalSafeParseStandardSchema');
    expect(both).not.toContain('function orvalParseStandardSchema');
    expect(getStandardSchemaHelper('orvalParseStandardSchema(P, x)')).toContain(
      'function orvalParseStandardSchema',
    );
  });
});

describe('standardSchema request bodies', () => {
  const base = {
    schemaRef: 'CreatePetsBody',
    operationName: 'createPets',
    inputExpression: 'createPetsBody',
    standardSchema: true,
  };

  it('emits the throwing helper for the throw strategy', () => {
    expect(emitRequestBodyValidation({ ...base, strategy: 'throw' })).toBe(
      'orvalParseStandardSchema(CreatePetsBody, createPetsBody)',
    );
  });

  it('IIFE-wraps the safe helper for the both strategy', () => {
    expect(emitRequestBodyValidation({ ...base, strategy: 'both' })).toBe(
      "(() => { const result = orvalSafeParseStandardSchema(CreatePetsBody, createPetsBody); if (!result.success) { console.error('[orval] createPets request body validation failed', result.error); throw result.error; } return result.data; })()",
    );
  });

  it('passes an omitted optional body through', () => {
    expect(
      emitRequestBodyValidation({
        ...base,
        strategy: 'throw',
        isOptional: true,
      }),
    ).toBe(
      'createPetsBody === undefined ? undefined : orvalParseStandardSchema(CreatePetsBody, createPetsBody)',
    );
  });
});

describe('standardSchema contexts', () => {
  const base = {
    schemaRef: 'Pets',
    operationName: 'listPets',
    standardSchema: true,
  };

  it('uses the helper inside rxjs-map', () => {
    expect(
      emitResponseValidation({
        ...base,
        strategy: 'throw',
        context: 'rxjs-map',
      }),
    ).toBe('.pipe(map(data => orvalParseStandardSchema(Pets, data)))');
  });

  it('wraps parse-fn in an arrow instead of a bare reference', () => {
    expect(
      emitResponseValidation({
        ...base,
        strategy: 'throw',
        context: 'parse-fn',
      }),
    ).toBe('(raw: unknown) => orvalParseStandardSchema(Pets, raw)');
  });

  it('uses the safe helper in the both guard', () => {
    expect(
      emitResponseValidation({
        ...base,
        strategy: 'both',
        context: 'parse-fn',
      }),
    ).toContain('orvalSafeParseStandardSchema(Pets, raw)');
  });

  it('annotates the parse-fn parameter so it typechecks without context', () => {
    expect(
      emitResponseValidation({
        ...base,
        strategy: 'both',
        context: 'parse-fn',
      }),
    ).toMatch(/^\(raw: unknown\) => \{/);
  });
});

describe('normalizeAngularRuntimeValidation standardSchema', () => {
  it('keeps the flag next to requestBodies', () => {
    expect(
      normalizeAngularRuntimeValidation({
        strategy: 'both',
        requestBodies: true,
        standardSchema: true,
      }),
    ).toEqual({
      enabled: true,
      strategy: 'both',
      standardSchema: true,
      requestBodies: true,
    });
  });

  it('omits the flag by default', () => {
    expect(normalizeAngularRuntimeValidation({ strategy: 'throw' })).toEqual({
      enabled: true,
      strategy: 'throw',
      requestBodies: false,
    });
  });
});

describe('standardSchema parse-fn with a composed schema', () => {
  it('binds the schema once instead of rebuilding it per response', () => {
    const snippet = emitResponseValidation({
      schemaRef: 'zod.array(Item)',
      operationName: 'listItems',
      strategy: 'throw',
      context: 'parse-fn',
      standardSchema: true,
    });

    expect(snippet).toBe(
      '((schema) => (raw: unknown) => orvalParseStandardSchema(schema, raw))(zod.array(Item))',
    );
  });

  it('keeps the plain arrow for a named schema', () => {
    expect(
      emitResponseValidation({
        schemaRef: 'Pet',
        operationName: 'getPet',
        strategy: 'throw',
        context: 'parse-fn',
        standardSchema: true,
      }),
    ).toBe('(raw: unknown) => orvalParseStandardSchema(Pet, raw)');
  });
});

describe('getStandardSchemaHelper detection', () => {
  it('ignores a call quoted in a JSDoc description', () => {
    expect(
      getStandardSchemaHelper(
        '/**\n * Use orvalParseStandardSchema(Pets, value) here\n */\nexport const listPets = () => 1;',
      ),
    ).toBe('');
  });

  it('still finds a call after a JSDoc block', () => {
    expect(
      getStandardSchemaHelper(
        '/** doc */\nconst x = orvalParseStandardSchema(P, y);',
      ),
    ).toContain('function orvalParseStandardSchema');
  });

  it('keeps a call that follows a string literal containing a comment opener', () => {
    expect(
      getStandardSchemaHelper(
        "const re = '/api/**'; foo(orvalParseStandardSchema(Pets, x));\n/** doc */",
      ),
    ).toContain('function orvalParseStandardSchema');
  });

  it('ignores a longer identifier that ends in a helper name', () => {
    expect(getStandardSchemaHelper('myorvalParseStandardSchema(P, x)')).toBe(
      '',
    );
  });
});

describe('getStandardSchemaHelper output', () => {
  it('declares each helper once and types them without casts', () => {
    const helper = getStandardSchemaHelper('orvalParseStandardSchema(P, x)');
    expect(helper.match(/function orvalSafeParseStandardSchema/g)).toHaveLength(
      1,
    );
    expect(helper.match(/function orvalParseStandardSchema/g)).toHaveLength(1);
    expect(helper).not.toContain(' as ');
  });

  it('words the missing Standard Schema error for every library', () => {
    const helper = getStandardSchemaHelper('orvalParseStandardSchema(P, x)');
    expect(helper).toContain(
      'Schema does not implement Standard Schema (needs Zod 3.24+, Valibot 1+ or Effect 3.15+)',
    );
    expect(helper).not.toContain('Zod below');
  });
});

describe('standardSchema override merging', () => {
  it('keeps an explicit false and leaves an absent flag absent', () => {
    expect(
      normalizeRuntimeValidation({ strategy: 'throw', standardSchema: false }),
    ).toEqual({ enabled: true, strategy: 'throw', standardSchema: false });
    expect(normalizeRuntimeValidation({})).toEqual({
      enabled: true,
      strategy: 'throw',
    });
    expect(
      normalizeAngularRuntimeValidation({ standardSchema: false }),
    ).toEqual({
      enabled: true,
      strategy: 'throw',
      standardSchema: false,
      requestBodies: false,
    });
  });

  it('lets a tag override switch off a global true through mergeDeep', () => {
    const global = {
      runtimeValidation: normalizeRuntimeValidation({
        strategy: 'throw',
        standardSchema: true,
      }),
    };
    const tag = {
      runtimeValidation: normalizeRuntimeValidation({
        standardSchema: false,
      }),
    };

    expect(mergeDeep(global, tag).runtimeValidation.standardSchema).toBe(false);
  });

  it('inherits the global flag when the override does not mention it', () => {
    const global = {
      runtimeValidation: normalizeRuntimeValidation({ standardSchema: true }),
    };
    const tag = {
      runtimeValidation: normalizeRuntimeValidation({ strategy: 'both' }),
    };

    expect(mergeDeep(global, tag).runtimeValidation).toEqual({
      enabled: true,
      strategy: 'both',
      standardSchema: true,
    });
  });
});

describe('standard schema helper source', () => {
  const helper = getStandardSchemaHelper('orvalParseStandardSchema(P, x)');

  it('parses as .tsx, where arrow generics do not', () => {
    expect(parseTypeScript(helper, { jsx: true }).errors).toEqual([]);
  });

  it('handles the rejection of an unsupported async result', () => {
    expect(helper).toContain('result.then(undefined, () => {})');
  });

  it('uses no shadowable global type names', () => {
    expect(helper).not.toMatch(/\b(PropertyKey|ReadonlyArray|PromiseLike)\b/);
  });
});
