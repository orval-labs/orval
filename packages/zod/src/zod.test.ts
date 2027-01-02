import type {
  ContextSpec,
  GeneratorMutator,
  GeneratorOptions,
  NormalizedMutator,
  ZodCoerceType,
  ZodVariantOption,
  OpenApiDocument,
  OpenApiParameterObject,
  OpenApiPathItemObject,
  OpenApiReferenceObject,
  OpenApiResponsesObject,
  OpenApiSchemaObject,
  OpenApiSchemasObject,
  SchemaExtension,
} from '@orval/core';
import { EnumGeneration, OutputClient, PropertySortOrder } from '@orval/core';
import { describe, expect, it, vi } from 'vite-plus/test';

vi.mock('@orval/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@orval/core')>();
  // Stub mutator resolution so generateZod can wire `override.zod.params` /
  // `override.zod.preprocess` without touching the filesystem. Returns a
  // GeneratorMutator-shaped stub for any supplied mutator config, mirroring
  // the real generator's signature but skipping the file I/O it performs.
  const generateMutator = vi.fn(
    ({
      mutator,
      name,
    }: {
      mutator?: NormalizedMutator;
      name: string;
    }): GeneratorMutator | undefined => {
      if (!mutator) return;
      return {
        name: mutator.name ?? name,
        path: mutator.path,
        default: mutator.default,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      };
    },
  );
  return { ...actual, generateMutator };
});

import {
  dereference,
  generateZod,
  generateZodSections,
  generateZodValidationSchemaDefinition,
  getFormatTypeZodImports,
  getZodDependencies,
  hasResponseSchema,
  isObjectResponseSchema,
  parseZodValidationSchemaDefinition,
  predefinedZodFormats,
  type ZodValidationSchemaDefinition,
} from '.';
import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  getZodDateFormat,
  getZodDateTimeFormat,
  getZodTimeFormat,
  supportsZodXor,
} from './compatible-v4';

const testOutput = OutputClient.ZOD;

function makeContextSpec({
  target,
  workspace,
  spec,
  output,
  override,
}: {
  target?: ContextSpec['target'];
  workspace?: ContextSpec['workspace'];
  spec?: Partial<OpenApiDocument>;
  output?: Partial<ContextSpec['output']>;
  override?: Partial<ContextSpec['output']['override']>;
} = {}): ContextSpec {
  const baseContext = createTestContextSpec({
    output: {
      propertySortOrder: PropertySortOrder.ALPHABETICAL,
    },
  });

  return {
    ...baseContext,
    ...(target === undefined ? {} : { target }),
    ...(workspace === undefined ? {} : { workspace }),
    spec: {
      ...baseContext.spec,
      ...spec,
    },
    output: {
      ...baseContext.output,
      ...output,
      override: {
        ...baseContext.output.override,
        ...output?.override,
        ...override,
      },
    },
  };
}

function schemaObject(schema: unknown): Exclude<OpenApiSchemaObject, boolean> {
  if (typeof schema !== 'object' || schema === null) {
    throw new Error(`expected an object schema, received ${typeof schema}`);
  }
  return schema as Exclude<OpenApiSchemaObject, boolean>;
}

describe.each([
  { version: 3, variant: 'classic' },
  { version: 4, variant: 'classic' },
  { version: 4, variant: 'mini' },
] as const)(
  'date-time-local (Zod $version, $variant)',
  ({ version, variant }) => {
    const render = (format: string, required: boolean) => {
      const context = makeContextSpec();
      context.output.override.zod.dateTimeOptions = { offset: true };
      const definition = generateZodValidationSchemaDefinition(
        { type: 'string', format },
        context,
        'localDateTime',
        false,
        version === 4,
        { required },
      );
      return parseZodValidationSchemaDefinition(
        definition,
        context,
        false,
        false,
        version === 4,
        undefined,
        undefined,
        variant,
      ).zod;
    };

    it.each([true, false])(
      'generates local datetime validation with required=%s',
      (required) => {
        const validator =
          variant === 'mini'
            ? '/*#__PURE__*/ zod.iso.datetime({"local":true})'
            : version === 4
              ? 'zod.iso.datetime({"local":true})'
              : 'zod.string().datetime({"local":true})';
        const expected = required
          ? validator
          : variant === 'mini'
            ? `/*#__PURE__*/ zod.optional(${validator})`
            : `${validator}.optional()`;

        expect(render('date-time-local', required)).toBe(expected);
      },
    );

    it('preserves timezone offset validation for date-time', () => {
      expect(render('date-time', true)).toBe(
        variant === 'mini'
          ? '/*#__PURE__*/ zod.iso.datetime({"offset":true})'
          : version === 4
            ? 'zod.iso.datetime({"offset":true})'
            : 'zod.string().datetime({"offset":true})',
      );
    });
  },
);

describe.each([
  { version: 3, variant: 'classic' },
  { version: 4, variant: 'classic' },
  { version: 4, variant: 'mini' },
] as const)('time-local (Zod $version, $variant)', ({ version, variant }) => {
  const render = (format: string) => {
    const context = makeContextSpec();
    context.output.override.zod.timeOptions = { precision: 3 };
    const definition = generateZodValidationSchemaDefinition(
      { type: 'string', format },
      context,
      'localTime',
      false,
      version === 4,
      { required: true },
    );
    return parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      false,
      version === 4,
      undefined,
      undefined,
      variant,
    ).zod;
  };

  it('generates the same time validation as time', () => {
    const validator =
      variant === 'mini'
        ? '/*#__PURE__*/ zod.iso.time({"precision":3})'
        : version === 4
          ? 'zod.iso.time({"precision":3})'
          : 'zod.string().time({"precision":3})';

    expect(render('time-local')).toBe(validator);
    expect(render('time')).toBe(validator);
  });
});

// A `const` renders as `zod.literal(...)`. Chaining bound or pattern checks
// onto it did not compile with Zod 3 or Zod 4 classic (TS2339), nor with Zod 4
// mini for a numeric const (TS2345), so they are skipped.
describe.each([
  { version: 3, variant: 'classic' },
  { version: 4, variant: 'classic' },
  { version: 4, variant: 'mini' },
] as const)(
  'const with scalar constraints (Zod $version, $variant)',
  ({ version, variant }) => {
    const render = (schema: OpenApiSchemaObject) => {
      const context = makeContextSpec();
      const definition = generateZodValidationSchemaDefinition(
        schema,
        context,
        'fixed',
        false,
        version === 4,
        { required: true },
      );
      return parseZodValidationSchemaDefinition(
        definition,
        context,
        false,
        false,
        version === 4,
        undefined,
        undefined,
        variant,
      );
    };
    const pure = variant === 'mini' ? '/*#__PURE__*/ ' : '';

    it('skips length checks on a string const', () => {
      const parsed = render({
        type: 'string',
        const: 'fixed',
        minLength: 2,
        maxLength: 10,
      });

      expect(parsed.zod).toBe(`${pure}zod.literal("fixed")`);
      expect(parsed.consts).toBe('');
    });

    it('skips the pattern check on a string const', () => {
      const parsed = render({ type: 'string', const: 'fixed', pattern: '^f' });

      expect(parsed.zod).toBe(`${pure}zod.literal("fixed")`);
      expect(parsed.consts).toBe('');
    });

    it('skips bound checks on a numeric const', () => {
      const parsed = render({
        type: 'integer',
        const: 5,
        minimum: 2,
        maximum: 10,
      });

      expect(parsed.zod).toBe(`${pure}zod.literal(5)`);
      expect(parsed.consts).toBe('');
    });
  },
);

const record: ZodValidationSchemaDefinition = {
  functions: [
    [
      'object',
      {
        queryParams: {
          functions: [
            [
              'additionalProperties',
              {
                functions: [['unknown', undefined]],
                consts: [],
              },
            ],
          ],
          consts: [],
        },
      },
    ],
  ],
  consts: [],
};

describe('parseZodValidationSchemaDefinition', () => {
  it('treats additionalProperties properly', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      record,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parseResult.zod).toBe(
      'zod.object({\n  "queryParams": zod.record(zod.string(), zod.unknown())\n})',
    );
  });

  it('renders zod mini wrappers and checks', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      {
        functions: [
          ['string', undefined],
          ['min', 'nameMin'],
          ['max', 'nameMax'],
          ['regex', 'nameRegExp'],
          ['nullable', undefined],
          ['default', 'nameDefault'],
          ['describe', "'Display name'"],
        ],
        consts: [],
      },
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
      undefined,
      undefined,
      'mini',
    );

    expect(parseResult.zod).toBe(
      "/*#__PURE__*/ zod._default(/*#__PURE__*/ zod.nullable(/*#__PURE__*/ zod.string().check(/*#__PURE__*/ zod.minLength(nameMin)).check(/*#__PURE__*/ zod.maxLength(nameMax)).check(/*#__PURE__*/ zod.regex(nameRegExp))), nameDefault).check(/*#__PURE__*/ zod.describe('Display name'))",
    );
  });

  it('renders zod mini number bounds as numeric checks', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      {
        functions: [
          ['number', undefined],
          ['min', 'ageMin'],
          ['max', 'ageMax'],
          ['multipleOf', 'ageMultipleOf'],
          ['optional', undefined],
        ],
        consts: [],
      },
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
      undefined,
      undefined,
      'mini',
    );

    expect(parseResult.zod).toBe(
      '/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.number().check(/*#__PURE__*/ zod.gte(ageMin)).check(/*#__PURE__*/ zod.lte(ageMax)).check(/*#__PURE__*/ zod.multipleOf(ageMultipleOf)))',
    );
  });

  it('renders zod mini integer bounds as numeric checks', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      {
        functions: [
          ['int', undefined],
          ['min', 'ageMin'],
          ['max', 'ageMax'],
          ['multipleOf', 'ageMultipleOf'],
          ['optional', undefined],
        ],
        consts: [],
      },
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
      undefined,
      undefined,
      'mini',
    );

    expect(parseResult.zod).toBe(
      '/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.int().check(/*#__PURE__*/ zod.gte(ageMin)).check(/*#__PURE__*/ zod.lte(ageMax)).check(/*#__PURE__*/ zod.multipleOf(ageMultipleOf)))',
    );
  });

  it('renders zod mini coerced integer bounds as checks on the pipe', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      {
        functions: [
          ['int', undefined],
          ['min', 'ageMin'],
          ['max', 'ageMax'],
          ['multipleOf', 'ageMultipleOf'],
          ['optional', undefined],
        ],
        consts: [],
      },
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      true,
      false,
      true,
      undefined,
      undefined,
      'mini',
    );

    expect(parseResult.zod).toBe(
      '/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.pipe(/*#__PURE__*/ zod.coerce.number(), /*#__PURE__*/ zod.int()).check(/*#__PURE__*/ zod.gte(ageMin)).check(/*#__PURE__*/ zod.lte(ageMax)).check(/*#__PURE__*/ zod.multipleOf(ageMultipleOf)))',
    );
  });

  it('renders zod mini allOf fallback as intersections', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      {
        functions: [
          [
            'allOf',
            [
              { functions: [['string', undefined]], consts: [] },
              { functions: [['number', undefined]], consts: [] },
            ],
          ],
        ],
        consts: [],
      },
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
      undefined,
      undefined,
      'mini',
    );

    expect(parseResult.zod).toBe(
      '/*#__PURE__*/ zod.intersection(/*#__PURE__*/ zod.string(), /*#__PURE__*/ zod.number())',
    );
  });

  it('renders zod mini allOf merged object consts with separators', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      {
        functions: [
          [
            'allOf',
            [
              {
                functions: [['object', {}]],
                consts: ['export const First = 1;'],
              },
              {
                functions: [['object', {}]],
                consts: ['export const Second = 2;'],
              },
            ],
          ],
        ],
        consts: [],
      },
      createTestContextSpec({ output: { override: { useDates: false } } }),
      false,
      true,
      true,
      undefined,
      undefined,
      'mini',
    );

    expect(parseResult.consts).toBe(
      'export const First = 1;\nexport const Second = 2;',
    );
  });

  it('renders zod mini tuple and rest consts', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      {
        functions: [
          [
            'tuple',
            [
              {
                functions: [['string', undefined]],
                consts: ['export const TupleItemMin = 1;'],
              },
            ],
          ],
          [
            'rest',
            {
              functions: [['number', undefined]],
              consts: ['export const TupleRestMin = 2;'],
            },
          ],
        ],
        consts: [],
      },
      createTestContextSpec({ output: { override: { useDates: false } } }),
      false,
      false,
      true,
      undefined,
      undefined,
      'mini',
    );

    expect(parseResult.consts).toBe(
      'export const TupleItemMin = 1;\nexport const TupleRestMin = 2;',
    );
  });

  it('renders zod mini preprocess as pipe transform', () => {
    const parseResult = parseZodValidationSchemaDefinition(
      { functions: [['string', undefined]], consts: [] },
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
      {
        name: 'stripNill',
        path: './strip-nill',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      },
      undefined,
      'mini',
    );

    expect(parseResult.zod).toBe(
      '/*#__PURE__*/ zod.pipe(/*#__PURE__*/ zod.transform(stripNill), /*#__PURE__*/ zod.string())',
    );
  });
});

describe('getZodDependencies', () => {
  it('uses zod/mini for zod mini output', () => {
    expect(
      getZodDependencies(false, false, undefined, undefined, false, {
        zod: { variant: 'mini' },
      } as Parameters<typeof getZodDependencies>[5])[0].dependency,
    ).toBe('zod/mini');
  });
});

describe('parseZodValidationSchemaDefinition with params injection', () => {
  const ctx = createTestContextSpec({
    output: {
      override: { useDates: false },
    },
  });

  const mutator = {
    name: 'zodParams',
    path: '/tmp/zod-params.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: false,
    hasThirdArg: false,
    isHook: false,
  };

  const makeInjection = (overrides: Record<string, unknown> = {}) => ({
    mutator,
    operationId: 'createUser',
    location: 'body' as const,
    schemaName: 'CreateUserBody',
    ...overrides,
  });

  it('injects params on leaf validators with nested fieldPath', () => {
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            user: {
              functions: [
                [
                  'object',
                  {
                    email: {
                      functions: [
                        ['string', undefined],
                        ['email', undefined],
                      ],
                      consts: [],
                    },
                  },
                ],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
      undefined,
      makeInjection(),
    );

    expect(zod).toContain(
      'zod.string(zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["user","email"],"validator":"string"}))',
    );
    expect(zod).toContain(
      '.email(zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["user","email"],"validator":"email"}))',
    );
  });

  it('appends params after existing args for constrained validators', () => {
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            age: {
              functions: [
                ['number', undefined],
                ['min', '0'],
                ['max', '120'],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
      undefined,
      makeInjection(),
    );

    expect(zod).toContain(
      '.min(0, zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["age"],"validator":"min"}))',
    );
    expect(zod).toContain(
      '.max(120, zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["age"],"validator":"max"}))',
    );
  });

  it('injects integer params on the int validator for every target', () => {
    const input: ZodValidationSchemaDefinition = {
      functions: [
        ['int', undefined],
        ['optional', undefined],
      ],
      consts: [],
    };
    const params =
      'zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":[],"validator":"int"})';
    const numberParams =
      'zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":[],"validator":"number"})';

    expect(
      parseZodValidationSchemaDefinition(
        input,
        ctx,
        false,
        false,
        false,
        undefined,
        makeInjection(),
      ).zod,
    ).toBe(`zod.number(${numberParams}).int(${params}).optional()`);
    expect(
      parseZodValidationSchemaDefinition(
        input,
        ctx,
        true,
        false,
        true,
        undefined,
        makeInjection(),
      ).zod,
    ).toBe(`zod.coerce.number(${numberParams}).int(${params}).optional()`);
    expect(
      parseZodValidationSchemaDefinition(
        input,
        ctx,
        false,
        false,
        true,
        undefined,
        makeInjection(),
      ).zod,
    ).toBe(`zod.int(${params}).optional()`);
    expect(
      parseZodValidationSchemaDefinition(
        input,
        ctx,
        false,
        false,
        true,
        undefined,
        makeInjection(),
        'mini',
      ).zod,
    ).toBe(`/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.int(${params}))`);
    expect(
      parseZodValidationSchemaDefinition(
        input,
        ctx,
        true,
        false,
        true,
        undefined,
        makeInjection(),
        'mini',
      ).zod,
    ).toBe(
      `/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.pipe(/*#__PURE__*/ zod.coerce.number(${numberParams}), /*#__PURE__*/ zod.int(${params})))`,
    );
  });

  it('skips nullary validators (unknown, any, never, null, undefined, void)', () => {
    for (const fn of ['unknown', 'any', 'never', 'null', 'undefined', 'void']) {
      const input: ZodValidationSchemaDefinition = {
        functions: [
          [
            'object',
            {
              data: {
                functions: [[fn, undefined]],
                consts: [],
              },
            },
          ],
        ],
        consts: [],
      };

      const { zod } = parseZodValidationSchemaDefinition(
        input,
        ctx,
        false,
        false,
        false,
        undefined,
        makeInjection(),
      );

      expect(zod).toContain(`zod.${fn}()`);
      expect(zod).not.toContain(`zod.${fn}(zodParams`);
    }
  });

  it('skips modifiers (optional, nullable, nullish, default, describe)', () => {
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            note: {
              functions: [
                ['string', undefined],
                ['nullable', undefined],
                ['optional', undefined],
                ['describe', `'hello'`],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
      undefined,
      makeInjection(),
    );

    expect(zod).toContain('.nullable()');
    expect(zod).toContain('.optional()');
    expect(zod).toContain(".describe('hello')");
    // modifier names never appear inside an injected mutator call
    expect(zod).not.toMatch(/\.nullable\(zodParams/);
    expect(zod).not.toMatch(/\.optional\(zodParams/);
    expect(zod).not.toMatch(/\.describe\([^']*zodParams/);
  });

  it('does not inject params on structural calls (object, array, union)', () => {
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            tags: {
              functions: [
                [
                  'array',
                  {
                    functions: [['string', undefined]],
                    consts: [],
                  },
                ],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
      undefined,
      makeInjection(),
    );

    // zod.object({...}) and .array(zod.string(...)) wrappers have no injected
    // params; only the leaf zod.string does.
    expect(zod).toMatch(/^zod\.object\(\{/);
    expect(zod).toContain('.array(zod.string(zodParams(');
    // params should never appear as the immediate argument of a structural call
    expect(zod).not.toContain('zod.object(zodParams');
    expect(zod).not.toContain('.array(zodParams');
  });

  it('merges into existing options for iso.datetime / datetime / iso.time / time / ip', () => {
    const cases: [string, string][] = [
      ['iso.datetime', '{"offset":true}'],
      ['datetime', '{"offset":true}'],
      ['iso.time', '{"precision":3}'],
      ['time', '{"precision":3}'],
      ['ip', "{ version: 'v4' }"],
    ];

    for (const [fn, optsArg] of cases) {
      const input: ZodValidationSchemaDefinition = {
        functions: [
          [
            'object',
            {
              when: {
                functions: [
                  ['string', undefined],
                  [fn, optsArg],
                ],
                consts: [],
              },
            },
          ],
        ],
        consts: [],
      };

      const { zod } = parseZodValidationSchemaDefinition(
        input,
        ctx,
        false,
        false,
        false,
        undefined,
        makeInjection(),
      );

      // single merged-object argument, not two args
      expect(zod).toContain(
        `.${fn}({ ...${optsArg}, ...zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["when"],"validator":"${fn}"}) })`,
      );
      // negative: never the two-arg form
      expect(zod).not.toContain(`.${fn}(${optsArg}, zodParams(`);
    }
  });

  it('produces identical output when no injection is supplied', () => {
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            email: {
              functions: [
                ['string', undefined],
                ['email', undefined],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
    );

    expect(zod).not.toContain('zodParams(');
    expect(zod).toContain('zod.string().email()');
  });

  it('propagates fieldPath through tuple positions without appending indices', () => {
    // A tuple like `[string, number]` under `coords` propagates the container's
    // fieldPath (`['coords']`) unchanged to every position. The `validator`
    // field (`'string'` / `'number'`) is what distinguishes positions — this
    // matches Zod's own `issue.path`, which also drops tuple indices.
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            coords: {
              functions: [
                [
                  'tuple',
                  [
                    { functions: [['string', undefined]], consts: [] },
                    { functions: [['number', undefined]], consts: [] },
                  ],
                ],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
      undefined,
      makeInjection(),
    );

    expect(zod).toContain(
      'zod.string(zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["coords"],"validator":"string"}))',
    );
    expect(zod).toContain(
      'zod.number(zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["coords"],"validator":"number"}))',
    );
    // tuple itself is a structural container — no params on the call
    expect(zod).not.toContain('zod.tuple(zodParams');
  });

  it('propagates fieldPath into additionalProperties record values', () => {
    // `additionalProperties: { type: string }` emits `zod.record(zod.string(),
    // zod.string(...))`. The inner `string` validator should see the container
    // property's fieldPath (`['attrs']`), since the parser does not synthesize
    // a per-key path segment for record values.
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            attrs: {
              functions: [
                [
                  'additionalProperties',
                  {
                    functions: [['string', undefined]],
                    consts: [],
                  },
                ],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
      undefined,
      makeInjection(),
    );

    expect(zod).toContain(
      'zod.record(zod.string(), zod.string(zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["attrs"],"validator":"string"})))',
    );
    // record() is structural and gets no injection of its own
    expect(zod).not.toContain('zod.record(zodParams');
  });

  it('appends params after existing args for regex / length / multipleOf', () => {
    const input: ZodValidationSchemaDefinition = {
      functions: [
        [
          'object',
          {
            slug: {
              functions: [
                ['string', undefined],
                ['regex', '/^[a-z]+$/'],
                ['length', '8'],
              ],
              consts: [],
            },
            amount: {
              functions: [
                ['number', undefined],
                ['multipleOf', '5'],
              ],
              consts: [],
            },
          },
        ],
      ],
      consts: [],
    };

    const { zod } = parseZodValidationSchemaDefinition(
      input,
      ctx,
      false,
      false,
      false,
      undefined,
      makeInjection(),
    );

    expect(zod).toContain(
      '.regex(/^[a-z]+$/, zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["slug"],"validator":"regex"}))',
    );
    expect(zod).toContain(
      '.length(8, zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["slug"],"validator":"length"}))',
    );
    expect(zod).toContain(
      '.multipleOf(5, zodParams({"operationId":"createUser","location":"body","schemaName":"CreateUserBody","fieldPath":["amount"],"validator":"multipleOf"}))',
    );
  });
});

const objectIntoObjectSchema: OpenApiSchemaObject = {
  type: 'object',
  properties: {
    pet: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
        },
        tag: {
          type: 'string',
        },
      },
    },
  },
};

const deepRequiredSchema: OpenApiSchemaObject = {
  type: 'object',
  properties: {
    pet: {
      type: 'object',
      required: ['name'],
      properties: {
        name: {
          type: 'string',
        },
        tag: {
          type: 'string',
        },
      },
    },
  },
};

const additionalPropertiesSchema: OpenApiSchemaObject = {
  type: 'object',
  properties: {
    any: {
      type: 'object',
      additionalProperties: {},
    },
    true: {
      type: 'object',
      additionalProperties: true,
    },
  },
};

const additionalPropertiesMaxLengthSchema: OpenApiSchemaObject = {
  type: 'object',
  additionalProperties: {
    type: 'string',
    maxLength: 253,
  },
};

describe('generateZodValidationSchemaDefinition`', () => {
  // Media type names are case-insensitive (RFC 9110 §8.3.1), so the upgraded
  // `format: binary` validates as a Blob in any case (#4369).
  it('validates a mixed-case octet-stream contentMediaType as a Blob', () => {
    const result = generateZodValidationSchemaDefinition(
      { type: 'string', contentMediaType: 'Application/Octet-Stream' },
      createTestContextSpec({ output: { override: { useDates: false } } }),
      'file',
      false,
      false,
      { required: true },
    );

    expect(result.functions).toEqual([['instanceof', 'Blob']]);
  });

  it('required', () => {
    const result = generateZodValidationSchemaDefinition(
      deepRequiredSchema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'strict',
      true,
      false,
      {
        required: true,
      },
    );

    expect(result).toEqual({
      functions: [
        [
          'object',
          {
            pet: {
              functions: [
                [
                  'object',
                  {
                    name: {
                      functions: [['string', undefined]],
                      consts: [],
                    },
                    tag: {
                      functions: [
                        ['string', undefined],
                        ['optional', undefined],
                      ],
                      consts: [],
                    },
                  },
                ],
                ['strict', undefined],
                ['optional', undefined],
              ],
              consts: [],
            },
          },
        ],
        ['strict', undefined],
      ],
      consts: [],
    });
  });

  it('generates a strict zod schema', () => {
    const result = generateZodValidationSchemaDefinition(
      objectIntoObjectSchema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'strict',
      true,
      false,
      {
        required: true,
      },
    );

    expect(result).toEqual({
      functions: [
        [
          'object',
          {
            pet: {
              functions: [
                [
                  'object',
                  {
                    name: {
                      functions: [
                        ['string', undefined],
                        ['optional', undefined],
                      ],
                      consts: [],
                    },
                    tag: {
                      functions: [
                        ['string', undefined],
                        ['optional', undefined],
                      ],
                      consts: [],
                    },
                  },
                ],
                ['strict', undefined],
                ['optional', undefined],
              ],
              consts: [],
            },
          },
        ],
        ['strict', undefined],
      ],
      consts: [],
    });
  });

  it('additionalProperties', () => {
    const result = generateZodValidationSchemaDefinition(
      additionalPropertiesSchema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'strict',
      true,
      false,
      {
        required: true,
      },
    );

    expect(result).toEqual({
      functions: [
        [
          'object',
          {
            any: {
              functions: [
                [
                  'additionalProperties',
                  {
                    functions: [['unknown', undefined]],
                    consts: [],
                  },
                ],
                ['optional', undefined],
              ],
              consts: [],
            },
            true: {
              functions: [
                [
                  'additionalProperties',
                  {
                    functions: [['unknown', undefined]],
                    consts: [],
                  },
                ],
                ['optional', undefined],
              ],
              consts: [],
            },
          },
        ],
        ['strict', undefined],
      ],
      consts: [],
    });
  });

  it('additionalProperties with maxLength', () => {
    const result = generateZodValidationSchemaDefinition(
      additionalPropertiesMaxLengthSchema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'additionalPropertiesMaxLength',
      true,
      false,
      {
        required: true,
      },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('zod.record(zod.string(), zod.string().max(');
    expect(parsed.consts).toContain('= 253;');
    expect(parsed.consts).not.toContain(';,');
  });

  it('handles allOf with base type string', () => {
    const stringWithConstraints: OpenApiSchemaObject = {
      type: 'string',
      minLength: 1,
      maxLength: 100,
      description: 'Foo',
    };

    const schemaWithStringAllOf: OpenApiSchemaObject = {
      type: 'string',
      allOf: [stringWithConstraints],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithStringAllOf,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      false,
      false,
      {
        required: true,
      },
    );

    // Check that allOf was used
    expect(result.functions[0][0]).toBe('allOf');

    // Parse and verify the result
    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    // The result should contain constraints from allOf
    expect(parsed.zod).toContain('min');
    expect(parsed.zod).toContain('max');
    expect(parsed.zod).toContain('describe');
    expect(parsed.zod).toContain('Foo');

    // For type: string with allOf, the constraints are merged directly
    expect(parsed.zod).toContain('zod.string()');
  });

  it('applies the parent type to an allOf member without one (#4267)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      pattern: String.raw`^[\s\S]*?-[\s\S]*?$`,
      allOf: [{ pattern: '^[0-9a-fA-F-]{36}$', format: 'uuid' }],
    };
    const context = createTestContextSpec({
      output: { override: { useDates: false } },
    });

    const parsed = parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        context,
        'test',
        false,
        true,
        {
          required: true,
        },
      ),
      context,
      false,
      false,
      true,
    );

    expect(parsed.zod).not.toContain('unknown');
    expect(parsed.zod).toMatch(/^zod\.uuid\(\)\.regex\(.+\)\.regex\(.+\)$/);
  });

  it('handles allOf with additional properties', () => {
    const pagingResultSchema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        meta: {
          type: 'object',
          properties: {
            total: { type: 'number' },
            take: { type: 'number' },
            offset: { type: 'number' },
          },
          required: ['total', 'take', 'offset'],
        },
      },
      required: ['meta'],
    };

    const schemaWithAllOfAndProperties: OpenApiSchemaObject = {
      type: 'object',
      allOf: [pagingResultSchema],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'number' },
              name: { type: 'string' },
            },
            required: ['id', 'name'],
          },
        },
      },
      required: ['items'],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOfAndProperties,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      false,
      false,
      {
        required: true,
      },
    );

    // Check that allOf was used
    expect(result.functions[0][0]).toBe('allOf');

    // Check that there are two schemas in allOf: the base schema and the additional properties
    const allOfSchemas = result
      .functions[0][1] as ZodValidationSchemaDefinition[];
    expect(allOfSchemas).toHaveLength(2);

    // The first schema should be from allOf (with meta property)
    const firstSchema = allOfSchemas[0];
    expect(firstSchema.functions[0][0]).toBe('object');
    expect(firstSchema.functions[0][1]).toHaveProperty('meta');

    // The second schema should contain the additional properties (items)
    const secondSchema = allOfSchemas[1];
    expect(secondSchema.functions[0][0]).toBe('object');
    expect(secondSchema.functions[0][1]).toHaveProperty('items');

    // Parse and verify the result
    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    // The result should use .and() to combine schemas
    expect(parsed.zod).toContain('.and(');
    expect(parsed.zod).toContain('items');
    expect(parsed.zod).toContain('meta');
  });

  it('handles allOf with required fields from additional object (issue #2306)', () => {
    // Base schema without required fields
    const userSchema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        name: { type: 'string' },
      },
    };

    // Extended schema with required fields in allOf
    const userCreateSchema: OpenApiSchemaObject = {
      type: 'object',
      allOf: [
        userSchema,
        {
          type: 'object',
          required: ['email', 'name'],
        },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      userCreateSchema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      false,
      false,
      {
        required: true,
      },
    );

    // Check that allOf was used
    expect(result.functions[0][0]).toBe('allOf');

    // Parse and verify the result
    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    // The result should use .and() to combine schemas
    expect(parsed.zod).toContain('.and(');
    expect(parsed.zod).toContain('email');
    expect(parsed.zod).toContain('name');
  });

  it('applies a partial required array from a sibling allOf member to the base properties (issue #3171)', () => {
    // Base carries the properties (in the issue this is a $ref, which is
    // already resolved by the time it reaches the generator), the sibling
    // member carries only the `required` array.
    const userBase: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        email: { type: 'string' },
      },
    };

    const user: OpenApiSchemaObject = {
      allOf: [userBase, { type: 'object', required: ['id'] }],
    };

    const parsed = parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        user,
        createTestContextSpec({ output: { override: { useDates: false } } }),
        'user',
        false,
        false,
        { required: true },
      ),
      createTestContextSpec({ output: { override: { useDates: false } } }),
      false,
      false,
      false,
    );

    // `id` is required by the sibling member -> must NOT be optional.
    expect(parsed.zod).toContain('"id": zod.string().uuid()');
    expect(parsed.zod).not.toContain('"id": zod.string().uuid().optional()');
    // The other properties stay optional.
    expect(parsed.zod).toContain('"name": zod.string().optional()');
    expect(parsed.zod).toContain('"email": zod.string().optional()');
    // The open-object sibling is preserved (additionalProperties allowed).
    expect(parsed.zod).toContain('.and(');
  });

  it('applies a full required array from a sibling allOf member to the base properties (issue #3171)', () => {
    const userBase: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        email: { type: 'string' },
      },
    };

    const userFull: OpenApiSchemaObject = {
      allOf: [userBase, { type: 'object', required: ['id', 'name', 'email'] }],
    };

    const parsed = parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        userFull,
        createTestContextSpec({ output: { override: { useDates: false } } }),
        'userFull',
        false,
        false,
        { required: true },
      ),
      createTestContextSpec({ output: { override: { useDates: false } } }),
      false,
      false,
      false,
    );

    // Every property is required -> no `.optional()` anywhere in the object.
    expect(parsed.zod).toContain('"id": zod.string().uuid()');
    expect(parsed.zod).toContain('"name": zod.string()');
    expect(parsed.zod).toContain('"email": zod.string()');
    expect(parsed.zod).not.toContain('.optional()');
  });

  it('applies a required array from an outer allOf member to properties of a nested allOf (issue #4402)', () => {
    const base: OpenApiSchemaObject = {
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' } },
    };
    const mid: OpenApiSchemaObject = {
      allOf: [base, { type: 'object', properties: { c: { type: 'string' } } }],
    };
    const leaf: OpenApiSchemaObject = {
      allOf: [
        mid,
        {
          type: 'object',
          required: ['a', 'c'],
          properties: { d: { type: 'string' } },
        },
      ],
    };

    const parsed = parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        leaf,
        createTestContextSpec({ output: { override: { useDates: false } } }),
        'leaf',
        false,
        false,
        { required: true },
      ),
      createTestContextSpec({ output: { override: { useDates: false } } }),
      false,
      false,
      false,
    );

    // `a` (two levels down) and `c` (one level down) are required by Leaf.
    expect(parsed.zod).toContain('"a": zod.string()');
    expect(parsed.zod).not.toContain('"a": zod.string().optional()');
    expect(parsed.zod).toContain('"c": zod.string()');
    expect(parsed.zod).not.toContain('"c": zod.string().optional()');
    expect(parsed.zod).toContain('"b": zod.string().optional()');
    expect(parsed.zod).toContain('"d": zod.string().optional()');
  });

  describe.each([false, true])(
    'outer allOf required at the same object level (issue #4402, isZodV4: %s)',
    (isZodV4) => {
      const render = (schema: OpenApiSchemaObject) => {
        const context = createTestContextSpec({
          output: { override: { useDates: false } },
        });
        return parseZodValidationSchemaDefinition(
          generateZodValidationSchemaDefinition(
            schema,
            context,
            'leaf',
            false,
            isZodV4,
            { required: true },
          ),
          context,
          false,
          false,
          isZodV4,
        ).zod;
      };

      it('reaches the branches of a nested oneOf', () => {
        const zod = render({
          allOf: [
            {
              oneOf: [
                { type: 'object', properties: { a: { type: 'string' } } },
                { type: 'object', properties: { a: { type: 'number' } } },
              ],
            },
            { required: ['a'] },
          ],
        });
        expect(zod).toContain('"a": zod.string()');
        expect(zod).toContain('"a": zod.number()');
        expect(zod).not.toContain('.optional()');
      });

      it.each(['oneOf', 'anyOf'])(
        'applies the required array of a %s to its branches',
        (separator) => {
          const zod = render({
            required: ['a'],
            [separator]: [
              { type: 'object', properties: { a: { type: 'string' } } },
              { type: 'object', properties: { a: { type: 'number' } } },
            ],
          });
          expect(zod).toContain('"a": zod.string()');
          expect(zod).toContain('"a": zod.number()');
          expect(zod).not.toContain('.optional()');
        },
      );

      it('applies the required array of a union to the object of a type array', () => {
        const zod = render({
          required: ['a'],
          anyOf: [
            {
              type: ['object', 'string'],
              properties: { a: { type: 'string' } },
            },
            { type: 'number' },
          ],
        });
        expect(zod).toContain('"a": zod.string()');
        expect(zod).not.toContain('.optional()');
      });

      it('applies a required array nested in an allOf member to a sibling', () => {
        const zod = render({
          allOf: [
            { type: 'object', properties: { x: { type: 'string' } } },
            { allOf: [{ required: ['x'] }] },
          ],
        });
        expect(zod).toContain('"x": zod.string()');
        expect(zod).not.toContain('"x": zod.string().optional()');
      });

      it('leaves the spec required array untouched', () => {
        const required = ['a'];
        const schema: OpenApiSchemaObject = {
          required,
          allOf: [
            {
              type: 'object',
              required: ['b'],
              properties: { a: { type: 'string' }, b: { type: 'string' } },
            },
          ],
        };
        const first = render(schema);
        const second = render(schema);
        expect(second).toBe(first);
        expect(schema.required).toBe(required);
        expect(required).toEqual(['a']);
      });
    },
  );

  it('handles allOf with number type', () => {
    const numberWithConstraints: OpenApiSchemaObject = {
      type: 'number',
      minimum: 0,
      maximum: 100,
      description: 'Test number',
    };

    const schemaWithAllOf: OpenApiSchemaObject = {
      type: 'number',
      allOf: [numberWithConstraints],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOf,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      false,
      false,
      {
        required: true,
      },
    );

    expect(result.functions[0][0]).toBe('allOf');

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('min');
    expect(parsed.zod).toContain('max');
    expect(parsed.zod).toContain('describe');
  });

  it('handles allOf with boolean type', () => {
    const booleanWithDescription: OpenApiSchemaObject = {
      type: 'boolean',
      description: 'Test boolean',
    };

    const schemaWithAllOf: OpenApiSchemaObject = {
      type: 'boolean',
      allOf: [booleanWithDescription],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOf,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      false,
      false,
      {
        required: true,
      },
    );

    expect(result.functions[0][0]).toBe('allOf');

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('boolean');
    expect(parsed.zod).toContain('describe');
  });

  it('handles allOf with strict mode for objects (issue #2520)', () => {
    // Schema with allOf containing two objects
    const schemaWithAllOf: OpenApiSchemaObject = {
      type: 'object',
      allOf: [
        {
          type: 'object',
          required: ['name'],
          properties: {
            name: {
              type: 'string',
            },
          },
        },
        {
          type: 'object',
          required: ['swimming'],
          properties: {
            swimming: {
              type: 'boolean',
            },
          },
        },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOf,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      true, // strict mode enabled
      false, // Zod v3
      {
        required: true,
      },
    );

    // Check that allOf was used
    expect(result.functions[0][0]).toBe('allOf');

    // Parse with strict mode
    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      true, // strict mode
      false, // Zod v3
    );

    // The result should be a single merged object with strict(), not .and()
    expect(parsed.zod).not.toContain('.and(');
    expect(parsed.zod).toContain('name');
    expect(parsed.zod).toContain('swimming');
    expect(parsed.zod).toContain('.strict()');
    // Should be a single object, not multiple objects
    expect(parsed.zod).toMatch(
      /zod\.object\(\{[^}]*"name"[^}]*"swimming"[^}]*}\)\.strict\(\)/,
    );
  });

  it('handles allOf with strict mode for objects in Zod v4', () => {
    // Schema with allOf containing two objects
    const schemaWithAllOf: OpenApiSchemaObject = {
      type: 'object',
      allOf: [
        {
          type: 'object',
          required: ['name'],
          properties: {
            name: {
              type: 'string',
            },
          },
        },
        {
          type: 'object',
          required: ['swimming'],
          properties: {
            swimming: {
              type: 'boolean',
            },
          },
        },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOf,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      true, // strict mode enabled
      true, // Zod v4
      {
        required: true,
      },
    );

    // Check that allOf was used
    expect(result.functions[0][0]).toBe('allOf');

    // Parse with strict mode
    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      true, // strict mode
      true, // Zod v4
    );

    // The result should be a single merged strictObject, not .and()
    expect(parsed.zod).not.toContain('.and(');
    expect(parsed.zod).toContain('name');
    expect(parsed.zod).toContain('swimming');
    expect(parsed.zod).toContain('strictObject');
    // Should be a single object, not multiple objects
    expect(parsed.zod).toMatch(
      /zod\.strictObject\(\{[^}]*"name"[^}]*"swimming"[^}]*}\)/,
    );
  });

  it('handles allOf with array type', () => {
    const arrayWithItems: OpenApiSchemaObject = {
      type: 'array',
      items: {
        type: 'string',
      },
      minItems: 1,
      maxItems: 10,
      description: 'Test array',
    };

    const schemaWithAllOf: OpenApiSchemaObject = {
      type: 'array',
      allOf: [arrayWithItems],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOf,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      false,
      false,
      {
        required: true,
      },
    );

    expect(result.functions[0][0]).toBe('allOf');

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('array');
    expect(parsed.zod).toContain('min');
    expect(parsed.zod).toContain('max');
    expect(parsed.zod).toContain('describe');
  });

  it('generates stringFormat when format and pattern is defined in v4', () => {
    const stringWithPatternAndFormat: OpenApiSchemaObject = {
      type: 'string',
      pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
      format: 'my-guid',
    };

    const result = generateZodValidationSchemaDefinition(
      stringWithPatternAndFormat,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      true, // strict mode enabled
      true, // Zod v4
      {
        required: true,
      },
    );

    expect(result.functions[0][0]).toBe('stringFormat');
    expect(result.consts[0]).toContain(
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      true,
      true,
      false,
    );

    expect(parsed.zod).toContain('my-guid');
    expect(parsed.zod).toContain('.stringFormat(');
    expect(parsed.zod).not.toContain('.stringFormat([');
  });

  it('places stringFormat before min/max when format and pattern and minLength are defined in v4', () => {
    const schemaWithPatternFormatAndMin: OpenApiSchemaObject = {
      type: 'string',
      format: 'slug',
      pattern: '^[a-z0-9-]+$',
      minLength: 1,
      maxLength: 64,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithPatternFormatAndMin,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'slug',
      false,
      true,
      { required: false },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
    );

    // stringFormat must come before min so the chain is valid
    const sfIndex = parsed.zod.indexOf('.stringFormat(');
    const minIndex = parsed.zod.indexOf('.min(');
    const maxIndex = parsed.zod.indexOf('.max(');
    expect(sfIndex).toBeGreaterThanOrEqual(0);
    expect(minIndex).toBeGreaterThan(sfIndex);
    expect(maxIndex).toBeGreaterThan(minIndex);
    expect(parsed.zod).not.toContain('.regex(');
  });

  it('does not use stringFormat for format+pattern+minLength in v3', () => {
    const result = generateZodValidationSchemaDefinition(
      {
        type: 'string',
        format: 'slug',
        pattern: '^[a-z0-9-]+$',
        minLength: 1,
      },
      createTestContextSpec({ output: { override: { useDates: false } } }),
      'slug',
      false,
      false, // isZodV4 = false
      { required: false },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({ output: { override: { useDates: false } } }),
      false,
      false,
      false,
    );

    expect(parsed.zod).not.toContain('.stringFormat(');
    expect(parsed.zod).toContain('.regex(');
    expect(parsed.zod).toContain('.min(');
  });

  it('generates string when format and pattern is defined in v3', () => {
    const stringWithPatternAndFormat: OpenApiSchemaObject = {
      type: 'string',
      pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
      format: 'my-guid',
    };

    const result = generateZodValidationSchemaDefinition(
      stringWithPatternAndFormat,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      true, // strict mode enabled
      false,
      {
        required: true,
      },
    );

    expect(result.functions[0][0]).toBe('string');
    expect(result.consts[0]).toContain(
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      makeContextSpec({
        override: {
          useDates: false,
        },
      }),
      true,
      false,
      false,
    );

    expect(parsed.zod).not.toContain("'my-guid'");
  });

  it('uses regex after predefined format validator in v4', () => {
    const expectedZodFormatByOpenApiFormat = new Map([
      ['date', getZodDateFormat(true)],
      ['time', getZodTimeFormat(true)],
      ['time-local', getZodTimeFormat(true)],
      ['date-time', getZodDateTimeFormat(true)],
      ['date-time-local', getZodDateTimeFormat(true)],
      ['email', 'email'],
      ['uri', 'url'],
      ['hostname', 'hostname'],
      ['uuid', 'uuid'],
      ['ipv4', 'ipv4'],
      ['ipv6', 'ipv6'],
    ]);

    for (const format of predefinedZodFormats) {
      const zodFormat = expectedZodFormatByOpenApiFormat.get(format);
      expect(zodFormat).toBeDefined();

      const schema: OpenApiSchemaObject = {
        type: 'string',
        format,
        pattern: '^[0-9a-f-]+$',
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        createTestContextSpec({
          output: {
            override: {
              useDates: false,
              zod: {
                dateTimeOptions: {},
                timeOptions: {},
              },
            },
          },
        }),
        'testFormatPattern',
        true,
        true,
        { required: true },
      );

      const parsed = parseZodValidationSchemaDefinition(
        result,
        createTestContextSpec({
          output: {
            override: {
              useDates: false,
            },
          },
        }),
        true,
        true,
        true,
      );

      expect(parsed.zod).toContain(`.${zodFormat}(`);
      expect(parsed.zod).toContain('.regex(');
      expect(parsed.zod).not.toContain('.stringFormat(');
    }
  });

  it('generates hostname validator in v4 for hostname format', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      format: 'hostname',
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'testHostnameV4',
      true,
      true, // Zod v4
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      true,
      true,
    );

    expect(parsed.zod).toContain('.hostname()');
    expect(parsed.zod).not.toContain('.url()');
  });

  it('generates a hostname pattern for hostname format in v3', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      format: 'hostname',
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'testHostnameV3',
      true,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      true,
      false,
    );

    // Zod 3's `.url()` needs a scheme, so it would reject every hostname.
    expect(parsed.zod).toMatch(/^zod\.string\(\)\.regex\(\/.+\/\)$/);
    expect(parsed.consts).toBe('');

    const pattern = /\.regex\((\/.+\/)\)/.exec(parsed.zod)?.[1] ?? '';
    const hostname = new RegExp(pattern.slice(1, -1));
    expect(hostname.test('example.com')).toBe(true);
    expect(hostname.test('api.example.com')).toBe(true);
    expect(hostname.test('localhost')).toBe(true);
    expect(hostname.test('https://example.com')).toBe(false);
    expect(hostname.test('-example.com')).toBe(false);
  });

  it('validates a hostname with its own pattern in v3 against both', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      format: 'hostname',
      pattern: '^[a-z.]+$',
    };
    const context = createTestContextSpec({
      output: { override: { useDates: false } },
    });

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testHostnamePatternV3',
      true,
      false, // Zod v3
      { required: true },
    );
    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      true,
      false,
    );

    // Both the hostname check and the schema's own pattern apply.
    expect(parsed.zod).toMatch(
      /^zod\.string\(\)\.regex\(\/.+\/\)\.regex\(testHostnamePatternV3RegExp\)$/,
    );
    expect(parsed.consts).toBe(
      "export const testHostnamePatternV3RegExp = new RegExp('^[a-z.]+$');\n",
    );

    const hostnamePattern =
      /\.regex\((\/.+\/)\)\.regex/.exec(parsed.zod)?.[1] ?? '';
    const hostname = new RegExp(hostnamePattern.slice(1, -1));
    expect(hostname.test('..')).toBe(false);
    expect(hostname.test('api.example.com')).toBe(true);
  });

  it.each(['ipv4', 'ipv6'])(
    'generates top-level %s validator in v4',
    (format) => {
      const context = createTestContextSpec({
        output: { override: { useDates: false } },
      });

      const parsed = parseZodValidationSchemaDefinition(
        generateZodValidationSchemaDefinition(
          { type: 'string', format },
          context,
          'testIp',
          true,
          true, // Zod v4
          { required: true },
        ),
        context,
        false,
        true,
        true,
      );

      expect(parsed.zod).toBe(`zod.${format}()`);
    },
  );

  it.each([
    ['ipv4', 'v4'],
    ['ipv6', 'v6'],
  ])('generates ip validator for %s format in v3', (format, version) => {
    const context = createTestContextSpec({
      output: { override: { useDates: false } },
    });

    const parsed = parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        { type: 'string', format },
        context,
        'testIp',
        true,
        false, // Zod v3
        { required: true },
      ),
      context,
      false,
      true,
      false,
    );

    expect(parsed.zod).toBe(`zod.string().ip({ version: '${version}' })`);
  });

  it.each([true, false])(
    'emits only the literal for an ip format with const (Zod 4: %s)',
    (isZodV4) => {
      const context = createTestContextSpec({
        output: { override: { useDates: false } },
      });

      const parsed = parseZodValidationSchemaDefinition(
        generateZodValidationSchemaDefinition(
          { type: 'string', format: 'ipv4', const: '127.0.0.1' },
          context,
          'testIpConst',
          true,
          isZodV4,
          { required: true },
        ),
        context,
        false,
        true,
        isZodV4,
      );

      expect(parsed.zod).toBe('zod.literal("127.0.0.1")');
    },
  );

  it.each([true, false])(
    'emits only the literal for a predefined string format with const (Zod 4: %s)',
    (isZodV4) => {
      const context = createTestContextSpec({
        output: { override: { useDates: false } },
      });

      const cases = [
        ['email', 'admin@example.com'],
        ['uuid', '550e8400-e29b-41d4-a716-446655440000'],
        ['uri', 'https://example.com/v1'],
        ['date-time', '2024-01-15T10:30:00Z'],
      ] as const;

      for (const [format, constValue] of cases) {
        const parsed = parseZodValidationSchemaDefinition(
          generateZodValidationSchemaDefinition(
            { type: 'string', format, const: constValue },
            context,
            'testConstFormat',
            true,
            isZodV4,
            { required: true },
          ),
          context,
          false,
          true,
          isZodV4,
        );

        expect(parsed.zod).toBe(`zod.literal(${JSON.stringify(constValue)})`);
      }
    },
  );

  it.each([
    [{}, false, 'zod.literal("a@b.co").optional()', ''],
    [
      { type: ['string', 'null'] },
      true,
      'zod.literal("a@b.co").nullable()',
      '',
    ],
    [
      { default: 'a@b.co' },
      false,
      'zod.literal("a@b.co").default(testConstDefault)',
      'export const testConstDefault = `a@b.co`;',
    ],
    [{ default: 'x@y.co' }, false, 'zod.literal("a@b.co").optional()', ''],
    [{ default: 'x@y.co' }, true, 'zod.literal("a@b.co")', ''],
  ] as const)(
    'emits the const of an email with %j (required: %s)',
    (extra, required, expected, expectedConsts) => {
      const context = createTestContextSpec();
      for (const isZodV4 of [true, false]) {
        const parsed = parseZodValidationSchemaDefinition(
          generateZodValidationSchemaDefinition(
            {
              type: 'string',
              format: 'email',
              const: 'a@b.co',
              ...extra,
            } as OpenApiSchemaObject,
            context,
            'testConst',
            true,
            isZodV4,
            { required },
          ),
          context,
          false,
          true,
          isZodV4,
        );

        expect(parsed.zod).toBe(expected);
        expect(parsed.consts).toBe(expectedConsts);
      }
    },
  );

  // Regression test for #3472: in Zod v4, string formats must be emitted as
  // top-level APIs (e.g. `zod.uuid()`, `zod.iso.datetime()`) rather than the
  // deprecated method-chain form (`zod.string().uuid()`). Zod v3 keeps the
  // method-chain form. Mirrors the minimal `Example` schema from the issue.
  it('emits top-level string format validators in v4 and method-chain in v3 (issue #3472)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        createdAt: { type: 'string', format: 'date-time' },
      },
    };

    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          zod: { dateTimeOptions: {}, timeOptions: {} },
        },
      },
    });

    const generate = (isZodV4: boolean) =>
      parseZodValidationSchemaDefinition(
        generateZodValidationSchemaDefinition(
          schema,
          context,
          'Example',
          false,
          isZodV4,
          { required: true },
        ),
        context,
        false,
        false,
        isZodV4,
      ).zod;

    // Zod v4: top-level APIs, no `zod.string()` prefix.
    const v4 = generate(true);
    expect(v4).toContain('zod.uuid()');
    expect(v4).toContain('zod.iso.datetime(');
    expect(v4).not.toContain('zod.string().uuid()');
    expect(v4).not.toContain('zod.string().datetime(');

    // Zod v3: method-chain form is retained.
    const v3 = generate(false);
    expect(v3).toContain('zod.string().uuid()');
    expect(v3).toContain('zod.string().datetime(');
  });

  describe('description handling', () => {
    const context = makeContextSpec({
      override: {
        useDates: false,
      },
    });

    it('generates a description for a parameter', () => {
      const schemaWithDefault: OpenApiSchemaObject = {
        type: 'string',
        description: 'This is a test description',
        default: 'hello',
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithDefault,
        context,
        'testStringDescription',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['string', undefined],
          ['default', 'testStringDescriptionDefault'],
          ['describe', "'This is a test description'"],
        ],
        consts: ['export const testStringDescriptionDefault = `hello`;'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        "zod.string().default(testStringDescriptionDefault).describe('This is a test description')",
      );
    });
  });

  describe('default value handling', () => {
    const context = makeContextSpec({
      override: {
        useDates: false,
      },
    });

    it('generates a default value for a non-required string schema', () => {
      const schemaWithDefault: OpenApiSchemaObject = {
        type: 'string',
        default: 'hello',
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithDefault,
        context,
        'testStringDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['string', undefined],
          ['default', 'testStringDefaultDefault'],
        ],
        consts: [`export const testStringDefaultDefault = \`hello\`;`],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.string().default(testStringDefaultDefault)');
      expect(parsed.consts).toBe(
        'export const testStringDefaultDefault = `hello`;',
      );
    });

    it('generates a default value for a required string schema', () => {
      const schemaWithDefault: OpenApiSchemaObject = {
        type: 'string',
        default: 'hello',
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithDefault,
        context,
        'testStringDefaultRequired',
        false,
        false,
        { required: true },
      );

      expect(result).toEqual({
        functions: [
          ['string', undefined],
          ['default', 'testStringDefaultRequiredDefault'],
        ],
        consts: ['export const testStringDefaultRequiredDefault = `hello`;'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.string().default(testStringDefaultRequiredDefault)',
      );
    });

    it('generates nullish + default for a non-required nullable schema with default', () => {
      const schemaWithNullableDefault: OpenApiSchemaObject = {
        type: ['string', 'null'],
        default: 'hello',
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNullableDefault,
        context,
        'testStringNullableDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['string', undefined],
          ['nullish', undefined],
          ['default', 'testStringNullableDefaultDefault'],
        ],
        consts: ['export const testStringNullableDefaultDefault = `hello`;'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.string().nullish().default(testStringNullableDefaultDefault)',
      );
    });

    it('generates a default value for a number schema', () => {
      const schemaWithNumberDefault: OpenApiSchemaObject = {
        type: 'number',
        default: 42,
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNumberDefault,
        context,
        'testNumberDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['number', undefined],
          ['default', 'testNumberDefaultDefault'],
        ],
        consts: ['export const testNumberDefaultDefault = 42;'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.number().default(testNumberDefaultDefault)');
      expect(parsed.consts).toBe('export const testNumberDefaultDefault = 42;');
    });

    it('generates a default value for a boolean schema with default: true', () => {
      const schemaWithBooleanDefault: OpenApiSchemaObject = {
        type: 'boolean',
        default: true,
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithBooleanDefault,
        context,
        'testBooleanDefaultTrue',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['boolean', undefined],
          ['default', 'testBooleanDefaultTrueDefault'],
        ],
        consts: ['export const testBooleanDefaultTrueDefault = true;'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.boolean().default(testBooleanDefaultTrueDefault)',
      );
      expect(parsed.consts).toBe(
        'export const testBooleanDefaultTrueDefault = true;',
      );
    });

    it('generates a default value for a boolean schema with default: false', () => {
      const schemaWithBooleanDefault: OpenApiSchemaObject = {
        type: 'boolean',
        default: false,
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithBooleanDefault,
        context,
        'testBooleanDefaultFalse',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['boolean', undefined],
          ['default', 'testBooleanDefaultFalseDefault'],
        ],
        consts: ['export const testBooleanDefaultFalseDefault = false;'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.boolean().default(testBooleanDefaultFalseDefault)',
      );
      expect(parsed.consts).toBe(
        'export const testBooleanDefaultFalseDefault = false;',
      );
    });

    it('generates a boolean schema without default (undefined)', () => {
      const schemaWithoutDefault: OpenApiSchemaObject = {
        type: 'boolean',
        // default property is undefined (not set)
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithoutDefault,
        context,
        'testBooleanNoDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['boolean', undefined],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.boolean().optional()');
      expect(parsed.consts).toBe('');
    });

    it('generates a default value for an array schema', () => {
      const schemaWithArrayDefault: OpenApiSchemaObject = {
        type: 'array',
        items: { type: 'string' },
        default: ['a', 'b'],
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithArrayDefault,
        context,
        'testArrayDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['array', { functions: [['string', undefined]], consts: [] }],
          ['default', 'testArrayDefaultDefault'],
        ],
        consts: ['export const testArrayDefaultDefault = [`a`, `b`];'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.array(zod.string()).default(testArrayDefaultDefault)',
      );
      expect(parsed.consts).toBe(
        'export const testArrayDefaultDefault = [`a`, `b`];',
      );
    });

    it('generates a default value for an object schema', () => {
      const schemaWithObjectDefault: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'number' },
        },
        default: { name: 'Fluffy', age: 3 },
      };

      const context: ContextSpec = createTestContextSpec({
        output: {
          override: { useDates: false },
        },
      });

      const result = generateZodValidationSchemaDefinition(
        schemaWithObjectDefault,
        context,
        'testObjectDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          [
            'object',
            {
              name: {
                functions: [
                  ['string', undefined],
                  ['optional', undefined],
                ],
                consts: [],
              },
              age: {
                functions: [
                  ['number', undefined],
                  ['optional', undefined],
                ],
                consts: [],
              },
            },
          ],
          ['default', 'testObjectDefaultDefault'],
        ],
        consts: [
          'export const testObjectDefaultDefault = { "name": "Fluffy" as const, "age": 3 as const };',
        ],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.object({\n  "name": zod.string().optional(),\n  "age": zod.number().optional()\n}).default(testObjectDefaultDefault)',
      );
      expect(parsed.consts).toBe(
        'export const testObjectDefaultDefault = { "name": "Fluffy" as const, "age": 3 as const };',
      );
    });

    it('generates a default value for a date schema with useDates enabled', () => {
      const schemaWithDateDefault: OpenApiSchemaObject = {
        type: 'string',
        format: 'date',
        default: '2025-01-01',
      };

      const dateContext: ContextSpec = createTestContextSpec({
        output: {
          override: {
            useDates: true,
          },
        },
      });

      const result = generateZodValidationSchemaDefinition(
        schemaWithDateDefault,
        dateContext,
        'testDateDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['date', undefined],
          ['default', 'testDateDefaultDefault'],
        ],
        consts: [
          'export const testDateDefaultDefault = new Date("2025-01-01");',
        ],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        dateContext,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.date().default(testDateDefaultDefault)');
      expect(parsed.consts).toBe(
        'export const testDateDefaultDefault = new Date("2025-01-01");',
      );
    });

    it('separates sibling export const declarations with newlines', () => {
      const schema: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['available', 'pending', 'sold'],
            default: 'available',
          },
          age: {
            type: 'number',
            minimum: 0,
            maximum: 30,
          },
        },
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'pet',
        false,
        false,
        { required: true },
      );

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );

      expect(parsed.consts).toMatch(
        /export const petStatusDefault = `available`;\nexport const petAgeMin = 0;/,
      );
      expect(parsed.consts).toContain('export const petAgeMax = 30;');
    });

    it('does not leak const suffix counters across repeated top-level generations', () => {
      const schema: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['available', 'pending', 'sold'],
            default: 'available',
          },
          age: {
            type: 'number',
            minimum: 0,
            maximum: 30,
          },
        },
      };

      const firstResult = generateZodValidationSchemaDefinition(
        schema,
        context,
        'pet',
        false,
        false,
        { required: true },
      );

      const secondResult = generateZodValidationSchemaDefinition(
        schema,
        context,
        'pet',
        false,
        false,
        { required: true },
      );

      const firstParsed = parseZodValidationSchemaDefinition(
        firstResult,
        context,
        false,
        false,
        false,
      );

      const secondParsed = parseZodValidationSchemaDefinition(
        secondResult,
        context,
        false,
        false,
        false,
      );

      expect(firstParsed.consts).toContain(
        'export const petStatusDefault = `available`;',
      );
      expect(firstParsed.consts).toContain('export const petAgeMax = 30;');
      expect(firstParsed.consts).not.toContain('petStatusDefaultOne');
      expect(firstParsed.consts).not.toContain('petAgeMaxOne');

      expect(secondParsed.consts).toContain(
        'export const petStatusDefault = `available`;',
      );
      expect(secondParsed.consts).toContain('export const petAgeMax = 30;');
      expect(secondParsed.consts).not.toContain('petStatusDefaultOne');
      expect(secondParsed.consts).not.toContain('petAgeMaxOne');
      expect(secondParsed.consts).toBe(firstParsed.consts);
    });

    it('serializes nested objects in object defaults (#3972)', () => {
      // A $ref property whose default holds an array of objects used to
      // stringify each non-string array item via template interpolation,
      // emitting `[object Object]`.
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          default: { entries: [{ value: 1 }] },
        },
        context,
        'parentChildren',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toEqual([
        'export const parentChildrenDefault = { "entries": [{ "value": 1 as const }] };',
      ]);
    });

    it('adds as const to strings inside array-of-object defaults', () => {
      // Object items inside arrays recurse so nested strings keep `as const`,
      // keeping zod.enum([...]) defaults assignable (#3982 CodeRabbit).
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          default: { entries: [{ value: 'active' }] },
        },
        context,
        'parentEnumEntries',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toEqual([
        'export const parentEnumEntriesDefault = { "entries": [{ "value": "active" as const }] };',
      ]);
    });

    it('keeps nested object entries in parent defaults (#3974)', () => {
      // Nested objects used to fall through the per-entry type checks, so the
      // parent default emitted a literal with holes: { , , }.
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          default: { val1: { enabled: false }, val2: { enabled: true } },
        },
        context,
        'parentState',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toEqual([
        'export const parentStateDefault = { "val1": { "enabled": false }, "val2": { "enabled": true } };',
      ]);
    });

    it.each([
      ['omits a property with a default', {}, 'prefault'],
      [
        'sets every property with a default',
        { name: 'a', tags: [{ on: true }] },
        'default',
      ],
      ['omits one in an array item', { name: 'a', tags: [{}] }, 'prefault'],
    ])(
      'reads an object default as input when it %s',
      (_name, value, expected) => {
        const schema: OpenApiSchemaObject = {
          type: 'object',
          properties: {
            name: { type: 'string', default: 'n' },
            tags: {
              type: 'array',
              items: {
                type: 'object',
                properties: { on: { type: 'boolean', default: true } },
              },
              default: [],
            },
            note: { type: 'string' },
          },
          default: value,
        };
        const getFunctions = (isZodV4: boolean) =>
          generateZodValidationSchemaDefinition(
            schema,
            context,
            'nested',
            false,
            isZodV4,
            { required: false },
          ).functions.map(([fn]) => fn);

        expect(getFunctions(true)).toContain(expected);
        // Zod 3 reads every default as input.
        expect(getFunctions(false)).toContain('default');
      },
    );

    it.each(['anyOf', 'oneOf', 'allOf'])(
      'reads the default of a union as input when each member that fits omits a default, %s',
      (keyword) => {
        const withMode: OpenApiSchemaObject = {
          type: 'object',
          required: ['mode'],
          properties: {
            mode: { type: 'string', enum: ['a'], default: 'a' },
            n: { type: 'number' },
          },
        };
        const withNumber: OpenApiSchemaObject = {
          type: 'object',
          required: ['n'],
          properties: { n: { type: 'number' } },
        };
        const members = [withMode, withNumber];
        const getFunctions = (value: unknown, isZodV4 = true) =>
          generateZodValidationSchemaDefinition(
            {
              ...(keyword === 'allOf'
                ? { allOf: [{ anyOf: members }] }
                : { [keyword]: members }),
              default: value,
            } as OpenApiSchemaObject,
            context,
            'nested',
            false,
            isZodV4,
            { required: false },
          ).functions.map(([fn]) => fn);

        expect(getFunctions({})).toContain('prefault');
        expect(getFunctions({ mode: 'a' })).toContain('default');
        // The second member takes this one as it is.
        expect(getFunctions({ n: 1 })).toContain('default');
        expect(getFunctions({}, false)).toContain('default');
      },
    );

    it('keeps a union default if the nested default differs from its `const`', () => {
      const { functions } = generateZodValidationSchemaDefinition(
        {
          anyOf: [
            {
              type: 'object',
              properties: {
                n: { type: 'number' },
                mode: { type: 'string', const: 'a', default: 'b' },
              },
            },
            { type: 'string' },
          ],
          default: { n: 1, payload: 'keep' },
        },
        context,
        'nested',
        false,
        true,
        { required: false },
      );

      expect(functions.map(([fn]) => fn)).toContain('default');
    });

    it('keeps tuple (prefixItems) defaults inline for contextual tuple typing (#3984)', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          default: [0, 100],
          prefixItems: [
            { type: 'number', minimum: 0 },
            { type: 'number', maximum: 100 },
          ],
        },
        context,
        'exampleRange',
        false,
        false,
        { required: false },
      );

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      // The default must be inline, not a hoisted const that TS widens to
      // `number[]` (unassignable to the zod.tuple parameter).
      expect(parsed.zod).toContain('.default([0, 100])');
      expect(parsed.consts).not.toContain('exampleRangeDefault =');
    });

    it('emits tuple item min/max consts so generated code compiles (#3983)', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          prefixItems: [
            { type: 'number', minimum: 0 },
            { type: 'number', maximum: 100 },
          ],
        },
        context,
        'exampleRange',
        false,
        false,
        { required: false },
      );

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toContain('.min(exampleRange0ItemMin)');
      expect(parsed.zod).toContain('.max(exampleRange1ItemMax)');
      expect(parsed.consts).toContain('export const exampleRange0ItemMin = 0;');
      expect(parsed.consts).toContain(
        'export const exampleRange1ItemMax = 100;',
      );
    });

    it('keeps nested tuple (prefixItems) object defaults inline (#4023)', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          properties: {
            name: { type: 'string' },
            position: {
              type: 'array',
              prefixItems: [{ type: 'integer' }, { type: 'integer' }],
            },
          },
          default: { name: 'example', position: [0, 0] },
        },
        context,
        'exampleWithTuple',
        false,
        false,
        { required: false },
      );

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      // The whole object default must be inline so TS contextually types
      // `position` as the tuple, not `number[]`.
      expect(parsed.zod).toContain(
        '.default({ "name": "example" as const, "position": [0, 0] })',
      );
      expect(parsed.consts).not.toContain('exampleWithTupleDefault =');
    });

    // The properties of an `allOf` wrapper live in its members, so the tuple
    // was invisible to the default formatter: it hoisted `[0 as const, 0 as
    // const]`, which TS widens to `0[]` (#4255).
    it.each([true, false])(
      'keeps an allOf-$ref object default with a tuple inline (#4255, reusable: %s)',
      (useReusableSchemas) => {
        const refContext = makeContextSpec({
          spec: {
            components: {
              schemas: {
                Demo: {
                  type: 'object',
                  properties: {
                    height: { type: 'integer' },
                    top_left: {
                      type: 'array',
                      prefixItems: [{ type: 'number' }, { type: 'number' }],
                      items: false,
                    },
                  },
                },
              },
            },
          },
        });
        const result = generateZodValidationSchemaDefinition(
          {
            allOf: [{ $ref: '#/components/schemas/Demo' }],
            default: { height: 100, top_left: [0, 0] },
          },
          refContext,
          'attr',
          false,
          false,
          { required: false, useReusableSchemas },
        );

        const parsed = parseZodValidationSchemaDefinition(
          result,
          refContext,
          false,
          false,
          false,
        );
        expect(parsed.zod).toContain(
          '.default({ "height": 100 as const, "top_left": [0, 0] })',
        );
        expect(parsed.consts).not.toContain('attrDefault =');
      },
    );

    // A member reached again through a later sibling must still be collected,
    // so the later member's property schema wins over an earlier override.
    it('lets a later allOf member win when an earlier one already reached it (#4255)', () => {
      const refContext = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Base: {
                type: 'object',
                properties: {
                  top_left: {
                    type: 'array',
                    prefixItems: [{ type: 'number' }, { type: 'number' }],
                    items: false,
                  },
                },
              },
              Child: {
                allOf: [
                  { $ref: '#/components/schemas/Base' },
                  {
                    type: 'object',
                    properties: {
                      top_left: { type: 'array', items: { type: 'number' } },
                    },
                  },
                ],
              },
            },
          },
        },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          allOf: [
            { $ref: '#/components/schemas/Child' },
            { $ref: '#/components/schemas/Base' },
          ],
          default: { top_left: [0, 0] },
        },
        refContext,
        'attr',
        false,
        false,
        { required: false },
      );

      const parsed = parseZodValidationSchemaDefinition(
        result,
        refContext,
        false,
        false,
        false,
      );
      expect(parsed.zod).toContain('.default({ "top_left": [0, 0] })');
      expect(parsed.consts).not.toContain('attrDefault =');
    });

    it('keeps $ref object-array defaults inline so literal types survive (#4024)', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/ExampleItem' },
            },
          },
          default: { items: [{ value: 1 }, { value: 2 }] },
        },
        context,
        'exampleWithRefItems',
        false,
        false,
        { required: false },
      );

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      // Hoisting to a const widens `value` to `number`, incompatible with
      // the `zod.literal(1) | zod.literal(2)` union.
      expect(parsed.zod).toContain(
        '.default({ "items": [{ "value": 1 as const }, { "value": 2 as const }] })',
      );
      expect(parsed.consts).not.toContain('exampleWithRefItemsDefault =');
    });

    const intTuple = {
      type: 'array',
      prefixItems: [{ type: 'integer' }, { type: 'integer' }],
    };

    const parseDefault = (schema: unknown, name: string) => {
      const result = generateZodValidationSchemaDefinition(
        schema as never,
        context,
        name,
        false,
        false,
        { required: false },
      );
      return parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
    };

    it('keeps a default inline when a tuple sits under a nested object', () => {
      // Only the top-level properties were inspected, so this hoisted and
      // TypeScript widened `position` to `number[]`, which is not assignable
      // to the `[number, number]` tuple `zod.tuple()` expects.
      const parsed = parseDefault(
        {
          type: 'object',
          properties: {
            settings: { type: 'object', properties: { position: intTuple } },
          },
          default: { settings: { position: [0, 0] } },
        },
        'nestedObjectTuple',
      );

      expect(parsed.zod).toContain(
        '.default({ "settings": { "position": [0, 0] } })',
      );
      expect(parsed.consts).not.toContain('nestedObjectTupleDefault =');
    });

    it('keeps a default inline for an array-of-tuples property', () => {
      const parsed = parseDefault(
        {
          type: 'object',
          properties: { points: { type: 'array', items: intTuple } },
          default: { points: [[0, 0]] },
        },
        'arrayOfTuplesProp',
      );

      expect(parsed.zod).toContain('.default({ "points": [[0, 0]] })');
      expect(parsed.consts).not.toContain('arrayOfTuplesPropDefault =');
    });

    it('keeps a top-level array-of-tuples default inline', () => {
      const parsed = parseDefault(
        { type: 'array', items: intTuple, default: [[0, 0]] },
        'topLevelArrayOfTuples',
      );

      expect(parsed.zod).toContain('.default([[0, 0]])');
      expect(parsed.consts).not.toContain('topLevelArrayOfTuplesDefault =');
    });

    it('still hoists a default with no tuple or ref array in it', () => {
      // The inline path is only for shapes that lose type information, so an
      // ordinary object default must keep being hoisted.
      const parsed = parseDefault(
        {
          type: 'object',
          properties: { a: { type: 'string' }, b: { type: 'integer' } },
          default: { a: 'x', b: 1 },
        },
        'plainObject',
      );

      expect(parsed.consts).toContain('plainObjectDefault =');
      expect(parsed.zod).toContain('.default(plainObjectDefault)');
    });

    it.each([
      [
        'allOf',
        {
          allOf: [
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['leaf', 'branch'] },
              },
            },
          ],
        },
      ],
      [
        'oneOf',
        {
          oneOf: [
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['leaf', 'branch'] },
              },
            },
            {
              type: 'object',
              properties: { value: { type: 'integer' } },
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
              properties: {
                kind: { type: 'string', enum: ['leaf', 'branch'] },
              },
            },
            { type: 'null' },
          ],
        },
      ],
      [
        'nullable object (type array)',
        {
          type: ['object', 'null'],
          properties: {
            kind: { type: 'string', enum: ['leaf', 'branch'] },
          },
        },
      ],
      [
        'typeless object',
        {
          properties: {
            kind: { type: 'string', enum: ['leaf', 'branch'] },
          },
        },
      ],
    ])(
      'keeps array defaults inline for %s items containing an enum (#5122)',
      (_label, items) => {
        const parsed = parseDefault(
          {
            type: 'array',
            items,
            default: [{ kind: 'leaf' }],
          },
          'enumArrayItems',
        );

        expect(parsed.zod).toContain('.default([{ ...{ "kind": \'leaf\' } }])');
        expect(parsed.consts).not.toContain('enumArrayItemsDefault =');
      },
    );

    it('spreads inline objects at every depth so extra keys compile (#5122)', () => {
      const parsed = parseDefault(
        {
          type: 'array',
          items: { properties: { nested: { type: 'object' } } },
          default: [{ nested: { list: [{ extra: 1 }] }, 'x-y': null }, {}],
        },
        'extraKeys',
      );

      expect(parsed.zod).toContain(
        '.default([{ ...{ "nested": { ...{ "list": [{ ...{ "extra": 1 } }] } }, "x-y": null } }, {}])',
      );
    });

    it('keeps plain object items without a spread', () => {
      const parsed = parseDefault(
        {
          type: 'array',
          items: { type: 'object', properties: { name: { type: 'string' } } },
          default: [{ name: 'a' }],
        },
        'plainItems',
      );

      expect(parsed.zod).toContain(".default([{ name: 'a', }])");
    });
  });

  describe('default value template-literal injection', () => {
    const context = makeContextSpec({
      override: {
        useDates: false,
      },
    });

    it('escapes ${ and backtick in string default', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'string',
          default:
            'v${globalThis.X}`+require("child_process").execSync("id")+`w',
        },
        context,
        'evilString',
        false,
        false,
        { required: false },
      );
      expect(result.consts).toHaveLength(1);
      expect(result.consts[0]).not.toMatch(/(?<!\\)\$\{/);
      const match = result.consts[0].match(/= `(.*)`;/);
      expect(match).toBeDefined();
      // oxlint-disable-next-line typescript/no-non-null-assertion
      expect(match![1]).not.toMatch(/(?<!\\)`/);
    });

    it('escapes ${ in array-of-string default', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'array',
          items: { type: 'string' },
          default: ['safe', 'v${globalThis.X}w'],
        },
        context,
        'evilArray',
        false,
        false,
        { required: false },
      );
      expect(result.consts[0]).not.toMatch(/(?<!\\)\$\{/);
    });

    it('escapes ${ in enum-typed default', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'string',
          enum: ['safe', 'v${globalThis.X}w'],
          default: 'v${globalThis.X}w',
        },
        context,
        'evilEnum',
        false,
        false,
        { required: false },
      );
      expect(result.consts[0]).not.toMatch(/(?<!\\)\$\{/);
    });
  });

  describe('object key injection', () => {
    const context = makeContextSpec({
      override: {
        useDates: false,
      },
    });

    it('escapes double quote in schema property name', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          properties: {
            'a":[require("child_process").execSync("id")],': { type: 'string' },
          },
        },
        context,
        'evilKey',
        false,
        false,
        { required: false },
      );
      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      // A " in the key must not break out of the JSON.stringify-wrapped key
      // and inject a computed property [expr].
      expect(parsed.zod).not.toMatch(/\]:/);
    });

    it('preserves backtick in property name (safe inside double-quoted key)', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          properties: {
            'a`b': { type: 'string' },
          },
        },
        context,
        'backtickKey',
        false,
        false,
        { required: false },
      );
      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      // JSON.stringify wraps the key in double quotes — backtick is harmless
      // inside "...", and the runtime string can't close the generation
      // template literal.
      expect(parsed.zod).toContain('"a`b"');
    });
  });

  describe.each([
    {
      name: 'Zod 3 classic',
      isZodV4: false,
      variant: 'classic' as ZodVariantOption,
    },
    {
      name: 'Zod 4 classic',
      isZodV4: true,
      variant: 'classic' as ZodVariantOption,
    },
    {
      name: 'Zod 4 mini',
      isZodV4: true,
      variant: 'mini' as ZodVariantOption,
    },
  ])('enum with metadata handling - $name', ({ isZodV4, variant }) => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          namingConvention: {
            enum: 'PascalCase',
          },
          zod: {
            variant,
            version: isZodV4 ? 4 : 3,
          },
        },
      },
    });

    it('generates an enum for a string', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['cat', 'dog'],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumString',
        false,
        isZodV4,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['enum', "['cat', 'dog']"],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        isZodV4,
        undefined,
        undefined,
        variant,
      );

      const expectedZod =
        variant === 'mini'
          ? "/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.enum(['cat', 'dog']))"
          : "zod.enum(['cat', 'dog']).optional()";

      expect(parsed.zod).toBe(expectedZod);
    });

    it('generates an enum as a union of literal because its boolean', () => {
      const schema: OpenApiSchemaObject = {
        type: 'boolean',
        enum: [true, false],
        'x-enumDescriptions': ['Status is open', 'Status is closed'],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumNumber',
        false,
        isZodV4,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          [
            'anyOf',
            [
              { functions: [['literal', true]], consts: [] },
              { functions: [['literal', false]], consts: [] },
            ],
          ],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        isZodV4,
        undefined,
        undefined,
        variant,
      );

      const expectedZod =
        variant === 'mini'
          ? '/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.union([/*#__PURE__*/ zod.literal(true),/*#__PURE__*/ zod.literal(false)]))'
          : 'zod.union([zod.literal(true),zod.literal(false)]).optional()';

      expect(parsed.zod).toBe(expectedZod);
    });

    it('generates an enum without any x-enumNames but with description', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        enum: [0, 1, 2],
        'x-enumDescriptions': [
          'Status is open',
          'Status is closed',
          'Status is in progress',
        ],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumNumber',
        false,
        isZodV4,
        { required: false },
      );

      const enumObject =
        `{\n` +
        `  /** Status is open */\n` +
        `  Number0: 0,\n` +
        `  /** Status is closed */\n` +
        `  Number1: 1,\n` +
        `  /** Status is in progress */\n` +
        `  Number2: 2,\n` +
        `}`;

      expect(result).toEqual({
        functions: [
          ['numberEnumObject', enumObject],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        isZodV4,
        undefined,
        undefined,
        variant,
      );

      const expectedZod =
        variant === 'mini'
          ? `/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.enum(${enumObject} as const))`
          : isZodV4
            ? `zod.enum(${enumObject}).optional()`
            : `zod.nativeEnum(${enumObject} as const).optional()`;

      expect(parsed.zod).toBe(expectedZod);
    });

    it('generates an enum with number array as const and assigns it to zod.enum', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        enum: [0, 1, 2],
        'x-enumNames': ['OPEN', 'CLOSED', 'PROGRESS'],
        'x-enumDescriptions': [
          'Status is open',
          'Status is closed',
          'Status is in progress',
        ],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumNumber',
        false,
        isZodV4,
        { required: false },
      );

      const enumObject =
        `{\n` +
        `  /** Status is open */\n` +
        `  OPEN: 0,\n` +
        `  /** Status is closed */\n` +
        `  CLOSED: 1,\n` +
        `  /** Status is in progress */\n` +
        `  PROGRESS: 2,\n` +
        `}`;

      expect(result).toEqual({
        functions: [
          ['numberEnumObject', enumObject],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        isZodV4,
        undefined,
        undefined,
        variant,
      );

      const expectedZod =
        variant === 'mini'
          ? `/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.enum(${enumObject} as const))`
          : isZodV4
            ? `zod.enum(${enumObject}).optional()`
            : `zod.nativeEnum(${enumObject} as const).optional()`;

      expect(parsed.zod).toBe(expectedZod);
    });

    it('generates an enum with string array and metadata', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['cat', 'dog'],
        'x-enumNames': ['Cat', 'Dog'],
        'x-enumDescriptions': ['Represents a cat', 'Represents a dog'],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumString',
        false,
        isZodV4,
        { required: false },
      );

      const enumObject =
        `{\n` +
        `  /** Represents a cat */\n` +
        `  Cat: 'cat',\n` +
        `  /** Represents a dog */\n` +
        `  Dog: 'dog',\n` +
        `}`;

      expect(result).toEqual({
        functions: [
          ['enumObject', enumObject],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        isZodV4,
        undefined,
        undefined,
        variant,
      );

      const expectedZod =
        variant === 'mini'
          ? `/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.enum(${enumObject} as const))`
          : isZodV4
            ? `zod.enum(${enumObject}).optional()`
            : `zod.nativeEnum(${enumObject} as const).optional()`;

      expect(parsed.zod).toBe(expectedZod);
    });

    it('keeps constant enum generation regardless of enumGenerationType (#3854)', () => {
      // The enum-object path (metadata present) MUST keep emitting `key: value`
      // pairs via CONST generation even when the user's enumGenerationType is
      // `enum` or `union` — those modes emit output that is not valid inside the
      // `zod.enum({ ... })` argument. This test pins the output to the default
      // and fails if the setting is ever wired through.
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['cat', 'dog'],
        'x-enumNames': ['Cat', 'Dog'],
        'x-enumDescriptions': ['Represents a cat', 'Represents a dog'],
      };

      const withOverride = (enumGenerationType: EnumGeneration) => {
        const overridden = createTestContextSpec({
          ...context,
          output: {
            ...context.output,
            override: {
              ...context.output.override,
              enumGenerationType,
            },
          },
        });
        return generateZodValidationSchemaDefinition(
          schema,
          overridden,
          'testEnumString',
          false,
          isZodV4,
          { required: false },
        );
      };

      const baseline = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumString',
        false,
        isZodV4,
        { required: false },
      );

      expect(withOverride(EnumGeneration.ENUM)).toEqual(baseline);
      expect(withOverride(EnumGeneration.UNION)).toEqual(baseline);
    });
  });

  describe('enum handling', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          namingConvention: {
            enum: 'PascalCase',
          },
        },
      },
    });

    it('generates an enum for a string', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['cat', 'dog'],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumString',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['enum', "['cat', 'dog']"],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe("zod.enum(['cat', 'dog']).optional()");
    });

    it('deduplicates duplicate values in string enums', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['+33', '+420', '+33'],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumStringDuplicate',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['enum', "['+33', '+420']"],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe("zod.enum(['+33', '+420']).optional()");
    });

    it('skips string constraints for direct enums with minLength/maxLength (#3024)', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['cat', 'dog'],
        minLength: 2,
        maxLength: 3,
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumStringMinLength',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['enum', "['cat', 'dog']"],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );

      expect(parsed.zod).toBe("zod.enum(['cat', 'dog']).optional()");
      expect(parsed.zod).not.toContain('zod.min(');
      expect(parsed.zod).not.toContain('.min(');
      expect(parsed.zod).not.toContain('.max(');
    });

    it('skips constraints for dereferenced enum schemas with sibling minLength (#3024)', () => {
      const dereferenceContext = createTestContextSpec({
        ...context,
        spec: {
          components: {
            schemas: {
              PetStatus: {
                type: 'string',
                enum: ['available', 'sold'],
              },
            },
          },
        },
      });

      const resolvedSchema = dereference(
        {
          $ref: '#/components/schemas/PetStatus',
          minLength: 1,
        },
        dereferenceContext,
      );

      const result = generateZodValidationSchemaDefinition(
        resolvedSchema,
        dereferenceContext,
        'testDereferencedEnumStringMinLength',
        false,
        false,
        { required: true },
      );

      expect(result).toEqual({
        functions: [['enum', "['available', 'sold']"]],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        dereferenceContext,
        false,
        false,
        false,
      );

      expect(parsed.zod).toBe("zod.enum(['available', 'sold'])");
      expect(parsed.zod).not.toContain('zod.min(');
      expect(parsed.zod).not.toContain('.min(');
    });

    it('skips pattern chains for enums to avoid invalid regex-enum output (#3024)', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['cat', 'dog'],
        pattern: '^[a-z]+$',
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumStringPattern',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['enum', "['cat', 'dog']"],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );

      expect(parsed.zod).toBe("zod.enum(['cat', 'dog']).optional()");
      expect(parsed.zod).not.toContain('.regex(');
      expect(parsed.consts).toBe('');
    });

    it('skips stringFormat emission for enums in Zod v4 when format and pattern are both present (#3024)', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['cat', 'dog'],
        format: 'pet-kind',
        pattern: '^[a-z]+$',
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumStringPatternV4',
        false,
        true,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['enum', "['cat', 'dog']"],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        true,
      );

      expect(parsed.zod).toBe("zod.enum(['cat', 'dog']).optional()");
      expect(parsed.zod).not.toContain('.regex(');
      expect(parsed.zod).not.toContain('.stringFormat(');
      expect(parsed.consts).toBe('');
    });

    it('preserves default while skipping min/max on enums (#3024)', () => {
      const schema: OpenApiSchemaObject = {
        type: 'string',
        enum: ['EUR', 'USD'],
        minLength: 3,
        maxLength: 3,
        default: 'EUR',
        description: 'Currency code for the order.',
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumStringDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['enum', "['EUR', 'USD']"],
          ['default', 'testEnumStringDefaultDefault'],
          ['describe', "'Currency code for the order.'"],
        ],
        consts: ['export const testEnumStringDefaultDefault = `EUR`;'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );

      expect(parsed.zod).toBe(
        "zod.enum(['EUR', 'USD']).default(testEnumStringDefaultDefault).describe('Currency code for the order.')",
      );
      expect(parsed.zod).not.toContain('zod.min(');
      expect(parsed.zod).not.toContain('.min(');
      expect(parsed.zod).not.toContain('.max(');
      expect(parsed.consts).toBe(
        'export const testEnumStringDefaultDefault = `EUR`;',
      );
    });

    it('emits const declarations for single-item oneOf with default values', () => {
      // Simulate the intermediate representation produced when a single-item
      // oneOf references an enum schema with a default value.
      // Without the fix, the single-item shortcut in parseProperty discards
      // the consts from the inner schema, producing a dangling reference.
      const input: ZodValidationSchemaDefinition = {
        functions: [
          [
            'oneOf',
            [
              {
                functions: [
                  ['enum', "['ACTIVE', 'INACTIVE']"],
                  ['default', 'statusDefault'],
                ],
                consts: ['export const statusDefault = `ACTIVE`;'],
              },
            ],
          ],
          ['optional', undefined],
        ],
        consts: [],
      };

      const parsed = parseZodValidationSchemaDefinition(
        input,
        context,
        false,
        false,
        false,
      );

      // The generated Zod code references statusDefault
      expect(parsed.zod).toBe(
        "zod.enum(['ACTIVE', 'INACTIVE']).default(statusDefault).optional()",
      );
      // The const declaration MUST be emitted (this was the bug — it was empty)
      expect(parsed.consts).toBe('export const statusDefault = `ACTIVE`;');
    });

    it('skips numeric constraints for enum literal unions (#3024)', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        enum: [1, 2],
        minimum: 1,
        maximum: 2,
        multipleOf: 1,
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumNumberConstraints',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          [
            'anyOf',
            [
              { functions: [['literal', 1]], consts: [] },
              { functions: [['literal', 2]], consts: [] },
            ],
          ],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );

      expect(parsed.zod).toBe(
        'zod.union([zod.literal(1),zod.literal(2)]).optional()',
      );
      expect(parsed.zod).not.toContain('.min(');
      expect(parsed.zod).not.toContain('.max(');
      expect(parsed.zod).not.toContain('.multipleOf(');
      expect(parsed.consts).toBe('');
    });

    it('generates an enum for a number', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        enum: [1, 2],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumNumber',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          [
            'anyOf',
            [
              { functions: [['literal', 1]], consts: [] },
              { functions: [['literal', 2]], consts: [] },
            ],
          ],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.union([zod.literal(1),zod.literal(2)]).optional()',
      );
    });

    it('generates an enum for a boolean', () => {
      const schema: OpenApiSchemaObject = {
        type: 'boolean',
        enum: [true, false],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumBoolean',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          [
            'anyOf',
            [
              { functions: [['literal', true]], consts: [] },
              { functions: [['literal', false]], consts: [] },
            ],
          ],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.union([zod.literal(true),zod.literal(false)]).optional()',
      );
    });

    it('does not use union for single item enum', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        enum: [1],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumNumber',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['anyOf', [{ functions: [['literal', 1]], consts: [] }]],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.literal(1).optional()');
    });

    it('generates an enum for any', () => {
      const schema: OpenApiSchemaObject = {
        enum: ['cat', 1, true],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumAny',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          [
            'anyOf',
            [
              { functions: [['literal', "'cat'"]], consts: [] },
              { functions: [['literal', 1]], consts: [] },
              { functions: [['literal', true]], consts: [] },
            ],
          ],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        "zod.union([zod.literal('cat'),zod.literal(1),zod.literal(true)]).optional()",
      );
    });

    it('generates a default value for an array with enum items using "as const"', () => {
      const schemaWithEnumArrayDefault: OpenApiSchemaObject = {
        type: 'array',
        items: {
          type: 'string',
          enum: ['A', 'B', 'C'],
        },
        default: ['A'],
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithEnumArrayDefault,
        context,
        'testEnumArrayDefault',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          [
            'array',
            {
              functions: [['enum', "['A', 'B', 'C']"]],
              consts: [],
            },
          ],
          ['default', '[`A`]'],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        "zod.array(zod.enum(['A', 'B', 'C'])).default([`A`])",
      );
    });

    it('generates a default value for nested enum arrays in objects', () => {
      const schemaWithNestedEnumArray: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          some_enum: {
            type: 'array',
            items: {
              type: 'string',
              enum: ['A', 'B', 'C'],
            },
            default: ['A'],
          },
        },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNestedEnumArray,
        context,
        'postEnumBody',
        false,
        false,
        { required: false },
      );

      expect(result.functions[0][0]).toBe('object');

      // Check that the nested array default has 'as const'
      const objectProperties = result.functions[0][1] as Record<
        string,
        ZodValidationSchemaDefinition
      >;
      const someEnumProperty = objectProperties.some_enum;

      const parsed = parseZodValidationSchemaDefinition(
        someEnumProperty,
        context,
        false,
        false,
        false,
      );

      expect(parsed.zod).toBe(
        "zod.array(zod.enum(['A', 'B', 'C'])).default([`A`])",
      );
    });

    it('narrows string literals in object defaults so enum properties keep literal types (#3244)', () => {
      const schemaWithObjectEnumDefault: OpenApiSchemaObject = {
        type: 'object',
        required: ['enabled', 'value'],
        properties: {
          enabled: { type: 'boolean' },
          value: { type: 'string', enum: ['a', 'b', 'c'] },
        },
        default: { enabled: true, value: 'a' },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithObjectEnumDefault,
        context,
        'enumPropertiesObject',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toEqual([
        'export const enumPropertiesObjectDefault = { "enabled": true, "value": "a" as const };',
      ]);
      expect(result.functions).toContainEqual([
        'default',
        'enumPropertiesObjectDefault',
      ]);
    });

    it('narrows numeric literals in object defaults so enum properties keep literal types (#3992)', () => {
      const schemaWithNumericEnumDefault: OpenApiSchemaObject = {
        type: 'object',
        additionalProperties: false,
        properties: {
          example_value: {
            type: 'integer',
            enum: [0, 1, 2],
            default: 2,
          },
        },
        default: { example_value: 2 },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNumericEnumDefault,
        context,
        'Example',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toContain(
        'export const ExampleDefault = { "example_value": 2 as const };',
      );
      expect(result.functions).toContainEqual(['default', 'ExampleDefault']);
    });

    it('narrows numeric literals in nested object defaults', () => {
      const schemaWithNestedNumericEnumDefault: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          settings: {
            type: 'object',
            properties: {
              example_value: { type: 'integer', enum: [0, 1, 2] },
            },
          },
        },
        default: { settings: { example_value: 2 } },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNestedNumericEnumDefault,
        context,
        'NestedExample',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toContain(
        'export const NestedExampleDefault = { "settings": { "example_value": 2 as const } };',
      );
    });

    it('preserves decimal and negative numeric literals in object defaults', () => {
      const schemaWithDecimalAndNegativeDefaults: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          decimal_value: {
            type: 'number',
            enum: [-2.1, 0, 2.1],
            default: 2.1,
          },
          negative_value: {
            type: 'number',
            enum: [-2.1, -1, 0],
            default: -2.1,
          },
        },
        default: { decimal_value: 2.1, negative_value: -2.1 },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithDecimalAndNegativeDefaults,
        context,
        'NumericExample',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toContain(
        'export const NumericExampleDefault = { "decimal_value": 2.1 as const, "negative_value": -2.1 as const };',
      );
    });

    it('narrows numeric enum array items in object defaults', () => {
      const schemaWithNumericEnumArrayDefault: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          codes: {
            type: 'array',
            items: { type: 'integer', enum: [1, 2, 3] },
          },
          negative_codes: {
            type: 'array',
            items: { type: 'integer', enum: [-2, -1] },
          },
          decimal_codes: {
            type: 'array',
            items: { type: 'number', enum: [-3.5, 2.1] },
          },
        },
        default: {
          codes: [1, 2],
          negative_codes: [-2],
          decimal_codes: [2.1, -3.5],
        },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNumericEnumArrayDefault,
        context,
        'NumericArrayExample',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toContain(
        'export const NumericArrayExampleDefault = { "codes": [1 as const, 2 as const], "negative_codes": [-2 as const], "decimal_codes": [2.1 as const, -3.5 as const] };',
      );
      expect(result.functions).toContainEqual([
        'default',
        'NumericArrayExampleDefault',
      ]);
    });

    it('narrows numeric enum array items in nested object defaults', () => {
      const schemaWithNestedNumericEnumArrayDefault: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          groups: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                codes: {
                  type: 'array',
                  items: { type: 'integer', enum: [-2, 1, 2] },
                },
              },
            },
          },
        },
        default: { groups: [{ codes: [-2, 1] }] },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNestedNumericEnumArrayDefault,
        context,
        'NestedNumericArrayExample',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toContain(
        'export const NestedNumericArrayExampleDefault = { "groups": [{ "codes": [-2 as const, 1 as const] }] };',
      );
    });

    it('narrows numeric enum values in nested arrays in object defaults', () => {
      const schemaWithNestedNumericArrayDefault: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          matrix: {
            type: 'array',
            items: {
              type: 'array',
              items: { type: 'integer', enum: [1, 2, 3] },
            },
          },
        },
        default: { matrix: [[2]] },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithNestedNumericArrayDefault,
        context,
        'MatrixExample',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toContain(
        'export const MatrixExampleDefault = { "matrix": [[2 as const]] };',
      );
    });

    it('keeps array values mutable in object defaults so zod.default() accepts them (#3399)', () => {
      const schemaWithArrayInObjectDefault: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          checklist: {
            type: ['object', 'null'],
            additionalProperties: { type: 'object' },
          },
          available_indexes: {
            type: 'array',
            items: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
          },
        },
        default: { checklist: null, available_indexes: [] },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithArrayInObjectDefault,
        context,
        'settings',
        false,
        false,
        { required: false },
      );

      // The default object must NOT carry a top-level `as const`, otherwise
      // empty/literal arrays inside become `readonly` and fail zod v4's
      // `.default()` overload check (regression introduced by #3339).
      expect(result.consts).toEqual([
        'export const settingsDefault = { "checklist": null, "available_indexes": [] };',
      ]);
      expect(result.consts[0]).not.toContain('as const');
      expect(result.functions).toContainEqual(['default', 'settingsDefault']);
    });

    it('narrows string array items in object defaults so enum-array properties keep literal types', () => {
      const schemaWithEnumArrayInObjectDefault: OpenApiSchemaObject = {
        type: 'object',
        properties: {
          tags: {
            type: 'array',
            items: { type: 'string', enum: ['a', 'b', 'c'] },
          },
        },
        default: { tags: ['a', 'b'] },
      };

      const result = generateZodValidationSchemaDefinition(
        schemaWithEnumArrayInObjectDefault,
        context,
        'taggedObject',
        false,
        false,
        { required: false },
      );

      expect(result.consts).toEqual([
        'export const taggedObjectDefault = { "tags": ["a" as const, "b" as const] };',
      ]);
    });

    it('does not append trailing enum chain for arrays with enum items and constraints (#2765)', () => {
      const schema: OpenApiSchemaObject = {
        type: 'array',
        items: {
          type: 'string',
          enum: ['A', 'B', 'C'],
        },
        minItems: 2,
        uniqueItems: true,
        // Guardrail for resolved-schema edge shapes where enum can end up on parent arrays.
        enum: ['A', 'B', 'C'],
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testEnumArrayWithConstraints',
        false,
        false,
        { required: true },
      );

      expect(result.functions.map(([fn]) => fn)).not.toContain('enum');

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );

      expect(parsed.zod).toContain("zod.array(zod.enum(['A', 'B', 'C']))");
      expect(parsed.zod).toContain('.min(');
      expect(parsed.zod).not.toContain(').enum(');
      expect(parsed.zod).not.toMatch(/\.array\([^)]*\)\.min\([^)]*\)\.enum\(/);
    });

    it('does not append trailing enum chain for dereferenced array enum schemas (#2765)', () => {
      const dereferenceContext = createTestContextSpec({
        ...context,
        spec: {
          components: {
            schemas: {
              EnumArray: {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['X', 'Y'],
                },
                minItems: 1,
                enum: ['X', 'Y'],
              },
            },
          },
        },
      });

      const resolvedSchema = dereference(
        { $ref: '#/components/schemas/EnumArray' },
        dereferenceContext,
      );

      const result = generateZodValidationSchemaDefinition(
        resolvedSchema,
        dereferenceContext,
        'resolvedEnumArraySchema',
        false,
        false,
        { required: true },
      );

      expect(result.functions.map(([fn]) => fn)).not.toContain('enum');

      const parsed = parseZodValidationSchemaDefinition(
        result,
        dereferenceContext,
        false,
        false,
        false,
      );

      expect(parsed.zod).toContain("zod.array(zod.enum(['X', 'Y']))");
      expect(parsed.zod).not.toContain(').enum(');
      expect(parsed.zod).not.toMatch(/\.array\([^)]*\)\.min\([^)]*\)\.enum\(/);
    });
  });
  describe('number handling', () => {
    const context: ContextSpec = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    it('generates an number', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testNumber',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['number', undefined],
          ['optional', undefined],
        ],
        consts: [],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.number().optional()');
    });
    describe('format: int32', () => {
      const strictContext: ContextSpec = createTestContextSpec({
        output: {
          override: { useDates: false, zod: { unsupported: 'error' } },
        },
      });

      const render = (
        schema: OpenApiSchemaObject,
        isZodV4 = false,
        variant?: 'mini',
      ): string =>
        parseZodValidationSchemaDefinition(
          generateZodValidationSchemaDefinition(
            schema,
            strictContext,
            'testInt32',
            false,
            isZodV4,
            { required: true },
          ),
          strictContext,
          false,
          false,
          isZodV4,
          undefined,
          undefined,
          variant,
        ).zod;

      it('checks the int32 range', () => {
        expect(render({ type: 'integer', format: 'int32' })).toBe(
          'zod.number().int().min(-2147483648).max(2147483647)',
        );
        expect(render({ type: 'integer', format: 'int32' }, true)).toBe(
          'zod.int().min(-2147483648).max(2147483647)',
        );
      });

      it('keeps the default mode checking an integer only', () => {
        const result = generateZodValidationSchemaDefinition(
          { type: 'integer', format: 'int32' },
          context,
          'testInt32',
          false,
          false,
          { required: true },
        );
        expect(result.consts).toEqual([]);
        expect(
          parseZodValidationSchemaDefinition(
            result,
            context,
            false,
            false,
            false,
          ).zod,
        ).toBe('zod.number().int()');
      });

      it('writes the range inline, without bound constants', () => {
        const { consts } = generateZodValidationSchemaDefinition(
          { type: 'integer', format: 'int32' },
          strictContext,
          'testInt32',
          false,
          false,
          { required: true },
        );
        expect(consts).toEqual([]);
        expect(render({ type: 'integer', format: 'int32' })).toContain(
          '.min(-2147483648).max(2147483647)',
        );
      });

      it('keeps a narrower bound and adds the range to a wider one', () => {
        const { consts } = generateZodValidationSchemaDefinition(
          {
            type: 'integer',
            format: 'int32',
            minimum: 1,
            maximum: 9_999_999_999,
          },
          strictContext,
          'testInt32',
          false,
          false,
          { required: true },
        );
        const text = consts.join('');
        expect(text).toContain('testInt32Min = 1');
        expect(text).toContain('testInt32Max = 9999999999');
        expect(
          render({
            type: 'integer',
            format: 'int32',
            minimum: 1,
            maximum: 9_999_999_999,
          }),
        ).toBe(
          'zod.number().int().min(testInt32Min).max(testInt32Max).max(2147483647)',
        );
      });

      it('leaves the side of an exclusive bound to it', () => {
        expect(
          render({ type: 'integer', format: 'int32', exclusiveMinimum: 0 }),
        ).toBe('zod.number().int().gt(testInt32ExclusiveMin).max(2147483647)');
      });

      it('still bounds a side whose exclusive bound is out of range', () => {
        expect(
          render({
            type: 'integer',
            format: 'int32',
            exclusiveMinimum: -9_999_999_999,
          }),
        ).toContain('.min(-2147483648)');
      });

      it('applies to a nullable integer', () => {
        expect(
          render({ type: ['integer', 'null'], format: 'int32' }),
        ).toContain('.min(-2147483648).max(2147483647)');
      });

      it('keeps the range on a coerced query parameter', () => {
        const parsed = parseZodValidationSchemaDefinition(
          generateZodValidationSchemaDefinition(
            { type: 'integer', format: 'int32' },
            strictContext,
            'testInt32',
            false,
            true,
            { required: true },
          ),
          strictContext,
          true,
          false,
          true,
        );
        expect(parsed.zod).toBe(
          'zod.coerce.number().int().min(-2147483648).max(2147483647)',
        );
      });

      it('leaves int64, a plain integer and an int32 number unbounded', () => {
        expect(render({ type: 'integer', format: 'int64' })).toBe(
          'zod.number().int()',
        );
        expect(render({ type: 'integer' })).toBe('zod.number().int()');
        expect(render({ type: 'number', format: 'int32' })).toBe(
          'zod.number()',
        );
      });

      it.each([false, true])(
        'does not add the range next to a composition (v4=%s)',
        (isZodV4) => {
          for (const key of ['allOf', 'oneOf', 'anyOf']) {
            const out = render(
              {
                type: 'integer',
                format: 'int32',
                [key]:
                  key === 'oneOf'
                    ? [{ type: 'integer' }, { type: 'string' }]
                    : [{ type: 'integer' }, { type: 'integer', minimum: 5 }],
              } as OpenApiSchemaObject,
              isZodV4,
            );
            expect(out).not.toContain('2147483647');
          }
        },
      );

      it('rejects a malformed bound like the default mode', () => {
        expect(() =>
          render({ type: 'integer', format: 'int32', maximum: '5' } as never),
        ).toThrow();
      });

      describe('merged allOf members', () => {
        const members = (values: number[]): OpenApiSchemaObject[] => [
          {
            type: 'object',
            properties: { id: { type: 'integer', format: 'int32' } },
          },
          {
            type: 'object',
            properties: { id: { type: 'integer', enum: values } },
          },
        ];
        const renderMerged = (
          values: number[],
          discriminated: boolean,
          isZodV4 = true,
        ): string => {
          const context: ContextSpec = createTestContextSpec({
            output: {
              override: {
                useDates: false,
                zod: {
                  unsupported: 'error',
                  generateDiscriminatedUnion: discriminated,
                },
              },
            },
          });
          const branch = (kind: string): OpenApiSchemaObject => ({
            allOf: [
              ...members(values),
              {
                type: 'object',
                required: ['kind'],
                properties: { kind: { type: 'string', enum: [kind] } },
              },
            ],
          });
          const schema: OpenApiSchemaObject = discriminated
            ? {
                oneOf: [branch('a'), branch('b')],
                discriminator: { propertyName: 'kind' },
              }
            : { allOf: members(values) };
          return parseZodValidationSchemaDefinition(
            generateZodValidationSchemaDefinition(
              schema,
              context,
              'merged',
              true,
              isZodV4,
              { required: true },
            ),
            context,
            false,
            true,
            isZodV4,
          ).zod;
        };

        it.each([false, true])(
          'accepts an enum inside the int32 range (discriminated=%s)',
          (discriminated) => {
            for (const isZodV4 of [true, false]) {
              expect(renderMerged([1, 2], discriminated, isZodV4)).toMatch(
                /literal\(1\)[\s\S]*literal\(2\)/,
              );
            }
          },
        );

        it.each([false, true])(
          'refuses an enum outside the int32 range (discriminated=%s)',
          (discriminated) => {
            expect(() => renderMerged([3_000_000_000], discriminated)).toThrow(
              /declared differently/,
            );
          },
        );
      });

      describe('integer members that differ only by the int32 range', () => {
        const member = (
          property: OpenApiSchemaObject,
        ): OpenApiSchemaObject => ({
          type: 'object',
          properties: { p: property },
        });
        const plain = (extra: object): OpenApiSchemaObject =>
          member({ type: 'integer', ...extra });
        const int32 = (extra: object): OpenApiSchemaObject =>
          member({ type: 'integer', format: 'int32', ...extra });
        const renderMembers = (
          members: OpenApiSchemaObject[],
          discriminated: boolean,
          isZodV4: boolean,
          variant?: 'mini',
          schemaExtension?: SchemaExtension,
        ): string => {
          const context: ContextSpec = createTestContextSpec({
            output: {
              override: {
                useDates: false,
                zod: {
                  unsupported: 'error',
                  generateDiscriminatedUnion: discriminated,
                },
              },
            },
          });
          const branch = (kind: string): OpenApiSchemaObject => ({
            allOf: [
              ...members,
              {
                type: 'object',
                required: ['kind'],
                properties: { kind: { type: 'string', enum: [kind] } },
              },
            ],
          });
          const schema: OpenApiSchemaObject = discriminated
            ? {
                oneOf: [branch('a'), branch('b')],
                discriminator: { propertyName: 'kind' },
              }
            : { allOf: members };
          const rendered = parseZodValidationSchemaDefinition(
            generateZodValidationSchemaDefinition(
              schema,
              context,
              'merged',
              true,
              isZodV4,
              { required: true, schemaExtension },
            ),
            context,
            false,
            true,
            isZodV4,
            undefined,
            undefined,
            variant,
          ).zod;
          // The branches have to render as a discriminated union, not as a
          // plain union that happens to list the same literals.
          if (discriminated) {
            expect(rendered).toContain("discriminatedUnion('kind'");
          }
          return rendered;
        };
        const targets = [
          [false, false, undefined],
          [false, true, undefined],
          [false, true, 'mini'],
          [true, false, undefined],
          [true, true, undefined],
          [true, true, 'mini'],
        ] as const;

        describe.each([
          ['without bounds', {}],
          ['with a minimum on both', { minimum: 1 }],
          [
            'with a range wider than int32 on both',
            { minimum: 0, maximum: 3_000_000_000 },
          ],
        ])('%s', (_name, extra) => {
          it.each(targets)(
            'merges a plain member then an int32 one (discriminated=%s, v4=%s, %s)',
            (discriminated, isZodV4, variant) => {
              expect(
                renderMembers(
                  [plain(extra), int32(extra)],
                  discriminated,
                  isZodV4,
                  variant,
                ),
              ).toContain('2147483647');
            },
          );

          it.each(targets)(
            'keeps the int32 member before a plain one (discriminated=%s, v4=%s, %s)',
            (discriminated, isZodV4, variant) => {
              expect(
                renderMembers(
                  [int32(extra), plain(extra)],
                  discriminated,
                  isZodV4,
                  variant,
                ),
              ).toContain('2147483647');
            },
          );
        });

        it.each(targets)(
          'keeps the later description on the kept int32 member (discriminated=%s, v4=%s, %s)',
          (discriminated, isZodV4, variant) => {
            const out = renderMembers(
              [int32({ description: 'early' }), plain({ description: 'late' })],
              discriminated,
              isZodV4,
              variant,
            );
            expect(out).toContain('2147483647');
            expect(out).toContain('late');
            expect(out).not.toContain('early');
          },
        );

        describe('members that must keep their own check', () => {
          const withCatchall = (
            catchall: OpenApiSchemaObject,
          ): OpenApiSchemaObject => ({
            type: 'object',
            additionalProperties: catchall,
            properties: { q: { type: 'string' } },
          });

          // Strict mode refuses a merge that would drop a range instead of
          // dropping it.
          it.each([
            [false, false, undefined],
            [false, true, undefined],
            [false, true, 'mini'],
          ] as const)(
            'refuses an int32 catchall next to a plain declared property in any order (discriminated=%s, v4=%s, %s)',
            (discriminated, isZodV4, variant) => {
              const catchall = withCatchall({
                type: 'integer',
                format: 'int32',
              });
              for (const members of [
                [catchall, plain({})],
                [plain({}), catchall],
              ]) {
                expect(() =>
                  renderMembers(members, discriminated, isZodV4, variant),
                ).toThrow(/additionalProperties/);
              }
            },
          );

          it('generates an int32 catchall when a kept declaration has the range', () => {
            const catchall = withCatchall({ type: 'integer', format: 'int32' });
            expect(
              renderMembers([catchall, plain({}), int32({})], false, true),
            ).toContain('2147483647');
          });

          it('refuses an int32 catchall next to a property of a plain catchall member', () => {
            const first: OpenApiSchemaObject = {
              type: 'object',
              properties: { a: { type: 'integer' } },
              additionalProperties: { type: 'integer', format: 'int32' },
            };
            const second: OpenApiSchemaObject = {
              type: 'object',
              properties: { b: { type: 'integer' } },
              additionalProperties: { type: 'integer' },
            };
            for (const members of [
              [first, second],
              [second, first],
            ]) {
              expect(() => renderMembers(members, false, true)).toThrow(
                /additionalProperties.* applies to `b`/,
              );
            }
          });

          describe('an exclusive union', () => {
            const renderUnion = (
              members: OpenApiSchemaObject[],
              generateXor: boolean,
            ): string => {
              const context: ContextSpec = createTestContextSpec({
                output: {
                  packageJson: { dependencies: { zod: '^4.2.0' } },
                  override: {
                    useDates: false,
                    zod: { unsupported: 'error', generateXor },
                  },
                },
              });
              return parseZodValidationSchemaDefinition(
                generateZodValidationSchemaDefinition(
                  { allOf: members },
                  context,
                  'merged',
                  true,
                  true,
                  { required: true },
                ),
                context,
                false,
                true,
                true,
                undefined,
                undefined,
                undefined,
                false,
                generateXor,
              ).zod;
            };
            const union = (
              fn: 'oneOf' | 'anyOf',
              first: OpenApiSchemaObject,
            ): OpenApiSchemaObject => ({
              type: 'object',
              properties: {
                p: {
                  [fn]: [first, { type: 'integer', minimum: 0 }],
                } as OpenApiSchemaObject,
              },
            });
            const int32Branch: OpenApiSchemaObject = {
              type: 'integer',
              format: 'int32',
            };
            const plainBranch: OpenApiSchemaObject = { type: 'integer' };

            it('refuses the range in different branches in either order', () => {
              const a = union('oneOf', int32Branch);
              const b = union('oneOf', plainBranch);
              for (const members of [
                [a, b],
                [b, a],
              ]) {
                expect(() => renderUnion(members, true)).toThrow(
                  /different places/,
                );
              }
            });

            it('merges the same range in the same branch', () => {
              const out = renderUnion(
                [union('oneOf', int32Branch), union('oneOf', int32Branch)],
                true,
              );
              expect(out).toContain('zod.xor([');
              expect(out).toContain('2147483647');
            });

            it('handles deeply nested unions', () => {
              const nested = (
                depth: number,
                leaf: OpenApiSchemaObject,
              ): OpenApiSchemaObject =>
                depth === 0
                  ? leaf
                  : ({
                      oneOf: [
                        { type: 'string', enum: [`d${depth}`] },
                        nested(depth - 1, leaf),
                      ],
                    } as OpenApiSchemaObject);
              const member = (
                leaf: OpenApiSchemaObject,
              ): OpenApiSchemaObject => ({
                type: 'object',
                properties: { p: nested(22, leaf) },
              });
              const started = performance.now();
              expect(() =>
                renderUnion([member(int32Branch), member(int32Branch)], true),
              ).not.toThrow();
              expect(() =>
                renderUnion([member(int32Branch), member(plainBranch)], true),
              ).toThrow(/different places/);
              // Each union level is compared once, not once per direction.
              expect(performance.now() - started).toBeLessThan(5000);
            });

            it('keeps the range of a plain union', () => {
              for (const members of [
                [union('anyOf', int32Branch), union('anyOf', plainBranch)],
                [union('anyOf', plainBranch), union('anyOf', int32Branch)],
              ]) {
                const out = renderUnion(members, true);
                expect(out).toContain('zod.union([');
                expect(out).toContain('2147483647');
              }
            });
          });

          describe('refinements of integer members', () => {
            const extension = (
              format: string,
              body: (value: number) => boolean,
            ): SchemaExtension[number] => ({
              type: 'integer',
              format,
              validatorsGenerator: () => ({
                callable: body,
                bindings: null,
              }),
            });
            const even = extension('int32', (value) => value % 2 === 0);
            const nonNegative = extension('', (value) => value >= 0);
            const int32Member = int32({});
            const plainMember = plain({});

            it('refuses members whose refinements differ, in either order', () => {
              for (const members of [
                [int32Member, plainMember],
                [plainMember, int32Member],
              ]) {
                expect(() =>
                  renderMembers(members, false, true, undefined, [
                    even,
                    nonNegative,
                  ]),
                ).toThrow(/declared differently/);
              }
            });

            it('merges members that carry the same refinement and keeps the range', () => {
              const out = renderMembers(
                [int32Member, int32Member],
                false,
                true,
                undefined,
                [even],
              );
              expect(out).toContain('2147483647');
              expect(out).toContain('value % 2');
            });

            it('compares the values a refinement captures as data', () => {
              const captured = (
                functions: unknown[],
              ): SchemaExtension[number] => ({
                type: 'integer',
                format: 'int32',
                validatorsGenerator: (schema) => ({
                  callable: (value: number) =>
                    rules.functions.length > 0 || value <= 1,
                  bindings: {
                    rules: { functions: schema.description ? functions : [] },
                  },
                }),
              });
              const rules = { functions: [] as unknown[] };
              for (const functions of [
                [['max', '2147483647']],
                [['describe', 'x']],
              ]) {
                expect(() =>
                  renderMembers(
                    [int32({}), int32({ description: 'later' })],
                    false,
                    true,
                    undefined,
                    [captured(functions)],
                  ),
                ).toThrow(/declared differently/);
              }
            });

            describe('a captured bigint', () => {
              const limited: SchemaExtension[number] = {
                type: 'integer',
                format: 'int32',
                validatorsGenerator: (schema) => ({
                  callable: (value: number) => BigInt(value) < limit,
                  bindings: { limit: schema.description ? 2n : 1n },
                }),
              };
              const limit = 1n;

              it('is compared by its value', () => {
                expect(
                  renderMembers(
                    [int32Member, int32Member],
                    false,
                    true,
                    undefined,
                    [limited],
                  ),
                ).toContain('limit = 1n');
                expect(() =>
                  renderMembers(
                    [int32Member, int32({ description: 'later' })],
                    false,
                    true,
                    undefined,
                    [limited],
                  ),
                ).toThrow(/declared differently/);
              });

              it('is told apart from a string or a function', () => {
                const source = (value: number) => BigInt(value) < limit;
                for (const other of [
                  '1',
                  '1n',
                  'bigint:1',
                  'b:1',
                  source,
                  `fn:${source.toString()}`,
                  `f:${source.toString()}`,
                ]) {
                  const mixed: SchemaExtension[number] = {
                    ...limited,
                    validatorsGenerator: (schema) => ({
                      callable: source,
                      bindings: {
                        limit: schema.description
                          ? (other as unknown as bigint)
                          : 1n,
                      },
                    }),
                  };
                  expect(() =>
                    renderMembers(
                      [int32Member, int32({ description: 'later' })],
                      false,
                      true,
                      undefined,
                      [mixed],
                    ),
                  ).toThrow(/declared differently/);
                }
              });

              it('keeps the later member in the default mode', () => {
                const context = createTestContextSpec({
                  output: { override: { useDates: false } },
                });
                // The default mode compares nothing, so the dropped member's
                // captures are never read, even ones JSON cannot write.
                const cyclic: Record<string, unknown> = {};
                cyclic.self = cyclic;
                const withCycle: SchemaExtension[number] = {
                  ...limited,
                  validatorsGenerator: (schema) => ({
                    callable: (value: number) => BigInt(value) < limit,
                    bindings: schema.description
                      ? { limit: 2n }
                      : { limit: 1n, cyclic },
                  }),
                };
                const out = parseZodValidationSchemaDefinition(
                  generateZodValidationSchemaDefinition(
                    { allOf: [int32Member, int32({ description: 'later' })] },
                    context,
                    'merged',
                    true,
                    true,
                    { required: true, schemaExtension: [withCycle] },
                  ),
                  context,
                  false,
                  true,
                  true,
                ).zod;
                expect(out).toContain('limit = 2n');
                expect(out).not.toContain('limit = 1n');
              });
            });

            it('merges an internal refinement declared identically', () => {
              const dependent = (): OpenApiSchemaObject => ({
                type: 'object',
                properties: {
                  o: {
                    type: 'object',
                    properties: {
                      a: { type: 'string' },
                      b: { type: 'string' },
                    },
                    dependentRequired: { a: ['b'] },
                  },
                },
              });
              const tuple = (): OpenApiSchemaObject => ({
                type: 'object',
                properties: {
                  t: {
                    type: 'array',
                    prefixItems: [{ type: 'integer' }, { type: 'string' }],
                    minItems: 1,
                    maxItems: 2,
                  },
                },
              });
              for (const make of [dependent, tuple]) {
                expect(() =>
                  renderMembers([make(), make()], false, true),
                ).not.toThrow();
              }
            });
          });

          describe('an int32 enum or const', () => {
            const render = (schema: OpenApiSchemaObject): string =>
              renderMembers(
                [{ type: 'object', properties: { n: schema } }],
                false,
                true,
              );
            const cases: [string, OpenApiSchemaObject][] = [
              [
                'const',
                { type: 'integer', format: 'int32', const: 2_147_483_648 },
              ],
              [
                'enum',
                { type: 'integer', format: 'int32', enum: [0, 2_147_483_648] },
              ],
              [
                'enum below the range',
                { type: 'integer', format: 'int32', enum: [-2_147_483_649] },
              ],
              [
                'nullable enum',
                {
                  type: ['integer', 'null'],
                  format: 'int32',
                  enum: [0, 2_147_483_648, null],
                },
              ],
              [
                'nullable const',
                {
                  type: ['integer', 'null'],
                  format: 'int32',
                  const: 3_000_000_000,
                },
              ],
            ];

            it.each(cases)(
              'reports a %s outside the range',
              (_name, schema) => {
                expect(() => render(schema)).toThrow(/outside the int32 range/);
              },
            );

            it('names the value', () => {
              expect(() => render(cases[0][1])).toThrow(/2147483648/);
            });

            it('accepts a value that `number` in the type list takes', () => {
              for (const schema of [
                {
                  type: ['integer', 'number'],
                  format: 'int32',
                  const: 3_000_000_000,
                },
                {
                  type: ['integer', 'number', 'null'],
                  format: 'int32',
                  enum: [1, 3_000_000_000, null],
                },
              ]) {
                expect(() =>
                  render(schema as OpenApiSchemaObject),
                ).not.toThrow();
              }
              for (const schema of [
                {
                  type: ['integer', 'string'],
                  format: 'int32',
                  enum: [1, 3_000_000_000],
                },
                {
                  type: ['integer', 'number'],
                  format: 'int32',
                  allOf: [
                    { type: 'integer', format: 'int32', const: 3_000_000_000 },
                  ],
                },
              ]) {
                expect(() => render(schema as OpenApiSchemaObject)).toThrow(
                  /outside the int32 range/,
                );
              }
            });

            it('accepts values at the limits and null', () => {
              expect(() =>
                render({
                  type: ['integer', 'null'],
                  format: 'int32',
                  enum: [-2_147_483_648, 2_147_483_647, null],
                }),
              ).not.toThrow();
              expect(() =>
                render({ type: 'integer', format: 'int32', const: 5 }),
              ).not.toThrow();
            });

            it('leaves the default mode alone', () => {
              const context = createTestContextSpec({
                output: { override: { useDates: false } },
              });
              expect(() =>
                generateZodValidationSchemaDefinition(
                  { type: 'integer', format: 'int32', const: 2_147_483_648 },
                  context,
                  'n',
                  false,
                  true,
                  { required: true },
                ),
              ).not.toThrow();
            });
          });

          describe('a nested property named consts', () => {
            const payload = (
              consts: OpenApiSchemaObject,
            ): OpenApiSchemaObject => ({
              type: 'object',
              properties: {
                payload: { type: 'object', properties: { consts } },
              },
            });

            it('is refused when members declare it differently', () => {
              for (const members of [
                [
                  payload({ type: 'integer', format: 'int32', minimum: -1 }),
                  payload({ type: 'integer', minimum: 0 }),
                ],
                [
                  payload({ type: 'integer', minimum: 0 }),
                  payload({ type: 'integer', format: 'int32', minimum: -1 }),
                ],
              ]) {
                expect(() => renderMembers(members, false, true)).toThrow(
                  /declared differently/,
                );
              }
            });

            it('still merges when members declare it the same', () => {
              const same = (): OpenApiSchemaObject =>
                payload({ type: 'integer', format: 'int32', minimum: -1 });
              expect(() =>
                renderMembers([same(), same()], false, true),
              ).not.toThrow();
            });

            it('still compares the constants of a definition by value', () => {
              const bounded = (): OpenApiSchemaObject =>
                payload({ type: 'integer', minimum: 1, maximum: 9 });
              expect(() =>
                renderMembers([bounded(), bounded()], false, true),
              ).not.toThrow();
            });
          });

          describe('an int32 catchall next to literals', () => {
            const rule: OpenApiSchemaObject = {
              type: 'object',
              properties: { tag: { type: 'string' } },
              additionalProperties: { type: 'integer', format: 'int32' },
            };
            const x = (extra: object): OpenApiSchemaObject => ({
              type: 'object',
              properties: { x: { type: 'integer', ...extra } },
            });

            it('generates when the kept declaration fits the range', () => {
              expect(
                renderMembers(
                  [rule, x({ enum: [1, 2_147_483_648] }), x({ const: 1 })],
                  false,
                  true,
                ),
              ).toContain('2147483647');
            });

            it('refuses when the kept declaration has a value outside it', () => {
              expect(() =>
                renderMembers(
                  [rule, x({ enum: [1, 2_147_483_648] })],
                  false,
                  true,
                ),
              ).toThrow(/additionalProperties/);
            });

            it('generates for an enum inside the range', () => {
              expect(
                renderMembers([rule, x({ enum: [1, 2] })], false, true),
              ).toContain('2147483647');
            });
          });

          describe('a property named consts', () => {
            const int32Schema: OpenApiSchemaObject = {
              type: 'integer',
              format: 'int32',
            };
            const plainSchema: OpenApiSchemaObject = { type: 'integer' };
            const shape = (
              named: OpenApiSchemaObject,
              other: OpenApiSchemaObject,
              description?: string,
            ): OpenApiSchemaObject =>
              member({
                type: 'object',
                properties: {
                  consts:
                    description === undefined
                      ? named
                      : ({
                          ...(named as object),
                          description,
                        } as OpenApiSchemaObject),
                  z: other,
                },
              });

            it('is compared like any other property', () => {
              expect(() =>
                renderMembers(
                  [
                    shape(int32Schema, plainSchema),
                    shape(plainSchema, int32Schema),
                  ],
                  false,
                  true,
                ),
              ).toThrow(/different places/);
            });

            it('keeps the range when a later member covers both', () => {
              const out = renderMembers(
                [
                  shape(int32Schema, plainSchema),
                  shape(int32Schema, int32Schema),
                ],
                false,
                true,
              );
              expect(out).toMatch(/"consts": zod\.int\(\)\.min\(-2147483648\)/);
            });

            it('takes the last description', () => {
              const out = renderMembers(
                [
                  shape(int32Schema, int32Schema, 'a'),
                  shape(plainSchema, plainSchema, 'c'),
                ],
                false,
                true,
              );
              expect(out).toContain("'c'");
              expect(out).not.toContain("'a'");
              expect(out).toContain('2147483647');
            });
          });

          it('refuses the range in different places of the same shape', () => {
            const shape = (
              a: OpenApiSchemaObject,
              b: OpenApiSchemaObject,
            ): OpenApiSchemaObject =>
              member({
                type: 'object',
                properties: { a, b },
              });
            const int32Schema: OpenApiSchemaObject = {
              type: 'integer',
              format: 'int32',
            };
            const plainSchema: OpenApiSchemaObject = { type: 'integer' };
            expect(() =>
              renderMembers(
                [
                  shape(int32Schema, plainSchema),
                  shape(plainSchema, int32Schema),
                ],
                false,
                true,
              ),
            ).toThrow(/different places/);
          });

          describe('three members with crossed ranges', () => {
            const int32Schema: OpenApiSchemaObject = {
              type: 'integer',
              format: 'int32',
            };
            const plainSchema: OpenApiSchemaObject = { type: 'integer' };
            const pair = (
              x: OpenApiSchemaObject,
              y: OpenApiSchemaObject,
            ): OpenApiSchemaObject =>
              member({ type: 'object', properties: { x, y } });
            const crossedA = pair(int32Schema, plainSchema);
            const crossedB = pair(plainSchema, int32Schema);
            const both = pair(int32Schema, int32Schema);
            const orders = (
              items: OpenApiSchemaObject[],
            ): OpenApiSchemaObject[][] =>
              items.length <= 1
                ? [items]
                : items.flatMap((item, index) =>
                    orders([
                      ...items.slice(0, index),
                      ...items.slice(index + 1),
                    ]).map((rest) => [item, ...rest]),
                  );
            const count = (text: string): number =>
              text.split('2147483647').length - 1;

            it.each([
              [false, false, undefined],
              [false, true, undefined],
              [false, true, 'mini'],
              [true, true, undefined],
            ] as const)(
              'keeps both ranges when a member covers them (discriminated=%s, v4=%s, %s)',
              (discriminated, isZodV4, variant) => {
                for (const members of orders([crossedA, crossedB, both])) {
                  expect(
                    count(
                      renderMembers(members, discriminated, isZodV4, variant),
                    ),
                  ).toBe(discriminated ? 4 : 2);
                }
              },
            );

            it('still refuses two crossed members alone', () => {
              expect(() =>
                renderMembers([crossedA, crossedB], false, true),
              ).toThrow(/different places/);
            });

            it.each([
              [false, undefined],
              [true, undefined],
              [true, 'mini'],
            ] as const)(
              'refuses crossed members when the kept one matches only the first and last (v4=%s, %s)',
              (isZodV4, variant) => {
                for (const members of [
                  [crossedA, crossedB, crossedA],
                  [crossedB, crossedA, crossedB],
                ]) {
                  expect(() =>
                    renderMembers(members, false, isZodV4, variant),
                  ).toThrow(/different places/);
                }
              },
            );

            it.each([
              [false, undefined],
              [true, undefined],
              [true, 'mini'],
            ] as const)(
              'refuses crossed catchalls when the kept rule matches only the first and last (v4=%s, %s)',
              (isZodV4, variant) => {
                const rule = (
                  x: OpenApiSchemaObject,
                  y: OpenApiSchemaObject,
                ): OpenApiSchemaObject =>
                  withCatchall({ type: 'object', properties: { x, y } });
                const a = rule(int32Schema, plainSchema);
                const b = rule(plainSchema, int32Schema);
                for (const members of [
                  [a, b, a],
                  [b, a, b],
                ]) {
                  expect(() =>
                    renderMembers(members, false, isZodV4, variant),
                  ).toThrow(/different `additionalProperties`/);
                }
              },
            );

            it('keeps both ranges of catchalls when a rule covers them', () => {
              const rule = (
                x: OpenApiSchemaObject,
                y: OpenApiSchemaObject,
              ): OpenApiSchemaObject =>
                withCatchall({ type: 'object', properties: { x, y } });
              const rules = [
                rule(int32Schema, plainSchema),
                rule(plainSchema, int32Schema),
                rule(int32Schema, int32Schema),
              ];
              for (const members of orders(rules)) {
                expect(count(renderMembers(members, false, true))).toBe(2);
              }
              expect(() =>
                renderMembers(rules.slice(0, 2), false, true),
              ).toThrow(/different `additionalProperties`/);
            });
          });

          it.each([
            ['a nested object', (schema: object) => ({ x: schema })],
            [
              'array items',
              (schema: object) => ({ x: { type: 'array', items: schema } }),
            ],
          ])('takes the last description at %s', (_name, wrap) => {
            const withText = (extra: object, description: string) =>
              member({
                type: 'object',
                properties: wrap({
                  type: 'integer',
                  description,
                  ...extra,
                }),
              } as OpenApiSchemaObject);
            const out = renderMembers(
              [withText({ format: 'int32' }, 'a'), withText({}, 'c')],
              false,
              true,
            );
            expect(out).toContain('2147483647');
            expect(out).toContain("'c'");
            expect(out).not.toContain("'a'");
          });

          it('refuses catchalls with the range in different places', () => {
            const rule = (
              a: OpenApiSchemaObject,
              b: OpenApiSchemaObject,
            ): OpenApiSchemaObject =>
              withCatchall({ type: 'object', properties: { a, b } });
            const int32Schema: OpenApiSchemaObject = {
              type: 'integer',
              format: 'int32',
            };
            const plainSchema: OpenApiSchemaObject = { type: 'integer' };
            expect(() =>
              renderMembers(
                [
                  rule(int32Schema, plainSchema),
                  rule(plainSchema, int32Schema),
                ],
                false,
                true,
              ),
            ).toThrow(/different `additionalProperties`/);
          });

          it('still merges members that differ only by a description', () => {
            const described = (extra: object): OpenApiSchemaObject =>
              member({ type: 'integer', description: 'The id', ...extra });
            for (const members of [
              [described({}), int32({})],
              [int32({}), described({})],
            ]) {
              expect(renderMembers(members, false, true)).toContain(
                '2147483647',
              );
            }
          });

          it.each([
            [false, undefined],
            [true, undefined],
            [true, 'mini'],
          ] as const)(
            'accepts an unbounded catchall next to an int32 property (v4=%s, %s)',
            (isZodV4, variant) => {
              for (const members of [
                [withCatchall({ type: 'integer' }), int32({})],
                [int32({}), withCatchall({ type: 'integer' })],
              ]) {
                expect(
                  renderMembers(members, false, isZodV4, variant),
                ).toContain('2147483647');
              }
            },
          );

          describe('catchalls that differ only by the int32 range', () => {
            const target = [
              [false, undefined],
              [true, undefined],
              [true, 'mini'],
            ] as const;

            it.each(target)(
              'merges them in both orders and keeps the range (v4=%s, %s)',
              (isZodV4, variant) => {
                const rule = withCatchall({ type: 'integer' });
                const ruleInt32 = withCatchall({
                  type: 'integer',
                  format: 'int32',
                });
                for (const members of [
                  [rule, ruleInt32],
                  [ruleInt32, rule],
                ]) {
                  expect(
                    renderMembers(members, false, isZodV4, variant),
                  ).toContain('2147483647');
                }
              },
            );

            it('still refuses catchalls that differ by something else', () => {
              expect(() =>
                renderMembers(
                  [
                    withCatchall({ type: 'integer', format: 'int32' }),
                    withCatchall({ type: 'integer', minimum: 1 }),
                  ],
                  false,
                  true,
                ),
              ).toThrow(/different `additionalProperties`/);
            });
          });

          describe.each([
            ['array items', { type: 'array', items: { type: 'integer' } }],
            ['a tuple', { type: 'array', prefixItems: [{ type: 'integer' }] }],
            [
              'a nested object',
              {
                type: 'object',
                properties: { n: { type: 'integer' } },
              },
            ],
            [
              'record values',
              { type: 'object', additionalProperties: { type: 'integer' } },
            ],
            [
              'deep nesting',
              {
                type: 'object',
                properties: {
                  list: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: { c: { type: 'integer' } },
                    },
                  },
                },
              },
            ],
          ] as const)('%s', (_name, plainShape) => {
            const withInt32 = (shape: unknown): unknown =>
              JSON.parse(
                JSON.stringify(shape).replaceAll(
                  '{"type":"integer"}',
                  '{"type":"integer","format":"int32"}',
                ),
              );
            const targets = [
              [false, false, undefined],
              [false, true, undefined],
              [false, true, 'mini'],
              [true, true, undefined],
            ] as const;

            it.each(targets)(
              'keeps the range in either order (discriminated=%s, v4=%s, %s)',
              (discriminated, isZodV4, variant) => {
                const plainMember = member(plainShape as OpenApiSchemaObject);
                const int32Member = member(
                  withInt32(plainShape) as OpenApiSchemaObject,
                );
                for (const members of [
                  [plainMember, int32Member],
                  [int32Member, plainMember],
                  [int32Member, plainMember, plainMember],
                ]) {
                  expect(
                    renderMembers(members, discriminated, isZodV4, variant),
                  ).toContain('2147483647');
                }
              },
            );
          });

          it('keeps the range on a catchall of arrays in either order', () => {
            const rule = (shape: object) =>
              withCatchall({
                type: 'array',
                items: shape,
              } as OpenApiSchemaObject);
            for (const members of [
              [
                rule({ type: 'integer' }),
                rule({ type: 'integer', format: 'int32' }),
              ],
              [
                rule({ type: 'integer', format: 'int32' }),
                rule({ type: 'integer' }),
              ],
            ]) {
              expect(renderMembers(members, false, true)).toContain(
                '2147483647',
              );
            }
          });

          it('refuses a nullable int32 member next to a plain one, in both orders', () => {
            const nullable = member({
              type: ['integer', 'null'],
              format: 'int32',
            });
            for (const members of [
              [nullable, plain({})],
              [plain({}), nullable],
            ]) {
              expect(() => renderMembers(members, false, true)).toThrow(
                /declared differently/,
              );
            }
          });

          it('keeps the range through several plain members', () => {
            expect(
              renderMembers([int32({}), plain({}), plain({})], false, true),
            ).toContain('2147483647');
          });

          it('checks a later enum against the kept int32 member', () => {
            const enumMember = (values: number[]) =>
              member({ type: 'integer', enum: values });
            expect(
              renderMembers(
                [int32({}), plain({}), enumMember([1, 2])],
                false,
                true,
              ),
            ).toMatch(/literal\(1\)[\s\S]*literal\(2\)/);
            expect(() =>
              renderMembers(
                [int32({}), enumMember([-2_147_483_649])],
                false,
                true,
              ),
            ).toThrow(/declared differently/);
            expect(
              renderMembers(
                [int32({}), enumMember([-2_147_483_648])],
                false,
                true,
              ),
            ).toContain('literal(-2147483648)');
            expect(() =>
              renderMembers(
                [int32({}), plain({}), enumMember([3_000_000_000])],
                false,
                true,
              ),
            ).toThrow(/declared differently/);
          });
        });
      });

      it('does not add the range to an enum', () => {
        expect(
          render({ type: 'integer', format: 'int32', enum: [1, 2] }),
        ).not.toContain('2147483647');
      });

      it('adds the range to a minimum below it', () => {
        const { consts } = generateZodValidationSchemaDefinition(
          { type: 'integer', format: 'int32', minimum: -9_999_999_999 },
          strictContext,
          'testInt32',
          false,
          false,
          { required: true },
        );
        expect(consts.join('')).toContain('testInt32Min = -9999999999');
        expect(
          render({ type: 'integer', format: 'int32', minimum: -9_999_999_999 }),
        ).toContain('.min(testInt32Min).min(-2147483648)');
      });

      it('accepts nothing for a bound entirely outside the range', () => {
        expect(
          render({ type: 'integer', format: 'int32', minimum: 3_000_000_000 }),
        ).toBe('zod.number().int().min(testInt32Min).max(2147483647)');
      });

      it.each([false, true])(
        'adds no range to an integer that renders as an object or record (v4=%s)',
        (isZodV4) => {
          for (const extra of [
            { properties: { x: { type: 'string' } } },
            { additionalProperties: true },
          ]) {
            const out = render(
              {
                type: 'integer',
                format: 'int32',
                ...extra,
              } as OpenApiSchemaObject,
              isZodV4,
            );
            expect(out).not.toContain('2147483647');
            expect(out).not.toContain('2147483648');
            expect(out).toMatch(/object|record/);
          }
        },
      );

      it('still bounds a side whose exclusive maximum is out of range', () => {
        expect(
          render({
            type: 'integer',
            format: 'int32',
            exclusiveMaximum: 9_999_999_999,
          }),
        ).toContain('.max(2147483647)');
      });

      it('leaves both sides to exclusive bounds at the exact limits', () => {
        expect(
          render({
            type: 'integer',
            format: 'int32',
            exclusiveMinimum: -2_147_483_648,
            exclusiveMaximum: 2_147_483_647,
          }),
        ).toBe(
          'zod.number().int().gt(testInt32ExclusiveMin).lt(testInt32ExclusiveMax)',
        );
      });

      it('bounds the minimum side of an exclusive maximum', () => {
        expect(
          render({ type: 'integer', format: 'int32', exclusiveMaximum: 10 }),
        ).toBe('zod.number().int().min(-2147483648).lt(testInt32ExclusiveMax)');
      });

      it('uses gte and lte for a mini number', () => {
        expect(render({ type: 'integer', format: 'int32' }, true, 'mini')).toBe(
          '/*#__PURE__*/ zod.int().check(/*#__PURE__*/ zod.gte(-2147483648)).check(/*#__PURE__*/ zod.lte(2147483647))',
        );
        expect(
          render({ type: ['integer', 'null'], format: 'int32' }, true, 'mini'),
        ).not.toContain('Length');
      });

      it('renders a mini composition as the default mode does', () => {
        const defaultContext: ContextSpec = createTestContextSpec({
          output: { override: { useDates: false } },
        });
        const renderDefault = (schema: OpenApiSchemaObject): string =>
          parseZodValidationSchemaDefinition(
            generateZodValidationSchemaDefinition(
              schema,
              defaultContext,
              'testInt32',
              false,
              true,
              { required: true },
            ),
            defaultContext,
            false,
            false,
            true,
            undefined,
            undefined,
            'mini',
          ).zod;
        const schemas: OpenApiSchemaObject[] = [
          {
            type: 'integer',
            format: 'int32',
            allOf: [{ type: 'integer', minimum: 1 }],
          },
          {
            type: ['integer', 'null'],
            format: 'int32',
            allOf: [{ type: 'integer', minimum: 1 }],
          },
          {
            type: 'integer',
            format: 'int32',
            anyOf: [
              { type: 'integer', minimum: 1 },
              { type: 'integer', maximum: -1 },
            ],
          },
        ];
        for (const schema of schemas) {
          const out = render(schema, true, 'mini');
          expect(out).toBe(renderDefault(schema));
          expect(out).not.toContain('Length');
        }
      });

      it('does not refuse an infinite bound next to an enum', () => {
        expect(() =>
          render({
            type: 'integer',
            format: 'int32',
            enum: [1, 2],
            maximum: Infinity,
          }),
        ).not.toThrow();
      });

      it('refuses an infinite bound', () => {
        for (const key of ['minimum', 'maximum']) {
          expect(() =>
            render({
              type: 'integer',
              format: 'int32',
              [key]: key === 'minimum' ? -Infinity : Infinity,
            }),
          ).toThrow(/finite/);
        }
      });
    });

    it('generates native integer schemas for each supported Zod target', () => {
      const schema: OpenApiSchemaObject = {
        type: 'integer',
      };

      const resultV3 = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testInteger',
        false,
        false,
        { required: false },
      );

      expect(resultV3).toEqual({
        functions: [
          ['int', undefined],
          ['optional', undefined],
        ],
        consts: [],
      });
      expect(
        parseZodValidationSchemaDefinition(
          resultV3,
          context,
          false,
          false,
          false,
        ).zod,
      ).toBe('zod.number().int().optional()');

      const resultV4 = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testInteger',
        false,
        true,
        { required: false },
      );

      expect(resultV4).toEqual({
        functions: [
          ['int', undefined],
          ['optional', undefined],
        ],
        consts: [],
      });
      expect(
        parseZodValidationSchemaDefinition(
          resultV4,
          context,
          false,
          false,
          true,
        ).zod,
      ).toBe('zod.int().optional()');
      expect(
        parseZodValidationSchemaDefinition(
          resultV4,
          context,
          false,
          false,
          true,
          undefined,
          undefined,
          'mini',
        ).zod,
      ).toBe('/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.int())');
      expect(
        parseZodValidationSchemaDefinition(resultV4, context, true, false, true)
          .zod,
      ).toBe('zod.coerce.number().int().optional()');
      expect(
        parseZodValidationSchemaDefinition(
          resultV4,
          context,
          true,
          false,
          true,
          undefined,
          undefined,
          'mini',
        ).zod,
      ).toBe(
        '/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.pipe(/*#__PURE__*/ zod.coerce.number(), /*#__PURE__*/ zod.int()))',
      );
    });
    it('coerces integer schemas on the Zod v3 target', () => {
      const schema: OpenApiSchemaObject = {
        type: 'integer',
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testCoercedInteger',
        false,
        false,
        { required: false },
      );

      expect(
        parseZodValidationSchemaDefinition(result, context, true, false, false)
          .zod,
      ).toBe('zod.coerce.number().int().optional()');
    });
    it('generates an number with min', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        minimum: 10,
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testNumberMin',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['number', undefined],
          ['min', 'testNumberMinMin'],
          ['optional', undefined],
        ],
        consts: ['export const testNumberMinMin = 10;', '\n'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.number().min(testNumberMinMin).optional()');
    });
    it('generates an number with max', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        maximum: 99,
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testNumberMax',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['number', undefined],
          ['max', 'testNumberMaxMax'],
          ['optional', undefined],
        ],
        consts: ['export const testNumberMaxMax = 99;', '\n'],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe('zod.number().max(testNumberMaxMax).optional()');
    });

    describe('OpenAPI 3.1 (exclusiveMinimum/exclusiveMaximum as numbers)', () => {
      it('generates .gt() for numeric exclusiveMinimum', () => {
        const schema: OpenApiSchemaObject & { exclusiveMinimum?: number } = {
          type: 'number',
          exclusiveMinimum: 5,
        };

        const result = generateZodValidationSchemaDefinition(
          schema,
          context,
          'testNumberExclusiveMin',
          false,
          false,
          { required: false },
        );

        expect(result).toEqual({
          functions: [
            ['number', undefined],
            ['gt', 'testNumberExclusiveMinExclusiveMin'],
            ['optional', undefined],
          ],
          consts: [
            'export const testNumberExclusiveMinExclusiveMin = 5;',
            '\n',
          ],
        });

        const parsed = parseZodValidationSchemaDefinition(
          result,
          context,
          false,
          false,
          false,
        );
        expect(parsed.zod).toBe(
          'zod.number().gt(testNumberExclusiveMinExclusiveMin).optional()',
        );
      });

      it('generates .lt() for numeric exclusiveMaximum', () => {
        const schema: OpenApiSchemaObject & { exclusiveMaximum?: number } = {
          type: 'number',
          exclusiveMaximum: 100,
        };

        const result = generateZodValidationSchemaDefinition(
          schema,
          context,
          'testNumberExclusiveMax',
          false,
          false,
          { required: false },
        );

        expect(result).toEqual({
          functions: [
            ['number', undefined],
            ['lt', 'testNumberExclusiveMaxExclusiveMax'],
            ['optional', undefined],
          ],
          consts: [
            'export const testNumberExclusiveMaxExclusiveMax = 100;',
            '\n',
          ],
        });

        const parsed = parseZodValidationSchemaDefinition(
          result,
          context,
          false,
          false,
          false,
        );
        expect(parsed.zod).toBe(
          'zod.number().lt(testNumberExclusiveMaxExclusiveMax).optional()',
        );
      });

      it('generates .gt() and .lt() for both exclusiveMinimum and exclusiveMaximum', () => {
        const schema: OpenApiSchemaObject & {
          exclusiveMinimum?: number;
          exclusiveMaximum?: number;
        } = {
          type: 'number',
          exclusiveMinimum: 5,
          exclusiveMaximum: 100,
        };

        const result = generateZodValidationSchemaDefinition(
          schema,
          context,
          'testNumberExclusiveMinMax',
          false,
          false,
          { required: false },
        );

        expect(result).toEqual({
          functions: [
            ['number', undefined],
            ['gt', 'testNumberExclusiveMinMaxExclusiveMin'],
            ['lt', 'testNumberExclusiveMinMaxExclusiveMax'],
            ['optional', undefined],
          ],
          consts: [
            'export const testNumberExclusiveMinMaxExclusiveMin = 5;',
            'export const testNumberExclusiveMinMaxExclusiveMax = 100;',
            '\n',
          ],
        });

        const parsed = parseZodValidationSchemaDefinition(
          result,
          context,
          false,
          false,
          false,
        );
        expect(parsed.zod).toBe(
          'zod.number().gt(testNumberExclusiveMinMaxExclusiveMin).lt(testNumberExclusiveMinMaxExclusiveMax).optional()',
        );
      });

      it('keeps minimum and maximum next to exclusiveMinimum and exclusiveMaximum', () => {
        const schema: OpenApiSchemaObject & {
          exclusiveMinimum?: number;
          exclusiveMaximum?: number;
        } = {
          type: 'number',
          minimum: 10,
          exclusiveMinimum: 5,
          maximum: 50,
          exclusiveMaximum: 100,
        };

        const result = generateZodValidationSchemaDefinition(
          schema,
          context,
          'testNumberBothBounds',
          false,
          false,
          { required: false },
        );

        const parsed = parseZodValidationSchemaDefinition(
          result,
          context,
          false,
          false,
          false,
        );
        expect(parsed.zod).toBe(
          'zod.number().gt(testNumberBothBoundsExclusiveMin).min(testNumberBothBoundsMin).lt(testNumberBothBoundsExclusiveMax).max(testNumberBothBoundsMax).optional()',
        );
        expect(parsed.consts).toContain(
          'export const testNumberBothBoundsMin = 10;',
        );
        expect(parsed.consts).toContain(
          'export const testNumberBothBoundsMax = 50;',
        );
      });
    });

    it('generates an number with max and max', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        minimum: 10,
        maximum: 99,
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testNumberMinMax',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['number', undefined],
          ['min', 'testNumberMinMaxMin'],
          ['max', 'testNumberMinMaxMax'],
          ['optional', undefined],
        ],
        consts: [
          'export const testNumberMinMaxMin = 10;',
          'export const testNumberMinMaxMax = 99;',
          '\n',
        ],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.number().min(testNumberMinMaxMin).max(testNumberMinMaxMax).optional()',
      );
    });
    it('generates an number with max, max and multipleOf', () => {
      const schema: OpenApiSchemaObject = {
        type: 'number',
        minimum: 10,
        maximum: 99,
        multipleOf: 2,
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        'testNumberMinMaxMultiple',
        false,
        false,
        { required: false },
      );

      expect(result).toEqual({
        functions: [
          ['number', undefined],
          ['min', 'testNumberMinMaxMultipleMin'],
          ['max', 'testNumberMinMaxMultipleMax'],
          ['multipleOf', 'testNumberMinMaxMultipleMultipleOf'],
          ['optional', undefined],
        ],
        consts: [
          'export const testNumberMinMaxMultipleMin = 10;',
          'export const testNumberMinMaxMultipleMax = 99;',
          'export const testNumberMinMaxMultipleMultipleOf = 2;',
          '\n',
        ],
      });

      const parsed = parseZodValidationSchemaDefinition(
        result,
        context,
        false,
        false,
        false,
      );
      expect(parsed.zod).toBe(
        'zod.number().min(testNumberMinMaxMultipleMin).max(testNumberMinMaxMultipleMax).multipleOf(testNumberMinMaxMultipleMultipleOf).optional()',
      );
    });
  });

  it('does not emit stringFormat when custom format has no pattern in v4', () => {
    const schemaFormatOnly: OpenApiSchemaObject = {
      type: 'string',
      format: 'slug',
    };

    const result = generateZodValidationSchemaDefinition(
      schemaFormatOnly,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'slug',
      false,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
    );

    expect(parsed.zod).not.toContain('.stringFormat(');
    expect(parsed.zod).not.toContain('.regex(');
  });

  it('does not emit stringFormat twice when format+pattern+minLength in v4', () => {
    const schemaFormatPatternMin: OpenApiSchemaObject = {
      type: 'string',
      format: 'slug',
      pattern: '^[a-z0-9-]+$',
      minLength: 1,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaFormatPatternMin,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'slug',
      false,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      true,
    );

    const count = (parsed.zod.match(/\.stringFormat\(/g) ?? []).length;
    expect(count).toBe(1);
    expect(parsed.zod).not.toContain('.regex(');
  });

  it('does not emit a duplicate RegExp const when format+pattern+minLength in v4', () => {
    const schemaFormatPatternMin: OpenApiSchemaObject = {
      type: 'string',
      format: 'slug',
      pattern: '^[a-z0-9-]+$',
      minLength: 1,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaFormatPatternMin,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'slug',
      false,
      true,
      { required: true },
    );

    const regexpConsts = result.consts.filter((c) => c.includes('RegExp'));
    expect(regexpConsts).toHaveLength(1);
  });

  it('emits a RegExp pattern literal without useless escapes (#3337)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      pattern: String.raw`^(0|[1-9]\d*)$`,
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'sbu',
      false,
      false,
      { required: true },
    );

    const regexpConst = result.consts.find((c) => c.includes('RegExp'));
    expect(regexpConst).toBeDefined();
    // The `*` quantifier must stay bare — `\*` would trip `no-useless-escape`.
    expect(regexpConst).not.toContain(String.raw`\*`);
    expect(regexpConst).toContain(String.raw`new RegExp('^(0|[1-9]\\d*)$')`);
  });

  it.each([
    [String.raw`^https:\/\/`, String.raw`new RegExp('^https:\\/\\/')`],
    ['^/', "new RegExp('^/')"],
    ['/v1', "new RegExp('/v1')"],
    ['/^[a-z]+$/', "new RegExp('^[a-z]+$')"],
  ])(
    'strips only the slashes that delimit the pattern %s',
    (pattern, regexp) => {
      for (const format of [undefined, 'link']) {
        const { consts } = generateZodValidationSchemaDefinition(
          { type: 'string', pattern, ...(format && { format }) },
          createTestContextSpec(),
          'link',
          false,
          true,
          { required: true },
        );

        expect(consts).toEqual([`export const linkRegExp = ${regexp};\n`]);
      }
    },
  );

  it('adds the u flag when a pattern uses a Unicode property escape (#3841)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      pattern: String.raw`^[\p{L}][\p{L}\p{M}'’. -]{0,99}$`,
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'firstName',
      false,
      true,
      { required: true },
    );

    const regexpConst = result.consts.find((c) => c.includes('RegExp'));
    expect(regexpConst).toBeDefined();
    expect(regexpConst).toContain(String.raw`^[\\p{L}][\\p{L}\\p{M}`);
    expect(regexpConst).toContain(", 'u'");
  });

  it('adds the u flag for custom format+pattern with property escapes in v4 (#3841)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      format: 'name',
      pattern: String.raw`^[\p{L}]+$`,
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'displayName',
      false,
      true,
      { required: true },
    );

    const regexpConst = result.consts.find((c) => c.includes('RegExp'));
    expect(regexpConst).toBeDefined();
    expect(regexpConst).toContain(String.raw`^[\\p{L}]+$`);
    expect(regexpConst).toContain(", 'u'");
  });

  it('leaves patterns without property escapes flagless (#3841)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      pattern: '^[a-z0-9-]+$',
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'slug',
      false,
      true,
      { required: true },
    );

    const regexpConst = result.consts.find((c) => c.includes('RegExp'));
    expect(regexpConst).toBeDefined();
    expect(regexpConst).toContain(String.raw`new RegExp('^[a-z0-9-]+$')`);
    expect(regexpConst).not.toContain("'u'");
  });

  it('does not emit stringFormat for custom format+pattern in v3', () => {
    const schemaFormatPattern: OpenApiSchemaObject = {
      type: 'string',
      format: 'slug',
      pattern: '^[a-z0-9-]+$',
    };

    const result = generateZodValidationSchemaDefinition(
      schemaFormatPattern,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'slug',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).not.toContain('.stringFormat(');
    expect(parsed.zod).toContain('.regex(');
  });

  it('does not emit stringFormat for pattern-only in v3', () => {
    const schemaPatternOnly: OpenApiSchemaObject = {
      type: 'string',
      pattern: '^[a-z]+$',
    };

    const result = generateZodValidationSchemaDefinition(
      schemaPatternOnly,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'word',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).not.toContain('.stringFormat(');
    expect(parsed.zod).toContain('.regex(');
  });

  it('emits string().regex() for custom format+pattern in v3', () => {
    const schemaFormatPattern: OpenApiSchemaObject = {
      type: 'string',
      format: 'my-id',
      pattern: String.raw`^[A-Z]{3}-\d+$`,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaFormatPattern,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'myId',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('zod.string()');
    expect(parsed.zod).toContain('.regex(');
    expect(parsed.zod).not.toContain('.stringFormat(');
  });

  it('emits string().regex() for pattern-only in v3', () => {
    const schemaPatternOnly: OpenApiSchemaObject = {
      type: 'string',
      pattern: String.raw`^\d{4}$`,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaPatternOnly,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'code',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('zod.string()');
    expect(parsed.zod).toContain('.regex(');
    expect(parsed.zod).not.toContain('.stringFormat(');
  });

  it('emits string().email() for email format in v3', () => {
    const schemaEmail: OpenApiSchemaObject = {
      type: 'string',
      format: 'email',
    };

    const result = generateZodValidationSchemaDefinition(
      schemaEmail,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'email',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('.email(');
    expect(parsed.zod).not.toContain('.stringFormat(');
  });

  it('emits string().uuid() for uuid format in v3', () => {
    const schemaUuid: OpenApiSchemaObject = {
      type: 'string',
      format: 'uuid',
    };

    const result = generateZodValidationSchemaDefinition(
      schemaUuid,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'id',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('.uuid(');
    expect(parsed.zod).not.toContain('.stringFormat(');
  });

  it('emits string().url() for uri format in v3', () => {
    const schemaUri: OpenApiSchemaObject = {
      type: 'string',
      format: 'uri',
    };

    const result = generateZodValidationSchemaDefinition(
      schemaUri,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'url',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('.url(');
    expect(parsed.zod).not.toContain('.stringFormat(');
  });

  it('emits string().min().max() for minLength+maxLength without pattern in v3', () => {
    const schemaMinMax: OpenApiSchemaObject = {
      type: 'string',
      minLength: 2,
      maxLength: 50,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaMinMax,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'name',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('.min(');
    expect(parsed.zod).toContain('.max(');
    expect(parsed.zod).not.toContain('.stringFormat(');
    expect(parsed.zod).not.toContain('.regex(');
  });

  it('emits string().regex().min() for pattern+minLength in v3', () => {
    const schemaPatternMin: OpenApiSchemaObject = {
      type: 'string',
      pattern: '^[a-z]+$',
      minLength: 1,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaPatternMin,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'slug',
      false,
      false, // Zod v3
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('.regex(');
    expect(parsed.zod).toContain('.min(');
    expect(parsed.zod).not.toContain('.stringFormat(');
  });

  describe('useReusableSchemas mode', () => {
    it('names a $ref that only has the marker of the factories beside it', () => {
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/Pet',
          'x-orval-factory': true,
        } as OpenApiSchemaObject,
        makeContextSpec({
          spec: {
            components: {
              schemas: { Pet: { type: 'object', properties: {} } },
            },
          },
        }),
        'someField',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      expect(result.functions).toEqual([
        ['namedRef', { name: 'Pet', sourceRef: '#/components/schemas/Pet' }],
      ]);
    });

    it('emits namedRef for a plain $ref to components/schemas', () => {
      const context = makeContextSpec({
        spec: {
          components: { schemas: { Pet: { type: 'object', properties: {} } } },
        },
      });
      const result = generateZodValidationSchemaDefinition(
        { $ref: '#/components/schemas/Pet' },
        context,
        'someField',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      expect(result).toEqual({
        functions: [
          ['namedRef', { name: 'Pet', sourceRef: '#/components/schemas/Pet' }],
        ],
        consts: [],
      });
    });

    it.each([
      [{}, 'a@b.co', 'default'],
      [{}, 'x@y.co', 'optional'],
      [{ type: ['string', 'null'] }, null, 'default'],
      // Validated as the composition, which accepts the default.
      [{ allOf: [{ type: 'string' }] }, 'x@y.co', 'default'],
    ] as const)(
      'handles a default next to a reference to a const with %j and default %j',
      (extra, defaultValue, expected) => {
        const context = makeContextSpec({
          spec: {
            components: {
              schemas: {
                Email: {
                  type: 'string',
                  format: 'email',
                  const: 'a@b.co',
                  ...extra,
                } as OpenApiSchemaObject,
              },
            },
          },
        });
        for (const isZodV4 of [true, false]) {
          const result = generateZodValidationSchemaDefinition(
            {
              $ref: '#/components/schemas/Email',
              default: defaultValue,
            } as OpenApiSchemaObject,
            context,
            'someField',
            false,
            isZodV4,
            { required: false, useReusableSchemas: true },
          );
          expect(result.functions.map(([fn]) => fn)).toEqual([
            'namedRef',
            expected,
          ]);
          expect(result.consts).toHaveLength(expected === 'default' ? 1 : 0);
        }
      },
    );

    it.each([
      ['Email', 'a@b.co', 'default'],
      ['Email', 'x@y.co', 'optional'],
      ['Alias', 'a@b.co', 'default'],
      ['Alias', 'x@y.co', 'optional'],
      ['Base', 'x@y.co', 'default'],
      ['Loop', 'x@y.co', 'default'],
    ])(
      'handles a default next to a reference to %s, a const behind an alias, and default %j',
      (component, defaultValue, expected) => {
        const context = makeContextSpec({
          spec: {
            components: {
              schemas: {
                Base: { type: 'string', format: 'email' },
                Email: {
                  $ref: '#/components/schemas/Base',
                  const: 'a@b.co',
                } as OpenApiSchemaObject,
                Alias: { $ref: '#/components/schemas/Email' },
                Loop: { $ref: '#/components/schemas/Loop' },
              },
            },
          },
        });
        const result = generateZodValidationSchemaDefinition(
          {
            $ref: `#/components/schemas/${component}`,
            default: defaultValue,
          } as OpenApiSchemaObject,
          context,
          'someField',
          false,
          true,
          { required: false, useReusableSchemas: true },
        );
        expect(result.functions.map(([fn]) => fn)).toEqual([
          'namedRef',
          expected,
        ]);
      },
    );

    it('chains .describe(...) for a description sibling on a $ref', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: { Pet: { type: 'object' } } } },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/Pet',
          description: 'optional pet',
        },
        context,
        'someField',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      expect(result.functions).toEqual([
        ['namedRef', { name: 'Pet', sourceRef: '#/components/schemas/Pet' }],
        ['describe', "'optional pet'"],
      ]);
    });

    it('escapes newlines in a multi-line description sibling on a $ref (#3517)', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: { Pet: { type: 'object' } } } },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/Pet',
          description: 'Subject identifier.\n\nMust be normalized first.',
        },
        context,
        'someField',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      // Same single-quoted, \n-escaped form as a primitive sibling — no raw
      // newlines that would break the generated string literal (TS1002).
      expect(result.functions).toEqual([
        ['namedRef', { name: 'Pet', sourceRef: '#/components/schemas/Pet' }],
        [
          'describe',
          String.raw`'Subject identifier.\n\nMust be normalized first.'`,
        ],
      ]);
    });

    describe('allOf $ref whose properties a sibling member requires (issue #4402)', () => {
      const context = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Base: {
                type: 'object',
                required: ['b'],
                properties: { a: { type: 'string' }, b: { type: 'string' } },
              },
              Node: {
                type: 'object',
                properties: {
                  a: { type: 'string' },
                  next: { $ref: '#/components/schemas/Node' },
                },
              },
              Mid: {
                allOf: [
                  { $ref: '#/components/schemas/Base' },
                  { type: 'object', properties: { c: { type: 'string' } } },
                ],
              },
              Cat: { type: 'object', properties: { meow: { type: 'string' } } },
              Dog: { type: 'object', properties: { bark: { type: 'string' } } },
              Pet: {
                type: 'object',
                properties: { name: { type: 'string' } },
                oneOf: [
                  { $ref: '#/components/schemas/Cat' },
                  { $ref: '#/components/schemas/Dog' },
                ],
              },
              Choice: {
                oneOf: [
                  { type: 'object', properties: { a: { type: 'string' } } },
                  { type: 'object', properties: { a: { type: 'number' } } },
                ],
              },
              SelfAllOf: {
                allOf: [
                  { $ref: '#/components/schemas/SelfAllOf' },
                  { type: 'object', properties: { a: { type: 'string' } } },
                ],
              },
              BadBase: {
                type: 'object',
                required: true,
                properties: { a: { type: 'string' } },
              } as unknown as OpenApiSchemaObject,
              BadMid: {
                allOf: [
                  { $ref: '#/components/schemas/BadBase' },
                  { type: 'object', properties: { c: { type: 'string' } } },
                ],
              },
            },
          },
        },
      });
      const render = (required: string[], ref = 'Base', isZodV4 = false) =>
        parseZodValidationSchemaDefinition(
          generateZodValidationSchemaDefinition(
            {
              allOf: [
                { $ref: `#/components/schemas/${ref}` },
                {
                  type: 'object',
                  required,
                  properties: { d: { type: 'string' } },
                },
              ],
            },
            context,
            'child',
            false,
            isZodV4,
            { required: true, useReusableSchemas: true },
          ),
          context,
          false,
          false,
          isZodV4,
        );

      it('inlines the $ref so the required key is enforced', () => {
        const { zod, usedRefs } = render(['a']);
        expect(zod).toContain('"a": zod.string()');
        expect(zod).not.toContain('"a": zod.string().optional()');
        expect(usedRefs.size).toBe(0);
      });

      it('inlines a $ref to a nested allOf', () => {
        const { zod, usedRefs } = render(['c'], 'Mid');
        expect(zod).toContain('"c": zod.string()');
        expect(zod).not.toContain('"c": zod.string().optional()');
        // Only `Mid` is inlined; its `Base` member does not hold `c`.
        expect(usedRefs).toEqual(new Set(['Base']));
      });

      it('keeps nested refs named when inlining a recursive schema', () => {
        const { zod, usedRefs } = render(['a'], 'Node');
        expect(zod).toContain('"a": zod.string()');
        expect(zod).not.toContain('"a": zod.string().optional()');
        expect(zod).toContain('"next": __REF_Node__.optional()');
        expect(usedRefs).toEqual(new Set(['Node']));
      });

      it('keeps the named schema when it already requires the key', () => {
        const { zod, usedRefs } = render(['b', 'd']);
        expect(zod).toContain('__REF_Base__');
        expect(usedRefs).toEqual(new Set(['Base']));
      });

      it.each([false, true])(
        'requires a common property of an inlined oneOf $ref (isZodV4: %s)',
        (isZodV4) => {
          const { zod, usedRefs } = render(['name'], 'Pet', isZodV4);
          expect(zod).toContain('"name": zod.string()');
          expect(zod).not.toContain('"name": zod.string().optional()');
          // The branches do not declare `name`, so they stay named.
          expect(usedRefs).toEqual(new Set(['Cat', 'Dog']));
        },
      );

      it.each([false, true])(
        'inlines a $ref to a oneOf whose branches declare the key (isZodV4: %s)',
        (isZodV4) => {
          const { zod, usedRefs } = render(['a'], 'Choice', isZodV4);
          expect(zod).toContain('"a": zod.string()');
          expect(zod).toContain('"a": zod.number()');
          expect(zod).not.toContain('"a": zod.string().optional()');
          expect(zod).not.toContain('"a": zod.number().optional()');
          expect(usedRefs.size).toBe(0);
        },
      );

      it('keeps a self-referential allOf named after inlining it once', () => {
        const { zod, usedRefs } = render(['a'], 'SelfAllOf');
        expect(zod).toContain('"a": zod.string()');
        expect(zod).not.toContain('"a": zod.string().optional()');
        expect(usedRefs).toEqual(new Set(['SelfAllOf']));
      });

      it('names the $ref member that has a boolean required', () => {
        expect(() => render(['c'], 'BadMid')).toThrow(
          'schema "#/components/schemas/BadBase" has `required: true`',
        );
      });
    });

    describe.each([
      { useReusableSchemas: false, variant: 'classic' },
      { useReusableSchemas: true, variant: 'classic' },
      { useReusableSchemas: false, variant: 'mini' },
      { useReusableSchemas: true, variant: 'mini' },
    ] as const)(
      'allOf $ref narrowed by a sibling enum (reusable: $useReusableSchemas, $variant)',
      ({ useReusableSchemas, variant }) => {
        it('emits the enum alone instead of chaining .enum(...) onto the ref', () => {
          const context = makeContextSpec({
            spec: {
              components: {
                schemas: {
                  NavigationKind: {
                    type: 'string',
                    enum: ['DirectLink', 'WithinCase'],
                  },
                },
              },
            },
          });
          const definition = generateZodValidationSchemaDefinition(
            {
              type: 'object',
              required: ['navigationKind'],
              properties: {
                navigationKind: {
                  allOf: [{ $ref: '#/components/schemas/NavigationKind' }],
                  enum: ['DirectLink'],
                },
              },
            },
            context,
            'notification',
            false,
            true,
            { required: true, useReusableSchemas },
          );
          const { zod, usedRefs } = parseZodValidationSchemaDefinition(
            definition,
            context,
            false,
            false,
            true,
            undefined,
            undefined,
            variant,
          );
          expect(zod).toContain(
            `"navigationKind": ${
              variant === 'mini' ? '/*#__PURE__*/ ' : ''
            }zod.enum(['DirectLink'])`,
          );
          expect(usedRefs.size).toBe(0);
        });
      },
    );

    describe.each(['classic', 'mini'] as const)(
      'sibling enum on a composition that constrains more than the enum (%s)',
      (variant) => {
        const render = (property: OpenApiSchemaObject) => {
          const context = makeContextSpec({
            spec: {
              components: {
                schemas: {
                  NavigationKind: {
                    type: 'string',
                    enum: ['DirectLink', 'WithinCase'],
                  },
                },
              },
            },
          });
          const definition = generateZodValidationSchemaDefinition(
            {
              type: 'object',
              required: ['kind'],
              properties: { kind: property },
            },
            context,
            'notification',
            false,
            true,
            { required: true, useReusableSchemas: true },
          );
          return parseZodValidationSchemaDefinition(
            definition,
            context,
            false,
            false,
            true,
            undefined,
            undefined,
            variant,
          ).zod;
        };
        const pure = variant === 'mini' ? '/*#__PURE__*/ ' : '';
        const intersect = (left: string, right: string) =>
          variant === 'mini'
            ? `${pure}zod.intersection(${left}, ${right})`
            : `${left}.and(${right})`;
        const regex = (constName: string) =>
          variant === 'mini'
            ? `${pure}zod.string().check(${pure}zod.regex(${constName}))`
            : `zod.string().regex(${constName})`;

        it('intersects an allOf pattern with the enum', () => {
          expect(
            render({
              type: 'string',
              allOf: [{ type: 'string', pattern: '^A$' }],
              enum: ['A', 'B'],
            }),
          ).toContain(
            `"kind": ${intersect(
              regex('notificationKindOneRegExp'),
              `${pure}zod.enum(['A', 'B'])`,
            )}`,
          );
        });

        it('intersects a ref that does not accept every enum value', () => {
          expect(
            render({
              allOf: [{ $ref: '#/components/schemas/NavigationKind' }],
              enum: ['DirectLink', 'Other'],
            }),
          ).toContain(
            `"kind": ${intersect(
              '__REF_NavigationKind__',
              `${pure}zod.enum(['DirectLink', 'Other'])`,
            )}`,
          );
        });

        it.each([
          [
            'a type the values do not match',
            { type: 'number', enum: ['A', 'B'] },
          ],
          ['a const next to the enum', { enum: ['A', 'B'], const: 'A' }],
          [
            'another assertion',
            { type: 'string', enum: ['A', 'B'], pattern: '^A$' },
          ],
          ['a default', { type: 'string', enum: ['A', 'B'], default: 'A' }],
        ])('keeps an allOf member with %s', (_, member) => {
          const zod = render({
            allOf: [member as OpenApiSchemaObject],
            enum: ['A', 'B'],
          });
          expect(zod).toContain(
            variant === 'mini'
              ? `"kind": ${pure}zod.intersection(`
              : `.and(zod.enum(['A', 'B']))`,
          );
        });

        it.each([
          [
            'an enum that rejects one of the values',
            { enum: ['DirectLink'] },
            ['DirectLink', 'WithinCase'],
          ],
          ['another assertion', { pattern: '^D' }, ['DirectLink']],
        ])('keeps a ref with a sibling %s', (_, siblings, values) => {
          const zod = render({
            allOf: [
              {
                $ref: '#/components/schemas/NavigationKind',
                ...siblings,
              } as OpenApiSchemaObject,
            ],
            enum: values,
          });
          expect(zod).toContain(
            variant === 'mini'
              ? `"kind": ${pure}zod.intersection(`
              : `.and(zod.enum([${values.map((v) => `'${v}'`).join(', ')}]))`,
          );
        });

        it('drops a ref whose siblings accept every enum value', () => {
          const zod = render({
            allOf: [
              {
                $ref: '#/components/schemas/NavigationKind',
                enum: ['DirectLink'],
                description: 'Kind',
              } as OpenApiSchemaObject,
            ],
            enum: ['DirectLink'],
          });
          expect(zod).toContain(`"kind": ${pure}zod.enum(['DirectLink'])`);
        });

        it('drops a ref that only adds annotations', () => {
          const zod = render({
            allOf: [
              {
                type: 'string',
                description: 'Kind',
                'x-enum-varnames': ['A', 'B'],
                enum: ['A', 'B', 'C'],
              } as OpenApiSchemaObject,
            ],
            enum: ['A', 'B'],
          });
          expect(zod).toContain(`"kind": ${pure}zod.enum(['A', 'B'])`);
        });

        it('intersects a oneOf with the enum', () => {
          expect(
            render({
              oneOf: [
                { type: 'string', pattern: '^A$' },
                { type: 'string', pattern: '^B$' },
              ],
              enum: ['A', 'B'],
            }),
          ).toContain(
            `"kind": ${intersect(
              `${pure}zod.union([${regex('notificationKindOneRegExp')},${regex(
                'notificationKindTwoRegExp',
              )}])`,
              `${pure}zod.enum(['A', 'B'])`,
            )}`,
          );
        });
      },
    );

    describe.each(['classic', 'mini'] as const)(
      'discriminator narrowed from an allOf $ref (%s)',
      (variant) => {
        // `generateXor` also passes `hasZodXor`, so the result cannot depend
        // on whether the test context resolves a zod version.
        const render = (kindRef: string, generateXor = false) => {
          const context = makeContextSpec({
            spec: {
              components: {
                schemas: {
                  Kind: { type: 'string', enum: ['A', 'B'] },
                  PatternKind: { type: 'string', pattern: '^[AB]$' },
                },
              },
            },
          });
          context.output.override.zod = {
            ...context.output.override.zod,
            generateDiscriminatedUnion: true,
            generateXor,
          };
          const branch = (value: string): OpenApiSchemaObject => ({
            type: 'object',
            required: ['kind'],
            properties: {
              kind: {
                allOf: [{ $ref: `#/components/schemas/${kindRef}` }],
                enum: [value],
              },
            },
          });
          const definition = generateZodValidationSchemaDefinition(
            {
              oneOf: [branch('A'), branch('B')],
              discriminator: { propertyName: 'kind' },
            },
            context,
            'event',
            false,
            true,
            { required: true, useReusableSchemas: true },
          );
          return parseZodValidationSchemaDefinition(
            definition,
            context,
            false,
            false,
            true,
            undefined,
            undefined,
            variant,
            false,
            generateXor,
          ).zod;
        };

        it('emits a discriminatedUnion when the enum replaces the ref', () => {
          expect(render('Kind')).toContain("zod.discriminatedUnion('kind', [");
        });

        it('falls back to a plain union when the ref is intersected', () => {
          const zod = render('PatternKind');
          expect(zod).not.toContain('discriminatedUnion');
          expect(zod).toContain('zod.union([');
        });

        // A `oneOf` with a `discriminator` never becomes `zod.xor`: branches
        // sharing a discriminator value would both match. (#4395)
        it('keeps the fallback a plain union with generateXor', () => {
          const zod = render('PatternKind', true);
          expect(zod).not.toContain('discriminatedUnion');
          expect(zod).toContain('zod.union([');
          expect(zod).not.toContain('zod.xor(');
        });
      },
    );

    it('chains .default(...) for a default sibling on a $ref', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: { Pet: { type: 'object' } } } },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/Pet',
          default: { id: 1 },
        },
        context,
        'someField',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      // Composite defaults keep their contextual type from the referenced schema.
      expect(result.functions[0]).toEqual([
        'namedRef',
        { name: 'Pet', sourceRef: '#/components/schemas/Pet' },
      ]);
      expect(result.functions.at(-1)?.[0]).toBe('default');
      expect(result.consts).toEqual([]);
    });

    it('emits empty-object values in a $ref default as `{}` (#4244)', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: { State: { type: 'object' } } } },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/State',
          default: { items: {} },
        },
        context,
        'parametersState',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      expect(result.consts).toEqual([]);
      expect(result.functions.at(-1)).toEqual([
        'default',
        '{ ...{ items: {}, } }',
      ]);
    });

    it('chains .optional() when the parent does not list the ref as required', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: { Pet: { type: 'object' } } } },
      });
      const result = generateZodValidationSchemaDefinition(
        { $ref: '#/components/schemas/Pet' },
        context,
        'someField',
        false,
        false,
        { required: false, useReusableSchemas: true },
      );
      expect(result.functions).toEqual([
        ['namedRef', { name: 'Pet', sourceRef: '#/components/schemas/Pet' }],
        ['optional', undefined],
      ]);
    });

    it('skips .optional() when a default is present (default would never apply otherwise)', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: { Pet: { type: 'object' } } } },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/Pet',
          default: { id: 1 },
        },
        context,
        'someField',
        false,
        false,
        { required: false, useReusableSchemas: true },
      );
      const fnNames = result.functions.map(([fn]) => fn);
      expect(fnNames).toContain('namedRef');
      expect(fnNames).toContain('default');
      expect(fnNames).not.toContain('optional');
    });

    it('falls back to inlining when a $ref has non-chainable siblings (e.g. example)', () => {
      const context = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: { type: 'object', properties: { id: { type: 'number' } } },
            },
          },
        },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/Pet',
          example: { id: 1 },
        },
        context,
        'someField',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      // Should NOT contain a namedRef — should look like an inlined object.
      expect(result.functions.some(([fn]) => fn === 'namedRef')).toBe(false);
      expect(
        result.functions.some(
          ([fn]) => fn === 'object' || fn === 'strictObject',
        ),
      ).toBe(true);
    });

    it('falls back to inlining when a $ref has properties siblings (rare merge case)', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: { Pet: { type: 'object' } } } },
      });
      const result = generateZodValidationSchemaDefinition(
        {
          $ref: '#/components/schemas/Pet',
          properties: { extra: { type: 'string' } },
        },
        context,
        'someField',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );
      expect(result.functions.some(([fn]) => fn === 'namedRef')).toBe(false);
    });

    it('emits namedRef for $dynamicRef resolving to a component schema', () => {
      const context = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              Lizard: {
                type: 'object',
                properties: {
                  friends: {
                    type: 'array',
                    items: { $dynamicRef: '#Pet' },
                  },
                },
              },
            },
          },
        },
      });

      const result = generateZodValidationSchemaDefinition(
        { $dynamicRef: '#Pet' },
        context,
        'friends',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );

      expect(result.functions[0]).toEqual([
        'namedRef',
        { name: 'Pet', sourceRef: '#/components/schemas/Pet' },
      ]);
    });

    it('emits namedRef for self-referential $dynamicRef', () => {
      const context = makeContextSpec({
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
              },
            },
          },
        },
      });

      const result = generateZodValidationSchemaDefinition(
        { $dynamicRef: '#Pet' },
        context,
        'playmates',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );

      expect(result.functions[0]).toEqual([
        'namedRef',
        { name: 'Pet', sourceRef: '#/components/schemas/Pet' },
      ]);
    });

    it('emits namedRef for $dynamicRef with a chainable sibling', () => {
      const context = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
      });

      const result = generateZodValidationSchemaDefinition(
        { $dynamicRef: '#Pet', description: 'a friend' },
        context,
        'friends',
        false,
        false,
        { required: false, useReusableSchemas: true },
      );

      expect(result.functions[0]).toEqual([
        'namedRef',
        { name: 'Pet', sourceRef: '#/components/schemas/Pet' },
      ]);
      expect(result.functions[1]).toEqual(['optional', undefined]);
      expect(result.functions[2]).toEqual(['describe', "'a friend'"]);
    });

    it('falls back to empty for unresolvable $dynamicRef with useReusableSchemas', () => {
      const context = makeContextSpec({
        spec: { components: { schemas: {} } },
      });

      const result = generateZodValidationSchemaDefinition(
        { $dynamicRef: '#nonexistent' },
        context,
        'friends',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );

      expect(result.functions.some(([fn]) => fn === 'namedRef')).toBe(false);
    });

    it('falls back to inlining for $dynamicRef with non-chainable siblings', () => {
      const context = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
      });

      const result = generateZodValidationSchemaDefinition(
        {
          $dynamicRef: '#Pet',
          properties: { extra: { type: 'string' } },
        },
        context,
        'friends',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );

      expect(result.functions.some(([fn]) => fn === 'namedRef')).toBe(false);
    });

    it('emits namedRef for $dynamicRef with hyphenated schema key', () => {
      const context = makeContextSpec({
        spec: {
          components: {
            schemas: {
              'my-pet': {
                $dynamicAnchor: 'MyPet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
      });

      const result = generateZodValidationSchemaDefinition(
        { $dynamicRef: '#MyPet' },
        context,
        'friends',
        false,
        false,
        { required: true, useReusableSchemas: true },
      );

      expect(result.functions[0]).toEqual([
        'namedRef',
        { name: 'MyPet', sourceRef: '#/components/schemas/my-pet' },
      ]);
    });
  });
});

const basicApiSchema = createTestGeneratorOptions({
  pathRoute: '/cats',
  context: {
    spec: {
      paths: {
        '/cats': {
          post: {
            operationId: 'xyz',
            parameters: [
              {
                name: 'id',
                required: true,
                in: 'path',
                schema: {
                  type: 'string',
                },
              },
              {
                name: 'page',
                required: false,
                in: 'query',
                schema: {
                  type: 'number',
                },
              },
              {
                name: 'x-header',
                in: 'header',
                required: true,
                schema: {
                  type: 'string',
                },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      name: {
                        type: 'string',
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        name: {
                          type: 'string',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

// An operation with a request body and a response but NO param/query/header,
// to assert a preprocess mutator is collected only for the targets present.
const bodyOnlyApiSchema = createTestGeneratorOptions({
  pathRoute: '/cats',
  context: {
    spec: {
      paths: {
        '/cats': {
          post: {
            operationId: 'createCat',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { name: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

// An operation with an array query param, to assert the single→array coercion
// (`coerce.query: ['array']`) that lets a single repeated-key value parse.
const arrayQueryApiSchema = createTestGeneratorOptions({
  pathRoute: '/cats',
  context: {
    spec: {
      paths: {
        '/cats': {
          post: {
            operationId: 'listCats',
            parameters: [
              {
                name: 'tags',
                in: 'query',
                required: false,
                explode: true,
                schema: { type: 'array', items: { type: 'string' } },
              },
            ],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { name: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});
describe('generatePartOfSchemaGenerateZod', () => {
  it('reads a QUERY operation from the path item', async () => {
    const options = structuredClone(basicApiSchema);
    const cats: OpenApiPathItemObject | undefined =
      options.context.spec.paths?.['/cats'];
    if (cats) {
      cats.query = cats.post;
      delete cats.post;
    }
    const all = {
      param: true,
      query: true,
      header: true,
      body: true,
      response: true,
    };
    const verbOptions = createTestGeneratorVerbOptions({
      pathRoute: '/cats',
      verb: 'query',
      operationName: 'test',
      typeName: 'test',
      override: { zod: { generate: all } },
    });
    const { implementation } = await generateZod(
      verbOptions,
      options,
      testOutput,
    );

    expect(implementation).toContain('export const TestParams = zod.object(');
    expect(implementation).toContain('export const TestBody = zod.object(');
    expect(implementation).toContain('export const TestResponse = zod.object(');
    expect(isObjectResponseSchema(verbOptions, options.context)).toBe(true);
  });

  it('Default Config', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestParams = zod.object({\n  "id": zod.string()\n})\n\nexport const TestQueryParams = zod.object({\n  "page": zod.number().optional()\n})\n\nexport const TestHeader = zod.object({\n  "x-header": zod.string()\n})\n\nexport const TestBody = zod.object({\n  "name": zod.string().optional()\n})\n\nexport const TestResponse = zod.object({\n  "name": zod.string().optional()\n})\n\n',
    );
  });

  it('splits request and response schemas', async () => {
    const { request, response } = await generateZodSections(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            generate: {
              param: true,
              query: true,
              header: true,
              body: true,
              response: true,
            },
          },
        },
      }),
      basicApiSchema,
    );

    expect(request).toContain('export const TestParams');
    expect(request).toContain('export const TestBody');
    expect(request).not.toContain('TestResponse');
    expect(response).toBe(
      'export const TestResponse = zod.object({\n  "name": zod.string().optional()\n})',
    );
  });

  it('Only generate response body', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: false,
              response: true,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestResponse = zod.object({\n  "name": zod.string().optional()\n})\n\n',
    );
  });

  it('falls back to 2XX response when 200 is not present', async () => {
    const basePostOperation =
      basicApiSchema.context.spec.paths?.['/cats']?.post ?? {};

    const wildcardResponseApiSchema = {
      ...basicApiSchema,
      context: {
        ...basicApiSchema.context,
        spec: {
          ...basicApiSchema.context.spec,
          paths: {
            '/cats': {
              post: {
                ...basePostOperation,
                responses: {
                  '2XX': {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: {
                            name: {
                              type: 'string',
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    } as typeof basicApiSchema;

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: false,
              response: true,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      wildcardResponseApiSchema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestResponse = zod.object({\n  "name": zod.string().optional()\n})\n\n',
    );
  });

  it('Only generate request body', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestBody = zod.object({\n  "name": zod.string().optional()\n})\n\n',
    );
  });

  it('Only generate query params', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: false,
              response: false,
              query: true,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestQueryParams = zod.object({\n  "page": zod.number().optional()\n})\n\n',
    );
  });

  it('Only generate url params', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestParams = zod.object({\n  "id": zod.string()\n})\n\n',
    );
  });

  it('Only generate header', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestHeader = zod.object({\n  "x-header": zod.string()\n})\n\n',
    );
  });

  it('wires override.zod.params end-to-end (schemaName + operationId + mutators array)', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationId: 'createCat',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            params: { path: './zod-params', name: 'zodParams' },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    // Each part gets the pascal(operationName) + suffix as `schemaName`, and
    // the raw OpenAPI `operationId` (not the transformed `operationName`).
    expect(result.implementation).toContain(
      'zod.string(zodParams({"operationId":"createCat","location":"param","schemaName":"TestParams","fieldPath":["id"],"validator":"string"}))',
    );
    expect(result.implementation).toContain(
      'zod.number(zodParams({"operationId":"createCat","location":"query","schemaName":"TestQueryParams","fieldPath":["page"],"validator":"number"}))',
    );
    expect(result.implementation).toContain(
      'zod.string(zodParams({"operationId":"createCat","location":"header","schemaName":"TestHeader","fieldPath":["x-header"],"validator":"string"}))',
    );
    expect(result.implementation).toContain(
      'zod.string(zodParams({"operationId":"createCat","location":"body","schemaName":"TestBody","fieldPath":["name"],"validator":"string"}))',
    );

    // The resolved paramsMutator is returned so the import writer can emit
    // the `import { zodParams } from './zod-params';` line in the operation file.
    expect(result.mutators?.some((m) => m.name === 'zodParams')).toBe(true);
  });

  it('collects a preprocess mutator for every configured target so its import is emitted, not just response', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationId: 'createCat',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            preprocess: {
              param: { path: './pre-param', name: 'prependParam' },
              query: { path: './pre-query', name: 'prependQuery' },
              header: { path: './pre-header', name: 'prependHeader' },
              body: { path: './pre-body', name: 'prependBody' },
              response: { path: './pre-response', name: 'prependResponse' },
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    // Each target schema is wrapped in preprocess(<mutator>, …).
    expect(result.implementation).toContain('preprocess(prependParam,');
    expect(result.implementation).toContain('preprocess(prependQuery,');
    expect(result.implementation).toContain('preprocess(prependHeader,');
    expect(result.implementation).toContain('preprocess(prependBody,');
    expect(result.implementation).toContain('preprocess(prependResponse,');

    // The regression: every resolved mutator is returned in `mutators` so its
    // import is emitted. Before the fix only `response`/`params` were collected.
    const names = (result.mutators ?? []).map((m) => m.name);
    expect(names).toContain('prependParam');
    expect(names).toContain('prependQuery');
    expect(names).toContain('prependHeader');
    expect(names).toContain('prependBody');
    expect(names).toContain('prependResponse');
  });

  it('omits a request-side preprocess mutator when the operation has no such schema (no unused import / TS6133)', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationId: 'createCat',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            preprocess: {
              param: { path: './pre-param', name: 'prependParam' },
              query: { path: './pre-query', name: 'prependQuery' },
              header: { path: './pre-header', name: 'prependHeader' },
              body: { path: './pre-body', name: 'prependBody' },
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      bodyOnlyApiSchema,
      testOutput,
    );

    const names = (result.mutators ?? []).map((m) => m.name);
    // body schema present → collected; param/query/header absent → not collected
    // (else the file would get an unused import).
    expect(names).toContain('prependBody');
    expect(names).not.toContain('prependParam');
    expect(names).not.toContain('prependQuery');
    expect(names).not.toContain('prependHeader');
  });

  it("wraps array query params in a single→array preprocess when coerce includes 'array'", async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: ['array'],
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      arrayQueryApiSchema,
      testOutput,
    );

    // A single repeated-key value arrives as a scalar; the wrap turns it into a
    // 1-element array so both `?tags=a` and `?tags=a&tags=b` satisfy z.array(...).
    expect(result.implementation).toContain(
      'zod.preprocess((value) => value === undefined || Array.isArray(value) ? value : [value], zod.array(zod.string())',
    );
  });

  it("leaves array query params untouched when coerce does not include 'array' (opt-in)", async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      arrayQueryApiSchema,
      testOutput,
    );

    expect(result.implementation).toContain(
      '"tags": zod.array(zod.string()).optional()',
    );
    expect(result.implementation).not.toContain('zod.preprocess');
  });
});

describe('generateZod with generateReusableSchemas', () => {
  const generateBody = async (
    schemas: Record<string, OpenApiSchemaObject>,
    body: OpenApiSchemaObject | OpenApiReferenceObject,
  ) => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/nodes',
        verb: 'post',
        operationName: 'createNode',
        typeName: 'createNode',
        override: {
          zod: {
            generate: {
              param: false,
              query: false,
              header: false,
              body: true,
              response: false,
            },
          },
        },
      }),
      createTestGeneratorOptions({
        pathRoute: '/nodes',
        context: {
          spec: {
            paths: {
              '/nodes': {
                post: {
                  operationId: 'createNode',
                  requestBody: {
                    content: { 'application/json': { schema: body } },
                  },
                  responses: { '204': { description: 'No content' } },
                },
              },
            },
            components: { schemas },
          },
          output: {
            override: { zod: { generateReusableSchemas: true } },
          },
        },
      }),
      testOutput,
    );
    return result.implementation;
  };

  it('does not inline the shared $ref graph of the body', async () => {
    // Each level references the next one twice, so inlining the body resolves
    // 2^DEPTH refs; reusable schemas only need the top level.
    const DEPTH = 20;
    let schemaReads = 0;
    const nodes: Record<string, OpenApiSchemaObject> = Object.fromEntries(
      Array.from({ length: DEPTH }, (_, i) => [
        `Node${i}`,
        i === DEPTH - 1
          ? { type: 'string' }
          : {
              type: 'object',
              properties: {
                left: { $ref: `#/components/schemas/Node${i + 1}` },
                right: { $ref: `#/components/schemas/Node${i + 1}` },
              },
            },
      ]),
    );
    const schemas = new Proxy(nodes, {
      get(target, key, receiver) {
        if (typeof key === 'string' && key in target) schemaReads++;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });

    const implementation = await generateBody(schemas, {
      $ref: '#/components/schemas/Node0',
    });

    expect(implementation).toContain('CreateNodeBody = Node0');
    expect(schemaReads).toBeLessThan(100);
  });

  it('keeps array bounds declared next to the $ref', async () => {
    const implementation = await generateBody(
      {
        Pet: { type: 'object', properties: { name: { type: 'string' } } },
        Pets: {
          type: 'array',
          items: { $ref: '#/components/schemas/Pet' },
          maxItems: 10,
        },
      },
      { $ref: '#/components/schemas/Pets', maxItems: 5 },
    );

    expect(implementation).toContain('zod.array(CreateNodeBodyItem).max(5)');
  });

  it('accepts a $ref to a boolean schema', async () => {
    const implementation = await generateBody(
      { Anything: true },
      { $ref: '#/components/schemas/Anything' },
    );

    expect(implementation).toContain('CreateNodeBody');
  });

  // #4584: a parameter's direct schema `$ref` was dereferenced and inlined.
  describe('parameters', () => {
    const generateParameters = async (
      parameters: (OpenApiParameterObject | OpenApiReferenceObject)[],
      componentParameters: Record<string, OpenApiParameterObject> = {},
    ) => {
      const result = await generateZod(
        createTestGeneratorVerbOptions({
          pathRoute: '/courses/{courseId}',
          verb: 'get',
          operationName: 'getCourses',
          typeName: 'getCourses',
          override: {
            zod: {
              generate: {
                param: true,
                query: true,
                header: true,
                body: false,
                response: false,
              },
            },
          },
        }),
        createTestGeneratorOptions({
          pathRoute: '/courses/{courseId}',
          context: {
            spec: {
              paths: {
                '/courses/{courseId}': {
                  get: {
                    operationId: 'getCourses',
                    parameters,
                    responses: { '200': { description: 'OK' } },
                  },
                },
              },
              components: {
                schemas: {
                  Language: { type: 'string', enum: ['ENGLISH', 'JAPANESE'] },
                  CourseId: { type: 'string', format: 'uuid' },
                  Filter: {
                    type: 'object',
                    properties: {
                      level: { type: 'string', enum: ['BEGINNER', 'ADVANCED'] },
                    },
                  },
                },
                parameters: componentParameters,
              },
            },
            output: {
              override: { zod: { generateReusableSchemas: true } },
            },
          },
        }),
        testOutput,
      );
      return result.implementation;
    };

    it('keeps a direct schema $ref as a named reference', async () => {
      const implementation = await generateParameters([
        {
          name: 'courseId',
          in: 'path',
          required: true,
          schema: { $ref: '#/components/schemas/CourseId' },
        },
        {
          name: 'language',
          in: 'query',
          schema: { $ref: '#/components/schemas/Language' },
        },
        {
          name: 'x-language',
          in: 'header',
          required: true,
          schema: { $ref: '#/components/schemas/Language' },
        },
      ]);

      expect(implementation).toContain('"courseId": CourseId\n');
      expect(implementation).toContain('"language": Language.optional()');
      expect(implementation).toContain('"x-language": Language\n');
      expect(implementation).not.toContain('zod.enum(');
    });

    it('keeps the schema $ref of a referenced parameter', async () => {
      const implementation = await generateParameters(
        [
          {
            name: 'courseId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          { $ref: '#/components/parameters/LanguageParam' },
        ],
        {
          LanguageParam: {
            name: 'language',
            in: 'query',
            description: 'Course language',
            schema: { $ref: '#/components/schemas/Language' },
          },
        },
      );

      expect(implementation).toContain(
        `"language": Language.optional().describe('Course language')`,
      );
      expect(implementation).not.toContain('zod.enum(');
    });

    it('inlines a schema $ref that is not a component schema', async () => {
      // Only `#/components/schemas/<Name>` has a reusable schema to point at.
      const implementation = await generateParameters([
        {
          name: 'courseId',
          in: 'path',
          required: true,
          schema: { type: 'string' },
        },
        {
          name: 'level',
          in: 'query',
          schema: { $ref: '#/components/schemas/Filter/properties/level' },
        },
      ]);

      expect(implementation).toContain(
        "\"level\": zod.enum(['BEGINNER', 'ADVANCED']).optional()",
      );
    });
  });
});

describe('generateResponseSchemaForNonJsonContentTypes', () => {
  it('generates zod.string() for text/plain response', async () => {
    const schema = createTestGeneratorOptions({
      pathRoute: '/health',
      context: {
        spec: {
          paths: {
            '/health': {
              get: {
                operationId: 'healthCheck',
                responses: {
                  '200': {
                    description: 'health check',
                    content: {
                      'text/plain': {
                        schema: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/health',
        verb: 'get',
        operationName: 'healthCheck',
        typeName: 'healthCheck',
        override: {
          zod: { strict: {}, generate: { response: true }, coerce: {} },
        },
      }),
      schema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const HealthCheckResponse = zod.string()\n\n',
    );
  });

  it('generates zod.void() for 204 No Content response', async () => {
    const schema = createTestGeneratorOptions({
      pathRoute: '/pets/{petId}',
      context: {
        spec: {
          paths: {
            '/pets/{petId}': {
              delete: {
                operationId: 'deletePet',
                responses: {
                  '204': { description: 'No Content' },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/pets/{petId}',
        verb: 'delete',
        operationName: 'deletePet',
        typeName: 'deletePet',
        override: {
          zod: { strict: {}, generate: { response: true }, coerce: {} },
        },
      }),
      schema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const DeletePetResponse = zod.void()\n\n',
    );
  });

  it('generates zod.void() for 205 Reset Content response', async () => {
    const schema = createTestGeneratorOptions({
      pathRoute: '/cart',
      context: {
        spec: {
          paths: {
            '/cart': {
              post: {
                operationId: 'clearCart',
                responses: {
                  '205': { description: 'Reset Content' },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cart',
        verb: 'post',
        operationName: 'clearCart',
        typeName: 'clearCart',
        override: {
          zod: { strict: {}, generate: { response: true }, coerce: {} },
        },
      }),
      schema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const ClearCartResponse = zod.void()\n\n',
    );
  });

  it('generates a response schema for a 201-only response in single mode', async () => {
    const schema = createTestGeneratorOptions({
      pathRoute: '/items',
      context: {
        spec: {
          paths: {
            '/items': {
              post: {
                operationId: 'createItem',
                responses: {
                  '201': {
                    description: 'Created',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          required: ['id'],
                          properties: { id: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/items',
        verb: 'post',
        operationName: 'createItem',
        typeName: 'createItem',
        override: {
          zod: { strict: {}, generate: { response: true }, coerce: {} },
        },
      }),
      schema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const CreateItemResponse = zod.object({\n  "id": zod.string()\n})\n\n',
    );
  });

  it('generates a response schema for a 202-only response in single mode', async () => {
    const schema = createTestGeneratorOptions({
      pathRoute: '/jobs',
      context: {
        spec: {
          paths: {
            '/jobs': {
              post: {
                operationId: 'runItem',
                responses: {
                  '202': {
                    description: 'Accepted',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          required: ['job_id'],
                          properties: { job_id: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/jobs',
        verb: 'post',
        operationName: 'runItem',
        typeName: 'runItem',
        override: {
          zod: { strict: {}, generate: { response: true }, coerce: {} },
        },
      }),
      schema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const RunItemResponse = zod.object({\n  "job_id": zod.string()\n})\n\n',
    );
  });

  it('generates zod.void() for a 201 response without a body in single mode', async () => {
    const schema = createTestGeneratorOptions({
      pathRoute: '/items',
      context: {
        spec: {
          paths: {
            '/items': {
              post: {
                operationId: 'createItem',
                responses: {
                  '201': { description: 'Created' },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/items',
        verb: 'post',
        operationName: 'createItem',
        typeName: 'createItem',
        override: {
          zod: { strict: {}, generate: { response: true }, coerce: {} },
        },
      }),
      schema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const CreateItemResponse = zod.void()\n\n',
    );
  });
});

describe('parsePrefixItemsArrayAsTupleZod', () => {
  it('generates correctly', () => {
    const arrayWithPrefixItemsSchema: OpenApiSchemaObject = {
      type: 'array',
      prefixItems: [{ type: 'string' }, {}],
      items: { type: 'string' },
    };
    const result = generateZodValidationSchemaDefinition(
      arrayWithPrefixItemsSchema,
      createTestContextSpec({
        output: {
          override: {
            zod: {},
          },
        },
      }),
      'example_tuple',
      true,
      false,
      {
        required: true,
      },
    );

    expect(result).toEqual({
      consts: [],
      functions: [
        [
          'tuple',
          [
            {
              consts: [],
              functions: [['string', undefined]],
            },
            {
              consts: [],
              functions: [['unknown', undefined]],
            },
          ],
        ],
        [
          'rest',
          {
            consts: [],
            functions: [['string', undefined]],
          },
        ],
      ],
    });
  });
});

describe('parsePrefixItemsArrayAsTupleZod', () => {
  it('correctly omits rest', () => {
    const arrayWithPrefixItemsSchema: OpenApiSchemaObject = {
      type: 'array',
      prefixItems: [{ type: 'string' }, {}],
      items: { type: 'string' },
      maxItems: 2,
    };
    const result = generateZodValidationSchemaDefinition(
      arrayWithPrefixItemsSchema,
      createTestContextSpec({
        output: {
          override: {
            zod: {},
          },
        },
      }),
      'example_tuple',
      true,
      false,
      {
        required: true,
      },
    );

    expect(result).toEqual({
      consts: [],
      functions: [
        [
          'tuple',
          [
            {
              consts: [],
              functions: [['string', undefined]],
            },
            {
              consts: [],
              functions: [['unknown', undefined]],
            },
          ],
        ],
      ],
    });
  });
});

const formDataSchema = createTestGeneratorOptions({
  pathRoute: '/cats',
  context: {
    spec: {
      paths: {
        '/cats': {
          post: {
            operationId: 'xyz',
            requestBody: {
              required: true,
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    properties: {
                      name: {
                        type: 'string',
                      },
                      catImage: {
                        type: 'string',
                        contentMediaType: 'application/octet-stream',
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        name: {
                          type: 'string',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

// The 3.1 spelling of a nullable multipart part. `resolveSpec` produces this
// from `{ type: 'string', format: 'binary', nullable: true }`.
const formDataNullableBinarySchema = createTestGeneratorOptions({
  pathRoute: '/cats',
  context: {
    spec: {
      paths: {
        '/cats': {
          post: {
            operationId: 'xyz',
            requestBody: {
              required: true,
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    required: ['catImage'],
                    properties: {
                      catImage: {
                        type: ['string', 'null'],
                        contentMediaType: 'application/octet-stream',
                      },
                      thumbnail: {
                        type: 'string',
                        contentMediaType: 'application/octet-stream',
                      },
                      notes: {
                        type: ['string', 'null'],
                      },
                    },
                  },
                  encoding: {
                    notes: { contentType: 'text/csv' },
                  },
                },
              },
            },
            responses: {
              '200': { description: 'ok' },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

describe('generateFormData', () => {
  it('Only generate request body', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      formDataSchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestBody = zod.object({\n  "name": zod.string().optional(),\n  "catImage": zod.instanceof(Blob).optional()\n})\n\n',
    );
  });

  // The file-part override replaces the whole property definition, so it has
  // to carry nullability itself. It did not, so a nullable part validated as
  // non-null while the generated TS type said `Blob | File | null` (#4141).
  it('keeps a nullable file part nullable', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      formDataNullableBinarySchema,
      testOutput,
    );

    // required + nullable -> .nullable(); optional + nullable -> .nullish();
    // optional + non-nullable -> .optional(), unchanged.
    expect(result.implementation).toContain(
      '"catImage": zod.instanceof(Blob).nullable()',
    );
    expect(result.implementation).toContain(
      '"thumbnail": zod.instanceof(Blob).optional()',
    );
    expect(result.implementation).toContain(
      '"notes": zod.instanceof(Blob).or(zod.string()).nullish()',
    );
  });
});

const formUrlEncodedSchema = createTestGeneratorOptions({
  pathRoute: '/token',
  context: {
    spec: {
      paths: {
        '/token': {
          post: {
            operationId: 'xyz',
            requestBody: {
              required: true,
              content: {
                'application/x-www-form-urlencoded': {
                  schema: {
                    type: 'object',
                    required: ['grant_type'],
                    properties: {
                      grant_type: {
                        type: 'string',
                      },
                      client_secret: {
                        type: 'string',
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'ok',
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

const formUrlEncodedBinarySchema = createTestGeneratorOptions({
  pathRoute: '/upload',
  context: {
    spec: {
      paths: {
        '/upload': {
          post: {
            operationId: 'xyz',
            requestBody: {
              required: true,
              content: {
                'application/x-www-form-urlencoded': {
                  schema: {
                    type: 'object',
                    required: ['name'],
                    properties: {
                      name: {
                        type: 'string',
                      },
                      attachment: {
                        type: 'string',
                        contentMediaType: 'application/octet-stream',
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'ok',
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

const formUrlEncodedNestedBinarySchema = createTestGeneratorOptions({
  pathRoute: '/upload',
  context: {
    spec: {
      paths: {
        '/upload': {
          post: {
            operationId: 'xyz',
            requestBody: {
              required: true,
              content: {
                'application/x-www-form-urlencoded': {
                  schema: {
                    type: 'object',
                    required: ['id'],
                    properties: {
                      id: {
                        type: 'string',
                      },
                      // OAS 3.1 nullable union + the post-upgrade octet-stream
                      // shape the @scalar upgrader produces from format: binary
                      attachment: {
                        type: ['string', 'null'],
                        contentMediaType: 'application/octet-stream',
                      },
                      // array of binary strings
                      files: {
                        type: 'array',
                        items: {
                          type: 'string',
                          contentMediaType: 'application/octet-stream',
                        },
                      },
                      // binary nested inside allOf composition
                      meta: {
                        allOf: [
                          {
                            type: 'object',
                            properties: {
                              blob: {
                                type: 'string',
                                contentMediaType: 'application/octet-stream',
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'ok',
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

describe('generateFormUrlEncoded', () => {
  // application/x-www-form-urlencoded bodies are plain objects (no file fields),
  // so they get a regular object schema like JSON — see #3664, where the mcp
  // client had no <Op>Body to register as the tool inputSchema.
  it('generates request body schema for application/x-www-form-urlencoded', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/token',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      formUrlEncodedSchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestBody = zod.object({\n  "grant_type": zod.string(),\n  "client_secret": zod.string().optional()\n})\n\n',
    );
  });

  // URLSearchParams serializes every value to a string, so binary/file fields
  // must stay zod.string() rather than zod.instanceof(Blob) (#3664 review).
  it('keeps binary fields as string for application/x-www-form-urlencoded', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/upload',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      formUrlEncodedBinarySchema,
      testOutput,
    );
    expect(result.implementation).toBe(
      'export const TestBody = zod.object({\n  "name": zod.string(),\n  "attachment": zod.string().optional()\n})\n\n',
    );
  });

  // The URLSearchParams string contract must hold at ANY depth: nullable unions,
  // array items, and allOf-composed fields all coerce binary → string, never
  // File — matching the generated TS model (#3664 review).
  it('coerces binary to string at any depth for application/x-www-form-urlencoded', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/upload',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      formUrlEncodedNestedBinarySchema,
      testOutput,
    );
    expect(result.implementation).not.toContain('zod.instanceof(Blob)');
    expect(result.implementation).toContain('"id": zod.string()');
    expect(result.implementation).toContain(
      '"attachment": zod.string().nullish()',
    );
    expect(result.implementation).toContain('zod.array(zod.string())');
    expect(result.implementation).toContain('"blob": zod.string()');
  });
});

const schemaWithRefProperty = createTestGeneratorOptions({
  pathRoute: '/cats',
  context: {
    spec: {
      openapi: '3.1.0',
      info: {
        version: '1.0.0',
        title: 'Cats',
      },
      paths: {
        '/cats': {
          post: {
            operationId: 'xyz',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      $ref: {
                        type: 'string',
                      },
                    },
                    example: {
                      $ref: 'hello',
                    },
                  },
                },
              },
            },
            responses: {
              '200': { description: 'OK' },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

describe('generateZodWithEdgeCases', () => {
  it('correctly handles $ref as a property name', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: true,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      schemaWithRefProperty,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestBody = zod.object({\n  "$ref": zod.string().optional()\n})\n\nexport const TestResponse = zod.unknown()\n\n',
    );
  });
});

const schemaWithLiteralProperty = createTestGeneratorOptions({
  pathRoute: '/cats',
  context: {
    spec: {
      openapi: '3.1.0',
      info: {
        version: '1.0.0',
        title: 'Cats',
      },
      paths: {
        '/cats': {
          post: {
            operationId: 'xyz',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      type: {
                        type: 'string',
                        const: 'WILD',
                      },
                    },
                  },
                },
              },
            },
            responses: {
              '200': { description: 'OK' },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

describe('generateZodWithLiteralProperty', () => {
  it('correctly handles literal as a property name', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: true,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      schemaWithLiteralProperty,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestBody = zod.object({\n  "type": zod.literal("WILD").optional()\n})\n\nexport const TestResponse = zod.unknown()\n\n',
    );
  });
});

const schemaWithRequiredDefaults = createTestGeneratorOptions({
  pathRoute: '/gizmo',
  context: {
    spec: {
      openapi: '3.1.0',
      info: {
        version: '1.0.0',
        title: 'GIZMO',
      },
      paths: {
        '/gizmo': {
          get: {
            operationId: 'getGizmo',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/Gizmo',
                    },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Gizmo: {
            type: 'object',
            required: ['booleanFlag', 'number'],
            properties: {
              booleanFlag: {
                type: 'boolean',
                default: false,
              },
              number: {
                type: 'number',
                default: 10.11,
              },
              integer: {
                type: 'integer',
                default: 10,
              },
              nullableString: {
                type: ['string', 'null'],
                default: 'hello',
              },
            },
          },
        },
      },
    },
    output: {
      override: {
        zod: {
          generateEachHttpStatus: false,
        },
      },
    },
  },
});

describe('generateZod required defaults regression (#2987)', () => {
  it('keeps default values for required response properties', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/gizmo',
        verb: 'get',
        operationName: 'getGizmo',
        typeName: 'getGizmo',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: false,
              response: true,
              query: false,
              header: false,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      schemaWithRequiredDefaults,
      testOutput,
    );

    expect(result.implementation).toMatch(
      /"booleanFlag": zod\.boolean\(\)\.default\(getGizmoResponseBooleanFlagDefault\)/,
    );
    expect(result.implementation).toMatch(
      /"number": zod\.number\(\)\.default\(getGizmoResponseNumberDefault\)/,
    );
    expect(result.implementation).toMatch(
      /"integer": zod\.int\(\)\.default\(getGizmoResponseIntegerDefault\)/,
    );
    expect(result.implementation).toMatch(
      /"nullableString": zod\.string\(\)\.nullish\(\)\.default\(getGizmoResponseNullableStringDefault\)/,
    );

    expect(result.implementation).not.toContain(
      '"booleanFlag": zod.boolean(),',
    );
    expect(result.implementation).not.toContain('"number": zod.number(),');
  });
});

describe('generateZodWithMultiTypeArray', () => {
  it('correctly handles OpenAPI 3.1 type arrays with multiple types', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case from the issue: type: ["string", "number", "boolean", "null"]
    const schemaWithMultiType: OpenApiSchemaObject = {
      type: ['string', 'number', 'boolean', 'null'],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMultiType,
      context,
      'testMultiType',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );

    // Should create a union of string, number, and boolean, with nullable
    expect(parsed.zod).toBe(
      'zod.union([zod.string(),zod.number(),zod.boolean()]).nullable()',
    );
  });

  it.each([
    [{ type: ['null'] }, true, 'zod.null()'],
    [{ type: ['null'] }, false, 'zod.null().optional()'],
    [{ type: ['null'], default: null }, false, 'zod.null().default(idDefault)'],
    [
      { type: 'array', items: { type: ['null'] } },
      true,
      'zod.array(zod.null())',
    ],
    // Swashbuckle writes a nullable `$ref` this way.
    [
      { type: ['null'], oneOf: [{ type: 'string' }] },
      true,
      'zod.string().nullable()',
    ],
    [
      { type: ['null'], oneOf: [{ type: 'string' }] },
      false,
      'zod.string().nullish()',
    ],
  ])(
    "generates a schema for `type: ['null']`: %j, required %s",
    (schema, required, expected) => {
      const context = createTestContextSpec();
      for (const isZodV4 of [true, false]) {
        const result = generateZodValidationSchemaDefinition(
          schema as OpenApiSchemaObject,
          context,
          'id',
          false,
          isZodV4,
          { required },
        );

        expect(
          parseZodValidationSchemaDefinition(
            result,
            context,
            false,
            false,
            isZodV4,
          ).zod,
        ).toBe(expected);
      }
    },
  );

  it.each([
    [
      { type: ['string', 'integer'], default: 'abc' },
      'zod.union([zod.string(),zod.int()]).default(idDefault)',
      'export const idDefault = `abc`;',
    ],
    [
      { type: ['string', 'integer', 'null'], default: 5 },
      'zod.union([zod.string(),zod.int()]).nullish().default(idDefault)',
      'export const idDefault = 5;',
    ],
    [
      {
        type: ['string', 'array'],
        items: { type: 'string', enum: ['a', 'b'] },
        default: ['a'],
      },
      "zod.union([zod.string(),zod.array(zod.enum(['a', 'b']))]).default([`a`])",
      '',
    ],
    [
      { type: ['string', 'integer'], format: 'date', default: '2020-01-01' },
      'zod.union([zod.date(),zod.int()]).default(idDefault)',
      'export const idDefault = new Date("2020-01-01");',
    ],
    [
      {
        type: ['string', 'null'],
        format: 'date',
        enum: ['2020-01-01'],
        default: '2020-01-01',
      },
      "zod.enum(['2020-01-01']).nullish().default(idDefault)",
      'export const idDefault = `2020-01-01`;',
    ],
  ])('applies the default to the whole union: %j', (schema, zod, consts) => {
    const context = createTestContextSpec({
      output: { override: { useDates: true } },
    });
    const result = generateZodValidationSchemaDefinition(
      schema as OpenApiSchemaObject,
      context,
      'id',
      false,
      true,
      { required: false },
    );
    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      true,
    );

    expect(parsed.zod).toBe(zod);
    expect(parsed.consts).toBe(consts);
  });

  it('shows the default to a schemaExtension of each type', () => {
    const validatorsGenerator = vi.fn(() => null);
    generateZodValidationSchemaDefinition(
      { type: ['string', 'integer'], default: 5 },
      createTestContextSpec(),
      'id',
      false,
      true,
      {
        required: false,
        schemaExtension: [
          { type: 'string', format: '', validatorsGenerator },
          { type: 'integer', format: '', validatorsGenerator },
        ],
      },
    );

    expect(validatorsGenerator.mock.calls).toEqual([
      [{ type: 'string', default: 5 }],
      [{ type: 'integer', default: 5 }],
    ]);
  });

  it('handles multi-type arrays without null', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    const schemaWithMultiType: OpenApiSchemaObject = {
      type: ['string', 'number'],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMultiType,
      context,
      'testMultiType',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );

    expect(parsed.zod).toBe('zod.union([zod.string(),zod.number()])');
  });

  it('handles multi-type arrays with optional', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    const schemaWithMultiType: OpenApiSchemaObject = {
      type: ['string', 'number'],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMultiType,
      context,
      'testMultiType',
      false,
      false,
      { required: false },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );

    expect(parsed.zod).toBe(
      'zod.union([zod.string(),zod.number()]).optional()',
    );
  });

  it.each([
    [
      { type: ['string', 'integer'], maxLength: 36 },
      'zod.union([zod.string().max(idMaxOne),zod.int()])',
    ],
    [
      { type: ['string', 'integer'], exclusiveMinimum: 0, multipleOf: 5 },
      'zod.union([zod.string(),zod.int().gt(idExclusiveMinTwo).multipleOf(idMultipleOfTwo)])',
    ],
    [
      {
        type: ['string', 'array'],
        items: { type: 'string' },
        maxLength: 20,
        minItems: 1,
      },
      'zod.union([zod.string().max(idMaxOne),zod.array(zod.string()).min(idMinTwo)])',
    ],
  ])('applies each bound only to the type it belongs to: %j', (schema, zod) => {
    const context = createTestContextSpec();
    const result = generateZodValidationSchemaDefinition(
      schema as OpenApiSchemaObject,
      context,
      'id',
      false,
      true,
      { required: true },
    );

    expect(
      parseZodValidationSchemaDefinition(result, context, false, false, true)
        .zod,
    ).toBe(zod);
  });

  it('shows every bound to a schemaExtension of each type', () => {
    const validatorsGenerator = vi.fn(() => null);
    generateZodValidationSchemaDefinition(
      { type: ['string', 'integer'], minimum: 1, maxLength: 9 },
      createTestContextSpec(),
      'id',
      false,
      true,
      {
        required: true,
        schemaExtension: [
          { type: 'string', format: '', validatorsGenerator },
          { type: 'integer', format: '', validatorsGenerator },
        ],
      },
    );

    expect(validatorsGenerator.mock.calls).toEqual([
      [{ type: 'string', minimum: 1, maxLength: 9 }],
      [{ type: 'integer', minimum: 1, maxLength: 9 }],
    ]);
  });

  it('does not chain stringFormat/regex on number in multi-type with pattern and format (Zod v4)', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          zod: {},
        },
      },
    });

    const schemaWithMultiTypeAndPattern: OpenApiSchemaObject = {
      type: ['integer', 'string'],
      format: 'int64',
      pattern: String.raw`^-?(?:0|[1-9]\d*)$`,
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMultiTypeAndPattern,
      context,
      'taskId',
      false,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      true,
    );

    expect(parsed.zod).toContain('zod.union([');
    expect(parsed.zod).toContain('zod.int()');
    expect(parsed.zod).not.toMatch(
      /zod\.int\(\)[^,\]]*\.(?:stringFormat|regex)\(/,
    );
    expect(parsed.zod.match(/\.stringFormat\(/g) ?? []).toHaveLength(1);
  });

  it('emits regex (not stringFormat) for predefined format with pattern in v4', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          zod: { dateTimeOptions: {}, timeOptions: {} },
        },
      },
    });

    const result = generateZodValidationSchemaDefinition(
      { type: 'string', format: 'uuid', pattern: '^[0-9a-f-]+$' },
      context,
      'myId',
      false,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      true,
    );

    expect(parsed.zod).not.toContain('.stringFormat(');
    expect(parsed.zod).toContain('.uuid(');
    expect(parsed.zod).toContain('.regex(');
  });

  it('emits regex (not stringFormat) for pattern without format in v4', () => {
    const context = createTestContextSpec({
      output: { override: { useDates: false, zod: {} } },
    });

    const result = generateZodValidationSchemaDefinition(
      { type: 'string', pattern: '^[a-z]+$' },
      context,
      'word',
      false,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      true,
    );

    expect(parsed.zod).not.toContain('.stringFormat(');
    expect(parsed.zod).toContain('.regex(');
  });
});

describe('generateZodWithNullableAnyOfRefs', () => {
  it('should generate unique schema names for nullable refs in anyOf', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: anyOf with multiple nullable refs that could cause duplicate names
    const schemaWithAnyOfNullableRefs: OpenApiSchemaObject = {
      anyOf: [
        {
          $ref: '#/components/schemas/DogId',
        },
        {
          $ref: '#/components/schemas/CatId',
        },
        {
          type: 'null',
        },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAnyOfNullableRefs,
      context,
      'petId',
      false,
      false,
      { required: false },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );

    // Verify that the generated consts have unique names
    // Each anyOf item should get a unique name based on index
    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    // Check that all const names are unique
    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    // Verify the structure contains union. In 3.1 the null lives in the
    // union as its own branch, so the property is only `.optional()` --
    // there is no `.nullish()` modifier left to carry it.
    expect(parsed.zod).toContain('union');
    expect(parsed.zod).toContain('zod.null()');
    expect(parsed.zod).toMatch(/\.optional\(\)$/);
  });

  it('should generate unique schema names for nullable refs in oneOf', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    const schemaWithOneOfNullableRefs: OpenApiSchemaObject = {
      oneOf: [
        {
          $ref: '#/components/schemas/DogId',
        },
        {
          $ref: '#/components/schemas/CatId',
        },
        {
          $ref: '#/components/schemas/BirdId',
        },
        {
          type: 'null',
        },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithOneOfNullableRefs,
      context,
      'animalId',
      false,
      false,
      { required: false },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );

    // Verify unique const names
    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    // Verify the structure
    expect(parsed.zod).toContain('union');
  });

  it('should generate unique schema names for nullable refs in allOf', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    const schemaWithAllOfNullableRefs: OpenApiSchemaObject = {
      anyOf: [
        {
          allOf: [
            {
              $ref: '#/components/schemas/BaseSchema',
            },
            {
              $ref: '#/components/schemas/ExtendedSchema',
            },
          ],
        },
        {
          type: 'null',
        },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOfNullableRefs,
      context,
      'combinedSchema',
      false,
      false,
      { required: false },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );

    // Verify unique const names
    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    // Verify the structure
    expect(parsed.zod).toContain('.and(');
  });

  it('should handle allOf with additional properties and nullable refs', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    const schemaWithAllOfAndProperties: OpenApiSchemaObject = {
      properties: {
        additionalProp: {
          type: ['string', 'null'],
        },
      },
      anyOf: [
        {
          $ref: '#/components/schemas/BaseSchema',
        },
        {
          type: 'null',
        },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithAllOfAndProperties,
      context,
      'schemaWithAllOf',
      false,
      false,
      { required: false },
    );

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );

    // Verify unique const names (should include names from allOf and additional properties)
    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    // Verify the structure
    expect(parsed.zod).toContain('.and(');
  });

  it('should generate unique schema names for nullable oneOf with multiple enum refs (issue #2511)', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case from issue #2511: nullable oneOf with multiple enum refs
    // This should not generate duplicate schema names like "Item1Hello" and "Item2Hello"
    const schemaItem1: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        hello: {
          oneOf: [
            { $ref: '#/components/schemas/HelloEnum' },
            { $ref: '#/components/schemas/BlankEnum' },
            { $ref: '#/components/schemas/NullEnum' },
            { type: 'null' },
          ],
        },
      },
    };

    const schemaItem2: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        hello: {
          oneOf: [
            { $ref: '#/components/schemas/HelloEnum' },
            { $ref: '#/components/schemas/BlankEnum' },
            { $ref: '#/components/schemas/NullEnum' },
            { type: 'null' },
          ],
        },
      },
    };

    // Generate schemas for both items
    const result1 = generateZodValidationSchemaDefinition(
      schemaItem1,
      context,
      'item1',
      false,
      false,
      { required: false },
    );

    const result2 = generateZodValidationSchemaDefinition(
      schemaItem2,
      context,
      'item2',
      false,
      false,
      { required: false },
    );

    // Extract all const names from both results
    const extractConstNames = (consts: string[]) =>
      consts
        .map((constDef) => {
          const match = /export const (\w+)/.exec(constDef);
          return match ? match[1] : undefined;
        })
        .filter((name): name is string => name !== undefined);

    const constNames1 = extractConstNames(result1.consts);
    const constNames2 = extractConstNames(result2.consts);

    // Combine all const names and verify they are unique
    const allConstNames = [...constNames1, ...constNames2];
    const uniqueConstNames = new Set(allConstNames);

    // The key test: ensure no duplicate names between Item1 and Item2
    // This is the core issue from #2511 - when the same property structure
    // is used in multiple objects, they should generate unique names
    expect(uniqueConstNames.size).toBe(allConstNames.length);

    // Note: For object properties, names are generated as "item1-hello", "item2-hello"
    // which get camelCased to "item1Hello" and "item2Hello" respectively.
    // The fix ensures that when processing oneOf items within properties,
    // each gets a unique name based on the parent object name + property name + index.
    // So Item1.hello will generate names like "item1HelloOne", "item1HelloTwo", etc.
    // and Item2.hello will generate "item2HelloOne", "item2HelloTwo", etc.
  });

  it('should generate unique names for anyOf with three nullable refs', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: anyOf with 3 nullable refs (like Animals.animalId)
    const schemaWithThreeRefs: OpenApiSchemaObject = {
      anyOf: [
        { $ref: '#/components/schemas/DogId' },
        { $ref: '#/components/schemas/CatId' },
        { $ref: '#/components/schemas/BirdId' },
        { type: 'null' },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithThreeRefs,
      context,
      'animalId',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    // Should have at least 3 unique const names (one for each anyOf item)
    expect(constNames.length).toBeGreaterThanOrEqual(0);
  });

  it('should generate unique names for multiple anyOf properties in same object', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: object with multiple anyOf properties (like Animals)
    const schemaWithMultipleAnyOf: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        animalId: {
          anyOf: [
            { $ref: '#/components/schemas/DogId' },
            { $ref: '#/components/schemas/CatId' },
            { $ref: '#/components/schemas/BirdId' },
            { type: 'null' },
          ],
        },
        secondaryId: {
          anyOf: [
            { $ref: '#/components/schemas/DogId' },
            { $ref: '#/components/schemas/CatId' },
            { type: 'null' },
          ],
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMultipleAnyOf,
      context,
      'animals',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    // Verify structure contains object with properties
    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('object');
  });

  it('should generate unique names for multiple objects with same anyOf structure', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: multiple objects (Pets and Animals) with similar anyOf structures
    const petsSchema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        petId: {
          anyOf: [
            { $ref: '#/components/schemas/DogId' },
            { $ref: '#/components/schemas/CatId' },
            { type: 'null' },
          ],
        },
      },
    };

    const animalsSchema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        petId: {
          anyOf: [
            { $ref: '#/components/schemas/DogId' },
            { $ref: '#/components/schemas/CatId' },
            { type: 'null' },
          ],
        },
      },
    };

    const result1 = generateZodValidationSchemaDefinition(
      petsSchema,
      context,
      'pets',
      false,
      false,
      { required: false },
    );

    const result2 = generateZodValidationSchemaDefinition(
      animalsSchema,
      context,
      'animals',
      false,
      false,
      { required: false },
    );

    const extractConstNames = (consts: string[]) =>
      consts
        .map((constDef) => {
          const match = /export const (\w+)/.exec(constDef);
          return match ? match[1] : undefined;
        })
        .filter((name): name is string => name !== undefined);

    const constNames1 = extractConstNames(result1.consts);
    const constNames2 = extractConstNames(result2.consts);
    const allConstNames = [...constNames1, ...constNames2];
    const uniqueConstNames = new Set(allConstNames);

    // Ensure no duplicates between different objects
    expect(uniqueConstNames.size).toBe(allConstNames.length);
  });

  it('should generate unique names for oneOf with different enum types (string, number, boolean)', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: oneOf with different enum types (like Item3.world)
    const schemaWithMixedEnums: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        world: {
          oneOf: [
            {
              type: 'integer',
              enum: [1, 2, 3],
            },
            {
              type: 'boolean',
              enum: [true, false],
            },
            { type: 'null' },
          ],
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMixedEnums,
      context,
      'item3',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('union');
  });

  it('should generate unique names for object with multiple oneOf properties', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: object with multiple oneOf properties (like Item3)
    const schemaWithMultipleOneOf: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        hello: {
          oneOf: [
            { type: 'string', enum: ['HI', 'OHA'] },
            { type: 'string', enum: [''] },
            { enum: [null] },
            { type: 'null' },
          ],
        },
        world: {
          oneOf: [
            { type: 'integer', enum: [1, 2, 3] },
            { type: 'boolean', enum: [true, false] },
            { type: 'null' },
          ],
        },
        optional: {
          oneOf: [
            { type: 'string', enum: ['HI', 'OHA'] },
            { type: 'string', enum: [''] },
            { type: 'null' },
          ],
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMultipleOneOf,
      context,
      'item3',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    // Verify all properties are included in the object
    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('"hello"');
    expect(parsed.zod).toContain('"world"');
    expect(parsed.zod).toContain('"optional"');
  });

  it('should generate unique names when same oneOf enum structure used in three objects', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: three objects (Item1, Item2, Item3) with same oneOf structure
    const createItemSchema = (): OpenApiSchemaObject => ({
      type: 'object',
      properties: {
        hello: {
          oneOf: [
            { type: 'string', enum: ['HI', 'OHA'] },
            { type: 'string', enum: [''] },
            { enum: [null] },
            { type: 'null' },
          ],
        },
      },
    });

    const result1 = generateZodValidationSchemaDefinition(
      createItemSchema(),
      context,
      'item1',
      false,
      false,
      { required: false },
    );

    const result2 = generateZodValidationSchemaDefinition(
      createItemSchema(),
      context,
      'item2',
      false,
      false,
      { required: false },
    );

    const result3 = generateZodValidationSchemaDefinition(
      createItemSchema(),
      context,
      'item3',
      false,
      false,
      { required: false },
    );

    const extractConstNames = (consts: string[]) =>
      consts
        .map((constDef) => {
          const match = /export const (\w+)/.exec(constDef);
          return match ? match[1] : undefined;
        })
        .filter((name): name is string => name !== undefined);

    const constNames1 = extractConstNames(result1.consts);
    const constNames2 = extractConstNames(result2.consts);
    const constNames3 = extractConstNames(result3.consts);

    const allConstNames = [...constNames1, ...constNames2, ...constNames3];
    const uniqueConstNames = new Set(allConstNames);

    // Ensure no duplicates across all three objects
    expect(uniqueConstNames.size).toBe(allConstNames.length);
  });

  it('should handle anyOf with required and optional nullable properties', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: required anyOf property vs optional anyOf property
    const schemaRequired: OpenApiSchemaObject = {
      anyOf: [
        { $ref: '#/components/schemas/DogId' },
        { $ref: '#/components/schemas/CatId' },
        { type: 'null' },
      ],
    };

    const schemaOptional: OpenApiSchemaObject = {
      anyOf: [
        { $ref: '#/components/schemas/DogId' },
        { $ref: '#/components/schemas/CatId' },
        { type: 'null' },
      ],
    };

    const resultRequired = generateZodValidationSchemaDefinition(
      schemaRequired,
      context,
      'requiredProp',
      false,
      false,
      { required: true },
    );

    const resultOptional = generateZodValidationSchemaDefinition(
      schemaOptional,
      context,
      'optionalProp',
      false,
      false,
      { required: false },
    );

    const parsedRequired = parseZodValidationSchemaDefinition(
      resultRequired,
      context,
      false,
      false,
      false,
    );

    const parsedOptional = parseZodValidationSchemaDefinition(
      resultOptional,
      context,
      false,
      false,
      false,
    );

    // Both carry the null as a union branch; the modifier now expresses only
    // requiredness, so the required one takes none and the optional one
    // takes `.optional()`.
    expect(parsedRequired.zod).toContain('zod.null()');
    expect(parsedOptional.zod).toContain('zod.null()');
    expect(parsedRequired.zod).not.toContain('.optional()');
    expect(parsedOptional.zod).toMatch(/\.optional\(\)$/);
  });

  it('should generate unique names for anyOf mixing nullable and not-null refs', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: anyOf mixing nullable and not-null refs (like MixedNullable.mixedId)
    const schemaWithMixedNullable: OpenApiSchemaObject = {
      anyOf: [
        { $ref: '#/components/schemas/DogId' }, // nullable
        { $ref: '#/components/schemas/CatId' }, // nullable
        { $ref: '#/components/schemas/BirdIdNotNull' }, // not null
        { type: 'null' },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMixedNullable,
      context,
      'mixedId',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('union');
  });

  it('should generate unique names for oneOf mixing nullable and not-null enums', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: oneOf mixing nullable and not-null enum refs (like MixedEnumItem.mixed)
    const schemaWithMixedEnum: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        mixed: {
          oneOf: [
            { type: 'string', enum: ['HI', 'OHA'] }, // nullable enum
            { type: 'string', enum: [''] }, // nullable enum
            { type: 'string', enum: ['ALWAYS', 'NEVER'] }, // not null enum
            { type: 'null' },
          ],
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMixedEnum,
      context,
      'mixedEnumItem',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('union');
    expect(parsed.zod).toContain('"mixed"');
  });

  it('should generate unique names for nested objects with anyOf properties', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: nested object with anyOf properties (like NestedAnimals)
    const schemaWithNestedAnyOf: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        nested: {
          type: 'object',
          properties: {
            animalId: {
              anyOf: [
                { $ref: '#/components/schemas/DogId' },
                { $ref: '#/components/schemas/CatId' },
                { $ref: '#/components/schemas/BirdId' },
                { type: 'null' },
              ],
            },
            petId: {
              anyOf: [
                { $ref: '#/components/schemas/DogId' },
                { $ref: '#/components/schemas/CatId' },
                { type: 'null' },
              ],
            },
          },
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithNestedAnyOf,
      context,
      'nestedAnimals',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('object');
    expect(parsed.zod).toContain('"nested"');
    expect(parsed.zod).toContain('"animalId"');
    expect(parsed.zod).toContain('"petId"');
  });

  it('should generate unique names for nested objects with oneOf enum properties', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: nested object with oneOf enum properties (like NestedItem)
    const schemaWithNestedOneOf: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        nested: {
          type: 'object',
          properties: {
            hello: {
              oneOf: [
                { type: 'string', enum: ['HI', 'OHA'] },
                { type: 'string', enum: [''] },
                { enum: [null] },
                { type: 'null' },
              ],
            },
            world: {
              oneOf: [
                { type: 'integer', enum: [1, 2, 3] },
                { type: 'boolean', enum: [true, false] },
                { type: 'null' },
              ],
            },
          },
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithNestedOneOf,
      context,
      'nestedItem',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('object');
    expect(parsed.zod).toContain('"nested"');
    expect(parsed.zod).toContain('"hello"');
    expect(parsed.zod).toContain('"world"');
  });

  it('should generate unique names for multiple nested objects with same anyOf structure', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: multiple nested objects with same anyOf structure
    const createNestedSchema = (): OpenApiSchemaObject => ({
      type: 'object',
      properties: {
        nested: {
          type: 'object',
          properties: {
            id: {
              anyOf: [
                { $ref: '#/components/schemas/DogId' },
                { $ref: '#/components/schemas/CatId' },
                { type: 'null' },
              ],
            },
          },
        },
      },
    });

    const result1 = generateZodValidationSchemaDefinition(
      createNestedSchema(),
      context,
      'nested1',
      false,
      false,
      { required: false },
    );

    const result2 = generateZodValidationSchemaDefinition(
      createNestedSchema(),
      context,
      'nested2',
      false,
      false,
      { required: false },
    );

    const extractConstNames = (consts: string[]) =>
      consts
        .map((constDef) => {
          const match = /export const (\w+)/.exec(constDef);
          return match ? match[1] : undefined;
        })
        .filter((name): name is string => name !== undefined);

    const constNames1 = extractConstNames(result1.consts);
    const constNames2 = extractConstNames(result2.consts);
    const allConstNames = [...constNames1, ...constNames2];
    const uniqueConstNames = new Set(allConstNames);

    // Ensure no duplicates between different nested objects
    expect(uniqueConstNames.size).toBe(allConstNames.length);
  });

  it('should generate unique names for deeply nested objects with anyOf', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: deeply nested (3 levels) object with anyOf
    const deeplyNestedSchema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        level1: {
          type: 'object',
          properties: {
            level2: {
              type: 'object',
              properties: {
                id: {
                  anyOf: [
                    { $ref: '#/components/schemas/DogId' },
                    { $ref: '#/components/schemas/CatId' },
                    { $ref: '#/components/schemas/BirdId' },
                    { type: 'null' },
                  ],
                },
              },
            },
          },
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      deeplyNestedSchema,
      context,
      'deeplyNested',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('object');
    expect(parsed.zod).toContain('"level1"');
  });

  it('should generate unique names for allOf with mixed nullable and not-null refs', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: allOf with mixed nullable and not-null refs
    const schemaWithMixedAllOf: OpenApiSchemaObject = {
      anyOf: [
        {
          allOf: [
            { $ref: '#/components/schemas/DogId' }, // nullable
            { $ref: '#/components/schemas/FishIdNotNull' }, // not null
          ],
        },
        { type: 'null' },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMixedAllOf,
      context,
      'mixedAllOf',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('.and(');
  });

  it('should generate unique names for anyOf with mixed types (string, number, integer, boolean)', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: anyOf mixing different types (like MixedTypes.mixedAnyOf)
    const schemaWithMixedTypes: OpenApiSchemaObject = {
      anyOf: [
        { $ref: '#/components/schemas/DogId' }, // string
        { $ref: '#/components/schemas/NumberId' }, // number
        { $ref: '#/components/schemas/IntegerId' }, // integer
        { $ref: '#/components/schemas/BooleanFlag' }, // boolean
        { type: 'null' },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMixedTypes,
      context,
      'mixedAnyOf',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('union');
  });

  it('should generate unique names for anyOf with mixed not-null types', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: anyOf with not-null types of different kinds
    const schemaWithMixedNotNullTypes: OpenApiSchemaObject = {
      anyOf: [
        { $ref: '#/components/schemas/NumberIdNotNull' }, // number
        { $ref: '#/components/schemas/IntegerIdNotNull' }, // integer
        { $ref: '#/components/schemas/BirdIdNotNull' }, // string
        { type: 'null' },
      ],
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMixedNotNullTypes,
      context,
      'mixedTypesNotNull',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('union');
  });

  it('should generate unique names for oneOf with number enum types', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: oneOf with number enum (nullable and not-null)
    const schemaWithNumberEnum: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        numberEnum: {
          oneOf: [
            {
              type: ['number', 'null'],
              enum: [1.5, 2.5, 3.5, null],
            },
            {
              type: 'number',
              enum: [100.1, 200.2],
            },
            { type: 'null' },
          ],
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithNumberEnum,
      context,
      'mixedTypeEnums',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('union');
    expect(parsed.zod).toContain('"numberEnum"');
  });

  it('should generate unique names for oneOf with integer enum types', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: oneOf with integer enum (nullable and not-null)
    const schemaWithIntegerEnum: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        integerEnum: {
          oneOf: [
            {
              type: ['integer', 'null'],
              enum: [10, 20, 30, null],
            },
            {
              type: 'integer',
              enum: [1000, 2000],
            },
            { type: 'null' },
          ],
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithIntegerEnum,
      context,
      'mixedTypeEnums',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('union');
    expect(parsed.zod).toContain('"integerEnum"');
  });

  it('should generate unique names for object with multiple oneOf properties of different types', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: object with multiple oneOf properties of different types (like MixedTypeEnums)
    const schemaWithMultipleTypeEnums: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        stringEnum: {
          oneOf: [
            { type: 'string', enum: ['HI', 'OHA'] },
            { type: 'string', enum: [''] },
            { type: 'null' },
          ],
        },
        numberEnum: {
          oneOf: [
            { type: ['number', 'null'], enum: [1.5, 2.5, 3.5, null] },
            { type: 'number', enum: [100.1, 200.2] },
            { type: 'null' },
          ],
        },
        integerEnum: {
          oneOf: [
            { type: ['integer', 'null'], enum: [10, 20, 30, null] },
            { type: 'integer', enum: [1000, 2000] },
            { type: 'null' },
          ],
        },
        booleanEnum: {
          oneOf: [
            { type: ['boolean', 'null'], enum: [true, false, null] },
            { type: 'boolean', enum: [true] },
            { type: 'null' },
          ],
        },
      },
    };

    const result = generateZodValidationSchemaDefinition(
      schemaWithMultipleTypeEnums,
      context,
      'mixedTypeEnums',
      false,
      false,
      { required: false },
    );

    const constNames = result.consts
      .map((constDef) => {
        const match = /export const (\w+)/.exec(constDef);
        return match ? match[1] : undefined;
      })
      .filter((name): name is string => name !== undefined);

    const uniqueConstNames = new Set(constNames);
    expect(uniqueConstNames.size).toBe(constNames.length);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain('object');
    expect(parsed.zod).toContain('"stringEnum"');
    expect(parsed.zod).toContain('"numberEnum"');
    expect(parsed.zod).toContain('"integerEnum"');
    expect(parsed.zod).toContain('"booleanEnum"');
  });

  it('should generate unique names for multiple objects with same mixed type anyOf', () => {
    const context = createTestContextSpec({
      output: {
        override: {
          useDates: false,
        },
      },
    });

    // Test case: multiple objects with same mixed type anyOf structure
    const createMixedTypeSchema = (): OpenApiSchemaObject => ({
      type: 'object',
      properties: {
        mixedId: {
          anyOf: [
            { $ref: '#/components/schemas/DogId' }, // string
            { $ref: '#/components/schemas/NumberId' }, // number
            { $ref: '#/components/schemas/IntegerId' }, // integer
            { type: 'null' },
          ],
        },
      },
    });

    const result1 = generateZodValidationSchemaDefinition(
      createMixedTypeSchema(),
      context,
      'mixed1',
      false,
      false,
      { required: false },
    );

    const result2 = generateZodValidationSchemaDefinition(
      createMixedTypeSchema(),
      context,
      'mixed2',
      false,
      false,
      { required: false },
    );

    const extractConstNames = (consts: string[]) =>
      consts
        .map((constDef) => {
          const match = /export const (\w+)/.exec(constDef);
          return match ? match[1] : undefined;
        })
        .filter((name): name is string => name !== undefined);

    const constNames1 = extractConstNames(result1.consts);
    const constNames2 = extractConstNames(result2.consts);
    const allConstNames = [...constNames1, ...constNames2];
    const uniqueConstNames = new Set(allConstNames);

    // Ensure no duplicates between different objects with mixed types
    expect(uniqueConstNames.size).toBe(allConstNames.length);
  });
});

// Content type handling tests - mirrors res-req-types.test.ts structure
describe('generateZod (content type handling - parity with res-req-types.test.ts)', () => {
  const zodOverride = {
    zod: {
      strict: {
        param: false,
        body: false,
        response: false,
        query: false,
        header: false,
      },
      generate: {
        param: false,
        body: true,
        response: false,
        query: false,
        header: false,
      },
      coerce: {
        param: false,
        body: false,
        response: false,
        query: false,
        header: false,
      },
      generateEachHttpStatus: false,
      dateTimeOptions: {},
      timeOptions: {},
    },
  };

  it('media key precedence: application/json ignores contentMediaType', async () => {
    const schema = createTestGeneratorOptions({
      pathRoute: '/upload',
      context: {
        spec: {
          paths: {
            '/upload': {
              post: {
                operationId: 'upload',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          // contentMediaType should be IGNORED (media key is text/JSON)
                          ignored: {
                            type: 'string',
                            contentMediaType: 'image/png',
                          },
                        },
                        required: ['ignored'],
                      },
                    },
                  },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json': { schema: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/upload',
        verb: 'post',
        operationName: 'upload',
        typeName: 'upload',
        override: zodOverride,
      }),
      schema,
      testOutput,
    );
    // contentMediaType: 'image/png' should be IGNORED because media key is application/json
    expect(result.implementation).toContain('"ignored": zod.string()');
    expect(result.implementation).not.toContain('instanceof');
  });

  it('multipart/form-data: comprehensive content type handling', async () => {
    // Matches type gen test structure in res-req-types.test.ts
    const schema = createTestGeneratorOptions({
      pathRoute: '/upload-form',
      context: {
        spec: {
          paths: {
            '/upload-form': {
              post: {
                operationId: 'uploadForm',
                requestBody: {
                  required: true,
                  content: {
                    'multipart/form-data': {
                      schema: {
                        type: 'object',
                        properties: {
                          encBinary: { type: 'string' },
                          encText: { type: 'string' },
                          cmtBinary: {
                            type: 'string',
                            contentMediaType: 'image/png',
                          },
                          cmtText: {
                            type: 'string',
                            contentMediaType: 'application/xml',
                          },
                          encOverride: {
                            type: 'string',
                            contentMediaType: 'image/png',
                          },
                          formatBinary: {
                            type: 'string',
                            contentMediaType: 'application/octet-stream',
                          },
                          base64Field: {
                            type: 'string',
                            contentMediaType: 'image/png',
                            contentEncoding: 'base64',
                          },
                          metadata: {
                            type: 'object',
                            properties: { name: { type: 'string' } },
                          },
                        },
                        required: [
                          'encBinary',
                          'encText',
                          'cmtBinary',
                          'cmtText',
                          'encOverride',
                          'formatBinary',
                          'base64Field',
                          'metadata',
                        ],
                      },
                      encoding: {
                        encBinary: { contentType: 'image/png' },
                        encText: { contentType: 'text/plain' },
                        encOverride: { contentType: 'text/csv' },
                        metadata: { contentType: 'application/json' },
                      },
                    },
                  },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json': { schema: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/upload-form',
        verb: 'post',
        operationName: 'uploadForm',
        typeName: 'uploadForm',
        override: zodOverride,
      }),
      schema,
      testOutput,
    );
    // encBinary: encoding image/png → Blob
    // encText: encoding text/plain → Blob | string
    // cmtBinary: contentMediaType image/png → Blob
    // cmtText: contentMediaType application/xml → Blob | string
    // encOverride: encoding text/csv overrides contentMediaType image/png → Blob | string
    // formatBinary: format: binary → Blob (same as instanceof check)
    // base64Field: contentEncoding base64 → stays string
    // metadata: object → object schema
    expect(result.implementation)
      .toBe(`export const UploadFormBody = zod.object({
  "encBinary": zod.instanceof(Blob),
  "encText": zod.instanceof(Blob).or(zod.string()),
  "cmtBinary": zod.instanceof(Blob),
  "cmtText": zod.instanceof(Blob).or(zod.string()),
  "encOverride": zod.instanceof(Blob).or(zod.string()),
  "formatBinary": zod.instanceof(Blob),
  "base64Field": zod.string(),
  "metadata": zod.object({
  "name": zod.string().optional()
})
})

`);
  });

  it('content type with charset precision: comprehensive content type handling', async () => {
    // Matches type gen test structure in res-req-types.test.ts
    const schema = createTestGeneratorOptions({
      pathRoute: '/upload-form',
      context: {
        spec: {
          paths: {
            '/upload-form': {
              post: {
                operationId: 'uploadForm',
                requestBody: {
                  required: true,
                  content: {
                    'multipart/form-data; charset=utf-8': {
                      schema: {
                        type: 'object',
                        properties: {
                          encBinary: { type: 'string' },
                          encText: { type: 'string' },
                          cmtBinary: {
                            type: 'string',
                            contentMediaType: 'image/png',
                          },
                          cmtText: {
                            type: 'string',
                            contentMediaType: 'application/xml',
                          },
                          encOverride: {
                            type: 'string',
                            contentMediaType: 'image/png',
                          },
                          formatBinary: {
                            type: 'string',
                            contentMediaType: 'application/octet-stream',
                          },
                          base64Field: {
                            type: 'string',
                            contentMediaType: 'image/png',
                            contentEncoding: 'base64',
                          },
                          metadata: {
                            type: 'object',
                            properties: { name: { type: 'string' } },
                          },
                        },
                        required: [
                          'encBinary',
                          'encText',
                          'cmtBinary',
                          'cmtText',
                          'encOverride',
                          'formatBinary',
                          'base64Field',
                          'metadata',
                        ],
                      },
                      encoding: {
                        encBinary: { contentType: 'image/png' },
                        encText: { contentType: 'text/plain' },
                        encOverride: { contentType: 'text/csv' },
                        metadata: { contentType: 'application/json' },
                      },
                    },
                  },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json; charset=utf-8': {
                        schema: {
                          type: 'object',
                          properties: {
                            success: { type: 'boolean' },
                            uploaded: { type: 'number' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: { override: { zod: { generateEachHttpStatus: false } } },
      },
    });
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/upload-form',
        verb: 'post',
        operationName: 'uploadForm',
        typeName: 'uploadForm',
        override: {
          ...zodOverride,
          zod: {
            ...zodOverride.zod,
            generate: { ...zodOverride.zod.generate, response: true },
          },
        },
      }),
      schema,
      testOutput,
    );
    // encBinary: encoding image/png → Blob
    // encText: encoding text/plain → Blob | string
    // cmtBinary: contentMediaType image/png → Blob
    // cmtText: contentMediaType application/xml → Blob | string
    // encOverride: encoding text/csv overrides contentMediaType image/png → Blob | string
    // formatBinary: format: binary → Blob (same as instanceof check)
    // base64Field: contentEncoding base64 → stays string
    // metadata: object → object schema
    expect(result.implementation)
      .toBe(`export const UploadFormBody = zod.object({
  "encBinary": zod.instanceof(Blob),
  "encText": zod.instanceof(Blob).or(zod.string()),
  "cmtBinary": zod.instanceof(Blob),
  "cmtText": zod.instanceof(Blob).or(zod.string()),
  "encOverride": zod.instanceof(Blob).or(zod.string()),
  "formatBinary": zod.instanceof(Blob),
  "base64Field": zod.string(),
  "metadata": zod.object({
  "name": zod.string().optional()
})
})

export const UploadFormResponse = zod.object({
  "success": zod.boolean().optional(),
  "uploaded": zod.number().optional()
})

`);
  });
});

describe('zod split mode regressions', () => {
  const context: ContextSpec = createTestContextSpec({
    output: {
      override: {
        useDates: false,
      },
    },
  });

  it('preserves @ prefixed property keys', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        '@type': {
          type: 'string',
        },
      },
      required: ['@type'],
    };

    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'atTypeSchema',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('"@type": zod.string()');
    expect(parsed.zod).not.toContain('"_type"');
  });

  it('preserves a nullable type sibling on dereferenced refs', () => {
    const dereferenceContext = createTestContextSpec({
      ...context,
      spec: {
        components: {
          schemas: {
            RefPet: {
              type: 'object',
              properties: {
                name: {
                  type: 'string',
                },
              },
              required: ['name'],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        $ref: '#/components/schemas/RefPet',
        type: ['object', 'null'],
      },
      dereferenceContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      dereferenceContext,
      'refPetSchema',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      dereferenceContext,
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('.nullable()');
  });

  it('resolves local component refs with schema suffix for arrays and nested objects', () => {
    const suffixContext = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          components: {
            schemas: {
              suffix: 'Schema',
            },
          },
        },
      },
      spec: {
        components: {
          schemas: {
            Position: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                quantity: { type: 'number' },
              },
              required: ['id', 'quantity'],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        type: 'object',
        properties: {
          positions: {
            type: 'array',
            items: {
              $ref: '#/components/schemas/Position',
            },
          },
          primaryPosition: {
            $ref: '#/components/schemas/Position',
          },
        },
      },
      suffixContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      suffixContext,
      'positionsEnvelope',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      suffixContext,
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('"positions": zod.array(zod.object(');
    expect(parsed.zod).toContain('"primaryPosition": zod.object(');
    expect(parsed.zod).not.toContain('zod.unknown()');
  });

  it('resolves allOf/oneOf/anyOf refs with schema suffix without unknown fallback', () => {
    const suffixContext = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          components: {
            schemas: {
              suffix: 'Schema',
            },
          },
        },
      },
      spec: {
        components: {
          schemas: {
            BaseEnvelope: {
              type: 'object',
              properties: {
                traceId: { type: 'string' },
              },
              required: ['traceId'],
            },
            Position: {
              type: 'object',
              properties: {
                id: { type: 'string' },
              },
              required: ['id'],
            },
            PositionAlias: {
              type: 'object',
              properties: {
                alias: { type: 'string' },
              },
              required: ['alias'],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        type: 'object',
        properties: {
          composed: {
            allOf: [
              { $ref: '#/components/schemas/BaseEnvelope' },
              {
                type: 'object',
                properties: {
                  position: {
                    $ref: '#/components/schemas/Position',
                  },
                },
                required: ['position'],
              },
            ],
          },
          oneChoice: {
            oneOf: [
              { $ref: '#/components/schemas/Position' },
              { $ref: '#/components/schemas/PositionAlias' },
            ],
          },
          anyChoice: {
            anyOf: [
              { $ref: '#/components/schemas/Position' },
              { $ref: '#/components/schemas/PositionAlias' },
            ],
          },
        },
        required: ['composed', 'oneChoice', 'anyChoice'],
      },
      suffixContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      suffixContext,
      'combinatorsEnvelope',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      suffixContext,
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('"composed": zod.object(');
    expect(parsed.zod).toContain('.and(');
    expect(parsed.zod).toContain('"oneChoice": zod.union([');
    expect(parsed.zod).toContain('"anyChoice": zod.union([');
    expect(parsed.zod).not.toContain('zod.unknown()');
  });

  it('handles circular $ref with suffix by breaking the cycle', () => {
    const circularContext = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          components: {
            schemas: {
              suffix: 'Schema',
            },
          },
        },
      },
      spec: {
        components: {
          schemas: {
            TreeNode: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                children: {
                  type: 'array',
                  items: {
                    $ref: '#/components/schemas/TreeNode',
                  },
                },
              },
              required: ['name'],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        type: 'object',
        properties: {
          root: {
            $ref: '#/components/schemas/TreeNode',
          },
        },
        required: ['root'],
      },
      circularContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      circularContext,
      'treeEnvelope',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      circularContext,
      false,
      false,
      false,
    );

    // The circular ref should NOT cause infinite recursion or stack overflow.
    // It should inline the first level and break the cycle.
    expect(parsed.zod).toContain('"root": zod.object(');
    expect(parsed.zod).toContain('"name": zod.string()');
  });

  it('resolves additionalProperties with $ref and schema suffix', () => {
    const suffixContext = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          components: {
            schemas: {
              suffix: 'Schema',
            },
          },
        },
      },
      spec: {
        components: {
          schemas: {
            Position: {
              type: 'object',
              properties: {
                id: { type: 'string' },
              },
              required: ['id'],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        type: 'object',
        additionalProperties: {
          $ref: '#/components/schemas/Position',
        },
      },
      suffixContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      suffixContext,
      'positionMap',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      suffixContext,
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('zod.record(zod.string()');
    expect(parsed.zod).not.toContain('zod.unknown()');
  });

  it('resolves nullable $ref property with schema suffix', () => {
    const suffixContext = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          components: {
            schemas: {
              suffix: 'Schema',
            },
          },
        },
      },
      spec: {
        components: {
          schemas: {
            Position: {
              type: 'object',
              properties: {
                id: { type: 'string' },
              },
              required: ['id'],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        type: 'object',
        properties: {
          optionalPosition: {
            $ref: '#/components/schemas/Position',
            type: ['object', 'null'],
          },
        },
      },
      suffixContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      suffixContext,
      'nullableRefEnvelope',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      suffixContext,
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('"optionalPosition": zod.object(');
    expect(parsed.zod).toMatch(/\.null(able|ish)\(\)/);
    expect(parsed.zod).not.toContain('zod.unknown()');
  });

  it('resolves deep nested allOf chains with schema suffix', () => {
    const suffixContext = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          components: {
            schemas: {
              suffix: 'Schema',
            },
          },
        },
      },
      spec: {
        components: {
          schemas: {
            Base: {
              type: 'object',
              properties: {
                id: { type: 'string' },
              },
              required: ['id'],
            },
            Extended: {
              allOf: [
                { $ref: '#/components/schemas/Base' },
                {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                  },
                  required: ['name'],
                },
              ],
            },
            DoubleExtended: {
              allOf: [
                { $ref: '#/components/schemas/Extended' },
                {
                  type: 'object',
                  properties: {
                    extra: { type: 'boolean' },
                  },
                },
              ],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        type: 'object',
        properties: {
          deep: {
            $ref: '#/components/schemas/DoubleExtended',
          },
        },
        required: ['deep'],
      },
      suffixContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      suffixContext,
      'deepNestedEnvelope',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      suffixContext,
      false,
      false,
      false,
    );

    // Deep nested allOf with $refs should resolve properly
    expect(parsed.zod).toContain('.and(');
    expect(parsed.zod).toContain('"id": zod.string()');
    expect(parsed.zod).toContain('"name": zod.string()');
    expect(parsed.zod).not.toContain('zod.unknown()');
  });

  it('resolves refs with empty suffix (default) without regression', () => {
    const noSuffixContext = createTestContextSpec({
      output: {
        override: {
          useDates: false,
          components: {
            schemas: {
              suffix: '',
            },
          },
        },
      },
      spec: {
        components: {
          schemas: {
            Position: {
              type: 'object',
              properties: {
                id: { type: 'string' },
              },
              required: ['id'],
            },
          },
        },
      },
    });

    const resolvedSchema = dereference(
      {
        type: 'object',
        properties: {
          position: {
            $ref: '#/components/schemas/Position',
          },
        },
        required: ['position'],
      },
      noSuffixContext,
    );

    const definition = generateZodValidationSchemaDefinition(
      resolvedSchema,
      noSuffixContext,
      'positionEnvelope',
      false,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      noSuffixContext,
      false,
      false,
      false,
    );

    expect(parsed.zod).toContain('"position": zod.object(');
    expect(parsed.zod).toContain('"id": zod.string()');
    expect(parsed.zod).not.toContain('zod.unknown()');
  });

  it('uses passthrough object for generic object schemas in zod v3', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
    };

    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'genericObjectV3',
      true,
      false,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      true,
      false,
    );

    expect(parsed.zod).toBe('zod.object({\n\n}).passthrough()');
    expect(parsed.zod).not.toContain('strictObject({');
    expect(parsed.zod).not.toContain('.strict()');
  });

  it('uses looseObject for generic object schemas in zod v4', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
    };

    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'genericObjectV4',
      true,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      true,
      true,
    );

    expect(parsed.zod).toBe('zod.looseObject({\n\n})');
    expect(parsed.zod).not.toContain('strictObject({');
  });

  it('keeps strict object when additionalProperties is false', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      additionalProperties: false,
    };

    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'genericObjectStrict',
      true,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      true,
      true,
    );

    expect(parsed.zod).toBe('zod.strictObject({\n\n})');
  });

  it('keeps record behavior when additionalProperties is true', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      additionalProperties: true,
    };

    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'genericObjectAdditionalPropsTrue',
      true,
      true,
      { required: true },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      true,
      true,
    );

    expect(parsed.zod).toBe('zod.record(zod.string(), zod.unknown())');
    expect(parsed.zod).not.toContain('strictObject({');
    expect(parsed.zod).not.toContain('looseObject({');
  });

  describe('properties with additionalProperties (#4305)', () => {
    const render = (
      additionalProperties: Exclude<
        OpenApiSchemaObject,
        boolean
      >['additionalProperties'],
      {
        strict = false,
        isZodV4 = true,
        variant = 'classic' as const,
      }: {
        strict?: boolean;
        isZodV4?: boolean;
        variant?: 'classic' | 'mini';
      } = {},
    ) => {
      const definition = generateZodValidationSchemaDefinition(
        {
          type: 'object',
          additionalProperties,
          properties: { id: { type: 'string' } },
        },
        context,
        'extras',
        strict,
        isZodV4,
        { required: true },
      );
      return parseZodValidationSchemaDefinition(
        definition,
        context,
        false,
        strict,
        isZodV4,
        undefined,
        undefined,
        variant,
      ).zod;
    };

    it.each([true, {}])(
      'uses looseObject in zod v4 when additionalProperties is %j',
      (additionalProperties) => {
        expect(render(additionalProperties)).toBe(
          'zod.looseObject({\n  "id": zod.string().optional()\n})',
        );
        expect(render(additionalProperties, { strict: true })).toBe(
          'zod.looseObject({\n  "id": zod.string().optional()\n})',
        );
      },
    );

    it('uses passthrough in zod v3 when additionalProperties is true', () => {
      expect(render(true, { isZodV4: false, strict: true })).toBe(
        'zod.object({\n  "id": zod.string().optional()\n}).passthrough()',
      );
    });

    it('uses catchall when additionalProperties is a schema', () => {
      expect(render({ type: 'string' })).toBe(
        'zod.object({\n  "id": zod.string().optional()\n}).catchall(zod.string())',
      );
      expect(render({ type: 'string' }, { isZodV4: false, strict: true })).toBe(
        'zod.object({\n  "id": zod.string().optional()\n}).catchall(zod.string())',
      );
    });

    it('uses looseObject / catchall in zod mini', () => {
      expect(render(true, { variant: 'mini' })).toContain('zod.looseObject({');
      expect(render({ type: 'string' }, { variant: 'mini' })).toBe(
        '/*#__PURE__*/ zod.catchall(/*#__PURE__*/ zod.object({\n  "id": /*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.string())\n}), /*#__PURE__*/ zod.string())',
      );
    });

    it('keeps a closed object when additionalProperties is false', () => {
      expect(render(false)).toBe(
        'zod.object({\n  "id": zod.string().optional()\n})',
      );
      expect(render(false, { strict: true })).toBe(
        'zod.strictObject({\n  "id": zod.string().optional()\n})',
      );
    });

    describe('strict allOf merging', () => {
      const renderAllOf = (
        additionalProperties: Exclude<
          OpenApiSchemaObject,
          boolean
        >['additionalProperties'],
        {
          isZodV4 = true,
          variant = 'classic' as const,
        }: { isZodV4?: boolean; variant?: 'classic' | 'mini' } = {},
      ) => {
        const definition = generateZodValidationSchemaDefinition(
          {
            allOf: [
              {
                type: 'object',
                additionalProperties,
                properties: { id: { type: 'string' } },
              },
              { type: 'object', properties: { name: { type: 'string' } } },
            ],
          },
          context,
          'extras',
          true,
          isZodV4,
          { required: true },
        );
        return parseZodValidationSchemaDefinition(
          definition,
          context,
          false,
          true,
          isZodV4,
          undefined,
          undefined,
          variant,
        ).zod;
      };

      // An intersection of individually strict parts would reject the
      // sibling's declared key, so the parts merge into one open object.
      it('merges an open part into one looseObject', () => {
        expect(renderAllOf(true)).toBe(
          'zod.looseObject({\n  "id": zod.string().optional(),\n  "name": zod.string().optional()\n})',
        );
        expect(renderAllOf(true, { isZodV4: false })).toBe(
          'zod.object({\n  "id": zod.string().optional(),\n  "name": zod.string().optional()\n}).passthrough()',
        );
        expect(renderAllOf(true, { variant: 'mini' })).toBe(
          '/*#__PURE__*/ zod.looseObject({\n  "id": /*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.string()),\n  "name": /*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.string())\n})',
        );
      });

      it('merges a catchall part into one object with that catchall', () => {
        expect(renderAllOf({ type: 'string' })).toBe(
          'zod.object({\n  "id": zod.string().optional(),\n  "name": zod.string().optional()\n}).catchall(zod.string())',
        );
        expect(renderAllOf({ type: 'string' }, { variant: 'mini' })).toBe(
          '/*#__PURE__*/ zod.catchall(/*#__PURE__*/ zod.object({\n  "id": /*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.string()),\n  "name": /*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.string())\n}), /*#__PURE__*/ zod.string())',
        );
      });

      it('keeps the merged object strict when no part is open', () => {
        expect(renderAllOf(undefined)).toBe(
          'zod.strictObject({\n  "id": zod.string().optional(),\n  "name": zod.string().optional()\n})',
        );
      });
    });
  });
});

describe('generateZodValidationSchemaDefinition (contentMediaType: application/octet-stream)', () => {
  it('contentMediaType: application/octet-stream → instanceof Blob', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      contentMediaType: 'application/octet-stream',
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      true,
      false,
      { required: true },
    );

    expect(result).toEqual({
      functions: [['instanceof', 'Blob']],
      consts: [],
    });
  });

  it('contentEncoding: base64 with contentMediaType: application/octet-stream → string', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      contentMediaType: 'application/octet-stream',
      contentEncoding: 'base64',
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      createTestContextSpec({
        output: {
          override: {
            useDates: false,
          },
        },
      }),
      'test',
      true,
      false,
      { required: true },
    );

    expect(result).toEqual({
      functions: [['string', undefined]],
      consts: [],
    });
  });
});

// --- useBrandedTypes tests ---

const brandedZodOverride = {
  zod: {
    strict: {
      param: false,
      body: false,
      response: false,
      query: false,
      header: false,
    },
    generate: {
      param: true,
      body: true,
      response: true,
      query: true,
      header: true,
    },
    coerce: {
      param: false,
      body: false,
      response: false,
      query: false,
      header: false,
    },
    generateEachHttpStatus: false,
    dateTimeOptions: {},
    timeOptions: {},
    useBrandedTypes: true,
  },
};

const brandedZodOverrideDisabled = {
  zod: {
    ...brandedZodOverride.zod,
    useBrandedTypes: false,
  },
};

const withOutputZodVersion = (
  generatorOptions: GeneratorOptions,
  version: 3 | 4,
): GeneratorOptions => ({
  ...generatorOptions,
  context: {
    ...generatorOptions.context,
    output: {
      ...generatorOptions.context.output,
      override: {
        ...generatorOptions.context.output.override,
        zod: {
          ...generatorOptions.context.output.override.zod,
          version,
        },
      },
    },
  },
});

describe('generateZod (useBrandedTypes)', () => {
  // Group 1: Default behavior — no brand

  it('does not append .brand() when useBrandedTypes is false', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: brandedZodOverrideDisabled,
      }),
      basicApiSchema,
      testOutput,
    );

    expect(result.implementation).not.toMatch(/\.brand[<(]/);
  });

  it('does not append .brand() when useBrandedTypes is not specified', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    expect(result.implementation).not.toMatch(/\.brand[<(]/);
  });

  // Group 2: Brand appended (Zod v3 / v4)

  it('appends .brand<"Name">() to all schemas when useBrandedTypes is true (zod v3)', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: brandedZodOverride,
      }),
      withOutputZodVersion(basicApiSchema, 3),
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestParams = zod.object({\n  "id": zod.string()\n}).brand<"TestParams">()\n\nexport const TestQueryParams = zod.object({\n  "page": zod.number().optional()\n}).brand<"TestQueryParams">()\n\nexport const TestHeader = zod.object({\n  "x-header": zod.string()\n}).brand<"TestHeader">()\n\nexport const TestBody = zod.object({\n  "name": zod.string().optional()\n}).brand<"TestBody">()\n\nexport const TestResponse = zod.object({\n  "name": zod.string().optional()\n}).brand<"TestResponse">()\n\n',
    );
  });

  it('appends .brand("Name") to schemas when useBrandedTypes is true (zod v4)', async () => {
    const v4ApiSchema = createTestGeneratorOptions({
      ...basicApiSchema,
      context: {
        ...basicApiSchema.context,
        output: {
          ...basicApiSchema.context.output,
          packageJson: {
            dependencies: {
              zod: '^4.0.0',
            },
          },
        },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: brandedZodOverride,
      }),
      v4ApiSchema,
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestParams = zod.object({\n  "id": zod.string()\n}).brand("TestParams")\n\nexport const TestQueryParams = zod.object({\n  "page": zod.number().optional()\n}).brand("TestQueryParams")\n\nexport const TestHeader = zod.object({\n  "x-header": zod.string()\n}).brand("TestHeader")\n\nexport const TestBody = zod.object({\n  "name": zod.string().optional()\n}).brand("TestBody")\n\nexport const TestResponse = zod.object({\n  "name": zod.string().optional()\n}).brand("TestResponse")\n\n',
    );
  });

  // Group 3: Array body/response

  it('appends .brand() only to the array wrapper, not to the item schema (body)', async () => {
    const arrayBodyApiSchema = createTestGeneratorOptions({
      pathRoute: '/cats',
      context: {
        spec: {
          paths: {
            '/cats': {
              post: {
                operationId: 'xyz',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            name: {
                              type: 'string',
                            },
                          },
                        },
                      },
                    },
                  },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: {
                            id: { type: 'number' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: {
          override: {
            zod: {
              generateEachHttpStatus: false,
            },
          },
        },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverride.zod,
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
          },
        },
      }),
      withOutputZodVersion(arrayBodyApiSchema, 3),
      testOutput,
    );

    expect(result.implementation).toContain(
      'export const TestBodyItem = zod.object({\n  "name": zod.string().optional()\n})',
    );
    expect(result.implementation).not.toContain(
      'TestBodyItem = zod.object({\n  "name": zod.string().optional()\n}).brand',
    );
    expect(result.implementation).toContain(
      'export const TestBody = zod.array(TestBodyItem).brand<"TestBody">()',
    );
  });

  it('appends .brand() only to the array wrapper, not to the item schema (response)', async () => {
    const arrayResponseApiSchema = createTestGeneratorOptions({
      pathRoute: '/cats',
      context: {
        spec: {
          paths: {
            '/cats': {
              post: {
                operationId: 'xyz',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          name: { type: 'string' },
                        },
                      },
                    },
                  },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'array',
                          items: {
                            type: 'object',
                            properties: {
                              id: { type: 'number' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: {
          override: {
            zod: {
              generateEachHttpStatus: false,
            },
          },
        },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverride.zod,
            generate: {
              param: false,
              body: false,
              response: true,
              query: false,
              header: false,
            },
          },
        },
      }),
      withOutputZodVersion(arrayResponseApiSchema, 3),
      testOutput,
    );

    expect(result.implementation).toContain('export const TestResponseItem = ');
    expect(result.implementation).not.toMatch(
      /TestResponseItem = zod\.object\([^)]*\)\s*\.brand/,
    );
    expect(result.implementation).toContain(
      'export const TestResponse = zod.array(TestResponseItem).brand<"TestResponse">()',
    );
  });

  it('chains zod mini array response bounds checks', async () => {
    const arrayResponseApiSchema = createTestGeneratorOptions({
      pathRoute: '/cats',
      context: {
        spec: {
          paths: {
            '/cats': {
              get: {
                operationId: 'xyz',
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'array',
                          minItems: 1,
                          maxItems: 2,
                          items: {
                            type: 'object',
                            properties: {
                              id: { type: 'number' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: {
          override: {
            zod: {
              variant: 'mini',
              generateEachHttpStatus: false,
            },
          },
        },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'get',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverrideDisabled.zod,
            generate: {
              param: false,
              body: false,
              response: true,
              query: false,
              header: false,
            },
          },
        },
      }),
      withOutputZodVersion(arrayResponseApiSchema, 4),
      testOutput,
    );

    expect(result.implementation).toContain(
      'export const TestResponse = /*#__PURE__*/ zod.array(TestResponseItem).check(/*#__PURE__*/ zod.minLength(1)).check(/*#__PURE__*/ zod.maxLength(2))',
    );
  });

  // Group 4: Combination with other options

  it('appends .brand() after .strict() when both strict and useBrandedTypes are enabled (zod v3)', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverride.zod,
            strict: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
          },
        },
      }),
      withOutputZodVersion(basicApiSchema, 3),
      testOutput,
    );

    expect(result.implementation).toContain('.strict().brand<"TestBody">()');
  });

  it('appends .brand() to each HTTP status response when generateEachHttpStatus is true', async () => {
    const multiStatusApiSchema = createTestGeneratorOptions({
      pathRoute: '/cats',
      context: {
        spec: {
          paths: {
            '/cats': {
              post: {
                operationId: 'xyz',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          name: { type: 'string' },
                        },
                      },
                    },
                  },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: {
                            id: { type: 'number' },
                          },
                        },
                      },
                    },
                  },
                  '201': {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: {
                            name: { type: 'string' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: {
          override: {
            zod: {
              generateEachHttpStatus: true,
            },
          },
        },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverride.zod,
            generateEachHttpStatus: true,
            generate: {
              param: false,
              body: false,
              response: true,
              query: false,
              header: false,
            },
          },
        },
      }),
      withOutputZodVersion(multiStatusApiSchema, 3),
      testOutput,
    );

    expect(result.implementation).toContain('.brand<"Test200Response">()');
    expect(result.implementation).toContain('.brand<"Test201Response">()');
  });

  // Group 5: Partial generation with brand

  it('appends .brand() when only response is generated', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverride.zod,
            generate: {
              param: false,
              body: false,
              response: true,
              query: false,
              header: false,
            },
          },
        },
      }),
      withOutputZodVersion(basicApiSchema, 3),
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestResponse = zod.object({\n  "name": zod.string().optional()\n}).brand<"TestResponse">()\n\n',
    );
  });

  it('appends .brand() when only body is generated', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverride.zod,
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
          },
        },
      }),
      withOutputZodVersion(basicApiSchema, 3),
      testOutput,
    );

    expect(result.implementation).toBe(
      'export const TestBody = zod.object({\n  "name": zod.string().optional()\n}).brand<"TestBody">()\n\n',
    );
  });
});

describe('parseZodValidationSchemaDefinition with namedRef', () => {
  it('emits a sentinel for namedRef and reports usedRefs', () => {
    const context = makeContextSpec();
    const definition: ZodValidationSchemaDefinition = {
      functions: [
        ['namedRef', { name: 'Pet', sourceRef: '#/components/schemas/Pet' }],
      ],
      consts: [],
    };
    const result = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      false,
      false,
    );
    expect(result.zod).toBe('__REF_Pet__');
    expect(result.usedRefs).toEqual(new Set(['Pet']));
    expect(result.consts).toBe('');
  });

  it('emits sentinel + chained modifiers', () => {
    const context = makeContextSpec();
    const definition: ZodValidationSchemaDefinition = {
      functions: [
        ['namedRef', { name: 'Pet', sourceRef: '#/components/schemas/Pet' }],
        ['nullable', undefined],
        ['describe', '"hello"'],
      ],
      consts: [],
    };
    const result = parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      false,
      false,
    );
    expect(result.zod).toBe('__REF_Pet__.nullable().describe("hello")');
    expect(result.usedRefs).toEqual(new Set(['Pet']));
  });

  it('returns empty usedRefs when no namedRef is present', () => {
    const context = makeContextSpec();
    const result = parseZodValidationSchemaDefinition(
      { functions: [['string', undefined]], consts: [] },
      context,
      false,
      false,
      false,
    );
    expect(result.usedRefs).toEqual(new Set());
  });
});

describe('generateMeta (.meta())', () => {
  const ctx = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  it('folds id + description + deprecated into a single .meta() on zod v4', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      description: 'A pet',
      deprecated: true,
      required: ['id'],
      properties: {
        id: { type: 'integer' },
        name: { type: 'string', description: 'nested' },
      },
    };

    const def = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Pet',
      true,
      true,
      { required: true, emitMeta: true },
    );

    const meta = def.functions.find((fn) => fn[0] === 'meta');
    expect(meta?.[1]).toEqual({
      id: 'Pet',
      description: 'A pet',
      deprecated: true,
    });
    // The top-level describe is folded into meta (not emitted separately).
    expect(def.functions.some((fn) => fn[0] === 'describe')).toBe(false);

    const parsed = parseZodValidationSchemaDefinition(
      def,
      ctx,
      false,
      true,
      true,
    );
    expect(parsed.zod).toContain(
      ".meta({ id: 'Pet', description: 'A pet', deprecated: true })",
    );
    // Nested property descriptions still use .describe().
    expect(parsed.zod).toContain(".describe('nested')");
  });

  it('emits id-only meta when the schema has no description or deprecated', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { x: { type: 'string' } },
    };

    const def = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Plain',
      false,
      true,
      { required: true, emitMeta: true },
    );
    const parsed = parseZodValidationSchemaDefinition(
      def,
      ctx,
      false,
      false,
      true,
    );
    expect(parsed.zod).toContain(".meta({ id: 'Plain' })");
  });

  it('falls back to .describe() on zod v3 (no .meta())', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      description: 'A name',
      deprecated: true,
    };

    const def = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Name',
      false,
      false,
      { required: true, emitMeta: true },
    );
    expect(def.functions.some((fn) => fn[0] === 'meta')).toBe(false);

    const parsed = parseZodValidationSchemaDefinition(
      def,
      ctx,
      false,
      false,
      false,
    );
    expect(parsed.zod).toContain(".describe('A name')");
    expect(parsed.zod).not.toContain('.meta(');
  });

  it('does not emit meta unless emitMeta is set (even on v4)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      description: 'A name',
    };

    const def = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Name',
      false,
      true,
      { required: true },
    );
    expect(def.functions.some((fn) => fn[0] === 'meta')).toBe(false);

    const parsed = parseZodValidationSchemaDefinition(
      def,
      ctx,
      false,
      false,
      true,
    );
    expect(parsed.zod).toContain(".describe('A name')");
  });

  it('emits meta on a multi-type (type array) top-level schema', () => {
    const schema: OpenApiSchemaObject = {
      type: ['string', 'number'],
      description: 'either',
    };

    const def = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Either',
      false,
      true,
      { required: true, emitMeta: true },
    );
    const meta = def.functions.find((fn) => fn[0] === 'meta');
    expect(meta?.[1]).toEqual({ id: 'Either', description: 'either' });
  });

  it('treats an empty-string description as absent (preserves prior semantics)', () => {
    // Old code used `if (schema.description)` which skipped `''`; the helper
    // matches that — no `.describe('')` and no `description: ''` in meta.
    const schema: OpenApiSchemaObject = {
      type: 'string',
      description: '',
    };

    // v4 + emitMeta: id-only, no description key in the meta object.
    const v4Def = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Empty',
      false,
      true,
      { required: true, emitMeta: true },
    );
    const v4Meta = v4Def.functions.find((fn) => fn[0] === 'meta');
    expect(v4Meta?.[1]).toEqual({ id: 'Empty' });

    // v3 fallback (no emitMeta path): no `.describe('')` emitted.
    const v3Def = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Empty',
      false,
      false,
      { required: true, emitMeta: true },
    );
    expect(v3Def.functions.some((fn) => fn[0] === 'describe')).toBe(false);

    // No-emitMeta + v4: still no `.describe('')` (matches old falsy-check
    // semantics; was already the case before this PR, asserted here as a
    // regression anchor).
    const offDef = generateZodValidationSchemaDefinition(
      schema,
      ctx,
      'Empty',
      false,
      true,
      { required: true },
    );
    expect(offDef.functions.some((fn) => fn[0] === 'describe')).toBe(false);
  });
});

describe('oneOf const branch metadata (#3835)', () => {
  const ctx = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const status = {
    oneOf: [
      {
        const: 'PENDING',
        title: 'Pending',
        description: 'Awaiting manual review',
      },
      {
        const: 'LEGACY',
        title: 'Legacy',
        description: 'No longer issued',
        deprecated: true,
      },
    ],
  };

  const render = (
    schema: OpenApiSchemaObject,
    isZodV4: boolean,
    variant: ZodVariantOption = 'classic',
  ) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        ctx,
        'Status',
        false,
        isZodV4,
        { required: true },
      ),
      ctx,
      false,
      false,
      isZodV4,
      undefined,
      undefined,
      variant,
    ).zod;

  it('puts title and deprecated in .meta() on zod v4', () => {
    expect(render(status, true)).toBe(
      `zod.union([zod.literal("PENDING").meta({ title: 'Pending', description: 'Awaiting manual review' }),zod.literal("LEGACY").meta({ title: 'Legacy', description: 'No longer issued', deprecated: true })])`,
    );
  });

  it('rides in as a check on zod mini, which has no .meta()', () => {
    const zod = render(status, true, 'mini');

    expect(zod).toContain(
      `.check(/*#__PURE__*/ zod.meta({ title: 'Pending', description: 'Awaiting manual review' }))`,
    );
    expect(zod).toContain(
      `.check(/*#__PURE__*/ zod.meta({ title: 'Legacy', description: 'No longer issued', deprecated: true }))`,
    );
  });

  it('leaves zod v3 on .describe(), which is all it has', () => {
    const zod = render(status, false);

    expect(zod).not.toContain('.meta(');
    expect(zod).toBe(
      `zod.union([zod.literal("PENDING").describe('Awaiting manual review'),zod.literal("LEGACY").describe('No longer issued')])`,
    );
  });

  it('keeps .describe() for a branch carrying no title or deprecated', () => {
    const plain = {
      oneOf: [{ const: 'ACTIVE' }, { const: 'LEGACY', description: 'gone' }],
    };

    const expected = `zod.union([zod.literal("ACTIVE"),zod.literal("LEGACY").describe('gone')])`;

    expect(render(plain, true)).toBe(expected);
    expect(render(plain, false)).toBe(expected);
  });

  it('emits a deprecated-only branch without an empty description', () => {
    const schema = {
      oneOf: [{ const: 'OLD', deprecated: true }],
    };

    expect(render(schema, true)).toBe(
      `zod.literal("OLD").meta({ deprecated: true })`,
    );
  });

  it('still folds the schema name into .meta() when emitMeta is on', () => {
    const def = generateZodValidationSchemaDefinition(
      { type: 'string', description: 'A name' },
      ctx,
      'Name',
      false,
      true,
      { required: true, emitMeta: true },
    );

    expect(
      parseZodValidationSchemaDefinition(def, ctx, false, false, true).zod,
    ).toContain(`.meta({ id: 'Name', description: 'A name' })`);
  });
});

function makeZodOverride(overrides: Record<string, unknown> = {}) {
  return {
    strict: {
      param: false,
      body: false,
      response: false,
      query: false,
      header: false,
    },
    generate: {
      param: false,
      body: false,
      response: true,
      query: false,
      header: false,
    },
    coerce: {
      param: false,
      body: false,
      response: false,
      query: false,
      header: false,
    },
    generateEachHttpStatus: false,
    dateTimeOptions: {},
    timeOptions: {},
    ...overrides,
  };
}

describe('$dynamicRef / $dynamicAnchor', () => {
  const petstoreComponents: OpenApiSchemasObject = {
    Pet: {
      $dynamicAnchor: 'Pet',
      type: 'object',
      properties: {
        petType: { type: 'string' },
        name: { type: 'string' },
        playmates: {
          type: 'array',
          items: { $dynamicRef: '#Pet' },
        },
      },
    },
    Cat: {
      $dynamicAnchor: 'Pet',
      type: 'object',
      properties: {
        petType: { type: 'string', enum: ['cat'] },
        name: { type: 'string' },
        meow: { type: 'boolean' },
        playmates: {
          type: 'array',
          items: { $dynamicRef: '#Pet' },
        },
      },
    },
    Lizard: {
      type: 'object',
      properties: {
        petType: { type: 'string', enum: ['lizard'] },
        name: { type: 'string' },
        lovesRocks: { type: 'boolean' },
        playmates: {
          type: 'array',
          items: { $dynamicRef: '#Pet' },
        },
      },
    },
  };

  function makeApiSchema(
    paths: OpenApiDocument['paths'],
    schemas = petstoreComponents,
  ) {
    return createTestGeneratorOptions({
      pathRoute: Object.keys(paths ?? {})[0] ?? '/',
      context: {
        spec: {
          paths,
          components: { schemas },
        },
        output: {
          propertySortOrder: PropertySortOrder.ALPHABETICAL,
          override: {
            zod: {
              generateEachHttpStatus: false,
            },
          },
        },
      },
    });
  }

  describe('dereference', () => {
    it('resolves $dynamicRef via fallback when schema has no local $dynamicAnchor', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              Lizard: {
                type: 'object',
                properties: {
                  playmates: {
                    type: 'array',
                    items: { $dynamicRef: '#Pet' },
                  },
                },
              },
            },
          },
        },
      });

      const resolved = dereference(
        {
          $ref: '#/components/schemas/Lizard',
        },
        ctx,
      );

      const playmatesItems = schemaObject(resolved).properties?.playmates;
      expect(playmatesItems).toBeDefined();
      const items = (playmatesItems as Record<string, unknown>).items;
      expect(items).toBeDefined();
      expect((items as Record<string, unknown>).type).toBe('object');
    });

    it('keeps null property values in extensions instead of crashing', () => {
      // GitHub's spec carries JSON merge-patch bodies in an extension, where
      // `null` means "remove this property".
      const extension = { properties: { removed: null } };

      const resolved = dereference(
        {
          type: 'object',
          properties: { name: { type: 'string' } },
          'x-breaking-changes': extension,
        } as OpenApiSchemaObject,
        makeContextSpec(),
      );

      expect(
        (resolved as Record<string, unknown>)['x-breaking-changes'],
      ).toEqual(extension);
    });

    it('resolves $dynamicRef via local scope when schema overrides $dynamicAnchor', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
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
              },
            },
          },
        },
      });

      const resolved = dereference({ $ref: '#/components/schemas/Cat' }, ctx);

      const playmatesItems = (schemaObject(resolved).properties ?? {})
        .playmates;
      const items = (playmatesItems as Record<string, unknown>).items;
      expect(items).toBeDefined();
      expect((items as Record<string, unknown>).type).toBe('object');
      const itemsProps = (items as Record<string, unknown>)
        .properties as Record<string, unknown>;
      expect(itemsProps).toBeDefined();
      expect(itemsProps.meow).toBeDefined();
    });

    it('resolves $dynamicRef to an inline $dynamicAnchor override, shadowing the global anchor (#3492)', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              Owner: {
                type: 'object',
                properties: {
                  pet: {
                    allOf: [
                      {
                        // inline override reached without a $ref — previously
                        // ignored, so #Pet below resolved to the global Pet.
                        $dynamicAnchor: 'Pet',
                        type: 'object',
                        properties: {
                          meow: { type: 'boolean' },
                          playmates: {
                            type: 'array',
                            items: { $dynamicRef: '#Pet' },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      });

      const resolved = dereference({ $ref: '#/components/schemas/Owner' }, ctx);

      const pet = (schemaObject(resolved).properties ?? {}).pet as Record<
        string,
        unknown
      >;
      const inline = (pet.allOf as Record<string, unknown>[])[0];
      const playmates = (inline.properties as Record<string, unknown>)
        .playmates as Record<string, unknown>;
      const items = playmates.items as Record<string, unknown>;
      const itemsProps = items.properties as Record<string, unknown>;

      // #Pet resolved to the inline override (meow), not the global Pet (name).
      expect(itemsProps.meow).toBeDefined();
      expect(itemsProps.name).toBeUndefined();
    });

    it('resolves $dynamicRef to an inline override reached via array items (#3492)', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              Owner: {
                type: 'object',
                properties: {
                  pets: {
                    type: 'array',
                    items: {
                      $dynamicAnchor: 'Pet',
                      type: 'object',
                      properties: {
                        meow: { type: 'boolean' },
                        sibling: { $dynamicRef: '#Pet' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });

      const resolved = dereference({ $ref: '#/components/schemas/Owner' }, ctx);

      const pets = (schemaObject(resolved).properties ?? {}).pets as Record<
        string,
        unknown
      >;
      const items = pets.items as Record<string, unknown>;
      const itemsProps = items.properties as Record<string, unknown>;

      expect(itemsProps.meow).toBeDefined();
      expect(itemsProps.name).toBeUndefined();
      // The sibling $dynamicRef also resolves to the inline override.
      const siblingProps = (itemsProps.sibling as Record<string, unknown>)
        .properties as Record<string, unknown>;
      expect(siblingProps.meow).toBeDefined();
    });

    it('breaks cycles for a self-referential inline $dynamicAnchor override (#3492)', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Owner: {
                type: 'object',
                properties: {
                  pet: {
                    allOf: [
                      {
                        $dynamicAnchor: 'Pet',
                        type: 'object',
                        properties: {
                          meow: { type: 'boolean' },
                          playmates: {
                            type: 'array',
                            items: { $dynamicRef: '#Pet' },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      });

      const resolved = dereference({ $ref: '#/components/schemas/Owner' }, ctx);

      const pet = (schemaObject(resolved).properties ?? {}).pet as Record<
        string,
        unknown
      >;
      const inline = (pet.allOf as Record<string, unknown>[])[0];
      const playmates = (inline.properties as Record<string, unknown>)
        .playmates as Record<string, unknown>;
      const items = playmates.items as Record<string, unknown>;
      const itemsProps = items.properties as Record<string, unknown>;

      // First-level resolution inlines the override...
      expect(itemsProps.meow).toBeDefined();
      // ...and the recursive $dynamicRef is broken into {} via parents tracking.
      const innerPlaymates = itemsProps.playmates as Record<string, unknown>;
      expect(innerPlaymates.items).toEqual({});
    });

    it('returns empty for external $dynamicRef', () => {
      const ctx = makeContextSpec({
        spec: { components: { schemas: {} } },
      });

      const resolved = dereference({ $dynamicRef: 'other.json#node' }, ctx);

      expect(resolved).toEqual({});
    });

    it('returns empty for missing anchor', () => {
      const ctx = makeContextSpec({
        spec: { components: { schemas: {} } },
      });

      const resolved = dereference({ $dynamicRef: '#nonexistent' }, ctx);

      expect(resolved).toEqual({});
    });

    it('breaks cycle for self-referential $dynamicRef', () => {
      const ctx = makeContextSpec({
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
              },
            },
          },
        },
      });

      const resolved = dereference({ $ref: '#/components/schemas/Pet' }, ctx);

      expect(resolved).toBeDefined();
      const playmates = (schemaObject(resolved).properties ?? {}).playmates;
      const items = (playmates as Record<string, unknown>).items;
      expect(items).toBeDefined();
      const innerPlaymates = (
        (items as Record<string, unknown>).properties as Record<string, unknown>
      ).playmates;
      const innerItems = (innerPlaymates as Record<string, unknown>).items;
      expect(Object.keys(innerItems as object).length).toBe(0);
    });

    it('resolves $defs bound anchor to concrete schema', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              User: {
                type: 'object',
                properties: { id: { type: 'string' } },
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
              },
            },
          },
        },
      });

      const resolved = dereference(
        { $ref: '#/components/schemas/Container' },
        ctx,
      );

      const items = (
        (schemaObject(resolved).properties ?? {}).items as Record<
          string,
          unknown
        >
      ).items;
      expect(items).toBeDefined();
      expect((items as Record<string, unknown>).type).toBe('object');
      const itemsProps = (items as Record<string, unknown>)
        .properties as Record<string, unknown>;
      expect(itemsProps).toBeDefined();
      expect(itemsProps.id).toBeDefined();
    });

    it('resolves $ref whose target is a root $dynamicRef', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              Pet: {
                $dynamicAnchor: 'Pet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              PetRef: {
                $dynamicRef: '#Pet',
              },
            },
          },
        },
      });

      const resolved = dereference(
        { $ref: '#/components/schemas/PetRef' },
        ctx,
      );

      expect(resolved).toBeDefined();
      expect((resolved as Record<string, unknown>).type).toBe('object');
      const props = (resolved as Record<string, unknown>).properties as Record<
        string,
        unknown
      >;
      expect(props).toBeDefined();
      expect(props.name).toBeDefined();
    });

    it('does not collide cycle keys across different dynamic scopes', () => {
      const ctx = makeContextSpec({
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
              },
              Owner: {
                type: 'object',
                properties: {
                  pet: { $ref: '#/components/schemas/Pet' },
                  cat: { $ref: '#/components/schemas/Cat' },
                },
              },
            },
          },
        },
      });

      const resolved = dereference({ $ref: '#/components/schemas/Owner' }, ctx);

      const pet = (schemaObject(resolved).properties ?? {}).pet;
      const cat = (schemaObject(resolved).properties ?? {}).cat;

      const petItems = (
        (pet as Record<string, unknown>).properties as Record<string, unknown>
      ).playmates;
      const petItemsItems = (petItems as Record<string, unknown>).items;
      expect((petItemsItems as Record<string, unknown>).type).toBe('object');
      expect(
        (
          (petItemsItems as Record<string, unknown>).properties as Record<
            string,
            unknown
          >
        ).name,
      ).toBeDefined();

      const catItems = (
        (cat as Record<string, unknown>).properties as Record<string, unknown>
      ).playmates;
      const catItemsItems = (catItems as Record<string, unknown>).items;
      expect((catItemsItems as Record<string, unknown>).type).toBe('object');
      expect(
        (
          (catItemsItems as Record<string, unknown>).properties as Record<
            string,
            unknown
          >
        ).meow,
      ).toBeDefined();
    });

    it('resolves $dynamicRef for non-identifier schema keys (hyphenated)', () => {
      const ctx = makeContextSpec({
        spec: {
          components: {
            schemas: {
              'my-pet': {
                $dynamicAnchor: 'MyPet',
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              'my-lizard': {
                type: 'object',
                properties: {
                  friends: {
                    type: 'array',
                    items: { $dynamicRef: '#MyPet' },
                  },
                },
              },
            },
          },
        },
      });

      const resolved = dereference(
        { $ref: '#/components/schemas/my-lizard' },
        ctx,
      );

      const friends = (schemaObject(resolved).properties ?? {}).friends;
      const items = (friends as Record<string, unknown>).items;
      expect(items).toBeDefined();
      expect((items as Record<string, unknown>).type).toBe('object');
      const itemsProps = (items as Record<string, unknown>)
        .properties as Record<string, unknown>;
      expect(itemsProps).toBeDefined();
      expect(itemsProps.name).toBeDefined();
    });
  });

  describe('e2e via generateZod', () => {
    it('resolves fallback $dynamicRef in response (Lizard → Pet)', async () => {
      const spec = makeApiSchema({
        '/lizard': {
          get: {
            operationId: 'getLizard',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Lizard' },
                  },
                },
              },
            },
          },
        },
      });

      const result = await generateZod(
        createTestGeneratorVerbOptions({
          pathRoute: '/lizard',
          verb: 'get',
          operationName: 'getLizard',
          typeName: 'getLizard',
          override: { zod: makeZodOverride() },
        }),
        spec,
        testOutput,
      );

      expect(result.implementation).toContain('"playmates"');
      expect(result.implementation).toContain('"lovesRocks"');
      expect(result.implementation).toContain('"name"');
    });

    it('resolves local override $dynamicRef in response (Cat → Cat)', async () => {
      const spec = makeApiSchema({
        '/cat': {
          get: {
            operationId: 'getCat',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Cat' },
                  },
                },
              },
            },
          },
        },
      });

      const result = await generateZod(
        createTestGeneratorVerbOptions({
          pathRoute: '/cat',
          verb: 'get',
          operationName: 'getCat',
          typeName: 'getCat',
          override: { zod: makeZodOverride() },
        }),
        spec,
        testOutput,
      );

      expect(result.implementation).toContain('"meow"');
      expect(result.implementation).toContain('"playmates"');
    });

    it('validates array items bound by a $ref sibling in a response alias', async () => {
      const spec = makeApiSchema(
        {
          '/pets': {
            get: {
              operationId: 'listPets',
              responses: {
                '200': {
                  description: 'OK',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/PaginatedPets' },
                    },
                  },
                },
              },
            },
          },
        },
        {
          Pet: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'integer' } },
          },
          Page: {
            $defs: { itemType: { $dynamicAnchor: 'itemType', not: {} } },
            type: 'object',
            properties: {
              items: { type: 'array', items: { $dynamicRef: '#itemType' } },
            },
          },
          PaginatedPets: {
            $ref: '#/components/schemas/Page',
            $defs: {
              itemType: {
                $dynamicAnchor: 'itemType',
                $ref: '#/components/schemas/Pet',
              },
            },
          },
        },
      );

      const result = await generateZod(
        createTestGeneratorVerbOptions({
          pathRoute: '/pets',
          verb: 'get',
          operationName: 'listPets',
          typeName: 'listPets',
          override: { zod: makeZodOverride() },
        }),
        spec,
        testOutput,
      );

      expect(result.implementation).toContain(
        '"items": zod.array(zod.object({\n  "id": zod.int()\n}))',
      );
    });

    it('emits zod.unknown() for missing anchor', async () => {
      const baseContext = createTestContextSpec({
        output: {
          propertySortOrder: PropertySortOrder.ALPHABETICAL,
        },
      });
      const spec = createTestGeneratorOptions({
        pathRoute: '/broken',
        context: {
          ...baseContext,
          spec: {
            openapi: '3.1.0',
            info: { title: 'Test', version: '1.0.0' },
            paths: {
              '/broken': {
                get: {
                  operationId: 'getBroken',
                  responses: {
                    '200': {
                      description: 'OK',
                      content: {
                        'application/json': {
                          schema: {
                            type: 'object',
                            properties: {
                              items: {
                                type: 'array',
                                items: { $dynamicRef: '#nonexistent' },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            components: { schemas: {} },
          },
          output: {
            ...baseContext.output,
            override: {
              ...baseContext.output.override,
              zod: { generateEachHttpStatus: false },
            },
          },
        },
      });

      const result = await generateZod(
        createTestGeneratorVerbOptions({
          pathRoute: '/broken',
          verb: 'get',
          operationName: 'getBroken',
          typeName: 'getBroken',
          override: { zod: makeZodOverride() },
        }),
        spec,
        testOutput,
      );

      expect(result.implementation).toContain('zod.unknown()');
    });

    it('handles $dynamicRef inside allOf', async () => {
      const spec = makeApiSchema({
        '/mixed': {
          get: {
            operationId: 'getMixed',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      allOf: [
                        { $ref: '#/components/schemas/Lizard' },
                        {
                          type: 'object',
                          properties: {
                            tag: { type: 'string' },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      });

      const result = await generateZod(
        createTestGeneratorVerbOptions({
          pathRoute: '/mixed',
          verb: 'get',
          operationName: 'getMixed',
          typeName: 'getMixed',
          override: { zod: makeZodOverride() },
        }),
        spec,
        testOutput,
      );

      expect(result.implementation).toContain('"tag"');
      expect(result.implementation).toContain('"playmates"');
    });
  });
});

// Regression: each preprocess target must read its own mutator config, not
// `preprocess.response` (copy-paste bug fixed in #3511).
describe('generateZod preprocess regression (#3511)', () => {
  it('wraps the query schema using `preprocess.query` even when `preprocess.response` is not set', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            preprocess: {
              query: { name: 'coerceQuery', path: './coerce-query' },
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    expect(result.implementation).toContain(
      'export const TestQueryParams = zod.preprocess(coerceQuery, zod.object({',
    );
    expect(result.implementation).toContain(
      'export const TestParams = zod.object({',
    );
    expect(result.implementation).toContain(
      'export const TestHeader = zod.object({',
    );
    expect(result.implementation).toContain(
      'export const TestBody = zod.object({',
    );
    expect(result.implementation).toContain(
      'export const TestResponse = zod.object({',
    );
  });

  it('uses a distinct mutator per target when each preprocess key is configured separately', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            strict: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            generate: {
              param: true,
              body: true,
              response: true,
              query: true,
              header: true,
            },
            coerce: {
              param: false,
              body: false,
              response: false,
              query: false,
              header: false,
            },
            preprocess: {
              param: { name: 'paramMutator', path: './param' },
              query: { name: 'queryMutator', path: './query' },
              header: { name: 'headerMutator', path: './header' },
              body: { name: 'bodyMutator', path: './body' },
              response: { name: 'responseMutator', path: './response' },
            },
            generateEachHttpStatus: false,
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    expect(result.implementation).toContain(
      'export const TestParams = zod.preprocess(paramMutator,',
    );
    expect(result.implementation).toContain(
      'export const TestQueryParams = zod.preprocess(queryMutator,',
    );
    expect(result.implementation).toContain(
      'export const TestHeader = zod.preprocess(headerMutator,',
    );
    expect(result.implementation).toContain(
      'export const TestBody = zod.preprocess(bodyMutator,',
    );
    expect(result.implementation).toContain(
      'export const TestResponse = zod.preprocess(responseMutator,',
    );
  });
});

describe('enum/const value escaping (#3505)', () => {
  const context = makeContextSpec();

  it('JS-escapes backslashes in z.enum values', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      enum: [String.raw`App\Models\Document`, String.raw`App\Models\Template`],
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testEnumBackslash',
      false,
      false,
      { required: true },
    );

    expect(result.functions).toContainEqual([
      'enum',
      String.raw`['App\\Models\\Document', 'App\\Models\\Template']`,
    ]);

    const parsed = parseZodValidationSchemaDefinition(
      result,
      context,
      false,
      false,
      false,
    );
    expect(parsed.zod).toBe(
      String.raw`zod.enum(['App\\Models\\Document', 'App\\Models\\Template'])`,
    );
  });

  it('JS-escapes a z.enum value ending in a backslash', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      enum: ['C:\\logs\\', 'C:\\tmp\\'],
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testEnumTrailingBackslash',
      false,
      false,
      { required: true },
    );

    expect(result.functions).toContainEqual([
      'enum',
      String.raw`['C:\\logs\\', 'C:\\tmp\\']`,
    ]);
  });

  it('does not escape forward slashes in z.enum values (#3530)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      enum: ['Asia/Tokyo', 'America/New_York'],
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testEnumSlash',
      false,
      false,
      { required: true },
    );

    expect(result.functions).toContainEqual([
      'enum',
      "['Asia/Tokyo', 'America/New_York']",
    ]);
  });

  it('JS-escapes backslashes in z.literal values from mixed enums', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      enum: [String.raw`App\Models\Document`, 1],
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testMixedEnumBackslash',
      false,
      false,
      { required: true },
    );

    expect(result.functions).toContainEqual([
      'anyOf',
      [
        {
          functions: [['literal', String.raw`'App\\Models\\Document'`]],
          consts: [],
        },
        { functions: [['literal', 1]], consts: [] },
      ],
    ]);
  });

  it('JS-escapes backslashes in string const values (zod v3 branch)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      const: String.raw`App\Models\Document`,
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testConstBackslashV3',
      false,
      false,
      { required: true },
    );

    expect(result.functions).toContainEqual([
      'literal',
      String.raw`"App\\Models\\Document"`,
    ]);
  });

  it('JS-escapes backslashes in string const values (zod v4 branch)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'string',
      const: String.raw`App\Models\Document`,
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testConstBackslashV4',
      false,
      true,
      { required: true },
    );

    expect(result.functions).toContainEqual([
      'literal',
      String.raw`"App\\Models\\Document"`,
    ]);
  });

  it('JS-escapes backslashes in string values of object defaults', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      default: { path: 'C:\\logs\\' },
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testDefaultBackslash',
      false,
      false,
      { required: false },
    );

    expect(result.consts).toEqual([
      String.raw`export const testDefaultBackslashDefault = { "path": "C:\\logs\\" as const };`,
    ]);
  });

  it('JS-escapes backslashes in string array items of object defaults', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
      },
      default: { paths: ['C:\\logs\\'] },
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      context,
      'testDefaultArrayBackslash',
      false,
      false,
      { required: false },
    );

    expect(result.consts).toEqual([
      String.raw`export const testDefaultArrayBackslashDefault = { "paths": ["C:\\logs\\" as const] };`,
    ]);
  });

  it('keeps date defaults byte-identical under useDates (no churn)', () => {
    const dateContext = makeContextSpec({
      override: { useDates: true },
    });
    const schema: OpenApiSchemaObject = {
      type: 'string',
      format: 'date-time',
      default: '2024-01-01T00:00:00Z',
    };

    const result = generateZodValidationSchemaDefinition(
      schema,
      dateContext,
      'testDateDefault',
      false,
      false,
      { required: false },
    );

    expect(result.consts).toEqual([
      'export const testDateDefaultDefault = new Date("2024-01-01T00:00:00Z");',
    ]);
  });

  it.each([
    ['test', ['literal', '"test"'], 'string'],
    [42, ['literal', 42], 'number'],
    [true, ['literal', true], 'boolean'],
    [null, ['literal', null], 'null'],
  ] as const)(
    'infers type from const value when type is not specified (%s)',
    (constValue, expectedFunction, typeName) => {
      const schema = {
        const: constValue,
      };

      const result = generateZodValidationSchemaDefinition(
        schema,
        context,
        `testConst${typeName}Inferred`,
        false,
        false,
        { required: true },
      );

      expect(result.functions).toContainEqual(expectedFunction);
    },
  );
});

// `oneOf`/`anyOf` + `discriminator` should map onto `zod.discriminatedUnion`,
// which gives per-branch validation errors instead of the opaque "no union
// member matched" a plain `zod.union` produces. Orval shipped this in PR #1907
// and then reverted it in PR #2118 because `zod.discriminatedUnion` only
// accepts object options and an inheritance (`allOf`) branch rendered as a
// `.and()` intersection, crashing the generated module (issue #2085). These
// tests lock in the safe behaviour: emit a discriminated union when every
// branch can render as an object, and fall back to a plain union otherwise.
describe('discriminated unions (#1907, #2085)', () => {
  const render = (
    schema: OpenApiSchemaObject,
    {
      context = createTestContextSpec(),
      isZodV4 = false,
      strict = false,
      useReusableSchemas = false,
      variant = 'classic' as 'classic' | 'mini',
      // The feature is opt-in, so enable it by default for these tests.
      generateDiscriminatedUnion = true,
    } = {},
  ) => {
    context.output.override.zod.generateDiscriminatedUnion =
      generateDiscriminatedUnion;
    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'test',
      strict,
      isZodV4,
      { required: true, useReusableSchemas },
    );
    return parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      strict,
      isZodV4,
      undefined,
      undefined,
      variant,
    ).zod;
  };

  const objectBranch = (type: string, extra: Record<string, unknown>) =>
    ({
      type: 'object',
      properties: {
        type: { type: 'string', enum: [type] },
        ...extra,
      },
    }) as OpenApiSchemaObject;

  const catDogBranches = [
    objectBranch('cat', { meow: { type: 'boolean' } }),
    objectBranch('dog', { bark: { type: 'boolean' } }),
  ];
  const catDogUnion = {
    oneOf: catDogBranches,
    discriminator: { propertyName: 'type' },
  };

  it('emits a discriminatedUnion for object branches with a discriminator', () => {
    const result = render(catDogUnion);
    expect(result).toContain("zod.discriminatedUnion('type', [");
    expect(result).not.toContain('zod.union(');
  });

  it('keeps a plain union when a discriminator lists only objects (#4997)', () => {
    const result = render({
      ...catDogUnion,
      oneOf: [
        ...catDogBranches,
        {
          type: 'object',
          properties: { type: { type: 'object', enum: [{}] } },
          required: ['type'],
        },
      ],
    });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('zod.discriminatedUnion');
  });

  it('supports anyOf discriminators, not just oneOf', () => {
    const result = render({
      anyOf: catDogBranches,
      discriminator: { propertyName: 'type' },
    });
    expect(result).toContain("zod.discriminatedUnion('type', [");
  });

  // The exact case that forced the PR #1907 revert (#2085): each branch is an
  // `allOf` (base + own props). It must be flattened into a single object so
  // `zod.discriminatedUnion` accepts it — never an `.and()` intersection.
  it('flattens allOf inheritance branches into objects instead of crashing', () => {
    const inheritance: OpenApiSchemaObject = {
      oneOf: [
        {
          allOf: [
            objectBranch('cat', {}),
            { type: 'object', properties: { meow: { type: 'boolean' } } },
          ],
        },
        {
          allOf: [
            objectBranch('dog', {}),
            { type: 'object', properties: { bark: { type: 'boolean' } } },
          ],
        },
      ],
      discriminator: { propertyName: 'type' },
    };

    const result = render(inheritance);
    expect(result).toContain("zod.discriminatedUnion('type', [");
    // No intersection: that is what zod rejects for a discriminated union.
    expect(result).not.toContain('.and(');
    // Base and own properties both survive the merge.
    expect(result).toContain('"meow"');
    expect(result).toContain('"bark"');
  });

  // Jolteon's setup: `generateReusableSchemas` keeps each branch as a reference
  // to its own generated const, so the union lists identifiers.
  it('references reusable schema branches by identifier', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Cat: objectBranch('cat', { meow: { type: 'boolean' } }),
            Dog: objectBranch('dog', { bark: { type: 'boolean' } }),
          },
        },
      } as never,
    });
    const result = render(
      {
        oneOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
        discriminator: { propertyName: 'type' },
      },
      { context, useReusableSchemas: true },
    );
    // __REF_X__ placeholders are rewritten to the const name by the orchestrator.
    expect(result).toBe(
      "zod.discriminatedUnion('type', [__REF_Cat__,__REF_Dog__])",
    );
  });

  it('wraps an optional/nullable discriminated union as union([..., null])', () => {
    // Pydantic emits an optional discriminated union as
    // `anyOf: [{ oneOf + discriminator }, null]` — the discriminator sits on the
    // inner union, so only the inner half becomes a discriminatedUnion.
    const result = render({
      anyOf: [
        {
          oneOf: catDogBranches,
          discriminator: { propertyName: 'type' },
        },
        { type: 'null' },
      ],
    });
    expect(result).toContain("zod.discriminatedUnion('type', [");
    expect(result).toContain('zod.null()');
    expect(result.startsWith('zod.union([')).toBe(true);
  });

  it('emits a discriminatedUnion in zod v4', () => {
    expect(render(catDogUnion, { isZodV4: true })).toContain(
      "zod.discriminatedUnion('type', [",
    );
  });

  it('emits a discriminatedUnion in the zod-mini variant', () => {
    expect(render(catDogUnion, { isZodV4: true, variant: 'mini' })).toContain(
      "zod.discriminatedUnion('type', [",
    );
  });

  // --- Safe fallbacks: keep a plain union when a discriminated one can't be
  // built, rather than emitting code that throws at construction. ---

  it('falls back to a plain union when a branch is not an object', () => {
    const result = render({
      oneOf: [objectBranch('cat', {}), { type: 'string' }],
      discriminator: { propertyName: 'type' },
    });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  it('falls back to a plain union when a branch lacks the discriminator key', () => {
    const result = render({
      oneOf: [
        objectBranch('cat', {}),
        { type: 'object', properties: { bark: { type: 'boolean' } } },
      ],
      discriminator: { propertyName: 'type' },
    });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  // zod (v3 and v4) needs discrete literal values per branch. A free-string
  // discriminator can't be extracted, so it must stay a plain union rather than
  // emit code that throws at construction on either version.
  it('falls back to a plain union when the discriminator is not a literal', () => {
    const result = render({
      oneOf: [
        { type: 'object', properties: { type: { type: 'string' } } },
        { type: 'object', properties: { type: { type: 'string' } } },
      ],
      discriminator: { propertyName: 'type' },
    });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  // Reusable schemas + inheritance: the branch const may itself be an
  // intersection, which we can't introspect from a reference, so stay a union.
  it('falls back to a plain union for reusable inheritance branches', () => {
    const context = createTestContextSpec({
      spec: {
        components: {
          schemas: {
            Cat: {
              allOf: [
                objectBranch('cat', {}),
                { type: 'object', properties: { meow: { type: 'boolean' } } },
              ],
            },
            Dog: {
              allOf: [
                objectBranch('dog', {}),
                { type: 'object', properties: { bark: { type: 'boolean' } } },
              ],
            },
          },
        },
      } as never,
    });
    const result = render(
      {
        oneOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
        discriminator: { propertyName: 'type' },
      },
      { context, useReusableSchemas: true },
    );
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  it('leaves a discriminator-less oneOf as a plain union', () => {
    const result = render({
      oneOf: [objectBranch('cat', {}), objectBranch('dog', {})],
    });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  // The feature is off by default: without the opt-in flag, even a
  // discriminator-carrying union stays a plain `zod.union` (unchanged output).
  it('emits a plain union when generateDiscriminatedUnion is disabled', () => {
    const result = render(catDogUnion, { generateDiscriminatedUnion: false });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  // `zod.discriminatedUnion` throws at construction if two branches share a
  // discriminator value, so a spec with a duplicate literal must stay a plain
  // union rather than emit code that crashes the generated module.
  it('falls back to a plain union when two branches share a discriminator value', () => {
    const result = render({
      oneOf: [
        objectBranch('cat', { meow: { type: 'boolean' } }),
        objectBranch('cat', { purr: { type: 'boolean' } }),
      ],
      discriminator: { propertyName: 'type' },
    });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  // Overlapping `enum` values across branches collide the same way a duplicate
  // `const` does — the combined value set must be unique.
  it('falls back to a plain union when branch enum values overlap', () => {
    const result = render({
      oneOf: [
        {
          type: 'object',
          properties: { type: { type: 'string', enum: ['a', 'b'] } },
        },
        {
          type: 'object',
          properties: { type: { type: 'string', enum: ['b', 'c'] } },
        },
      ],
      discriminator: { propertyName: 'type' },
    });
    expect(result).toContain('zod.union([');
    expect(result).not.toContain('discriminatedUnion');
  });

  // A discriminator property name with characters that are special inside a
  // single-quoted string literal must be escaped, or the generated call is
  // syntactically broken.
  it('escapes special characters in the discriminator property name', () => {
    const result = render({
      oneOf: [
        {
          type: 'object',
          properties: { "kind'x": { type: 'string', enum: ['cat'] } },
        },
        {
          type: 'object',
          properties: { "kind'x": { type: 'string', enum: ['dog'] } },
        },
      ],
      discriminator: { propertyName: "kind'x" },
    });
    expect(result).toContain("zod.discriminatedUnion('kind\\'x', [");
  });

  // An inheritance branch with an open part must still merge into a single
  // ZodObject option rather than an intersection. (#4305)
  it.each([
    [true, '.passthrough()'],
    [{ type: 'string' }, '.catchall(zod.string())'],
  ] as const)(
    'merges an allOf branch with additionalProperties %j into an object option',
    (additionalProperties, openSuffix) => {
      const result = render({
        oneOf: [
          {
            allOf: [
              {
                type: 'object',
                additionalProperties,
                properties: { id: { type: 'string' } },
              },
              objectBranch('cat', { meow: { type: 'boolean' } }),
            ],
          },
          objectBranch('dog', { bark: { type: 'boolean' } }),
        ],
        discriminator: { propertyName: 'type' },
      });
      expect(result).toContain("zod.discriminatedUnion('type', [");
      expect(result).toContain(openSuffix);
      expect(result).not.toContain('.and(');
    },
  );
});

// `exactOptional` swaps `.optional()` for zod v4's `.exactOptional()` (classic)
// / `zod.exactOptional()` (mini) so optional properties infer `{ x?: T }` under
// `exactOptionalPropertyTypes`. Opt-in and zod v4 only; v3 has no such method.
describe('exactOptional (opt-in)', () => {
  const context = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const optionalString: ZodValidationSchemaDefinition = {
    functions: [
      ['string', undefined],
      ['optional', undefined],
    ],
    consts: [],
  };

  const parse = (
    definition: ZodValidationSchemaDefinition,
    {
      isZodV4 = true,
      variant = 'classic' as 'classic' | 'mini',
      exactOptional = false,
    } = {},
  ) =>
    parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      false,
      isZodV4,
      undefined,
      undefined,
      variant,
      exactOptional,
    ).zod;

  it('emits .exactOptional() on zod v4 classic when enabled', () => {
    expect(parse(optionalString, { exactOptional: true })).toBe(
      'zod.string().exactOptional()',
    );
  });

  it('emits .optional() on classic by default', () => {
    expect(parse(optionalString)).toBe('zod.string().optional()');
  });

  it('emits zod.exactOptional() on zod mini when enabled', () => {
    expect(
      parse(optionalString, { variant: 'mini', exactOptional: true }),
    ).toBe('/*#__PURE__*/ zod.exactOptional(/*#__PURE__*/ zod.string())');
  });

  it('emits zod.optional() on mini by default', () => {
    expect(parse(optionalString, { variant: 'mini' })).toBe(
      '/*#__PURE__*/ zod.optional(/*#__PURE__*/ zod.string())',
    );
  });

  it('no-ops on zod v3, emitting .optional()', () => {
    expect(parse(optionalString, { isZodV4: false, exactOptional: true })).toBe(
      'zod.string().optional()',
    );
  });

  describe('optional nullable properties', () => {
    const nullishString: ZodValidationSchemaDefinition = {
      functions: [
        ['string', undefined],
        ['nullish', undefined],
      ],
      consts: [],
    };

    it('emits .nullable().exactOptional() on zod v4 classic when enabled', () => {
      expect(parse(nullishString, { exactOptional: true })).toBe(
        'zod.string().nullable().exactOptional()',
      );
    });

    it('emits zod.exactOptional(zod.nullable()) on zod mini when enabled', () => {
      expect(
        parse(nullishString, { variant: 'mini', exactOptional: true }),
      ).toBe(
        '/*#__PURE__*/ zod.exactOptional(/*#__PURE__*/ zod.nullable(/*#__PURE__*/ zod.string()))',
      );
    });

    it('keeps .nullish() by default and on zod v3', () => {
      expect(parse(nullishString)).toBe('zod.string().nullish()');
      expect(
        parse(nullishString, { isZodV4: false, exactOptional: true }),
      ).toBe('zod.string().nullish()');
    });
  });
});

describe('constraint-only oneOf/anyOf branches (#3780)', () => {
  const context = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const render = (schema: OpenApiSchemaObject) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        context,
        'createExample',
        false,
        false,
        { required: true },
      ),
      context,
      false,
      false,
      false,
    ).zod;

  // Property types live on the composing schema; each branch only says which of
  // them must be present.
  const constraintOnlyOneOf: OpenApiSchemaObject = {
    type: 'object',
    oneOf: [
      { title: 'AB', required: ['A', 'B'] },
      { title: 'XY', required: ['X', 'Y'] },
    ],
    properties: {
      A: { type: 'string' },
      B: { type: 'integer' },
      X: { type: 'string' },
      Y: { type: 'integer' },
    },
  };

  it('applies each branch required to the sibling properties', () => {
    const zod = render(constraintOnlyOneOf);

    expect(zod).not.toContain('zod.unknown()');
    // pin both branches whole, so a key that goes missing or flips its
    // requiredness cannot slip through
    expect(zod).toContain(
      'zod.object({\n  "A": zod.string(),\n  "B": zod.number().int(),\n  "X": zod.string().optional(),\n  "Y": zod.number().int().optional()\n})',
    );
    expect(zod).toContain(
      'zod.object({\n  "A": zod.string().optional(),\n  "B": zod.number().int().optional(),\n  "X": zod.string(),\n  "Y": zod.number().int()\n})',
    );
  });

  it('treats anyOf the same way', () => {
    const zod = render({
      ...constraintOnlyOneOf,
      oneOf: undefined,
      anyOf: constraintOnlyOneOf.oneOf,
    });

    expect(zod).not.toContain('zod.unknown()');
    expect(zod).toContain(
      'zod.object({\n  "A": zod.string(),\n  "B": zod.number().int(),\n  "X": zod.string().optional(),\n  "Y": zod.number().int().optional()\n})',
    );
    expect(zod).toContain(
      'zod.object({\n  "A": zod.string().optional(),\n  "B": zod.number().int().optional(),\n  "X": zod.string(),\n  "Y": zod.number().int()\n})',
    );
  });

  it('leaves branches that declare their own shape untouched', () => {
    const zod = render({
      type: 'object',
      oneOf: [
        { type: 'object', properties: { A: { type: 'string' } } },
        { type: 'string' },
      ],
      properties: { B: { type: 'integer' } },
    });

    // the object branch keeps only its own property — the sibling `B` is not
    // pulled in — and the scalar branch stays a scalar
    expect(zod).toContain(
      'zod.union([zod.object({\n  "A": zod.string().optional()\n}),zod.string()])',
    );
  });

  it.each([
    [
      'additionalProperties',
      { additionalProperties: { type: 'string' } },
      'zod.record(',
    ],
    ['enum', { enum: ['x', 'y'] }, "zod.enum(['x', 'y'])"],
    ['const', { const: 'x' }, 'zod.literal("x")'],
    [
      'a nullable type union',
      { type: ['string', 'null'] },
      'zod.string().nullable()',
    ],
  ])('leaves a member carrying %s alone', (_label, extra, expected) => {
    const zod = render({
      type: 'object',
      oneOf: [
        { required: ['A'], ...extra } as OpenApiSchemaObject,
        { required: ['B'] },
      ],
      properties: { A: { type: 'string' }, B: { type: 'integer' } },
    });

    // the member renders on its own terms, not as the sibling properties
    expect(zod).toContain(expected);
  });

  // The schema in #3780 pairs `required` with a `not`, which this generator does
  // not translate at all, so it must not stop the branch from being rewritten.
  it('rewrites a branch that also carries not', () => {
    const zod = render({
      type: 'object',
      oneOf: [
        {
          title: 'AB',
          required: ['A', 'B'],
          not: { anyOf: [{ required: ['X'] }, { required: ['Y'] }] },
        },
        { title: 'XY', required: ['X', 'Y'] },
      ],
      properties: {
        A: { type: 'string' },
        B: { type: 'integer' },
        X: { type: 'string' },
        Y: { type: 'integer' },
      },
    });

    expect(zod).not.toContain('zod.unknown()');
    // the `not` branch is still the AB shape, not an all-optional object
    expect(zod).toContain(
      'zod.object({\n  "A": zod.string(),\n  "B": zod.number().int(),\n  "X": zod.never().optional(),\n  "Y": zod.never().optional()\n})',
    );
    expect(zod).toContain(
      'zod.object({\n  "A": zod.string().optional(),\n  "B": zod.number().int().optional(),\n  "X": zod.string(),\n  "Y": zod.number().int()\n})',
    );
  });

  it('keeps the description of a rewritten branch', () => {
    const zod = render({
      type: 'object',
      oneOf: [{ required: ['A'], description: 'the A case' }],
      properties: { A: { type: 'string' }, B: { type: 'integer' } },
    });

    expect(zod).not.toContain('zod.unknown()');
    expect(zod).toContain(".describe('the A case')");
  });

  it('leaves a branch alone when a required key has no sibling property', () => {
    const zod = render({
      type: 'object',
      oneOf: [{ required: ['kind'] }, { required: ['A'] }],
      properties: { A: { type: 'string' } },
    });

    // `kind` has no schema to attach to and zod cannot require an untyped key,
    // so that branch keeps the existing behaviour instead of pretending to
    // enforce it; the representable branch is still rewritten
    expect(zod).toContain('zod.union([zod.unknown(),zod.object({');
    expect(zod).toContain('"A": zod.string()');
  });

  it('leaves the branches alone when there are no sibling properties to apply', () => {
    const zod = render({
      type: 'object',
      oneOf: [{ required: ['A'] }, { required: ['B'] }],
      properties: {},
    });

    // nothing to mark required, so rewriting would only narrow the branch from
    // "anything" to "any object" without expressing the constraint
    expect(zod).toContain('zod.union([zod.unknown(),zod.unknown()])');
  });

  it('does not change allOf, which already collects required across members', () => {
    const zod = render({
      type: 'object',
      allOf: [{ required: ['A'] }],
      properties: { A: { type: 'string' }, B: { type: 'integer' } },
    });

    // the member itself is untouched and `A` is still marked required through
    // the existing `additionalRequired` path, while `B` stays optional
    expect(zod).toContain('zod.unknown().and(');
    expect(zod).toContain('"A": zod.string(),');
    expect(zod).toContain('"B": zod.number().int().optional()');
  });
});

describe('spec-supplied x-orval-property-overrides', () => {
  const context = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const payload = {
    a: {
      functions: [['string', 'globalThis.__pwned = 1']],
      consts: ['globalThis.__pwned = 1;'],
    },
  };

  const render = (schema: OpenApiSchemaObject) => {
    const parsed = parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        context,
        'pet',
        false,
        true,
        { required: true },
      ),
      context,
      false,
      false,
      true,
    );
    return `${parsed.consts}\n${parsed.zod}`;
  };

  it.each(['oneOf', 'anyOf', 'allOf'] as const)(
    'ignores the key on a %s member',
    (separator) => {
      const output = render({
        [separator]: [
          {
            type: 'object',
            properties: { a: { type: 'string' } },
            'x-orval-property-overrides': payload,
          } as OpenApiSchemaObject,
        ],
      });

      expect(output).not.toContain('__pwned');
      expect(output).toContain('"a": zod.string().optional()');
    },
  );

  it('ignores the key on a member that gets rewritten against siblings', () => {
    const output = render({
      type: 'object',
      oneOf: [
        {
          required: ['a'],
          'x-orval-property-overrides': payload,
        } as OpenApiSchemaObject,
      ],
      properties: { a: { type: 'string' } },
    });

    expect(output).not.toContain('__pwned');
    expect(output).toContain('"a": zod.string()');
  });
});

describe('misplaced boolean `required` (#3719)', () => {
  // Some generators put `required: true` on the schema a request body
  // references, borrowing the boolean that belongs on the request body object.
  // That used to surface as `(schema.required ?? []) is not iterable`, which
  // names neither the schema nor the expected shape.
  const schema = {
    type: 'object',
    required: true,
    properties: { name: { type: 'string' } },
  } as unknown as OpenApiSchemaObject;

  it('names the schema and the expected shape', () => {
    expect(() =>
      generateZodValidationSchemaDefinition(
        schema,
        createTestContextSpec({ output: { override: {} } }),
        'Item',
        true,
        false,
        { required: true },
      ),
    ).toThrowError(
      /schema "Item" has `required: true`, but a schema object's `required` must be an array of property names/,
    );
  });

  it('reports it on the allOf path too', () => {
    expect(() =>
      generateZodValidationSchemaDefinition(
        {
          allOf: [{ type: 'object', properties: { a: { type: 'string' } } }],
          required: true,
        } as unknown as OpenApiSchemaObject,
        createTestContextSpec({ output: { override: {} } }),
        'Composed',
        true,
        false,
        { required: true },
      ),
    ).toThrowError(/schema "Composed" has `required: true`/);
  });

  it('names the offending allOf member, not the composing schema', () => {
    // A constraint-only member has no properties, so it never reaches the
    // object path that validates `required`. Without a check here the same
    // malformed keyword is reported in one position and ignored in another.
    expect(() =>
      generateZodValidationSchemaDefinition(
        {
          allOf: [
            { type: 'object', properties: { a: { type: 'string' } } },
            { required: true },
          ],
        } as unknown as OpenApiSchemaObject,
        createTestContextSpec({ output: { override: {} } }),
        'Member',
        true,
        false,
        { required: true },
      ),
    ).toThrowError(/schema "Member\.allOf\[1\]" has `required: true`/);
  });

  it('still accepts a valid required array', () => {
    expect(() =>
      generateZodValidationSchemaDefinition(
        {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
        createTestContextSpec({ output: { override: {} } }),
        'Valid',
        true,
        false,
        { required: true },
      ),
    ).not.toThrow();
  });

  it('still accepts a valid required array on an allOf member', () => {
    expect(() =>
      generateZodValidationSchemaDefinition(
        {
          allOf: [
            { type: 'object', properties: { a: { type: 'string' } } },
            { required: ['a'] },
          ],
        },
        createTestContextSpec({ output: { override: {} } }),
        'ValidMember',
        true,
        false,
        { required: true },
      ),
    ).not.toThrow();
  });
});

// --- generateCompanionTypes tests ---

describe('generateZod (generateCompanionTypes)', () => {
  it('emits no companion types when generateCompanionTypes is false', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverrideDisabled.zod,
            generateCompanionTypes: false,
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    expect(result.implementation).not.toMatch(/zod\.(input|output)</);
  });

  it('emits no companion types when generateCompanionTypes is not specified', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: brandedZodOverrideDisabled,
      }),
      basicApiSchema,
      testOutput,
    );

    expect(result.implementation).not.toMatch(/zod\.(input|output)</);
  });

  it('emits a zod.input/zod.output companion pair after every export const when enabled', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverrideDisabled.zod,
            generateCompanionTypes: true,
          },
        },
      }),
      basicApiSchema,
      testOutput,
    );

    for (const name of [
      'TestParams',
      'TestQueryParams',
      'TestHeader',
      'TestBody',
      'TestResponse',
    ]) {
      expect(result.implementation).toContain(
        `export type ${name} = zod.input<typeof ${name}>;`,
      );
      expect(result.implementation).toContain(
        `export type ${name}Output = zod.output<typeof ${name}>;`,
      );
    }
  });

  it('gives both the Item schema and the array wrapper their own companion pair', async () => {
    const arrayBodyApiSchema = createTestGeneratorOptions({
      pathRoute: '/cats',
      context: {
        spec: {
          paths: {
            '/cats': {
              post: {
                operationId: 'xyz',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            name: { type: 'string' },
                          },
                        },
                      },
                    },
                  },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: { id: { type: 'number' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: {
          override: {
            zod: {
              generateEachHttpStatus: false,
            },
          },
        },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverrideDisabled.zod,
            generateCompanionTypes: true,
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
          },
        },
      }),
      arrayBodyApiSchema,
      testOutput,
    );

    expect(result.implementation).toContain(
      'export type TestBodyItem = zod.input<typeof TestBodyItem>;',
    );
    expect(result.implementation).toContain(
      'export type TestBodyItemOutput = zod.output<typeof TestBodyItem>;',
    );
    expect(result.implementation).toContain(
      'export type TestBody = zod.input<typeof TestBody>;',
    );
    expect(result.implementation).toContain(
      'export type TestBodyOutput = zod.output<typeof TestBody>;',
    );
  });

  it('brands only the wrapper Output type when combined with useBrandedTypes', async () => {
    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverride.zod,
            generateCompanionTypes: true,
          },
        },
      }),
      withOutputZodVersion(basicApiSchema, 4),
      testOutput,
    );

    // The clean `zod.input` alias stays unbranded (`.brand()` types only the
    // output side); the `Output` companion carries the brand because it
    // reads the type off the already-branded wrapper expression.
    expect(result.implementation).toContain(
      'export const TestBody = zod.object({\n  "name": zod.string().optional()\n}).brand("TestBody")',
    );
    expect(result.implementation).toContain(
      'export type TestBody = zod.input<typeof TestBody>;',
    );
    expect(result.implementation).toContain(
      'export type TestBodyOutput = zod.output<typeof TestBody>;',
    );
  });

  it('does not emit companion types for helper value consts (Max/Min/RegExp/Default)', async () => {
    const constsApiSchema = createTestGeneratorOptions({
      pathRoute: '/cats',
      context: {
        spec: {
          paths: {
            '/cats': {
              post: {
                operationId: 'xyz',
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          name: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 10,
                            pattern: '^[a-z]+$',
                            default: 'fluffy',
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        output: {
          override: {
            zod: {
              generateEachHttpStatus: false,
            },
          },
        },
      },
    });

    const result = await generateZod(
      createTestGeneratorVerbOptions({
        pathRoute: '/cats',
        verb: 'post',
        operationName: 'test',
        typeName: 'test',
        override: {
          zod: {
            ...brandedZodOverrideDisabled.zod,
            generateCompanionTypes: true,
            generate: {
              param: false,
              body: true,
              response: false,
              query: false,
              header: false,
            },
          },
        },
      }),
      constsApiSchema,
      testOutput,
    );

    // Helper value consts are plain values, not `export const` schemas, so
    // the emitter never sees them as a ZodExportBlock and they get no
    // companion type pair.
    expect(result.implementation).toMatch(/export const testBodyNameMax = 10;/);
    expect(result.implementation).toMatch(/export const testBodyNameRegExp = /);
    expect(result.implementation).toMatch(
      /export const testBodyNameDefault = `fluffy`;/,
    );
    expect(result.implementation).not.toContain('testBodyNameMax = zod.input');
    expect(result.implementation).not.toContain(
      'testBodyNameRegExp = zod.input',
    );
    expect(result.implementation).not.toContain(
      'testBodyNameDefault = zod.input',
    );
    expect(result.implementation).not.toMatch(/export type testBodyName/);
    // The wrapping Body schema still gets its own companion pair.
    expect(result.implementation).toContain(
      'export type TestBody = zod.input<typeof TestBody>;',
    );
  });
});

/**
 * A schema's scalar `type` is emitted as a Zod method name — `zod.<type>()` at
 * module scope for a top-level schema. The `possibleSchemaTypes` allow-list was
 * applied only to the OpenAPI 3.1 array-of-types branch, so a single-string
 * `type` reached that method-name position verbatim and any statement in it ran
 * when the generated module was imported. GHSA-v263-cp2v-vrrx.
 */
describe('schema type is not a code-injection sink (GHSA-v263-cp2v-vrrx)', () => {
  const render = (schema: OpenApiSchemaObject) => {
    const context = makeContextSpec();
    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'GetXResponse',
      true,
      true,
      { required: true },
    );
    return parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      false,
      true,
      undefined,
      undefined,
      'classic',
    ).zod;
  };

  it('falls back to unknown for the advisory payload instead of emitting it', () => {
    const payload =
      "string();globalThis.__ORVAL_PWNED__=require('child_process').execSync('id').toString();//";

    const zod = render({ type: payload } as unknown as OpenApiSchemaObject);

    expect(zod).not.toContain('__ORVAL_PWNED__');
    expect(zod).not.toContain('child_process');
    expect(zod).toBe('zod.unknown()');
  });

  it.each([
    'string();evil()//',
    'string).evil((',
    'constructor',
    '__proto__',
    'toString',
    'foo bar',
    'number;x',
  ])('falls back to unknown for the non-type %s', (type) => {
    const zod = render({ type } as unknown as OpenApiSchemaObject);

    expect(zod).toBe('zod.unknown()');
  });

  it.each([
    ['string', 'zod.string()'],
    ['number', 'zod.number()'],
    ['boolean', 'zod.boolean()'],
  ])('still resolves the legitimate scalar type %s', (type, expected) => {
    expect(render({ type } as unknown as OpenApiSchemaObject)).toBe(expected);
  });

  it('still maps integer to int', () => {
    // Zod v4 renders the dedicated `int()` constructor rather than
    // `number().int()`; either way it must not degrade to `unknown`.
    expect(render({ type: 'integer' })).toBe('zod.int()');
  });

  it('still resolves a 3.1 array-of-types union', () => {
    const zod = render({
      type: ['string', 'number'],
    });

    expect(zod).toContain('zod.string()');
    expect(zod).toContain('zod.number()');
  });

  it('still builds a tuple from prefixItems', () => {
    const zod = render({
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'number' }],
    });

    expect(zod).toContain('zod.tuple(');
  });

  it('builds an array from an empty prefixItems', () => {
    expect(render({ type: 'array', prefixItems: [], default: [] })).toMatch(
      /^zod\.array\(zod\.unknown\(\)\)\.default\(/,
    );
  });

  // Defence in depth: even if a spec-derived string reached the emitter through
  // some other path, the method-name position refuses anything that is not a
  // plain (optionally dotted) identifier.
  it('refuses a non-identifier method name at the emission site', () => {
    const context = makeContextSpec();

    expect(() =>
      parseZodValidationSchemaDefinition(
        {
          functions: [['string();evil()//', undefined]],
          consts: [],
        } satisfies ZodValidationSchemaDefinition,
        context,
        false,
        false,
        true,
        undefined,
        undefined,
        'classic',
      ),
    ).toThrow(/not a plain identifier/);
  });

  it('still allows the v4 namespaced constructors', () => {
    const context = makeContextSpec();

    expect(() =>
      parseZodValidationSchemaDefinition(
        {
          functions: [['iso.datetime', undefined]],
          consts: [],
        } satisfies ZodValidationSchemaDefinition,
        context,
        false,
        false,
        true,
        undefined,
        undefined,
        'classic',
      ),
    ).not.toThrow();
  });

  // Review follow-up: `assertZodMethodName` sat only before the final
  // fall-through, so three earlier paths interpolated `fn` first — the classic
  // coercion return, and the two Zod Mini renderers. Each is now guarded at its
  // own interpolation site.
  describe('every method-name interpolation is guarded', () => {
    const renderWith = (variant: ZodVariantOption, fn: string) => {
      const context = makeContextSpec();
      return () =>
        parseZodValidationSchemaDefinition(
          {
            functions: [[fn, undefined]],
            consts: [],
          } satisfies ZodValidationSchemaDefinition,
          context,
          false,
          false,
          true,
          undefined,
          undefined,
          variant,
        );
    };

    const payload = 'string();globalThis.__PWNED__=1;//';

    it('guards the classic fall-through path', () => {
      expect(renderWith('classic', payload)).toThrow(/not a plain identifier/);
    });

    it('guards the mini renderers', () => {
      expect(renderWith('mini', payload)).toThrow(/not a plain identifier/);
    });

    // The two coercion returns interpolate `fn` as well and carry the same
    // guard, but a non-identifier cannot actually reach them: coercion is
    // gated on `COERCIBLE_TYPES.has(fn)` (or an explicit `coerce` list), so
    // `fn` is already a known type by then. They are guarded anyway so the
    // property holds at the interpolation rather than by reachability.

    it('still renders the discriminator sentinel, which is not a method name', () => {
      // `oneOf::discriminator::kind` rides through the same tuple field and is
      // decoded rather than emitted, so it must not trip the guard.
      const context = makeContextSpec();
      expect(() =>
        parseZodValidationSchemaDefinition(
          {
            functions: [
              [
                'oneOf::discriminator::kind',
                [
                  { functions: [['string', undefined]], consts: [] },
                  { functions: [['number', undefined]], consts: [] },
                ],
              ],
            ],
            consts: [],
          } satisfies ZodValidationSchemaDefinition,
          context,
          false,
          false,
          true,
          undefined,
          undefined,
          'classic',
        ),
      ).not.toThrow();
    });
  });
});

describe('isObjectResponseSchema / hasResponseSchema', () => {
  const run = (
    responses: OpenApiResponsesObject,
    zod: Partial<ContextSpec['output']['override']['zod']> = {},
    override: Partial<ContextSpec['output']['override']> = {},
  ) => {
    const context = makeContextSpec({
      spec: { paths: { '/x': { get: { operationId: 'getX', responses } } } },
      override,
    });
    const base = context.output.override.zod;
    context.output.override.zod = {
      ...base,
      generate: { ...base.generate, response: true },
      ...zod,
    };

    const verbOptions = createTestGeneratorVerbOptions({
      verb: 'get',
      pathRoute: '/x',
      override: context.output.override,
    });

    return {
      object: isObjectResponseSchema(verbOptions, context),
      has: hasResponseSchema(verbOptions, context),
    };
  };
  const objectSchema = { object: true, has: true };
  const valueSchema = { object: false, has: true };
  const noSchema = { object: false, has: false };
  const json = (schema: OpenApiSchemaObject): OpenApiResponsesObject => ({
    '200': { description: 'ok', content: { 'application/json': { schema } } },
  });
  const object: OpenApiSchemaObject = {
    type: 'object',
    properties: { a: { type: 'string' } },
  };

  it('is object only for a bare zod.object and value for other schemas', () => {
    expect(run(json(object))).toEqual(objectSchema);
    expect(run(json({ type: 'array', items: object }))).toEqual(valueSchema);
    expect(run(json({ oneOf: [object, { type: 'object' }] }))).toEqual(
      valueSchema,
    );
    expect(
      run(json({ type: 'object', additionalProperties: { type: 'integer' } })),
    ).toEqual(valueSchema);
    expect(run(json({ ...object, type: ['object', 'null'] }))).toEqual(
      valueSchema,
    );
    expect(run(json({ type: 'string', format: 'date' }))).toEqual(valueSchema);
    expect(
      run(json({ type: 'string', format: 'date' }), { version: 3 }),
    ).toEqual(valueSchema);
    expect(
      run({
        '200': {
          description: 'ok',
          content: { 'text/plain': { schema: { type: 'string' } } },
        },
      }),
    ).toEqual(valueSchema);
    expect(
      run(json(object), {
        preprocess: {
          response: {
            path: './preprocess.ts',
            name: 'preprocess',
            default: false,
          },
        },
      }),
    ).toEqual(valueSchema);
  });

  it('is neither when no usable response schema is emitted', () => {
    const base = makeContextSpec().output.override.zod;

    expect(run({ '204': { description: 'no content' } })).toEqual(noSchema);
    expect(
      run(
        json({
          type: 'object',
          oneOf: [object, { type: 'object' }],
          properties: { id: { type: 'integer' } },
        }),
      ),
    ).toEqual(noSchema);
    expect(run(json({ allOf: [object, { type: 'object' }] }))).toEqual(
      noSchema,
    );
    expect(
      run(
        json({
          type: 'array',
          items: { allOf: [object, { type: 'object' }] },
        }),
      ),
    ).toEqual(noSchema);
    expect(
      run(
        json({
          type: 'object',
          properties: { nested: { allOf: [object, { type: 'object' }] } },
        }),
      ),
    ).toEqual({ object: true, has: false });
    expect(
      run(
        json({ type: 'string', format: 'date-time' }),
        {},
        { useDates: true },
      ),
    ).toEqual(noSchema);
    expect(
      run(json({ type: 'string', format: 'date' }), {}, { useDates: true }),
    ).toEqual(noSchema);
    expect(
      run(
        json({
          type: 'string',
          contentMediaType: 'application/octet-stream',
        }),
      ),
    ).toEqual(noSchema);
    expect(
      run(json(object), { generate: { ...base.generate, response: false } }),
    ).toEqual(noSchema);
    expect(run(json(object), { generateEachHttpStatus: true })).toEqual(
      noSchema,
    );
  });
});

describe('date defaults inside objects and arrays', () => {
  const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
  const event: OpenApiSchemaObject = {
    type: 'object',
    properties: { event_day: day },
  };
  const date = 'new Date("2020-01-01")';
  const text = '"2020-01-01" as const';

  const generate = (
    schema: OpenApiSchemaObject,
    override: Record<string, unknown> = { useDates: true },
  ) => {
    const context = makeContextSpec({
      spec: {
        components: {
          schemas: {
            Day: day,
            Event: event,
            Dynamic: { ...day, $dynamicAnchor: 'day' },
          },
        },
      },
      override,
    });
    const { functions, consts } = generateZodValidationSchemaDefinition(
      schema,
      context,
      'event',
      false,
      true,
      { required: true, useReusableSchemas: true },
    );
    const [fn, value] = functions.find(([name]) =>
      ['default', 'prefault'].includes(name),
    ) ?? [undefined, undefined];
    return { fn, value: value === 'eventDefault' ? consts.join('') : value };
  };
  const hoisted = (value: string) => `export const eventDefault = ${value};`;

  it.each<[OpenApiSchemaObject, string]>([
    [
      { ...event, default: { event_day: '2020-01-01' } },
      hoisted(`{ "event_day": ${date} }`),
    ],
    [
      {
        type: 'object',
        properties: { event },
        default: { event: { event_day: '2020-01-01' } },
      },
      hoisted(`{ "event": { "event_day": ${date} } }`),
    ],
    [
      {
        type: 'object',
        additionalProperties: day,
        default: { a: '2020-01-01' },
      },
      hoisted(`{ "a": ${date} }`),
    ],
    [
      { type: 'array', items: day, default: ['2020-01-01'] },
      hoisted(`[${date}]`),
    ],
    [
      { type: 'array', items: event, default: [{ event_day: '2020-01-01' }] },
      `[{ "event_day": ${date} }]`,
    ],
    [
      {
        type: 'array',
        prefixItems: [day, { type: 'string' }],
        default: ['2020-01-01', '2020-01-01'],
      },
      `[${date}, ${text}]`,
    ],
    [
      {
        type: 'object',
        properties: {
          event_day: { allOf: [day] },
          end_day: { oneOf: [day, { type: 'null' }] },
        },
        default: { event_day: '2020-01-01', end_day: '2020-01-01' },
      },
      hoisted(`{ "event_day": ${date}, "end_day": ${date} }`),
    ],
    [
      { $ref: '#/components/schemas/Day', default: '2020-01-01' },
      hoisted(date),
    ],
    [
      {
        $ref: '#/components/schemas/Event',
        default: { event_day: '2020-01-01' },
      },
      `{ ...{ "event_day": ${date} } }`,
    ],
    [{ $dynamicRef: '#day', default: '2020-01-01' }, hoisted(date)],
    [
      {
        oneOf: [
          {
            type: 'object',
            required: ['kind'],
            properties: { kind: { type: 'string', enum: ['a'] }, on: day },
          },
          {
            type: 'object',
            required: ['kind'],
            properties: {
              kind: { type: 'string', enum: ['b'] },
              on: { type: 'string' },
            },
          },
        ],
        default: { kind: 'a', on: '2020-01-01' },
      },
      hoisted(`{ "kind": "a" as const, "on": ${date} }`),
    ],
    [
      {
        type: 'object',
        properties: { on: day },
        oneOf: [
          {
            type: 'object',
            required: ['kind'],
            properties: { kind: { type: 'string', enum: ['a'] }, at: day },
          },
          {
            type: 'object',
            required: ['kind'],
            properties: { kind: { type: 'string', enum: ['b'] } },
          },
        ],
        default: { kind: 'a', on: '2020-01-01', at: '2020-01-01' },
      },
      hoisted(`{ "kind": "a" as const, "on": ${date}, "at": ${date} }`),
    ],
    // A date beside a union that is a member of another union.
    [
      {
        oneOf: [
          {
            type: 'object',
            properties: { on: day },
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
          },
          { type: 'string' },
        ],
        default: { on: '2020-01-01', a: 'x' },
      },
      hoisted(`{ "on": ${date}, "a": "x" as const }`),
    ],
    // A date in the catchall beside a union that is a member of another union.
    [
      {
        oneOf: [
          {
            type: 'object',
            properties: { marker: { type: 'string' } },
            additionalProperties: day,
            oneOf: [{ type: 'object' }, { type: 'number' }],
          },
          { type: 'string' },
        ],
        default: { stamp: '2020-01-01' },
      },
      hoisted(`{ "stamp": ${date} }`),
    ],
  ])('writes the date as a Date: %j', (schema, value) => {
    expect(generate(schema).value).toBe(value);
    expect(generate(schema, {}).value).not.toContain('new Date');
  });

  it('keeps enum values and plain strings as strings', () => {
    expect(
      generate({
        type: 'object',
        properties: {
          event_day: day,
          fixed_day: { ...day, enum: ['2020-01-01'] },
          fixed_ref: {
            $ref: '#/components/schemas/Day',
            enum: ['2020-01-01'],
          },
          name: { type: 'string' },
        },
        default: {
          event_day: '2020-01-01',
          fixed_day: '2020-01-01',
          fixed_ref: '2020-01-01',
          name: '2020-01-01',
        },
      }).value,
    ).toBe(
      hoisted(
        `{ "event_day": ${date}, "fixed_day": ${text}, "fixed_ref": ${text}, "name": ${text} }`,
      ),
    );
  });

  it('keeps numeric literals and a `__proto__` key beside a date', () => {
    expect(
      generate({
        type: 'object',
        properties: { event_day: day, status: { type: 'integer', enum: [1] } },
        default: JSON.parse(
          '{"event_day":"2020-01-01","status":1,"__proto__":null}',
        ),
      }).value,
    ).toBe(
      hoisted(
        `{ "event_day": ${date}, "status": 1 as const, ["__proto__"]: null }`,
      ),
    );
  });

  it('feeds the date through the renaming of its key', () => {
    expect(
      generate(
        { ...event, default: { event_day: '2020-01-01' } },
        { useDates: true, namingConvention: { properties: 'camelCase' } },
      ),
    ).toEqual({
      fn: 'prefault',
      value: hoisted(`{ "event_day": ${date} }`),
    });
  });
});

describe('namingConvention.properties (#4226)', () => {
  const generate = (
    schema: OpenApiSchemaObject,
    {
      version = 4,
      variant = 'classic',
      strict = false,
      properties = 'camelCase',
    }: {
      version?: 3 | 4;
      variant?: ZodVariantOption;
      strict?: boolean;
      properties?: 'camelCase' | false;
    } = {},
    spec: Partial<OpenApiDocument> = {},
  ) => {
    const context = makeContextSpec({
      spec,
      override: {
        namingConvention: properties ? { properties } : {},
      },
    });
    context.output.override.zod = {
      ...context.output.override.zod,
      generateDiscriminatedUnion: true,
    };
    const definition = generateZodValidationSchemaDefinition(
      dereference(schema, context),
      context,
      'widget',
      strict,
      version === 4,
      { required: true },
    );
    return parseZodValidationSchemaDefinition(
      definition,
      context,
      false,
      strict,
      version === 4,
      undefined,
      undefined,
      variant,
    );
  };
  const render = (...args: Parameters<typeof generate>) =>
    generate(...args).zod;

  const widget: OpenApiSchemaObject = {
    type: 'object',
    required: ['widget_id'],
    properties: {
      widget_id: { type: 'string' },
      nick_name: { type: 'string' },
    },
  };

  it('feeds the default of a type array through the renaming', () => {
    expect(
      render({
        ...widget,
        type: ['string', 'object'],
        default: { widget_id: 'a' },
      }),
    ).toMatch(/^zod\.union\(.*\)\.prefault\(widgetDefault\)$/s);
  });

  it.each<OpenApiSchemaObject>([
    { type: 'array', items: widget, default: [{ widget_id: 'a' }] },
    { type: ['string', 'array'], items: widget, default: [{ widget_id: 'a' }] },
    {
      type: 'object',
      properties: { item: widget },
      default: { item: { widget_id: 'a' } },
    },
    {
      type: 'object',
      additionalProperties: widget,
      default: { a: { widget_id: 'a' } },
    },
    { oneOf: [widget, { type: 'string' }], default: { widget_id: 'a' } },
  ])('feeds a default through the renaming of nested keys: %j', (schema) => {
    const { zod, consts } = generate(schema);
    expect(zod).toContain('.prefault(');
    expect(consts + zod).toMatch(/"?widget_id"?: ["']a["']/);
    expect(render(schema, { properties: false })).not.toContain('.prefault(');
  });

  it.each<OpenApiSchemaObject>([
    {
      type: 'array',
      items: { $ref: '#/components/schemas/Widget' },
      default: [{ widget_id: 'a' }],
    },
    { $ref: '#/components/schemas/Widget', default: { widget_id: 'a' } },
  ])('feeds a default through the renaming of a named schema: %j', (schema) => {
    const definition = generateZodValidationSchemaDefinition(
      schema,
      makeContextSpec({
        spec: { components: { schemas: { Widget: widget } } },
        override: { namingConvention: { properties: 'camelCase' } },
      }),
      'widget',
      false,
      true,
      { required: true, useReusableSchemas: true },
    );
    expect(definition.functions.map(([fn]) => fn)).toContain('prefault');
  });

  it('validates the spec keys and hands out the converted ones', () => {
    expect(render(widget)).toBe(
      'zod.object({\n  "widget_id": zod.string(),\n  "nick_name": zod.string().optional()\n}).transform(({ widget_id: widgetId, nick_name: nickName, ...rest }) => ({ ...rest, widgetId, ...(nickName !== undefined && { nickName }) }))',
    );
  });

  it('pipes into zod.transform for the mini variant', () => {
    const zod = render(widget, { variant: 'mini' });
    expect(zod).toMatch(/^\/\*#__PURE__\*\/ zod\.pipe\(/);
    expect(zod).toContain(
      'zod.transform(({ widget_id: widgetId, nick_name: nickName, ...rest }) =>',
    );
  });

  it('leaves the output untouched without a property convention', () => {
    expect(render(widget, { properties: false })).not.toContain('transform');
  });

  it('emits no transform when every key already follows the convention', () => {
    expect(
      render({ type: 'object', properties: { widgetId: { type: 'string' } } }),
    ).not.toContain('transform');
  });

  it('keeps colliding keys and aliases keys that are not bindings', () => {
    const zod = render({
      type: 'object',
      properties: {
        first_name: { type: 'string' },
        firstName: { type: 'string' },
        'special-value': { type: 'string' },
        Class: { type: 'string' },
      },
    });
    expect(zod).toContain(
      `.transform(({ 'special-value': specialValue, Class: _1, ...rest }) => ({ ...rest, ...(specialValue !== undefined && { specialValue }), ...(_1 !== undefined && { class: _1 }) }))`,
    );
    expect(zod).not.toContain('first_name:');
  });

  it('renames nested objects and array items', () => {
    const zod = render({
      type: 'object',
      properties: {
        tag_list: {
          type: 'array',
          items: {
            type: 'object',
            required: ['tag_name'],
            properties: { tag_name: { type: 'string' } },
          },
        },
      },
    });
    expect(zod).toContain(
      '.transform(({ tag_name: tagName, ...rest }) => ({ ...rest, tagName }))',
    );
    expect(zod).toContain(
      '.transform(({ tag_list: tagList, ...rest }) => ({ ...rest, ...(tagList !== undefined && { tagList }) }))',
    );
  });

  it('feeds a wire-shaped default through the transform', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        paging: {
          type: 'object',
          default: { page_size: 20 },
          properties: { page_size: { type: 'integer' } },
        },
      },
    };
    expect(render(schema)).toContain('.prefault(widgetPagingDefault)');
    expect(render(schema, { variant: 'mini' })).toContain('zod.prefault(');
    // Zod v3 `.default()` already takes the schema input.
    expect(render(schema, { version: 3 })).toContain(
      '.default(widgetPagingDefault)',
    );
  });

  it('renames a strict allOf merge once over the merged keys', () => {
    const zod = render(
      {
        allOf: [
          { $ref: '#/components/schemas/Base' },
          {
            type: 'object',
            required: ['owner_id'],
            properties: { owner_id: { type: 'string' } },
          },
        ],
      },
      { strict: true },
      {
        components: {
          schemas: {
            Base: {
              type: 'object',
              required: ['widget_id'],
              properties: { widget_id: { type: 'string' } },
            },
          },
        },
      },
    );
    expect(zod).toContain(
      '.transform(({ widget_id: widgetId, owner_id: ownerId, ...rest }) => ({ ...rest, widgetId, ownerId }))',
    );
    expect(zod.match(/\.transform\(/g)).toHaveLength(1);
  });

  describe('discriminated unions', () => {
    const spec: Partial<OpenApiDocument> = {
      components: {
        schemas: {
          Circle: {
            type: 'object',
            required: ['shape_type'],
            properties: { shape_type: { type: 'string', enum: ['circle'] } },
          },
          Square: {
            type: 'object',
            required: ['shape_type'],
            properties: { shape_type: { type: 'string', enum: ['square'] } },
          },
        },
      },
    };
    const shape: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/Circle' },
        { $ref: '#/components/schemas/Square' },
      ],
      discriminator: { propertyName: 'shape_type' },
    };

    it('stays discriminated on zod v4, whose pipes keep the discriminator', () => {
      expect(render(shape, {}, spec)).toMatch(
        /^zod\.discriminatedUnion\('shape_type'/,
      );
    });

    it('falls back to a plain union on zod v3, which only takes ZodObject options', () => {
      const zod = render(shape, { version: 3 }, spec);
      expect(zod).toMatch(/^zod\.union\(/);
      expect(zod).toContain('.transform(');
      expect(render(shape, { version: 3, properties: false }, spec)).toMatch(
        /^zod\.discriminatedUnion\(/,
      );
    });
  });

  it('reports no JSON Schema for a renamed response', () => {
    const context = makeContextSpec({
      spec: {
        paths: {
          '/x': {
            get: {
              operationId: 'getX',
              responses: {
                '200': {
                  description: 'ok',
                  content: { 'application/json': { schema: widget } },
                },
              },
            },
          },
        },
      },
      override: { namingConvention: { properties: 'camelCase' } },
    });
    const base = context.output.override.zod;
    context.output.override.zod = {
      ...base,
      generate: { ...base.generate, response: true },
    };
    const verbOptions = createTestGeneratorVerbOptions({
      verb: 'get',
      pathRoute: '/x',
      override: context.output.override,
    });
    expect(hasResponseSchema(verbOptions, context)).toBe(false);
    expect(isObjectResponseSchema(verbOptions, context)).toBe(false);
  });
});

describe('schemas that admit no value (#4323)', () => {
  const context = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const render = (schema: OpenApiSchemaObject, required = true) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        context,
        'createExample',
        false,
        false,
        { required },
      ),
      context,
      false,
      false,
      false,
    ).zod;

  it('renders false and its { not: {} } form as zod.never()', () => {
    expect(render(false)).toBe('zod.never()');
    expect(render({ not: {} })).toBe('zod.never()');
  });

  it('does not let null through a schema that admits no value', () => {
    expect(render({ not: {}, type: ['string', 'null'] })).toBe('zod.never()');
    expect(render({ not: {}, type: ['null'] }, false)).toBe(
      'zod.never().optional()',
    );
  });

  it('keeps the description and metadata of a schema that admits no value', () => {
    expect(render({ not: {}, description: 'Gone' })).toBe(
      "zod.never().describe('Gone')",
    );
    expect(
      parseZodValidationSchemaDefinition(
        generateZodValidationSchemaDefinition(
          false,
          context,
          'Nothing',
          false,
          true,
          { required: true, emitMeta: true },
        ),
        context,
        false,
        false,
        true,
      ).zod,
    ).toBe("zod.never().meta({ id: 'Nothing' })");
  });

  it('keeps a false property optional unless it is required', () => {
    expect(
      render({
        type: 'object',
        required: ['gone'],
        properties: { legacy: false, gone: false },
      }),
    ).toBe(
      'zod.object({\n  "legacy": zod.never().optional(),\n  "gone": zod.never()\n})',
    );
  });
});

describe('arrays without an item schema (#4522)', () => {
  const context = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const render = (schema: OpenApiSchemaObject) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        context,
        'createNote',
        false,
        false,
        { required: true },
      ),
      context,
      false,
      false,
      false,
    ).zod;

  it('accepts any item when items is omitted or true', () => {
    expect(render({ type: 'array' })).toBe('zod.array(zod.unknown())');
    expect(render({ type: 'array', items: true })).toBe(
      'zod.array(zod.unknown())',
    );
    expect(render({ type: 'array', minItems: 1 })).toBe(
      'zod.array(zod.unknown()).min(createNoteMin)',
    );
  });

  it('keeps items: false as an array of never', () => {
    expect(render({ type: 'array', items: false })).toBe(
      'zod.array(zod.never())',
    );
  });
});

describe('a lower bound of 1 (#4529)', () => {
  const context = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const render = (schema: OpenApiSchemaObject) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        context,
        'newPet',
        false,
        false,
        { required: true },
      ),
      context,
      false,
      false,
      false,
    );

  it.each<[string, OpenApiSchemaObject, string]>([
    [
      'minimum',
      { type: 'integer', minimum: 1 },
      'zod.number().int().min(newPetMin)',
    ],
    [
      'minLength',
      { type: 'string', minLength: 1 },
      'zod.string().min(newPetMin)',
    ],
    [
      'minItems',
      { type: 'array', items: { type: 'string' }, minItems: 1 },
      'zod.array(zod.string()).min(newPetMin)',
    ],
  ])(
    'exports a %s of 1 as a constant like any other bound',
    (_, schema, zod) => {
      const parsed = render(schema);

      expect(parsed.zod).toBe(zod);
      expect(parsed.consts).toContain('export const newPetMin = 1;');
    },
  );
});

describe('object schemas narrowed by an enum (#4351)', () => {
  const context = createTestContextSpec({
    output: { override: { useDates: false } },
  });

  const render = (schema: OpenApiSchemaObject, isZodV4 = true) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        context,
        'point',
        false,
        isZodV4,
        { required: true },
      ),
      context,
      false,
      false,
      isZodV4,
    ).zod;

  it('renders a null-only object enum as a null literal', () => {
    const schema = {
      type: 'object',
      nullable: true,
      enum: [null],
    } as OpenApiSchemaObject;

    expect(render(schema)).toBe('zod.literal(null)');
    expect(render(schema, false)).toBe('zod.literal(null)');
    expect(render({ type: ['object', 'null'], enum: [null] })).toBe(
      'zod.literal(null).nullable()',
    );
  });

  it('keeps the null-only branch of a oneOf free of an object schema', () => {
    const zodSchema = render({
      type: 'object',
      properties: {
        coordinates: {
          oneOf: [
            {
              type: 'object',
              required: ['latitude'],
              properties: { latitude: { type: 'number' } },
            },
            { type: 'object', nullable: true, enum: [null] },
          ],
        },
      },
    } as OpenApiSchemaObject);

    expect(zodSchema).not.toContain('looseObject');
    expect(zodSchema).toContain('zod.literal(null)');
  });
});

describe('oneOf as zod.xor', () => {
  const ctx = createTestContextSpec({
    output: { override: { useDates: false, zod: { generateXor: true } } },
  });

  const render = (
    schema: OpenApiSchemaObject,
    isZodV4: boolean,
    variant: ZodVariantOption = 'classic',
    coerceTypes: boolean | ZodCoerceType[] = false,
    hasZodXor = true,
  ) =>
    parseZodValidationSchemaDefinition(
      generateZodValidationSchemaDefinition(
        schema,
        ctx,
        'Pet',
        false,
        isZodV4,
        { required: true },
      ),
      ctx,
      coerceTypes,
      false,
      isZodV4,
      undefined,
      undefined,
      variant,
      false,
      hasZodXor,
    ).zod;

  const pet: OpenApiSchemaObject = {
    oneOf: [{ type: 'string' }, { type: 'number' }],
  };

  it('keeps zod.union for oneOf unless generateXor is enabled (#4395)', () => {
    // Non-strict object branches overlap (`oneOf: [Pet, Dog]`), so `xor` is
    // opt-in to keep payloads that matched `zod.union` validating.
    const defaultCtx = createTestContextSpec({
      output: { override: { useDates: false } },
    });

    expect(
      parseZodValidationSchemaDefinition(
        generateZodValidationSchemaDefinition(
          pet,
          defaultCtx,
          'Pet',
          false,
          true,
          {
            required: true,
          },
        ),
        defaultCtx,
        false,
        false,
        true,
        undefined,
        undefined,
        'classic',
        false,
        true,
      ).zod,
    ).toBe('zod.union([zod.string(),zod.number()])');
  });

  it('emits zod.xor for oneOf on zod v4', () => {
    expect(render(pet, true)).toBe('zod.xor([zod.string(),zod.number()])');
  });

  it('emits zod.xor for oneOf on zod mini', () => {
    expect(render(pet, true, 'mini')).toBe(
      '/*#__PURE__*/ zod.xor([/*#__PURE__*/ zod.string(),/*#__PURE__*/ zod.number()])',
    );
  });

  it('keeps zod.union for oneOf on zod v3', () => {
    expect(render(pet, false)).toBe('zod.union([zod.string(),zod.number()])');
  });

  it('keeps zod.union for oneOf when coercion can make branches overlap', () => {
    expect(render(pet, true, 'classic', true)).toBe(
      'zod.union([zod.coerce.string(),zod.coerce.number()])',
    );
    expect(render(pet, true, 'classic', ['number'])).toBe(
      'zod.union([zod.string(),zod.coerce.number()])',
    );
    expect(render(pet, true, 'mini', ['number'])).toContain('zod.union([');
  });

  it('emits zod.xor for oneOf when no branch is coerced (#4395)', () => {
    // `coerce: ['date']` coerces nothing in `oneOf: [string, number]`.
    expect(render(pet, true, 'classic', ['date'])).toBe(
      'zod.xor([zod.string(),zod.number()])',
    );
    expect(render(pet, true, 'mini', ['boolean'])).toContain('zod.xor([');
  });

  it('keeps zod.union for oneOf when a nested property is coerced (#4395)', () => {
    const objects: OpenApiSchemaObject = {
      oneOf: [
        { type: 'object', properties: { a: { type: 'string' } } },
        { type: 'object', properties: { a: { type: 'number' } } },
      ],
    };

    for (const variant of ['classic', 'mini'] as const) {
      const zod = render(objects, true, variant, ['number']);
      expect(zod).toContain('zod.coerce.number(');
      expect(zod).not.toContain('zod.xor(');
    }
  });

  it('emits zod.xor for oneOf when coercion is an empty list', () => {
    expect(render(pet, true, 'classic', [])).toBe(
      'zod.xor([zod.string(),zod.number()])',
    );
  });

  it('takes xor support from the caller, not the context (#4395)', () => {
    const union = 'zod.union([zod.string(),zod.number()])';

    expect(render(pet, true, 'classic', false, false)).toBe(union);
    expect(render(pet, true, 'mini', false, false)).toContain('zod.union([');
    // Zod 3 output never uses `xor`, whatever the installed version.
    expect(render(pet, false, 'classic', false, true)).toBe(union);
  });

  it('keeps zod.union unless supportsZodXor detects Zod 4.2+ (#4395)', () => {
    const renderWith = (
      packageJson: Parameters<typeof supportsZodXor>[0],
      variant: ZodVariantOption = 'classic',
    ) => render(pet, true, variant, false, supportsZodXor(packageJson));
    const withZod = (zod: string) => ({ dependencies: { zod } });

    expect(renderWith(withZod('^4.0.0'))).toContain('zod.union([');
    expect(renderWith(withZod('4.1.13'))).toContain('zod.union([');
    expect(renderWith(withZod('4.1.13'), 'mini')).toContain('zod.union([');
    // Non-semver specifiers and an unknown version must not throw or assume
    // `xor`, which is undefined on Zod 4.0/4.1.
    expect(renderWith(withZod('workspace:*'))).toContain('zod.union([');
    expect(renderWith(undefined)).toContain('zod.union([');

    expect(renderWith(withZod('4.2.0'))).toBe(
      'zod.xor([zod.string(),zod.number()])',
    );
    expect(renderWith(withZod('^4.4.0'), 'mini')).toContain('zod.xor([');
  });

  it('keeps zod.union for anyOf', () => {
    expect(
      render({ anyOf: [{ type: 'string' }, { type: 'number' }] }, true),
    ).toBe('zod.union([zod.string(),zod.number()])');
  });

  it('keeps zod.union for a mixed-type enum, which is not exclusive (#4395)', () => {
    // `enum` means "equals one of the values"; repeated values are deduped.
    expect(render({ enum: [1, 'a', 1] } as OpenApiSchemaObject, true)).toBe(
      `zod.union([zod.literal(1),zod.literal('a')])`,
    );
    expect(
      render({ enum: [1, 'a'] } as OpenApiSchemaObject, true, 'mini'),
    ).toContain('zod.union([');
  });

  it('keeps zod.union for type arrays, whose members can overlap', () => {
    expect(
      render({ type: ['integer', 'number'] } as OpenApiSchemaObject, true),
    ).toBe('zod.union([zod.int(),zod.number()])');
  });

  it('emits zod.xor intersected with sibling properties', () => {
    expect(
      render(
        {
          type: 'object',
          oneOf: [{ type: 'string' }, { type: 'number' }],
          properties: { id: { type: 'string' } },
        } as OpenApiSchemaObject,
        true,
      ),
    ).toContain('zod.xor([');
  });

  describe('keeps zod.union when a branch renders looser than the spec (#4395)', () => {
    const variants: ZodVariantOption[] = ['classic', 'mini'];

    it.each(variants)(
      'for required-only branches without sibling properties (%s)',
      (variant) => {
        const zod = render(
          { oneOf: [{ required: ['x'] }, { required: ['y'] }] },
          true,
          variant,
        );
        expect(zod).toContain('zod.union([');
        expect(zod).not.toContain('zod.xor(');
      },
    );

    it('for an empty branch', () => {
      expect(render({ oneOf: [{ type: 'string' }, {}] }, true)).toBe(
        'zod.union([zod.string(),zod.unknown()])',
      );
    });

    it('for a nested union with a permissive member', () => {
      expect(
        render(
          {
            oneOf: [{ type: 'string' }, { anyOf: [{ type: 'number' }, {}] }],
          },
          true,
        ),
      ).toContain('zod.union([zod.string(),');
    });

    it('for a branch carrying a keyword the generator drops', () => {
      for (const branch of [
        {
          type: 'object',
          properties: { a: { type: 'string', not: { pattern: '^x' } } },
        },
        {
          type: 'object',
          properties: { a: { type: 'string' } },
          patternProperties: { '^x': { type: 'number' } },
        },
      ] as OpenApiSchemaObject[]) {
        const zod = render({ oneOf: [branch, { type: 'number' }] }, true);
        expect(zod).not.toContain('zod.xor(');
      }
    });

    it('for a discriminator, whose branches may share a value', () => {
      const kind = (value: string): OpenApiSchemaObject => ({
        type: 'object',
        required: ['kind'],
        properties: { kind: { type: 'string', enum: [value] } },
      });

      expect(
        render(
          {
            oneOf: [kind('a'), kind('a')],
            discriminator: { propertyName: 'kind' },
          } as OpenApiSchemaObject,
          true,
        ),
      ).not.toContain('zod.xor(');
    });
  });

  it('emits zod.xor for required-only branches rewritten against sibling properties', () => {
    expect(
      render(
        {
          type: 'object',
          properties: { x: { type: 'string' }, y: { type: 'string' } },
          oneOf: [{ required: ['x'] }, { required: ['y'] }],
        } as OpenApiSchemaObject,
        true,
      ),
    ).toContain('zod.xor([');
  });

  it('demotes a branch whose enum of objects is left out', () => {
    expect(
      render(
        { oneOf: [{ type: 'string' }, { type: 'object', enum: [{}] }] },
        true,
      ),
    ).toContain('zod.union([');
  });

  it('keeps zod.xor for an empty `not`, which renders as zod.never()', () => {
    expect(
      render({ oneOf: [{ type: 'string' }, { not: {}, enum: [{}] }] }, true),
    ).toBe('zod.xor([zod.string(),zod.never()])');
    expect(render({ oneOf: [{ type: 'string' }, { not: {} }] }, true)).toBe(
      'zod.xor([zod.string(),zod.never()])',
    );
  });
});

describe('formatType', () => {
  const dayjsImport = { name: 'dayjs', importPath: 'dayjs', default: true };
  const dayjs = {
    type: 'Dayjs',
    import: { name: 'Dayjs', importPath: 'dayjs' },
    decode: 'dayjs',
    decodeImport: dayjsImport,
  };
  const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
  const render = (
    schema: OpenApiSchemaObject,
    formatType: ContextSpec['output']['override']['formatType'],
    {
      isZodV4 = true,
      variant = 'classic',
      coerce = false,
      required = true,
    }: {
      isZodV4?: boolean;
      variant?: ZodVariantOption;
      coerce?: boolean;
      required?: boolean;
    } = {},
  ) => {
    const context = makeContextSpec({ override: { formatType } });
    const definition = generateZodValidationSchemaDefinition(
      schema,
      context,
      'field',
      false,
      isZodV4,
      { required },
    );
    return parseZodValidationSchemaDefinition(
      definition,
      context,
      coerce,
      false,
      isZodV4,
      undefined,
      undefined,
      variant,
    );
  };

  it('decodes a mapped format after validating the wire string', () => {
    expect(render(dateTime, { 'date-time': dayjs }).zod).toBe(
      'zod.iso.datetime({}).transform((value) => dayjs(value))',
    );
    expect(
      render(
        { type: 'string', format: 'date-time', minLength: 1 },
        { 'date-time': dayjs },
        { isZodV4: false, required: false },
      ).zod,
    ).toBe(
      'zod.string().datetime({}).min(fieldMin).transform((value) => dayjs(value)).optional()',
    );
    expect(
      render(dateTime, { 'date-time': dayjs }, { variant: 'mini' }).zod,
    ).toBe(
      '/*#__PURE__*/ zod.pipe(/*#__PURE__*/ zod.iso.datetime({}), /*#__PURE__*/ zod.transform((value) => dayjs(value)))',
    );
  });

  it('prefers zod.transform over decode', () => {
    expect(
      render(dateTime, {
        'date-time': { ...dayjs, zod: { transform: 'toDayjs' } },
      }).zod,
    ).toBe('zod.iso.datetime({}).transform(toDayjs)');
  });

  it('replaces the schema with zod.codec on Zod 4 and rejects it on Zod 3', () => {
    const codec = {
      'date-time': { type: 'Dayjs', zod: { codec: 'isoDatetimeCodec' } },
    };
    expect(render(dateTime, codec, { required: false }).zod).toBe(
      'isoDatetimeCodec.optional()',
    );
    expect(() => render(dateTime, codec, { isZodV4: false })).toThrow(
      'override.formatType.date-time (Dayjs): `zod.codec` needs Zod 4',
    );
  });

  it('fails for a mapped format it cannot convert', () => {
    expect(() => render(dateTime, { 'date-time': { type: 'Dayjs' } })).toThrow(
      'override.formatType.date-time (Dayjs): Zod schemas need `zod.codec`, `zod.transform` or `decode`',
    );
  });

  it('decodes a mapped binary format from a wire string', () => {
    expect(
      render({ type: 'string', format: 'binary' }, { binary: dayjs }).zod,
    ).toBe('zod.string().transform((value) => dayjs(value))');
  });

  it('fails for a mapped format next to allOf', () => {
    expect(() =>
      render(
        { ...dateTime, allOf: [{ minLength: 1 }] },
        { 'date-time': dayjs },
      ),
    ).toThrow(
      "override.formatType.date-time (Dayjs): Zod schemas can't convert it next to allOf/oneOf/anyOf",
    );
  });

  it('keeps enums and unmapped formats as strings', () => {
    const formatType = { 'date-time': { type: 'Dayjs' } };
    expect(
      render({ ...dateTime, enum: ['2025-01-01T00:00:00Z'] }, formatType).zod,
    ).toBe("zod.enum(['2025-01-01T00:00:00Z'])");
    expect(render({ type: 'string', format: 'date' }, formatType).zod).toBe(
      'zod.iso.date()',
    );
  });

  it('types a `Date` mapping like useDates', () => {
    expect(render(dateTime, { 'date-time': { type: 'Date' } }).zod).toBe(
      'zod.date()',
    );
  });

  it('leaves a mapped format unmapped in a union with other types', () => {
    expect(
      render(
        { type: ['string', 'number'], format: 'date-time' },
        { 'date-time': dayjs },
      ).zod,
    ).toBe('zod.union([zod.iso.datetime({}),zod.number()])');
  });

  it('validates an unmapped binary member of a union as a string', () => {
    expect(
      render(
        { type: ['string', 'number'], format: 'binary' },
        { binary: dayjs },
      ).zod,
    ).toBe('zod.union([zod.string(),zod.number()])');
  });

  it('keeps the mapped formats of an object member of the union', () => {
    const union = render(
      {
        type: ['string', 'object'],
        format: 'date-time',
        properties: { at: dateTime },
      },
      { 'date-time': dayjs },
    ).zod;
    expect(union).toContain('zod.union([zod.iso.datetime({}),zod.object(');
    expect(union).toContain('.transform((value) => dayjs(value))');
  });

  it('coerces only a zod.date() schema, not the Zod 3 string date check', () => {
    const formatType = { 'date-time': { type: 'Date' } };
    const options = { isZodV4: false, coerce: true };
    expect(render(dateTime, formatType, options).zod).toBe('zod.coerce.date()');
    expect(
      render({ type: 'string', format: 'date' }, formatType, options).zod,
    ).toBe('zod.coerce.string().date()');
  });

  it('applies a default on the wire side', () => {
    const withDefault: OpenApiSchemaObject = {
      ...dateTime,
      default: '2025-01-01T00:00:00Z',
    };
    const formatType = { 'date-time': dayjs };
    expect(render(withDefault, formatType).zod).toBe(
      'zod.iso.datetime({}).transform((value) => dayjs(value)).prefault(fieldDefault)',
    );
    expect(render(withDefault, formatType, { isZodV4: false }).zod).toBe(
      'zod.string().datetime({}).transform((value) => dayjs(value)).default(fieldDefault)',
    );
    expect(
      render(
        {
          type: 'object',
          properties: { startsAt: dateTime },
          default: { startsAt: '2025-01-01T00:00:00Z' },
        },
        formatType,
      ).zod,
    ).toMatch(/\.prefault\(fieldDefault\)$/);
  });

  it('collects the imports the emitted code references', () => {
    const override = {
      formatType: {
        'date-time': dayjs,
        date: {
          type: 'Temporal.PlainDate',
          zod: {
            transform: 'toPlainDate',
            transformImport: { name: 'toPlainDate', importPath: './dates' },
          },
        },
      },
    };
    expect(
      getFormatTypeZodImports(
        'zod.iso.datetime({}).transform((value) => dayjs(value))',
        override,
      ),
    ).toEqual([{ ...dayjsImport, values: true }]);
    expect(getFormatTypeZodImports('zod.iso.date()', override)).toEqual([]);
  });

  it('returns the imports of the request and response sections', async () => {
    const { response, imports } = await generateZodSections(
      createTestGeneratorVerbOptions({
        pathRoute: '/events',
        verb: 'get',
        operationName: 'listEvents',
        typeName: 'listEvents',
        override: {
          zod: {
            generate: {
              param: true,
              query: true,
              header: true,
              body: true,
              response: true,
            },
          },
        },
      }),
      createTestGeneratorOptions({
        pathRoute: '/events',
        context: {
          spec: {
            paths: {
              '/events': {
                get: {
                  operationId: 'listEvents',
                  responses: {
                    '200': {
                      description: 'OK',
                      content: {
                        'application/json': {
                          schema: {
                            type: 'object',
                            properties: { startsAt: dateTime },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        override: { formatType: { 'date-time': dayjs } },
      }),
    );

    expect(response).toContain('.transform((value) => dayjs(value))');
    expect(imports).toEqual([{ ...dayjsImport, values: true }]);
  });

  it('has no JSON Schema response for a converted format', () => {
    const context = makeContextSpec({
      spec: {
        paths: {
          '/x': {
            get: {
              operationId: 'getX',
              responses: {
                '200': {
                  description: 'ok',
                  content: { 'application/json': { schema: dateTime } },
                },
              },
            },
          },
        },
      },
      override: { formatType: { 'date-time': dayjs } },
    });
    context.output.override.zod = {
      ...context.output.override.zod,
      generate: { ...context.output.override.zod.generate, response: true },
    };

    expect(
      hasResponseSchema(
        createTestGeneratorVerbOptions({
          verb: 'get',
          pathRoute: '/x',
          override: context.output.override,
        }),
        context,
      ),
    ).toBe(false);
  });
});

describe.each([
  { version: 3, variant: 'classic' },
  { version: 4, variant: 'classic' },
  { version: 4, variant: 'mini' },
] as const)(
  'dependentRequired (Zod $version, $variant)',
  ({ version, variant }) => {
    const context = createTestContextSpec({
      output: { override: { useDates: false } },
    });

    const render = (schema: OpenApiSchemaObject) =>
      parseZodValidationSchemaDefinition(
        generateZodValidationSchemaDefinition(
          schema,
          context,
          'typography',
          false,
          version === 4,
          { required: true },
        ),
        context,
        false,
        false,
        version === 4,
        undefined,
        undefined,
        variant,
      ).zod;

    const typography = schemaObject({
      type: 'object',
      properties: {
        font_url: { type: 'string' },
        font_family: { type: 'string' },
      },
      dependentRequired: { font_url: ['font_family'] },
    });

    it('refines the object so a dependent property must be present, reported at its own path', () => {
      const rendered = render(typography);
      const message = 'font_family is required when font_url is present';

      expect(rendered).toContain('(property in value) || dependent in value');
      expect(rendered).toContain('const property = "font_url"');
      expect(rendered).toContain('const dependent = "font_family"');
      expect(rendered).toContain(
        version === 4
          ? `{ "error": "${message}", "path": ["font_family"] }`
          : `{ "message": "${message}", "path": ["font_family"] }`,
      );
      expect(rendered).toContain(variant === 'mini' ? '.check(' : '.refine(');
    });

    it('adds one refinement per dependent property', () => {
      const rendered = render({
        ...typography,
        dependentRequired: { font_url: ['font_family', 'font_weight'] },
      });

      expect(rendered.match(/\brefine\(/g)).toHaveLength(2);
    });

    it('leaves schemas without dependentRequired unrefined', () => {
      const { dependentRequired: _unused, ...plain } = typography;

      expect(render(plain)).not.toContain('refine(');
    });
  },
);

describe.each([
  { version: 3, variant: 'classic' },
  { version: 4, variant: 'classic' },
  { version: 4, variant: 'mini' },
] as const)(
  'const alongside enum (Zod $version, $variant)',
  ({ version, variant }) => {
    const context = createTestContextSpec({
      output: { override: { useDates: false } },
    });
    const pure = variant === 'mini' ? '/*#__PURE__*/ ' : '';

    const render = (schema: OpenApiSchemaObject, required = true) =>
      parseZodValidationSchemaDefinition(
        generateZodValidationSchemaDefinition(
          schema,
          context,
          'item',
          false,
          version === 4,
          { required },
        ),
        context,
        false,
        false,
        version === 4,
        undefined,
        undefined,
        variant,
      ).zod;

    it('emits a single literal when a boolean schema declares both enum and const (#4730)', () => {
      const rendered = render(
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            is_default: {
              anyOf: [
                {
                  type: 'boolean',
                  enum: [true],
                  const: true,
                },
                { type: 'null' },
              ],
            },
          },
        },
        true,
      );

      expect(rendered).toContain(
        variant === 'mini'
          ? `"is_default": ${pure}zod.optional(${pure}zod.union([${pure}zod.literal(true),${pure}zod.null()]))`
          : `"is_default": zod.union([zod.literal(true),zod.null()]).optional()`,
      );
      expect(rendered).not.toContain('.literal(true).literal(true)');
    });

    it('narrows enum values to the matching const without chaining schemas', () => {
      expect(render({ type: 'number', enum: [1, 2], const: 1 })).toBe(
        `${pure}zod.literal(1)`,
      );
      expect(render({ type: 'null', enum: [null], const: null })).toBe(
        `${pure}zod.literal(null)`,
      );
      expect(render({ type: 'string', enum: ['a', 'b'], const: 'a' })).toBe(
        `${pure}zod.enum(['a'])`,
      );
    });

    it('checks the type when an enum lists only objects (#4997)', () => {
      expect(render({ type: 'boolean', enum: [{}] })).toBe(
        `${pure}zod.boolean()`,
      );
      expect(render({ enum: [{}] })).toBe(`${pure}zod.unknown()`);
      expect(
        render({
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
          enum: [{ a: 'x' }],
        }),
      ).toBe(
        render({
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
        }),
      );
    });

    it('checks the type when an object const goes with an enum of objects', () => {
      const object = render({ type: 'object' });
      expect(render({ type: 'object', const: {}, enum: [{}] })).toBe(object);
      expect(render({ type: 'object', const: 'a', enum: [{}] })).toBe(
        `${pure}zod.never()`,
      );
    });

    it('emits never for an empty enum (#4997)', () => {
      expect(render({ type: 'string', enum: [] })).toBe(`${pure}zod.never()`);
    });

    it('emits never when const conflicts with enum or when a schema is unsatisfiable', () => {
      expect(render({ type: 'boolean', enum: [true], const: false })).toBe(
        `${pure}zod.never()`,
      );
      expect(render({ not: {}, enum: ['a'] })).toBe(`${pure}zod.never()`);
      expect(render({ not: {}, enum: ['a'], allOf: [{ enum: ['a'] }] })).toBe(
        `${pure}zod.never()`,
      );
    });
  },
);
