import {
  type ContextSpec,
  EnumGeneration,
  FormDataArrayHandling,
  type GeneratorImport,
  NamingConvention,
  OutputClient,
  OutputHttpClient,
  OutputMode,
  OutputMockType,
  PropertySortOrder,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import type { MockSchema, MockSchemaObject } from '../../types';
import { collectAllOfRequired } from './all-of-required';
import { combineSchemasMock } from './combine';

function createMockContext(): ContextSpec {
  return {
    target: 'test',
    workspace: 'test',
    spec: {
      openapi: '3.1.0',
      info: { title: 'Test', version: '1.0.0' },
      paths: {},
    },
    output: {
      target: '',
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      schemaFileExtension: '.ts',
      mode: OutputMode.SINGLE,
      mock: { indexMockFiles: false, inline: false, generators: [] },
      client: OutputClient.FETCH,
      httpClient: OutputHttpClient.FETCH,
      clean: false,
      skipIfUnchanged: false,
      docs: false,
      formatter: undefined,
      headers: false,
      indexFiles: false,
      allParamsOptional: false,
      urlEncodeParameters: false,
      unionAddMissingProperties: false,
      optionsParamRequired: false,
      propertySortOrder: PropertySortOrder.ALPHABETICAL,
      tagsSplitDeduplication: false,
      commonTypesFileName: 'common-types',
      factoryMethods: {
        functionNamePrefix: 'create',
        mode: 'single',
        outputDirectory: '',
        includeOptionalProperty: false,
      },
      override: {
        title: undefined,
        transformer: undefined,
        mutator: undefined,
        operations: {},
        tags: {},
        mock: undefined,
        contentType: undefined,
        header: false,
        formData: {
          disabled: false,
          arrayHandling: FormDataArrayHandling.SERIALIZE,
        },
        formUrlEncoded: false,
        paramsSerializer: undefined,
        paramsSerializerOptions: undefined,
        namingConvention: {},
        components: {
          schemas: { prefix: '', itemPrefix: '', suffix: '', itemSuffix: '' },
          responses: { prefix: '', suffix: '' },
          parameters: { prefix: '', suffix: '' },
          requestBodies: { prefix: '', suffix: '' },
        },
        hono: {
          handlerGenerationStrategy: 'smart',
          compositeRoute: '',
          validator: false,
          validatorOutputPath: '',
        },
        query: {
          useQuery: false,
          useSuspenseQuery: false,
          useMutation: false,
          useInfinite: false,
          useSuspenseInfiniteQuery: false,
          useInfiniteQueryParam: '',
          usePrefetch: false,
          useInvalidate: false,
          useSetQueryData: false,
          useGetQueryData: false,
          shouldExportMutatorHooks: false,
          shouldExportHttpClient: false,
          shouldExportKeys: false,
          shouldSplitQueryKey: false,
          useOperationIdAsQueryKey: false,
          signal: false,
          version: 5,
        },
        angular: {
          provideIn: 'root',
          client: 'httpClient',
          runtimeValidation: { enabled: false, strategy: 'throw' },
          queryObjectSerialization: 'spec',
          observeOverloads: true,
        },
        swr: {},
        zod: {
          version: 'auto',
          variant: 'classic',
          strict: {
            param: false,
            query: false,
            header: false,
            body: false,
            response: false,
          },
          generate: {
            param: false,
            query: false,
            header: false,
            body: false,
            response: false,
          },
          coerce: {
            param: false,
            query: false,
            header: false,
            body: false,
            response: false,
          },
          generateEachHttpStatus: false,
          useBrandedTypes: false,
          generateReusableSchemas: false,
          generateMeta: false,
          generateDiscriminatedUnion: false,
          generateXor: false,
          unsupported: 'warn',
          exactOptional: false,
          generateCompanionTypes: false,
          dateTimeOptions: {},
          timeOptions: { precision: 3 },
        },
        effect: {
          strict: {
            param: false,
            query: false,
            header: false,
            body: false,
            response: false,
          },
          generate: {
            param: false,
            query: false,
            header: false,
            body: false,
            response: false,
          },
          generateEachHttpStatus: false,
          useBrandedTypes: false,
          exactOptional: false,
          version: 'auto',
          generateReusableSchemas: false,
        },
        valibot: {
          strict: {
            param: false,
            query: false,
            header: false,
            body: false,
            response: false,
          },
          generate: {
            param: true,
            query: true,
            header: true,
            body: true,
            response: true,
          },
          exactOptional: false,
          generateReusableSchemas: false,
          unsupported: 'warn',
        },
        axios: {
          includeHttpResponseReturnType: false,
        },
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: false,
          serializeResponseHeaders: false,
          runtimeValidation: { enabled: false, strategy: 'throw' },
          useRuntimeFetcher: false,
          runtimeImplementationStyle: 'inline',
          runtimeOutputPath: '/test/runtime.ts',
          clientConfigOutputPath: '/test/client-config.ts',
        },
        enumGenerationType: EnumGeneration.UNION,
        jsDoc: {},
        requestOptions: true,
        splitByContentType: false,
        aliasCombinedTypes: false,
        includeSchemaInArguments: false,
        includeZodSchemaInArguments: false,
        mcp: { generateServer: true },
      },
    },
  };
}

describe('collectAllOfRequired', () => {
  // Two component schemas whose allOf entries reference each other directly.
  // The `seen` cycle guard in derefAllOfMember must terminate the traversal
  // while still collecting the required fields declared on each side.
  it('terminates on a direct mutual $ref cycle and collects both sides', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        A: {
          allOf: [
            { $ref: '#/components/schemas/B' },
            {
              type: 'object',
              required: ['aField'],
              properties: { aField: { type: 'string' } },
            },
          ],
        },
        B: {
          allOf: [
            { $ref: '#/components/schemas/A' },
            {
              type: 'object',
              required: ['bField'],
              properties: { bField: { type: 'string' } },
            },
          ],
        },
      },
    };

    const members: MockSchema[] = [
      { $ref: '#/components/schemas/B' },
      {
        name: 'inline',
        type: 'object',
        required: ['aField'],
        properties: { aField: { type: 'string' } },
      },
    ];

    let result: string[] = [];
    expect(() => {
      result = collectAllOfRequired(members, context);
    }).not.toThrow();

    expect(new Set(result)).toEqual(new Set(['aField', 'bField']));
  });

  // The cycle guard must be scoped to the traversal path, not shared across
  // sibling members: visiting a target inside one member's nested chain must
  // not consume it for a later DIRECT member. Here `Constraint` is first seen
  // nested under `Wrapper` (where the boundary filter rightly drops its
  // undeclared `id`), then referenced directly, where the direct-member
  // exemption must still collect `id`.
  it('collects a direct member also reachable through a nested chain', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Constraint: { required: ['id'] },
        Wrapper: { allOf: [{ $ref: '#/components/schemas/Constraint' }] },
      },
    };

    const members: MockSchema[] = [
      { $ref: '#/components/schemas/Wrapper' },
      { $ref: '#/components/schemas/Constraint' },
    ];

    expect(collectAllOfRequired(members, context)).toContain('id');
  });

  // A schema alias chain that loops back on itself must resolve to nothing
  // rather than recurse forever.
  it('terminates on a cyclic $ref alias chain', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        A: { $ref: '#/components/schemas/B' },
        B: { $ref: '#/components/schemas/A' },
      },
    };

    let result: string[] = [];
    expect(() => {
      result = collectAllOfRequired(
        [{ $ref: '#/components/schemas/A' }],
        context,
      );
    }).not.toThrow();

    expect(result).toEqual([]);
  });

  it('handles 9 mutually referencing allOf schemas without exponential blowup', () => {
    const context = createMockContext();
    const schemas: Record<string, unknown> = {};
    for (let i = 0; i < 9; i++) {
      schemas[`S${i}`] = {
        allOf: [
          ...Array.from({ length: 9 }, (_, j) => j)
            .filter((j) => j !== i)
            .map((j) => ({ $ref: `#/components/schemas/S${j}` })),
          {
            type: 'object',
            required: [`p${i}`],
            properties: { [`p${i}`]: { type: 'string' } },
          },
        ],
      };
    }
    context.spec.components = {
      schemas: schemas as NonNullable<
        typeof context.spec.components
      >['schemas'],
    };

    const result = collectAllOfRequired(
      [{ $ref: '#/components/schemas/S0' }],
      context,
    );
    expect(new Set(result)).toEqual(
      new Set(Array.from({ length: 9 }, (_, i) => `p${i}`)),
    );
  });

  it('handles an 18-layer diamond allOf DAG without exponential blowup', () => {
    const context = createMockContext();
    const schemas: Record<string, unknown> = {
      Leaf: {
        type: 'object',
        required: ['leaf'],
        properties: { leaf: { type: 'string' } },
      },
    };
    for (let layer = 18; layer >= 0; layer--) {
      const children =
        layer === 18
          ? [{ $ref: '#/components/schemas/Leaf' }]
          : [
              { $ref: `#/components/schemas/L${layer + 1}A` },
              { $ref: `#/components/schemas/L${layer + 1}B` },
            ];
      schemas[`L${layer}A`] = { allOf: children };
      schemas[`L${layer}B`] = { allOf: children };
    }
    context.spec.components = {
      schemas: schemas as NonNullable<
        typeof context.spec.components
      >['schemas'],
    };

    const result = collectAllOfRequired(
      [{ $ref: '#/components/schemas/L0A' }],
      context,
    );
    expect(result).toContain('leaf');
  });

  it('handles a 5000-node allOf chain without stack overflow', () => {
    const context = createMockContext();
    const schemas: Record<string, unknown> = {
      Leaf: {
        type: 'object',
        required: ['leaf'],
        properties: { leaf: { type: 'string' } },
      },
    };
    for (let i = 4999; i >= 0; i--) {
      const target = i === 4999 ? 'Leaf' : `N${i + 1}`;
      schemas[`N${i}`] = {
        allOf: [{ $ref: `#/components/schemas/${target}` }],
      };
    }
    context.spec.components = {
      schemas: schemas as NonNullable<
        typeof context.spec.components
      >['schemas'],
    };
    expect(
      collectAllOfRequired([{ $ref: '#/components/schemas/N0' }], context),
    ).toEqual(['leaf']);
  });

  it('ignores null and boolean members inside nested allOf arrays', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Wrapper: {
          allOf: [
            null as unknown as MockSchema,
            true,
            false,
            {
              type: 'object',
              required: ['id'],
              properties: { id: { type: 'string' } },
            },
          ],
        },
      },
    };

    expect(
      collectAllOfRequired([{ $ref: '#/components/schemas/Wrapper' }], context),
    ).toEqual(['id']);
  });

  it('collects required properties declared elsewhere in the same non-root cyclic SCC', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Entry: { allOf: [{ $ref: '#/components/schemas/A' }] },
        A: {
          properties: { x: { type: 'string' } },
          allOf: [{ $ref: '#/components/schemas/B' }],
        },
        B: { allOf: [{ $ref: '#/components/schemas/C' }] },
        C: {
          required: ['x'],
          allOf: [{ $ref: '#/components/schemas/A' }],
        },
      },
    };

    expect(
      collectAllOfRequired([{ $ref: '#/components/schemas/Entry' }], context),
    ).toEqual(['x']);
  });

  it('does not treat inherited Object.prototype keys as declared by a nested composition', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Wrapper: {
          properties: { id: { type: 'string' } },
          allOf: [{ required: ['toString'] }],
        },
      },
    };

    expect(
      collectAllOfRequired([{ $ref: '#/components/schemas/Wrapper' }], context),
    ).toEqual([]);
  });
});

describe('combineSchemasMock', () => {
  it('should combine allOf schemas with primitive values', () => {
    const item: MockSchemaObject = {
      name: 'User',
      allOf: [
        { type: 'object', properties: { name: { type: 'string' } } },
        { type: 'object', properties: { age: { type: 'integer' } } },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.value).toBeTruthy();
    expect(result.imports).toBeInstanceOf(Array);
    expect(result.name).toBe('User');
  });

  it('spreads a bounded dictionary member of allOf', () => {
    const item: MockSchemaObject = {
      name: 'Labels',
      allOf: [
        {
          type: 'object',
          additionalProperties: { type: 'string' },
          minProperties: 2,
          maxProperties: 2,
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    // A call expression is not an object member, so it is spread from a literal.
    expect(result.value).toBe(
      '{...{...Object.fromEntries(Array.from({ length: faker.number.int({min: 2, max: 2}) }, (_, i) => [`${faker.string.alphanumeric(5)}${i}`, faker.string.alpha()]))},}',
    );
  });

  it('should combine oneOf schemas', () => {
    const item: MockSchemaObject = {
      name: 'Response',
      oneOf: [
        {
          type: 'object',
          properties: { type: { type: 'string', enum: ['success'] } },
        },
        {
          type: 'object',
          properties: { type: { type: 'string', enum: ['error'] } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.value).toContain('faker.helpers.arrayElement');
  });

  it('should combine anyOf schemas', () => {
    const item: MockSchemaObject = {
      name: 'Config',
      anyOf: [
        { type: 'string' },
        { type: 'object', properties: { value: { type: 'string' } } },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'anyOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.name).toBe('Config');
  });

  it('emits a single null member when several anyOf branches only allow null', () => {
    const item: MockSchemaObject = {
      name: 'MaybeLabel',
      anyOf: [{ type: 'string' }, { enum: [null] }, { type: 'null' }],
    };

    const result = combineSchemasMock({
      item,
      separator: 'anyOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value.match(/\bnull\b/g)).toHaveLength(1);
  });

  // A nullable composed schema with its own `properties` used to resolve those
  // properties as a nullable object, so the whole `arrayElement([{...}, null])`
  // was pasted into the merged object literal and the mock did not parse.
  it('keeps a nullable allOf with own properties a valid expression', () => {
    const item: MockSchemaObject = {
      name: 'NullableItem',
      type: ['object', 'null'],
      properties: { id: { type: 'string' } },
      allOf: [{ required: ['id'] }],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement([{...{}, id: faker.string.alpha()}, null])',
    );
    expect(result.nullWrapped).toBe(true);
  });

  // A nullable allOf member resolved to a complete `arrayElement([{...}, null])`
  // expression and was pasted into the merged object literal without a
  // spread, so the mock did not parse. The intersection with a non-null
  // member is never null, so the member merges as its object shape.
  it('merges a nullable allOf member as its object shape', () => {
    const item: MockSchemaObject = {
      name: 'Item',
      allOf: [
        {
          type: 'object',
          required: ['a'],
          properties: { a: { type: 'string' } },
        },
        {
          type: ['object', 'null'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      '{...{a: faker.string.alpha()},...{b: faker.helpers.arrayElement([faker.number.float(), undefined])},}',
    );
    expect(result.nullWrapped).toBe(false);
  });

  // `allOf: [{ $ref: A, nullable: true }, { $ref: B }]` arrives with the first
  // member as `anyOf: [$ref, { type: 'null' }]`. Spreading its null branch
  // dropped the properties the `$ref` requires.
  it('merges an allOf member with a null branch as its non-null variant', () => {
    const item: MockSchemaObject = {
      name: 'Item',
      allOf: [
        {
          anyOf: [
            {
              type: 'object',
              required: ['a'],
              properties: { a: { type: 'string' } },
            },
            { type: 'null' },
          ],
        },
        {
          type: 'object',
          required: ['b'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      '{...{a: faker.string.alpha()},...{b: faker.number.float()},}',
    );
  });

  // The variant left after dropping the null branch can still admit null in
  // its type array. Kept as is, it resolved to an `arrayElement([{...}, null])`
  // pasted without a spread, the same parse error as a nullable member.
  it('narrows a nullable variant left after dropping the null branch', () => {
    const item: MockSchemaObject = {
      name: 'Item',
      allOf: [
        {
          anyOf: [
            {
              type: ['object', 'null'],
              required: ['a'],
              properties: { a: { type: 'string' } },
            },
            { type: 'null' },
          ],
        },
        {
          type: 'object',
          required: ['b'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      '{...{a: faker.string.alpha()},...{b: faker.number.float()},}',
    );
  });

  it('narrows a nullable union variant with no null branch', () => {
    const item: MockSchemaObject = {
      name: 'Item',
      allOf: [
        {
          anyOf: [
            {
              type: ['object', 'null'],
              required: ['a'],
              properties: { a: { type: 'string' } },
            },
            {
              type: 'object',
              required: ['c'],
              properties: { c: { type: 'boolean' } },
            },
          ],
        },
        {
          type: 'object',
          required: ['b'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      '{...faker.helpers.arrayElement([{a: faker.string.alpha()},{c: faker.datatype.boolean()},]),...{b: faker.number.float()},}',
    );
  });

  // Null matches both variants of the `oneOf`, so the `oneOf` rejects it and
  // the intersection is never null, even though the other member admits it.
  it('does not count a oneOf with two null-matching variants as nullable', () => {
    const item: MockSchemaObject = {
      name: 'Item',
      allOf: [
        {
          oneOf: [
            {
              type: ['object', 'null'],
              required: ['a'],
              properties: { a: { type: 'string' } },
            },
            { type: 'null' },
          ],
        },
        {
          type: ['object', 'null'],
          required: ['b'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      '{...{a: faker.string.alpha()},...{b: faker.number.float()},}',
    );
    expect(result.nullWrapped).toBe(false);
  });

  it('keeps the null branch once when every allOf member is nullable', () => {
    const item: MockSchemaObject = {
      name: 'Item',
      allOf: [
        {
          type: ['object', 'null'],
          required: ['a'],
          properties: { a: { type: 'string' } },
        },
        {
          type: ['object', 'null'],
          required: ['b'],
          properties: { b: { type: 'number' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement([{...{a: faker.string.alpha()},...{b: faker.number.float()},}, null])',
    );
    expect(result.nullWrapped).toBe(true);
  });

  it('keeps a nullable oneOf with own properties a valid expression', () => {
    const item: MockSchemaObject = {
      name: 'NullableVariant',
      type: ['object', 'null'],
      properties: { id: { type: 'string' } },
      oneOf: [
        {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
        },
        {
          type: 'object',
          properties: { b: { type: 'string' } },
          required: ['b'],
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement([{...faker.helpers.arrayElement([{a: faker.string.alpha()},{b: faker.string.alpha()},]), id: faker.helpers.arrayElement([faker.string.alpha(), undefined])}, null])',
    );
  });

  it('keeps the null branch when discriminator filtering removes the only own property', () => {
    const item: MockSchemaObject = {
      name: 'NullablePet',
      type: ['object', 'null'],
      properties: { petType: { type: 'string' } },
      discriminator: {
        propertyName: 'petType',
        mapping: {
          cat: '#/components/schemas/Cat',
          dog: '#/components/schemas/Dog',
        },
      },
      oneOf: [
        {
          type: 'object',
          properties: { petType: { type: 'string', enum: ['cat'] } },
          required: ['petType'],
        },
        {
          type: 'object',
          properties: { petType: { type: 'string', enum: ['dog'] } },
          required: ['petType'],
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      "faker.helpers.arrayElement([faker.helpers.arrayElement([{petType: faker.helpers.arrayElement(['cat'] as const)},{petType: faker.helpers.arrayElement(['dog'] as const)},]), null])",
    );
  });

  it('should skip already referenced properties in allOf', () => {
    const item: MockSchemaObject = {
      name: 'Extended',
      properties: { base: { type: 'string' } },
      allOf: [{ type: 'object', properties: { extra: { type: 'string' } } }],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: ['Extended'],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    // The combined included properties should contain the original property keys
    expect(result.includedProperties).toContain('base');
  });

  it('should handle empty combination arrays', () => {
    const item: MockSchemaObject = {
      name: 'Empty',
      allOf: [],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.value).toBeDefined();
  });

  it('should merge required fields from parent with child schema in allOf', () => {
    const item: MockSchemaObject = {
      name: 'Parent',
      required: ['parentField'],
      allOf: [
        {
          type: 'object',
          properties: { childField: { type: 'string' } },
          required: ['childField'],
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.includedProperties).toBeDefined();
  });

  it('should return undefined when the only oneOf variant is a circular reference', () => {
    const item: MockSchemaObject = {
      name: 'Test',
      oneOf: [{ $ref: '#/components/schemas/ExistingRef' }],
    };

    const result = combineSchemasMock({
      item,
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: ['ExistingRef'],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.value).toBe('undefined');
  });

  it('should collect imports from combined schemas', () => {
    const mockImports: GeneratorImport[] = [
      { name: 'TestType', default: false },
    ];

    const item: MockSchemaObject = {
      name: 'WithImports',
      allOf: [{ type: 'object', properties: { field: { type: 'string' } } }],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: mockImports,
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.imports).toBeInstanceOf(Array);
  });

  it('should handle nested allOf combinations', () => {
    const item: MockSchemaObject = {
      name: 'Nested',
      allOf: [
        {
          type: 'object',
          properties: {
            level1: { type: 'string' },
          },
        },
        {
          type: 'object',
          properties: {
            level2: { type: 'string' },
          },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.value).not.toBe('undefined');
  });

  it('should resolve allOf base schema even when base was seen in different branch', () => {
    const contextWithSchemas: ContextSpec = {
      ...createMockContext(),
      spec: {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
        components: {
          schemas: {
            Base: {
              type: 'object',
              required: ['id', 'name'],
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
              },
            },
          },
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'Cat',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/Base' },
        {
          type: 'object',
          properties: { meow: { type: 'boolean' } },
          required: ['meow'],
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: contextWithSchemas,
      imports: [],
      existingReferencedProperties: ['Response', 'Dog', 'Base', 'Shelter'],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.value).not.toBe('undefined');
    expect(result.value).toContain('id:');
    expect(result.value).toContain('name:');
    expect(result.value).toContain('meow:');
  });

  it('emits the scalar value when allOf wraps a primitive $ref with a description object', () => {
    const contextWithSchemas: ContextSpec = {
      ...createMockContext(),
      spec: {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
        components: {
          schemas: {
            OperationRef: {
              type: 'string',
              enum: ['form', 'function', 'question'],
            },
          },
        },
      },
    };
    contextWithSchemas.output.override.enumGenerationType = EnumGeneration.ENUM;

    // The no-ref-siblings idiom: description attached to a `$ref` via allOf.
    const item: MockSchemaObject = {
      name: 'operationRef',
      allOf: [
        { $ref: '#/components/schemas/OperationRef' },
        { description: 'Reference to the operation' },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: contextWithSchemas,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement(Object.values(OperationRef))',
    );
    expect(result.imports).toContainEqual(
      expect.objectContaining({ name: 'OperationRef', values: true }),
    );
  });

  it('treats a singleton object type array member as an object, not a scalar', () => {
    const item: MockSchemaObject = {
      name: 'item',
      allOf: [
        {
          type: ['object'],
          required: ['foo'],
          properties: { foo: { type: 'string' } },
        },
        {
          type: 'object',
          required: ['bar'],
          properties: { bar: { type: 'string' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      '{...{foo: faker.string.alpha()},...{bar: faker.string.alpha()},}',
    );
  });

  it('keeps a mixed object/string type array member on the scalar path', () => {
    const item: MockSchemaObject = {
      name: 'item',
      allOf: [
        { type: ['object', 'string'] },
        {
          type: 'object',
          required: ['bar'],
          properties: { bar: { type: 'string' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    // The union member resolves to a standalone value — it must not be
    // spread into the object literal.
    expect(result.value).not.toContain('...faker.helpers.arrayElement');
    expect(result.value).toBe(
      'faker.helpers.arrayElement([faker.string.alpha(),])',
    );
  });

  it('keeps the intersection null branch when selecting the scalar', () => {
    const item: MockSchemaObject = {
      name: 'item',
      allOf: [
        { type: ['string', 'null'] },
        {
          description: 'Nullable string',
          anyOf: [{ type: 'string' }, { type: 'null' }],
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toBe(
      'faker.helpers.arrayElement([faker.string.alpha(), null])',
    );
    // The value already carries its own null branch; the flag stops callers
    // from wrapping a second one.
    expect(result.nullWrapped).toBe(true);
  });

  it('should return undefined when the only oneOf variant points to a visited schema', () => {
    const item: MockSchemaObject = {
      name: 'Pet',
      oneOf: [{ $ref: '#/components/schemas/Cat' }],
    };

    const result = combineSchemasMock({
      item,
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: ['Cat'],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    expect(result.value).toBe('undefined');
  });

  // Regression test for #2155: when a `oneOf` schema declares a discriminator
  // with a mapping AND the discriminator property is also listed in the
  // parent's `properties`, the parent's free-choice enum must NOT be emitted
  // alongside the picked variant. Each variant already encodes a constrained
  // value for that property via `resolveDiscriminators`, so a trailing parent
  // assignment would statically override it and guarantee a mismatch.
  it('should not emit the discriminator property when oneOf has a discriminator mapping (#2155)', () => {
    const item: MockSchemaObject = {
      name: 'DiscriminatorTest',
      type: 'object',
      required: ['type'],
      properties: {
        type: { type: 'string', enum: ['item1', 'item2', 'item3'] },
      },
      discriminator: {
        propertyName: 'type',
        mapping: {
          item1: '#/components/schemas/Item1',
          item2: '#/components/schemas/Item2',
          item3: '#/components/schemas/Item3',
        },
      },
      oneOf: [
        {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['item1'] },
            property1: { type: 'string' },
          },
          required: ['type'],
        },
        {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['item2'] },
            property2: { type: 'string' },
          },
          required: ['type'],
        },
        {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['item3'] },
            property3: { type: 'string' },
          },
          required: ['type'],
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    // The picked variant carries the constrained discriminator value
    // (e.g. `type: 'item1'`); appending the parent's full enum after the
    // spread would overwrite it. Ensure the trailing override is gone.
    expect(result.value).not.toMatch(
      /faker\.helpers\.arrayElement\(\[\s*'item1'\s*,\s*'item2'\s*,\s*'item3'\s*\]/,
    );
  });

  // Regression test for #2081: a oneOf variant that points back to an
  // already-visited schema must be skipped, otherwise polymorphic recursion
  // (Base → Parent.oneOf → Derived → allOf [Base]) overflows the stack.
  it('should skip oneOf variants that reference already-visited schemas (#2081)', () => {
    const item: MockSchemaObject = {
      name: 'Parent',
      oneOf: [
        { $ref: '#/components/schemas/Derived1' },
        { $ref: '#/components/schemas/Derived2' },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context: createMockContext(),
      imports: [],
      // Derived1 already on the resolution stack — skip it, keep Derived2.
      existingReferencedProperties: ['Derived1'],
      splitMockImplementations: [],
    });

    expect(result).toBeDefined();
    // Derived1 should not appear because it's a circular reference here.
    expect(result.value).not.toContain('Derived1');
  });

  // Regression test: `required` fields declared on a `$ref`'d allOf base must
  // propagate to sibling override branches. `BaseError` requires `errorType`;
  // the override branch narrows its enum to a single value without re-listing
  // it in its own `required`. Treating it as optional there emits
  // `faker.helpers.arrayElement([..., undefined])`, which breaks assignability
  // to the generated intersection type (errorType stays required).
  it('unions required fields from $ref allOf members into sibling branches', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        BaseError: {
          type: 'object',
          required: ['errorType', 'message'],
          properties: {
            errorType: {
              type: 'string',
              enum: ['GENERIC_ERROR', 'VALIDATION_ERROR'],
            },
            message: { type: 'string' },
          },
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'ValidationError',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/BaseError' },
        {
          type: 'object',
          required: ['violations'],
          properties: {
            errorType: { type: 'string', enum: ['VALIDATION_ERROR'] },
            violations: { type: 'array', items: { type: 'string' } },
          },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toContain(
      "errorType: faker.helpers.arrayElement(['VALIDATION_ERROR'] as const)",
    );
    expect(result.value).not.toContain('undefined');
  });

  // Same propagation, one level deeper: the base is itself an `allOf` whose
  // required fields live on a nested `$ref` member. The union must be
  // collected recursively.
  it('unions required fields from nested allOf chains behind a $ref', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        RootError: {
          type: 'object',
          required: ['errorType'],
          properties: {
            errorType: {
              type: 'string',
              enum: ['GENERIC_ERROR', 'VALIDATION_ERROR'],
            },
          },
        },
        BaseError: {
          allOf: [{ $ref: '#/components/schemas/RootError' }],
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'ValidationError',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/BaseError' },
        {
          type: 'object',
          properties: {
            errorType: { type: 'string', enum: ['VALIDATION_ERROR'] },
          },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toContain(
      "errorType: faker.helpers.arrayElement(['VALIDATION_ERROR'] as const)",
    );
    expect(result.value).not.toContain('undefined');
  });

  // The required union must survive `$ref`-to-`$ref` alias chains: the model
  // side follows them (derefComponentSchema), so the mock must too or the
  // undefined branch re-appears behind a one-hop alias.
  it('unions required fields through $ref alias chains', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        BaseError: {
          type: 'object',
          required: ['errorType'],
          properties: {
            errorType: {
              type: 'string',
              enum: ['GENERIC_ERROR', 'VALIDATION_ERROR'],
            },
          },
        },
        BaseAlias: { $ref: '#/components/schemas/BaseError' },
      },
    };

    const item: MockSchemaObject = {
      name: 'ValidationError',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/BaseAlias' },
        {
          type: 'object',
          properties: {
            errorType: { type: 'string', enum: ['VALIDATION_ERROR'] },
          },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toContain(
      "errorType: faker.helpers.arrayElement(['VALIDATION_ERROR'] as const)",
    );
    expect(result.value).not.toContain('undefined');
  });

  // Narrowing via the composed schema's own sibling `properties` (declared
  // next to `allOf` instead of inside a member) is emitted last and wins the
  // spread merge, so it must receive the same required union.
  it('unions required fields into sibling properties declared next to allOf', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        BaseError: {
          type: 'object',
          required: ['errorType'],
          properties: {
            errorType: {
              type: 'string',
              enum: ['GENERIC_ERROR', 'VALIDATION_ERROR'],
            },
          },
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'ValidationError',
      isRef: true,
      allOf: [{ $ref: '#/components/schemas/BaseError' }],
      properties: {
        errorType: { type: 'string', enum: ['VALIDATION_ERROR'] },
      },
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toContain(
      "errorType: faker.helpers.arrayElement(['VALIDATION_ERROR'] as const)",
    );
    expect(result.value).not.toContain('undefined');
  });

  // A constraint-only member (`required` with no `type`/`properties`) makes
  // the listed properties required on the composition (#3750 on the model
  // side); the mock must agree and drop the undefined branch for them.
  it('applies required from constraint-only allOf members', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Item: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
          },
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'ItemDetail',
      isRef: true,
      allOf: [{ $ref: '#/components/schemas/Item' }, { required: ['id'] }],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    // `id` is required through the constraint-only member; `name` stays
    // optional (keeps its undefined branch).
    expect(result.value).toMatch(/id: faker\.string\.alpha/);
    expect(result.value).not.toMatch(
      /id: faker\.helpers\.arrayElement\(\[faker\.string\.alpha[^\]]*, undefined\]\)/,
    );
    expect(result.value).toMatch(
      /name: faker\.helpers\.arrayElement\(\[faker\.string\.alpha[^\]]*, undefined\]\)/,
    );
  });

  // Nested `required` names that the nested composition never declares must
  // NOT cross its boundary: the generated type keeps such a property optional,
  // and treating it as required here would flip the #910 cyclic-reference
  // guard from omission to `key: null` on a self-referential sibling,
  // emitting a mock the type rejects.
  it('does not propagate nested required names the nested composition never declares', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        NodeBase: {
          allOf: [
            {
              type: 'object',
              required: ['parent'],
              properties: { label: { type: 'string' } },
            },
          ],
        },
        Node: {
          allOf: [
            { $ref: '#/components/schemas/NodeBase' },
            {
              type: 'object',
              properties: { parent: { $ref: '#/components/schemas/Node' } },
            },
          ],
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'Node',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/NodeBase' },
        {
          type: 'object',
          properties: { parent: { $ref: '#/components/schemas/Node' } },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: ['Node'],
      splitMockImplementations: [],
    });

    // The cyclic `parent` property must be omitted (optional in the generated
    // type), not emitted as `parent: null`.
    expect(result.value).not.toContain('parent: null');
  });

  // With faker `schemas: true`, a $ref member normally delegates to its
  // shared `get<X>Mock()` factory. Delegation must be skipped when the
  // composition requires a property the factory emits as optional, including
  // when the target declares that property behind its OWN allOf chain
  // (overlay pattern): the factory only encodes the target's own optionality.
  it('skips factory delegation when the required union covers a property declared behind the target allOf', () => {
    const context = createMockContext();
    context.output.schemas = 'model';
    context.output.mock = {
      indexMockFiles: false,
      inline: false,
      generators: [{ type: OutputMockType.FAKER, schemas: true }],
    };
    context.spec.components = {
      schemas: {
        OverlayBase: {
          allOf: [
            {
              type: 'object',
              properties: {
                id: { type: 'string' },
                label: { type: 'string' },
              },
            },
          ],
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'OverlayDetail',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/OverlayBase' },
        { required: ['id'] },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    // The base must be inlined (not `...getOverlayBaseMock()`), with `id`
    // required and `label` still optional.
    expect(result.value).not.toContain('getOverlayBaseMock');
    expect(result.value).toMatch(/id: faker\.string\.alpha/);
    expect(result.value).not.toMatch(
      /id: faker\.helpers\.arrayElement\(\[faker\.string\.alpha[^\]]*, undefined\]\)/,
    );
    expect(result.value).toMatch(
      /label: faker\.helpers\.arrayElement\(\[faker\.string\.alpha[^\]]*, undefined\]\)/,
    );
  });

  // End-to-end shape for the path-scoped cycle guard: `Constraint` appears
  // both nested under `Wrapper` and as a direct member. The direct occurrence
  // must make `id` (declared optional on `Item`) required in the emission.
  it('applies required from a direct member also reachable through a nested chain', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Item: {
          type: 'object',
          properties: { id: { type: 'string' } },
        },
        Constraint: { required: ['id'] },
        Wrapper: { allOf: [{ $ref: '#/components/schemas/Constraint' }] },
      },
    };

    const item: MockSchemaObject = {
      name: 'Detail',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/Item' },
        { $ref: '#/components/schemas/Wrapper' },
        { $ref: '#/components/schemas/Constraint' },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toMatch(/id: faker\.string\.alpha/);
    expect(result.value).not.toContain('undefined');
  });

  // The union is one-directional per JSON Schema semantics: a property listed
  // in NO branch's `required` must stay optional in the mock.
  it('keeps properties optional when no allOf member requires them', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: {
          type: 'object',
          properties: {
            label: { type: 'string' },
          },
        },
      },
    };

    const item: MockSchemaObject = {
      name: 'Extended',
      isRef: true,
      allOf: [
        { $ref: '#/components/schemas/Base' },
        {
          type: 'object',
          properties: {
            label: { type: 'string', enum: ['EXTENDED'] },
          },
        },
      ],
    };

    const result = combineSchemasMock({
      item,
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toMatch(
      /label: faker\.helpers\.arrayElement\(\[faker\.helpers\.arrayElement\(\['EXTENDED'\] as const\), undefined\]\)/,
    );
  });

  // Regression test: a cycle made purely of top-level named schemas that
  // extend each other via `allOf` (`A: allOf[B]`, `B: allOf[A]`) used to
  // overflow the stack. Every hop has `item.isRef === true`, so the
  // `!item.isRef` guard never fired; the `existingReferencedAllOfRefs` chain
  // breaks the cycle instead.
  it('terminates on a mutual allOf cycle between top-level schemas', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        A: { allOf: [{ $ref: '#/components/schemas/B' }] },
        B: { allOf: [{ $ref: '#/components/schemas/A' }] },
      },
    };

    const item: MockSchemaObject = {
      name: 'A',
      isRef: true,
      allOf: [{ $ref: '#/components/schemas/B' }],
    };

    let result: ReturnType<typeof combineSchemasMock> | undefined;
    expect(() => {
      result = combineSchemasMock({
        item,
        separator: 'allOf',
        operationId: 'testOp',
        tags: ['test'],
        context,
        imports: [],
        // `A` is already on the resolution path (it is the schema being expanded).
        existingReferencedProperties: ['A'],
        splitMockImplementations: [],
      });
    }).not.toThrow();

    expect(result).toBeDefined();
  });

  // Regression test: a longer `allOf` inheritance chain that loops back
  // (`A: allOf[B]`, `B: allOf[C]`, `C: allOf[A]`) — mirrors the real-world
  // `System.Xml.Linq.*` hierarchy. Must terminate rather than overflow.
  it('terminates on a multi-hop allOf inheritance cycle', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        A: { allOf: [{ $ref: '#/components/schemas/B' }] },
        B: { allOf: [{ $ref: '#/components/schemas/C' }] },
        C: { allOf: [{ $ref: '#/components/schemas/A' }] },
      },
    };

    const item: MockSchemaObject = {
      name: 'A',
      isRef: true,
      allOf: [{ $ref: '#/components/schemas/B' }],
    };

    let result: ReturnType<typeof combineSchemasMock> | undefined;
    expect(() => {
      result = combineSchemasMock({
        item,
        separator: 'allOf',
        operationId: 'testOp',
        tags: ['test'],
        context,
        imports: [],
        existingReferencedProperties: ['A'],
        splitMockImplementations: [],
      });
    }).not.toThrow();

    expect(result).toBeDefined();
  });

  it('deduplicates an 18-layer diamond allOf DAG without stack overflow or exponential output', () => {
    const context = createMockContext();
    const schemas: Record<string, unknown> = {
      Leaf: {
        type: 'object',
        required: ['leaf'],
        properties: { leaf: { type: 'string' } },
      },
    };
    for (let layer = 18; layer >= 0; layer--) {
      const children =
        layer === 18
          ? [{ $ref: '#/components/schemas/Leaf' }]
          : [
              { $ref: `#/components/schemas/L${layer + 1}A` },
              { $ref: `#/components/schemas/L${layer + 1}B` },
            ];
      schemas[`L${layer}A`] = { allOf: children };
      schemas[`L${layer}B`] = { allOf: children };
    }
    context.spec.components = {
      schemas: schemas as NonNullable<
        typeof context.spec.components
      >['schemas'],
    };

    const result = combineSchemasMock({
      item: {
        name: 'L0a',
        isRef: true,
        allOf: [
          { $ref: '#/components/schemas/L1A' },
          { $ref: '#/components/schemas/L1B' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: ['L0a'],
      existingReferencedAllOfRefs: ['L0a'],
      splitMockImplementations: [],
    });

    expect(result.value.match(/leaf:/g)).toHaveLength(1);
    expect(result.value.length).toBeLessThan(200);
  });

  it('deduplicates 9 mutually referencing allOf schemas with all required properties intact', () => {
    const context = createMockContext();
    const schemas: Record<string, unknown> = {};
    for (let i = 0; i < 9; i++) {
      schemas[`S${i}`] = {
        allOf: [
          ...Array.from({ length: 9 }, (_, j) => j)
            .filter((j) => j !== i)
            .map((j) => ({ $ref: `#/components/schemas/S${j}` })),
          {
            type: 'object',
            required: [`p${i}`],
            properties: { [`p${i}`]: { type: 'string' } },
          },
        ],
      };
    }
    context.spec.components = {
      schemas: schemas as NonNullable<
        typeof context.spec.components
      >['schemas'],
    };

    const result = combineSchemasMock({
      item: {
        name: 'S0',
        isRef: true,
        allOf: (schemas.S0 as MockSchemaObject).allOf,
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: ['S0'],
      existingReferencedAllOfRefs: ['S0'],
      splitMockImplementations: [],
    });

    for (let i = 0; i < 9; i++) {
      expect(result.value).toContain(`p${i}: faker.string.alpha`);
    }
    expect(result.value.length).toBeLessThan(1000);
  });

  it('does not skip a $ref reused inside an object property or oneOf branch of an allOf', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        Holder: {
          type: 'object',
          required: ['nested'],
          properties: { nested: { $ref: '#/components/schemas/Base' } },
        },
        Variant: {
          oneOf: [{ $ref: '#/components/schemas/Base' }, { type: 'string' }],
        },
      },
    };

    const result = combineSchemasMock({
      item: {
        name: 'Composite',
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { $ref: '#/components/schemas/Holder' },
          { $ref: '#/components/schemas/Variant' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });

    expect(result.value).toContain('nested:');
    expect(
      result.value.match(/id: faker\.string\.alpha/g)?.length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('preserves last-member-wins spread precedence for allOf: [Sub, Base] and diamond [A, B]', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: {
          type: 'object',
          required: ['x'],
          properties: {
            x: { type: 'string', enum: ['fromBase'] },
            y: { type: 'string' },
          },
        },
        Sub: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            {
              type: 'object',
              properties: { x: { type: 'string', enum: ['fromSub'] } },
            },
          ],
        },
        A: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            {
              type: 'object',
              properties: { x: { type: 'string', enum: ['fromA'] } },
            },
          ],
        },
        B: {
          allOf: [{ $ref: '#/components/schemas/Base' }],
        },
      },
    };

    const subBase = combineSchemasMock({
      item: {
        name: 'SubBase',
        allOf: [
          { $ref: '#/components/schemas/Sub' },
          { $ref: '#/components/schemas/Base' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    expect(subBase.value).toContain('fromBase');
    expect(subBase.value.lastIndexOf('fromBase')).toBeGreaterThan(
      subBase.value.lastIndexOf('fromSub'),
    );
    expect(subBase.value).toContain('y:');

    const diamond = combineSchemasMock({
      item: {
        name: 'Diamond',
        allOf: [
          { $ref: '#/components/schemas/A' },
          { $ref: '#/components/schemas/B' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    expect(diamond.value).toContain('fromBase');
    expect(diamond.value.lastIndexOf('fromBase')).toBeGreaterThan(
      diamond.value.lastIndexOf('fromA'),
    );
    expect(diamond.value).toContain('y:');
  });

  it('preserves discriminator fields when a parent is expanded alongside its variant in either order', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Parent: {
          type: 'object',
          required: ['kind', 'shared'],
          properties: {
            kind: { type: 'string', enum: ['v', 'o'] },
            shared: { type: 'string' },
          },
          discriminator: {
            propertyName: 'kind',
            mapping: {
              v: '#/components/schemas/Variant',
              o: '#/components/schemas/Other',
            },
          },
          oneOf: [
            { $ref: '#/components/schemas/Variant' },
            { $ref: '#/components/schemas/Other' },
          ],
        },
        Variant: {
          allOf: [
            { $ref: '#/components/schemas/Parent' },
            {
              type: 'object',
              required: ['vField'],
              properties: { vField: { type: 'string' } },
            },
          ],
        },
        Other: {
          allOf: [
            { $ref: '#/components/schemas/Parent' },
            {
              type: 'object',
              required: ['oField'],
              properties: { oField: { type: 'string' } },
            },
          ],
        },
      },
    };

    const variantFirstSplit: string[] = [];
    const variantFirst = combineSchemasMock({
      item: {
        name: 'VariantFirst',
        allOf: [
          { $ref: '#/components/schemas/Variant' },
          { $ref: '#/components/schemas/Parent' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: variantFirstSplit,
    });
    expect(variantFirst.value).toContain('getTestOpResponseVariantMock');
    expect(variantFirst.value).toContain('getTestOpResponseOtherMock');
    expect(variantFirst.value).toContain('shared:');
    expect(variantFirst.value).toContain('vField:');
    expect(variantFirstSplit.length).toBeGreaterThanOrEqual(2);

    const parentFirstSplit: string[] = [];
    const parentFirst = combineSchemasMock({
      item: {
        name: 'ParentFirst',
        allOf: [
          { $ref: '#/components/schemas/Parent' },
          { $ref: '#/components/schemas/Variant' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: parentFirstSplit,
    });
    expect(parentFirst.value).toContain('getTestOpResponseVariantMock');
    expect(parentFirst.value).toContain('getTestOpResponseOtherMock');
    expect(parentFirst.value).toContain('shared:');
    expect(parentFirst.value).toContain('vField:');
    expect(parentFirstSplit.length).toBeGreaterThanOrEqual(2);
  });

  it('does not reuse a Base expansion tainted by an enclosing recursive property guard', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: {
          type: 'object',
          properties: {
            refToB: { $ref: '#/components/schemas/B' },
            label: { type: 'string' },
          },
        },
        B: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            {
              type: 'object',
              required: ['bField'],
              properties: { bField: { type: 'string' } },
            },
          ],
        },
      },
    };

    const result = combineSchemasMock({
      item: {
        name: 'Root',
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { $ref: '#/components/schemas/B' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    expect(result.value).toContain('refToB:');
    expect(result.value).toContain('bField:');
  });

  it('does not reuse a nullable Base expansion tainted by an enclosing recursive property guard', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: {
          type: ['object', 'null'],
          properties: {
            refToB: { $ref: '#/components/schemas/B' },
            label: { type: 'string' },
          },
        },
        B: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            {
              type: 'object',
              required: ['bField'],
              properties: { bField: { type: 'string' } },
            },
          ],
        },
      },
    };

    const result = combineSchemasMock({
      item: {
        name: 'Root',
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { $ref: '#/components/schemas/B' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    expect(result.value).toContain('refToB:');
    expect(result.value).toContain('bField:');
  });

  it('isolates seen entries inside a nullable nested allOf composition', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        N: {
          type: ['object', 'null'],
          properties: { n: { type: 'string' } },
          allOf: [{ $ref: '#/components/schemas/Base' }],
        },
      },
    };

    const result = combineSchemasMock({
      item: {
        name: 'Root',
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { $ref: '#/components/schemas/N' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    // Base must still be emitted unconditionally before the nullable wrapper spread.
    expect(result.value).toMatch(
      /^\{\.\.\.\{id:\s*faker\.string\.alpha\(\)\},/,
    );
  });

  it('isolates seen entries when an allOf member is narrowed from nullable', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        N: {
          allOf: [
            {
              type: ['object', 'null'],
              properties: { n: { type: 'string' } },
              allOf: [{ $ref: '#/components/schemas/Base' }],
            },
          ],
        },
      },
    };

    const result = combineSchemasMock({
      item: {
        name: 'Root',
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { $ref: '#/components/schemas/N' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    expect(result.value).toMatch(
      /^\{\.\.\.\{id:\s*faker\.string\.alpha\(\)\},/,
    );
  });

  it('does not record scalar references as object-merge duplicates in allOf', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Base: { type: 'string' },
        Wrapper: {
          allOf: [{ $ref: '#/components/schemas/Base' }],
        },
      },
    };

    const result = combineSchemasMock({
      item: {
        name: 'Root',
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { $ref: '#/components/schemas/Wrapper' },
        ],
      },
      separator: 'allOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    expect(result.value).toBe('faker.string.alpha()');
  });
});

describe('combineSchemasMock (required next to a union)', () => {
  it.each(['oneOf', 'anyOf'] as const)(
    'always mocks a key that the parent of a %s requires',
    (separator) => {
      const context = createMockContext();
      context.spec.components = {
        schemas: {
          Email: { type: 'object', properties: { id: { type: 'string' } } },
        },
      };
      const splitMockImplementations: string[] = [];
      const { value } = combineSchemasMock({
        item: {
          name: 'Contact',
          required: ['id'],
          [separator]: [
            { $ref: '#/components/schemas/Email' },
            { type: 'object', properties: { id: { type: 'number' } } },
          ],
        },
        separator,
        operationId: 'testOp',
        tags: ['test'],
        context,
        imports: [],
        existingReferencedProperties: [],
        splitMockImplementations,
      });
      expect(value).toContain('id: faker.string');
      expect(value).toContain('id: faker.number');
      expect(value).not.toContain('undefined');
      // A shared helper would leave the key optional.
      expect(splitMockImplementations).toEqual([]);
    },
  );

  it('always mocks the key in a union that a member extends', () => {
    const context = createMockContext();
    context.spec.components = {
      schemas: {
        Email: { type: 'object', properties: { id: { type: 'string' } } },
        Named: {
          allOf: [
            { oneOf: [{ $ref: '#/components/schemas/Email' }] },
            { type: 'object', properties: { name: { type: 'string' } } },
          ],
        },
      },
    };
    const splitMockImplementations: string[] = [];
    const { value } = combineSchemasMock({
      item: {
        name: 'Contact',
        required: ['id'],
        oneOf: [{ $ref: '#/components/schemas/Named' }],
      },
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations,
    });
    expect(value).toContain('id: faker.string');
    expect(splitMockImplementations).toEqual([]);
  });

  it('does not use the factory of an alias that leaves the key optional', () => {
    const context = createMockContext();
    context.output.schemas = 'model';
    context.output.mock = {
      indexMockFiles: false,
      inline: false,
      generators: [{ type: OutputMockType.FAKER, schemas: true }],
    };
    context.spec.components = {
      schemas: {
        Email: { type: 'object', properties: { id: { type: 'string' } } },
        Alias: { $ref: '#/components/schemas/Email' },
      },
    };
    const { value } = combineSchemasMock({
      item: {
        name: 'Contact',
        required: ['id'],
        oneOf: [{ $ref: '#/components/schemas/Alias' }],
      },
      separator: 'oneOf',
      operationId: 'testOp',
      tags: ['test'],
      context,
      imports: [],
      existingReferencedProperties: [],
      splitMockImplementations: [],
    });
    expect(value).toContain('id: faker.string');
    expect(value).not.toContain('getAliasMock');
  });
});
