import type { OpenApiSchemaObject } from '@orval/core';
import { mergeRefinementImports } from '@orval/zod';
import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../../core/src/test-utils';
import {
  generateReusableSchemaSet,
  type GenerateReusableSchemaSetOptions,
  resolveSchemaName,
  resolveSchemaNames,
  rewriteReusableSchemas,
} from './reusable-schemas';

// Exists in the config/test module for TypeScript checking. The serializer
// re-emits this name as an import; it never invokes the function at generation.
const validateText = (value: unknown): boolean => typeof value === 'string';

const schemaExtension: NonNullable<
  GenerateReusableSchemaSetOptions['schemaExtension']
> = [
  {
    type: 'string',
    format: '',
    validatorsGenerator: () => ({
      callable: (value: unknown) => validateText(value),
      bindings: {
        $imports: ["import { validateText } from './validators';"],
      },
    }),
  },
];

describe('resolveSchemaName', () => {
  // Identifiers are always PascalCase (matching operation wrappers + TS model
  // types); `namingConvention` only affects file names, not identifiers.
  it('returns a PascalCase identifier regardless of namingConvention', () => {
    const camel = createTestContextSpec({
      output: { namingConvention: 'camelCase' as never },
    });
    expect(resolveSchemaName('#/components/schemas/Pet', camel)).toBe('Pet');
    expect(resolveSchemaName('#/components/schemas/Pet_Owner', camel)).toBe(
      'PetOwner',
    );

    const kebab = createTestContextSpec({
      output: { namingConvention: 'kebab-case' as never },
    });
    // kebab-case files, but the identifier is still a valid PascalCase symbol.
    expect(resolveSchemaName('#/components/schemas/pet_owner', kebab)).toBe(
      'PetOwner',
    );
  });
});

describe('resolveSchemaNames (conflict guard)', () => {
  const context = createTestContextSpec();

  it('returns a mapping of ref -> PascalCase identifier', () => {
    const result = resolveSchemaNames(
      ['#/components/schemas/Pet', '#/components/schemas/Owner'],
      context,
    );
    expect(result).toEqual(
      new Map([
        ['#/components/schemas/Pet', 'Pet'],
        ['#/components/schemas/Owner', 'Owner'],
      ]),
    );
  });

  it('throws when two refs collapse to the same identifier', () => {
    expect(() =>
      resolveSchemaNames(
        ['#/components/schemas/pet_owner', '#/components/schemas/PetOwner'],
        context,
      ),
    ).toThrow(/pet_owner.*PetOwner|PetOwner.*pet_owner/);
  });
});

describe('generateReusableSchemaSet', () => {
  it('produces one entry per reachable ref with sentinel-marked zod strings', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: {
                owner: { $ref: '#/components/schemas/Owner' },
              },
              required: ['owner'],
            },
            Owner: {
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
          },
        },
      },
    });

    const result = generateReusableSchemaSet(
      ['#/components/schemas/Pet', '#/components/schemas/Owner'],
      context,
      { strict: false, isZodV4: false },
    );

    expect(result).toHaveLength(2);

    const petEntry = result.find((e) => e.name === 'Pet');
    const ownerEntry = result.find((e) => e.name === 'Owner');
    expect(petEntry).toBeDefined();
    expect(ownerEntry).toBeDefined();

    expect(petEntry?.zod).toContain('__REF_Owner__');
    expect(petEntry?.usedRefs).toEqual(new Set(['Owner']));

    expect(ownerEntry?.zod).not.toContain('__REF_');
    expect(ownerEntry?.usedRefs).toEqual(new Set());
  });

  it('follows each ref to an untyped schema once', () => {
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    // Following each ref again would double the work on each of the levels.
    const levels = Object.fromEntries(
      Array.from({ length: 18 }, (_, index) => [
        `Level${index + 1}`,
        { anyOf: [ref(`Level${index}`), ref(`Level${index}`)] },
      ]),
    );
    const needsAssertion = (leaf: OpenApiSchemaObject) => {
      const context = createTestContextSpec({
        spec: {
          components: {
            schemas: {
              Level0: leaf,
              ...levels,
              Holder: {
                type: 'object',
                required: ['value'],
                properties: { value: ref('Level18') },
              },
            },
          },
        },
      });
      return generateReusableSchemaSet([ref('Holder').$ref], context, {
        strict: false,
        isZodV4: false,
      }).find(({ name }) => name === 'Holder')?.needsAssertion;
    };

    expect(needsAssertion({ type: 'string' })).toBeUndefined();
    expect(needsAssertion({ description: 'x' })).toBe(true);
  });

  it('forwards schemaExtension to component-schema validators for matching type and format', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: {
                nickname: { type: 'string' },
                age: { type: 'integer' },
              },
              required: ['nickname', 'age'],
            },
          },
        },
      },
    });
    const schemaExtension: NonNullable<
      GenerateReusableSchemaSetOptions['schemaExtension']
    > = [
      {
        type: 'string',
        format: '',
        validatorsGenerator: (schema) => {
          const prefix =
            schema.type === 'string' ? 'reusable-marker' : 'wrong-type-marker';
          return {
            callable: (value: unknown) =>
              typeof value === 'string' && value.startsWith(prefix),
            bindings: { prefix },
          };
        },
      },
    ];

    const [withExtension] = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: true, schemaExtension },
    );
    expect(withExtension.zod).toContain('reusable-marker');
    expect(withExtension.zod).toContain('const prefix = "reusable-marker";');
    expect(withExtension.zod).toContain('.refine(');
    expect(withExtension.zod).toContain('"age": zod.int()');

    const [withoutExtension] = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: true },
    );
    expect(withoutExtension.zod).not.toContain('reusable-marker');
    expect(withoutExtension.zod).not.toContain('const prefix =');
    expect(withoutExtension.zod).not.toContain('.refine(');
  });

  it('injects paramsMutator with location: "schema" at every leaf validator when configured', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                age: { type: 'integer' },
              },
              required: ['name', 'age'],
            },
          },
        },
      },
    });

    const paramsMutator = {
      name: 'zodParams',
      path: './zod-params',
      default: false,
      hasErrorType: false,
      errorTypeName: '',
      hasSecondArg: false,
      hasThirdArg: false,
      isHook: false,
    };

    const [entry] = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: false, paramsMutator },
    );

    // Component schemas have no owning operation, so operationId is empty.
    // The `'schema'` location lets user-side `zodParams` branch on it.
    expect(entry.zod).toContain(
      `zodParams({"operationId":"","location":"schema","schemaName":"Pet","fieldPath":["name"],"validator":"string"})`,
    );
    expect(entry.zod).toContain(
      `zod.number(zodParams({"operationId":"","location":"schema","schemaName":"Pet","fieldPath":["age"],"validator":"number"})).int(zodParams({"operationId":"","location":"schema","schemaName":"Pet","fieldPath":["age"],"validator":"int"}))`,
    );
  });

  it('emits no params injection when paramsMutator is not provided', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
          },
        },
      },
    });

    const [entry] = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: false },
    );

    expect(entry.zod).not.toContain('zodParams(');
  });

  it('emits .exactOptional() for optional properties when exactOptional is enabled (zod v4)', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                nickname: { type: 'string' },
              },
              required: ['name'],
            },
          },
        },
      },
    });

    const [withExact] = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: true, exactOptional: true },
    );
    expect(withExact.zod).toContain('"nickname": zod.string().exactOptional()');
    expect(withExact.zod).not.toContain('.optional()');

    const [withoutExact] = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: true },
    );
    expect(withoutExact.zod).toContain('"nickname": zod.string().optional()');
    expect(withoutExact.zod).not.toContain('.exactOptional()');
  });

  it('expands to the transitive closure of component-schema refs', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: {
                owner: { $ref: '#/components/schemas/Owner' },
              },
              required: ['owner'],
            },
            // Owner is reachable from Pet via $ref but NOT in the seed list.
            Owner: {
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
          },
        },
      },
    });

    const result = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: false },
    );

    // Owner must be in the result even though only Pet was seeded — the
    // orchestrator follows usedRefs to avoid dangling identifiers.
    expect(result.map((e) => e.name).toSorted()).toEqual(['Owner', 'Pet']);
  });
});

describe('rewriteReusableSchemas', () => {
  it('replaces sentinels with direct names for a DAG', () => {
    const entries = [
      {
        ref: '#/components/schemas/Pet',
        name: 'pet',
        zod: 'zod.object({ owner: __REF_owner__ })',
        consts: '',
        usedRefs: new Set(['owner']),
      },
      {
        ref: '#/components/schemas/Owner',
        name: 'owner',
        zod: 'zod.object({})',
        consts: '',
        usedRefs: new Set<string>(),
      },
    ];
    const result = rewriteReusableSchemas(entries);
    const pet = result.find((e) => e.name === 'pet');
    expect(pet?.zod).toBe('zod.object({ owner: owner })');
    // Topological order: owner emitted before pet.
    expect(result.map((e) => e.name)).toEqual(['owner', 'pet']);
    // Acyclic schemas are not flagged recursive.
    expect(result.every((e) => e.isRecursive !== true)).toBe(true);
  });

  it('wraps cycle edges in z.lazy(() => Name)', () => {
    const entries = [
      {
        ref: '#/components/schemas/A',
        name: 'a',
        zod: 'zod.object({ b: __REF_b__ })',
        consts: '',
        usedRefs: new Set(['b']),
      },
      {
        ref: '#/components/schemas/B',
        name: 'b',
        zod: 'zod.object({ a: __REF_a__ })',
        consts: '',
        usedRefs: new Set(['a']),
      },
    ];
    const result = rewriteReusableSchemas(entries);
    const a = result.find((e) => e.name === 'a');
    const b = result.find((e) => e.name === 'b');
    const lazyCount = [a?.zod, b?.zod].filter((s) =>
      s?.includes('zod.lazy'),
    ).length;
    expect(lazyCount).toBe(1);
    // Both members of the cycle are flagged recursive so the writer pins each
    // to `zod.ZodType<Name>` (the const-level fix for TS7022).
    expect(a?.isRecursive).toBe(true);
    expect(b?.isRecursive).toBe(true);
  });

  it('flags a schema whose cycle runs through an inlined ref', () => {
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            // `required` has `Leaf` inlined, so only the spec has the cycle.
            Tree: { required: ['next'], oneOf: [ref('Leaf')] },
            Leaf: { type: 'object', properties: { next: ref('Tree') } },
            // On a cycle of its own, which the tuple cuts off.
            Loop: {
              type: 'object',
              properties: {
                tree: ref('Tree'),
                step: { type: 'array', prefixItems: [ref('Loop')] },
              },
            },
          },
        },
      },
    });
    const flags = Object.fromEntries(
      rewriteReusableSchemas(
        generateReusableSchemaSet(
          ['Tree', 'Leaf', 'Loop'].map((name) => ref(name).$ref),
          context,
          { strict: false, isZodV4: true },
        ),
      ).map(({ name, isRecursive }) => [name, !!isRecursive]),
    );
    expect(flags).toEqual({ Tree: true, Leaf: true, Loop: false });
  });

  it('keeps the cycle of a schema that has an alias', () => {
    const entry = (name: string, usedRefs: string[], refCycle?: string[]) => ({
      name,
      ref: `#/components/schemas/${name}`,
      consts: '',
      zod: '',
      usedRefs: new Set(usedRefs),
      variant: 'classic' as const,
      refCycle,
    });
    const cycle = ['Tree', 'LeafDTO'];
    const flags = rewriteReusableSchemas(
      [
        entry('Tree', ['Tree'], cycle),
        entry('LeafDTO', ['Tree'], cycle),
        entry('LeafDto', ['Tree']),
      ],
      new Map([['LeafDto', 'LeafDTO']]),
    ).map(({ name, isRecursive }) => [name, isRecursive]);
    expect(Object.fromEntries(flags)).toMatchObject({ LeafDTO: true });
  });

  it.each(['oneOf', 'anyOf', 'allOf'])(
    'inlines a schema once if its own %s requires more of it',
    (separator) => {
      const ref = '#/components/schemas/Node';
      const context = createTestContextSpec({
        spec: {
          components: {
            schemas: {
              Node: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  next: { required: ['id'], [separator]: [{ $ref: ref }] },
                },
              },
            },
          },
        },
      });
      const [node] = rewriteReusableSchemas(
        generateReusableSchemaSet([ref], context, {
          strict: false,
          isZodV4: true,
        }),
      );
      expect(node.zod.replaceAll(/\s+/g, ' ')).toBe(
        'zod.object({ "id": zod.string().optional(), "next": zod.object({ "id": zod.string(), "next": zod.lazy(() => Node).optional() }).optional() })',
      );
      // The inner `next` leaves `id` optional, which the model does not.
      expect(node.needsAssertion).toBe(true);
    },
  );

  it('wraps self-loops in z.lazy', () => {
    const entries = [
      {
        ref: '#/components/schemas/Node',
        name: 'node',
        zod: 'zod.object({ child: __REF_node__ })',
        consts: '',
        usedRefs: new Set(['node']),
      },
    ];
    const result = rewriteReusableSchemas(entries);
    expect(result[0].zod).toBe('zod.object({ child: zod.lazy(() => node) })');
    // Self-loop ⇒ recursive; the writer annotates `const node: zod.ZodType<node>`.
    expect(result[0].isRecursive).toBe(true);
  });

  it('adds pure comments to zod mini lazy self-loops', () => {
    const entries = [
      {
        ref: '#/components/schemas/Node',
        name: 'node',
        zod: 'zod.object({ child: __REF_node__ })',
        consts: '',
        usedRefs: new Set(['node']),
        variant: 'mini' as const,
      },
    ];
    const result = rewriteReusableSchemas(entries);
    expect(result[0].zod).toBe(
      'zod.object({ child: /*#__PURE__*/ zod.lazy(() => node) })',
    );
  });
});

describe('generateReusableSchemaSet with $dynamicRef', () => {
  it('discovers transitive refs through $dynamicRef', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              $dynamicAnchor: 'Pet',
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
            Lizard: {
              type: 'object',
              properties: {
                friends: {
                  type: 'array',
                  items: { $dynamicRef: '#Pet' },
                },
              },
              required: ['friends'],
            },
          },
        },
      },
    });

    const result = generateReusableSchemaSet(
      ['#/components/schemas/Lizard'],
      context,
      { strict: false, isZodV4: false },
    );

    expect(result.map((e) => e.name).toSorted()).toEqual(['Lizard', 'Pet']);

    const lizard = result.find((e) => e.name === 'Lizard');
    expect(lizard?.zod).toContain('__REF_Pet__');
    expect(lizard?.usedRefs).toEqual(new Set(['Pet']));
  });

  it('handles self-referential $dynamicRef with z.lazy', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              $dynamicAnchor: 'Pet',
              type: 'object',
              properties: {
                name: { type: 'string' },
                playmates: {
                  type: 'array',
                  items: { $dynamicRef: '#Pet' },
                },
              },
              required: ['name'],
            },
          },
        },
      },
    });

    const entries = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: false },
    );

    expect(entries).toHaveLength(1);
    expect(entries[0].usedRefs).toEqual(new Set(['Pet']));

    const rewritten = rewriteReusableSchemas(entries);
    expect(rewritten[0].zod).toContain('zod.lazy(() => Pet)');
    expect(rewritten[0].isRecursive).toBe(true);
  });

  it('resolves $dynamicRef through the component local dynamic scope', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              $dynamicAnchor: 'Pet',
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
            Cat: {
              $dynamicAnchor: 'Pet',
              type: 'object',
              properties: {
                meow: { type: 'boolean' },
                playmates: {
                  type: 'array',
                  items: { $dynamicRef: '#Pet' },
                },
              },
              required: ['meow'],
            },
          },
        },
      },
    });

    const entries = generateReusableSchemaSet(
      ['#/components/schemas/Cat'],
      context,
      { strict: false, isZodV4: false },
    );

    expect(entries.map((e) => e.name)).toEqual(['Cat']);
    expect(entries[0].usedRefs).toEqual(new Set(['Cat']));

    const rewritten = rewriteReusableSchemas(entries);
    expect(rewritten[0].zod).toContain('zod.lazy(() => Cat)');
    expect(rewritten[0].zod).not.toContain('__REF_Pet__');
  });

  it('resolves $defs dynamic anchors in reusable schemas', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            User: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id'],
            },
            Container: {
              type: 'object',
              $defs: {
                itemType: {
                  $dynamicAnchor: 'itemType',
                  $ref: '#/components/schemas/User',
                },
              },
              properties: {
                items: {
                  type: 'array',
                  items: { $dynamicRef: '#itemType' },
                },
              },
              required: ['items'],
            },
          },
        },
      },
    });

    const entries = generateReusableSchemaSet(
      ['#/components/schemas/Container'],
      context,
      { strict: false, isZodV4: false },
    );

    expect(entries.map((e) => e.name).toSorted()).toEqual([
      'Container',
      'User',
    ]);
    expect(entries.find((e) => e.name === 'Container')?.usedRefs).toEqual(
      new Set(['User']),
    );
  });

  it('handles mutual $dynamicRef cycle between two schemas', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Dog: {
              $dynamicAnchor: 'Dog',
              type: 'object',
              properties: {
                name: { type: 'string' },
                friends: {
                  type: 'array',
                  items: { $dynamicRef: '#Cat' },
                },
              },
              required: ['name'],
            },
            Cat: {
              $dynamicAnchor: 'Cat',
              type: 'object',
              properties: {
                name: { type: 'string' },
                friends: {
                  type: 'array',
                  items: { $dynamicRef: '#Dog' },
                },
              },
              required: ['name'],
            },
          },
        },
      },
    });

    const entries = generateReusableSchemaSet(
      ['#/components/schemas/Dog'],
      context,
      { strict: false, isZodV4: false },
    );

    expect(entries.map((e) => e.name).toSorted()).toEqual(['Cat', 'Dog']);

    const rewritten = rewriteReusableSchemas(entries);
    const dog = rewritten.find((e) => e.name === 'Dog');
    const cat = rewritten.find((e) => e.name === 'Cat');

    expect(dog?.isRecursive).toBe(true);
    expect(cat?.isRecursive).toBe(true);

    const lazyCount = [dog?.zod, cat?.zod].filter((s) =>
      s?.includes('zod.lazy'),
    ).length;
    expect(lazyCount).toBe(1);
  });
});

describe('reusable schema refinement imports', () => {
  it('preserves and deduplicates imports from nested property refinements', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                nickname: { type: 'string' },
              },
              required: ['name', 'nickname'],
            },
          },
        },
      },
    });

    const [entry] = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: true, schemaExtension },
    );

    expect(entry.zod).toContain('validateText(value)');
    expect(entry.imports).toEqual([
      { name: 'validateText', importPath: './validators', values: true },
    ]);
  });

  it('retains each entry’s own imports after dependency rewriting', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: { owner: { $ref: '#/components/schemas/Owner' } },
              required: ['owner'],
            },
            Owner: { type: 'string' },
          },
        },
      },
    });

    const entries = generateReusableSchemaSet(
      ['#/components/schemas/Pet'],
      context,
      { strict: false, isZodV4: true, schemaExtension },
    );
    const rewritten = rewriteReusableSchemas(entries);

    expect(rewritten.find((entry) => entry.name === 'Pet')?.imports).toEqual(
      [],
    );
    expect(rewritten.find((entry) => entry.name === 'Owner')?.imports).toEqual([
      { name: 'validateText', importPath: './validators', values: true },
    ]);
    expect(
      mergeRefinementImports(rewritten.flatMap((entry) => entry.imports ?? [])),
    ).toHaveLength(1);
  });
});
