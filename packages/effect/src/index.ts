/* oxlint-disable unicorn/no-array-reduce */

import {
  assertSafeNumericConstraint,
  camel,
  type ClientBuilder,
  type ClientGeneratorsBuilder,
  type ContextSpec,
  type DereferenceOptions,
  findCustomFormatType,
  type GeneratorDependency,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getCustomFormatType,
  getEnumMembers,
  getFormatTypeError,
  getFormDataFieldFileType,
  getNumberWord,
  getPatternSource,
  getReferencedFormatTypeImports,
  getRef,
  getRequiredKeys,
  getUnionMemberContext,
  isBoolean,
  isDateFormatType,
  isNumber,
  isObject,
  isSchemaNullable,
  isString,
  jsStringEscape,
  jsStringLiteralEscape,
  type NormalizedOverrideOutput,
  type OpenApiParameterObject,
  type OpenApiPathItemObject,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiResponseObject,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiSchemaObject,
  type OutputHttpClient,
  type PackageJson,
  pascal,
  resolveIsEffectV4,
  resolveRef,
  toObjectSchema,
  safeNumericConstraint,
  stringify,
  toJsLiteral,
  isOctetStreamContentType,
} from '@orval/core';
import {
  allocateConstName,
  dereference as coreDereference,
  dereferenceWithPolicy,
  type RefPolicy,
  unique,
} from '@orval/core';

import { logger, reporter, startRun, warnOnce } from './logger';
import { createRefPolicy, createRootRefPolicy } from './ref-policy';
import {
  admitsNull,
  allOfMembersOf,
  collectRefNames,
  fieldsOf,
  generateRefDefinition,
  hasAssertions,
  getComponentNames,
  getReservedNames,
  isIdentifierPath,
  isReusableSchemasEnabled,
  isSchemasOutput,
  isDefinition,
  isUnconstrained,
  withoutNestedChecks,
  membersOf,
  overlappingKeys,
} from './refs';
import { assertNoNameClash, seedConstNameRegistry } from './reusable-schemas';

export { generateEffectSchemasInline } from './schemas-inline';
export { generateEffectSchemasModule } from './schemas-module';

const effectImport = (name: string, alias?: string) => ({
  default: false,
  name,
  syntheticDefaultImport: false,
  namespaceImport: false,
  values: true,
  ...(alias ? { alias } : {}),
});

const EFFECT_DEPENDENCIES: GeneratorDependency[] = [
  { exports: [effectImport('Schema', 'S')], dependency: 'effect' },
];

const EFFECT_WITH_EFFECT_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [effectImport('Schema', 'S'), effectImport('Effect')],
    dependency: 'effect',
  },
];

// Effect 4 defaults are decoding effects (`Effect.succeed`), so a file that
// has one also imports `Effect`. Every parameter is optional so callers that
// pass none keep the Effect 3 import.
export const getEffectDependencies = (
  _hasGlobalMutator?: boolean,
  _hasParamsSerializerOptions?: boolean,
  _packageJson?: PackageJson,
  _httpClient?: OutputHttpClient,
  _hasTagsMutator?: boolean,
  _override?: NormalizedOverrideOutput,
  implementation?: string,
): GeneratorDependency[] =>
  implementation?.includes('Effect.succeed(')
    ? EFFECT_WITH_EFFECT_DEPENDENCIES
    : EFFECT_DEPENDENCIES;

const possibleSchemaTypes = new Set([
  'integer',
  'number',
  'string',
  'boolean',
  'object',
  'null',
  'array',
]);

type ResolvedEffectType =
  | string
  | {
      multiType: string[];
    };

const resolveEffectType = (schema: OpenApiSchemaObject): ResolvedEffectType => {
  if (typeof schema !== 'object') {
    return schema ? 'unknown' : 'never';
  }

  const schemaTypeValue = schema.type;

  if (Array.isArray(schemaTypeValue)) {
    const nonNullTypes = schemaTypeValue
      .filter((t) => t !== 'null' && possibleSchemaTypes.has(t))
      .map((t) => (t === 'integer' ? 'number' : t));

    if (nonNullTypes.length > 1) {
      return { multiType: nonNullTypes };
    }

    if (nonNullTypes.length === 0 && schemaTypeValue.includes('null')) {
      return 'null';
    }

    const type = nonNullTypes[0];

    if (type === 'array' && 'prefixItems' in schema) {
      return 'tuple';
    }

    return type;
  }

  const type = isString(schemaTypeValue) ? schemaTypeValue : undefined;

  if (type === undefined && 'const' in schema && schema.const === null) {
    return 'null';
  }

  if (schema.type === 'array' && 'prefixItems' in schema) {
    return 'tuple';
  }

  switch (type) {
    case 'integer': {
      return 'number';
    }
    default: {
      return type ?? 'unknown';
    }
  }
};

// A condition on `value` that a merge applies to its result.
interface Condition {
  // Whether it reads keys of `value`, which only an object has.
  keys: boolean;
  // `arrays` is set where `value` can be an array, which has no keys to require.
  code: (arrays: boolean) => string;
  declarations: string[];
  // Whether it is an OR of functions that each read `value` on their own.
  or?: boolean;
}

// The argument of a 'check' function.
interface Check {
  keys: boolean;
  code: (isEffectV4: boolean) => string;
  declaration?: string;
  // The keyword of an assertion.
  assertion?: string;
}

export interface EffectValidationSchemaDefinition {
  functions: [string, unknown][];
  consts: string[];
  // A `oneOf` or `anyOf` that only requires or asserts, rendered beside an
  // `allOf`.
  sideUnion?: boolean;
}

const minAndMaxTypes = new Set(['number', 'string', 'array']);

const isTuple = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  resolveEffectType(schema) === 'tuple' &&
  Array.isArray(schema.prefixItems) &&
  schema.prefixItems.length > 0;

// Whether a tuple can have items after its `prefixItems`.
const isOpenTuple = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  isTuple(schema) &&
  !!schema.items &&
  (schema.maxItems === undefined ||
    schema.maxItems > (schema.prefixItems as unknown[]).length);

// An escape that means a code point or a property only with the `u` flag.
const UNICODE_ESCAPE = /(^|[^\\])(?:\\\\)*\\[pPu]\{/;

const isRegExp = (pattern: string, flags: string): boolean => {
  try {
    new RegExp(pattern, flags);
    return true;
  } catch {
    return false;
  }
};

// `integer` alone, as `number` also admits fractions.
const isInteger = ({ type }: OpenApiNonBooleanSchemaObject): boolean =>
  type === 'integer' ||
  (Array.isArray(type) && type.includes('integer') && !type.includes('number'));

const removeReadOnlyProperties = (
  schema: OpenApiSchemaObject,
): OpenApiNonBooleanSchemaObject => {
  if (typeof schema !== 'object') {
    return toObjectSchema(schema);
  }

  if (schema.properties && isObject(schema.properties)) {
    const filteredProperties: Record<string, OpenApiSchemaObject> = {};

    for (const [key, value] of Object.entries(schema.properties)) {
      if (isObject(value) && 'readOnly' in value && value.readOnly) {
        continue;
      }
      filteredProperties[key] = value;
    }

    return {
      ...(schema as Record<string, unknown>),
      properties: filteredProperties,
    };
  }
  if (schema.items && isObject(schema.items) && 'properties' in schema.items) {
    return {
      ...(schema as Record<string, unknown>),
      items: removeReadOnlyProperties(schema.items as OpenApiSchemaObject),
    };
  }
  return schema;
};

// A keyword that holds a list. Any other value, such as `null`, says nothing.
const listOf = <T>(value: T[] | undefined): T[] =>
  Array.isArray(value) ? value : [];

const compositionOf = ({
  allOf,
  oneOf,
  anyOf,
}: OpenApiNonBooleanSchemaObject) => ({
  allOf: listOf(allOf),
  oneOf: listOf(oneOf),
  anyOf: listOf(anyOf),
});

// Reads what a schema says once per object: the members of nested compositions
// are asked again at every level above them.
const memoized = <T>(
  read: (schema: OpenApiSchemaObject | OpenApiReferenceObject) => T,
) => {
  const known = new WeakMap<object, T>();
  return (schema: OpenApiSchemaObject | OpenApiReferenceObject): T => {
    if (!isObject(schema)) return read(schema);
    let found = known.get(schema);
    if (found === undefined) {
      found = read(schema);
      known.set(schema, found);
    }
    return found;
  };
};

// Keys required by the schema and by its nested allOf members. A oneOf or anyOf
// branch only constrains its own variant, so it adds none. An invalid `required`
// fails the generation where the keys are rendered, not where `read` only
// decides what to check.
const requiredKeysOf = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  name: string,
  read = getRequiredKeys,
): string[] =>
  isObject(schema) && !('$ref' in schema)
    ? [
        ...(read(schema as OpenApiSchemaObject, name) as string[]),
        ...compositionOf(schema as OpenApiNonBooleanSchemaObject).allOf.flatMap(
          (member, index) =>
            requiredKeysOf(member, `${name}.allOf[${index}]`, read),
        ),
      ]
    : [];

const listedKeysOf = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  name: string,
): string[] =>
  requiredKeysOf(schema, name, (node) =>
    listOf((node as OpenApiNonBooleanSchemaObject).required),
  );

// The assertions that a schema without a type renders no check for.
const UNTYPED_ASSERTIONS = [
  'items',
  'uniqueItems',
  'contains',
  'minProperties',
  'maxProperties',
  'patternProperties',
  'propertyNames',
  'dependentRequired',
  'not',
];

// The assertions a merge checks, by the test that passes a value of another
// type and the comparison that follows it.
const BOUNDS = [
  ['minLength', "typeof value !== 'string'", 'value.length >='],
  ['maxLength', "typeof value !== 'string'", 'value.length <='],
  ['minimum', "typeof value !== 'number'", 'value >='],
  ['maximum', "typeof value !== 'number'", 'value <='],
  ['exclusiveMinimum', "typeof value !== 'number'", 'value >'],
  ['exclusiveMaximum', "typeof value !== 'number'", 'value <'],
  ['minItems', '!Array.isArray(value)', 'value.length >='],
  ['maxItems', '!Array.isArray(value)', 'value.length <='],
] as const;

const CHECKED_ASSERTIONS: string[] = [
  'pattern',
  'multipleOf',
  ...BOUNDS.map(([key]) => key),
];

const compositionMembersOf = (schema: OpenApiNonBooleanSchemaObject) => {
  const { allOf, oneOf, anyOf } = compositionOf(schema);
  return [...allOf, ...oneOf, ...anyOf];
};

const isUntyped = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  schema.type === undefined && schema.enum === undefined;

// Whether no check can be built from the value of a checked keyword.
const isMalformed = (key: string, value: unknown): boolean => {
  if (key === 'pattern') return !isString(value);
  if (!(isNumber(value) && Number.isFinite(value))) return true;
  return key === 'multipleOf' && value <= 0;
};

// The assertions of a merge that no check covers. With `unchecked`, none is.
const droppedAssertionReader = (unchecked: boolean) => {
  const read = memoized((schema): string[] => {
    if (!isObject(schema)) return [];
    const node = schema as OpenApiNonBooleanSchemaObject;
    return unique([
      ...(isUntyped(node)
        ? [...CHECKED_ASSERTIONS, ...UNTYPED_ASSERTIONS].filter(
            (key) =>
              key in node &&
              (unchecked ||
                !CHECKED_ASSERTIONS.includes(key) ||
                isMalformed(key, (node as Record<string, unknown>)[key])),
          )
        : []),
      // A number or boolean const renders as its literal.
      ...(unchecked && isUntyped(node) && isString(node.const)
        ? ['const']
        : []),
      ...compositionMembersOf(node).flatMap(read),
    ]);
  });
  return read;
};
const allAssertionsOf = droppedAssertionReader(true);
const uncheckedAssertionsOf = droppedAssertionReader(false);

// Whether a string schema decodes to a `File`. A URL-encoded body holds strings
// only.
const isFileString = (
  schema: OpenApiNonBooleanSchemaObject,
  urlEncoded: boolean,
): boolean =>
  !urlEncoded &&
  (schema.format === 'binary' ||
    (isOctetStreamContentType(schema.contentMediaType) &&
      !schema.contentEncoding));

// Whether a string schema decodes to something else, which a check on the
// result would read in place of the string.
const isConverted = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  urlEncoded: boolean,
): boolean =>
  [schema.type].flat().includes('string') &&
  !schema.enum &&
  (isFileString(schema, urlEncoded) ||
    isDateFormatType(schema.format, context.output.override) ||
    !!getCustomFormatType(schema, context.output.override));

// A walk of a composition through its references. What it finds is kept per
// object, unless it met a reference: the answer then depends on where the walk
// came from.
const composedWalk = <S>(
  read: (
    node: OpenApiNonBooleanSchemaObject,
    context: ContextSpec,
    visit: (member: OpenApiSchemaObject | OpenApiReferenceObject) => boolean,
  ) => boolean,
  enter: (seen: Map<string, S>, ref: string, walk: () => boolean) => boolean,
) => {
  const byContext = new WeakMap<ContextSpec, WeakMap<object, boolean>>();
  return (
    schema: OpenApiSchemaObject | OpenApiReferenceObject,
    context: ContextSpec,
  ): boolean => {
    const known = byContext.get(context) ?? new WeakMap<object, boolean>();
    byContext.set(context, known);
    const seen = new Map<string, S>();
    let references = 0;
    const visit = (
      member: OpenApiSchemaObject | OpenApiReferenceObject,
    ): boolean => {
      if (!isObject(member)) return false;
      const ref = getRef(member);
      if (ref !== undefined) {
        references++;
        return enter(seen, ref, () => {
          const target = resolveRef(member as OpenApiReferenceObject, context);
          return visit(target.schema as OpenApiSchemaObject);
        });
      }
      let found = known.get(member);
      if (found === undefined) {
        const before = references;
        found = read(member as OpenApiNonBooleanSchemaObject, context, visit);
        if (references === before) known.set(member, found);
      }
      return found;
    };
    return visit(schema);
  };
};

// Whether a schema of a composition decodes to something else.
const convertedWalk = (urlEncoded: boolean) =>
  composedWalk<true>(
    (node, context, visit) =>
      isConverted(node, context, urlEncoded) ||
      compositionMembersOf(node).some((member) => visit(member)),
    (seen, ref, walk) => {
      if (seen.has(ref)) return false;
      seen.set(ref, true);
      return walk();
    },
  );
const hasConverted = convertedWalk(false);
const hasConvertedUrlEncoded = convertedWalk(true);

// Whether every instance of the schema is an object, or `null`.
const mustBeObject = composedWalk<boolean>(
  (node, _, visit) => {
    if (node.type !== undefined) {
      return [node.type]
        .flat()
        .every((type) => type === 'object' || type === 'null');
    }
    const { allOf, oneOf, anyOf } = compositionOf(node);
    return (
      allOf.some(visit) ||
      [oneOf, anyOf].some((union) => union.length > 0 && union.every(visit))
    );
  },
  (seen, ref, walk) => {
    const known = seen.get(ref);
    if (known !== undefined) return known;
    // A reference back to itself adds nothing.
    seen.set(ref, false);
    const result = walk();
    seen.set(ref, result);
    return result;
  },
);

// Which assertions a merge checks: all of them, only a string const when it is
// always an object, or none when a member decodes to another type.
type CheckedAssertions = 'all' | 'const' | 'none';

const checkedAssertionsOf = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  urlEncoded: boolean,
): CheckedAssertions => {
  const converted = urlEncoded ? hasConvertedUrlEncoded : hasConverted;
  if (converted(schema, context)) return 'none';
  return mustBeObject(schema, context) ? 'const' : 'all';
};

const declaredKeysOf = memoized((schema): string[] => {
  if (!isObject(schema)) return [];
  const node = schema as OpenApiNonBooleanSchemaObject;
  return unique([
    ...Object.keys(node.properties ?? {}),
    ...compositionMembersOf(node).flatMap(declaredKeysOf),
  ]);
});

// OpenAPI requires a readOnly property in responses only and a writeOnly one
// in requests only. The generator does not know which side it renders, so a
// key required elsewhere in the allOf is not forced onto such a property.
const directionalKeysOf = memoized((schema): string[] => {
  if (!isObject(schema) || '$ref' in schema) return [];
  const { properties } = schema as OpenApiNonBooleanSchemaObject;
  return unique([
    ...Object.entries(properties ?? {}).flatMap(([key, property]) =>
      isObject(property) &&
      ((property as OpenApiNonBooleanSchemaObject).readOnly ||
        (property as OpenApiNonBooleanSchemaObject).writeOnly)
        ? [key]
        : [],
    ),
    ...compositionMembersOf(schema as OpenApiNonBooleanSchemaObject).flatMap(
      directionalKeysOf,
    ),
  ]);
});

const exceptKeys = (
  keys: ReadonlySet<string> | undefined,
  excluded: readonly string[],
): ReadonlySet<string> | undefined =>
  keys && new Set([...keys].filter((key) => !excluded.includes(key)));

// The keys declared in every variant: not by a oneOf or anyOf branch.
const sharedKeysOf = memoized((schema): string[] => {
  if (!isObject(schema)) return [];
  const node = schema as OpenApiNonBooleanSchemaObject;
  return unique([
    ...Object.keys(node.properties ?? {}),
    ...compositionOf(node).allOf.flatMap(sharedKeysOf),
  ]);
});

// Whether a schema renders nothing that `isUnconstrained` would not ignore.
const rendersNothing = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean => {
  if (!isObject(schema)) return schema !== false;
  const node = schema as OpenApiNonBooleanSchemaObject;
  return (
    !('$ref' in node) &&
    node.type === undefined &&
    node.enum === undefined &&
    !(node.const === null || isNumber(node.const) || isBoolean(node.const)) &&
    Object.keys(node.properties ?? {}).length === 0 &&
    !node.additionalProperties &&
    compositionMembersOf(node).every(rendersNothing)
  );
};

// The RegExp a pattern stands for. In the schemas module `\p{...}` takes the
// `u` flag, and a pattern that does not compile is skipped.
const regExpOf = (
  matches: string,
  isSchemasModule: boolean,
): string | undefined => {
  const pattern = getPatternSource(matches);
  // `\p{...}` is a Unicode property only with the `u` flag.
  const unicode = isSchemasModule && UNICODE_ESCAPE.test(pattern);

  if (isSchemasModule && !isRegExp(pattern, unicode ? 'u' : '')) {
    // A pattern that does not compile would throw when the module loads,
    // and fail every schema in it.
    warnOnce(`Skipping pattern that is not a JavaScript RegExp: ${pattern}`);
    return;
  }
  return `new RegExp('${jsStringLiteralEscape(pattern)}'${unicode ? ", 'u'" : ''})`;
};

// The checks of the assertions of a schema without a type. Each one passes a
// value of another type.
const assertionChecksOf = (
  schema: OpenApiNonBooleanSchemaObject,
  regExpName: string,
  checked: CheckedAssertions,
): Check[] => {
  if (checked === 'none') return [];
  const check = (
    assertion: string,
    code: Check['code'],
    declaration?: string,
  ): Check => ({ keys: false, code, declaration, assertion });
  // `Object.is` keeps TypeScript from reading the filter as a type guard.
  const checks = isString(schema.const)
    ? [
        check(
          'const',
          () =>
            `Object.is(value, '${jsStringLiteralEscape(String(schema.const))}')`,
        ),
      ]
    : [];
  if (checked === 'const') return checks;

  // A malformed value is left out, and the merge warns about it.
  const usable = (key: string): boolean =>
    key in schema &&
    !isMalformed(key, (schema as Record<string, unknown>)[key]);

  for (const [key, otherType, comparison] of BOUNDS) {
    if (!usable(key)) continue;
    const bound = assertSafeNumericConstraint(schema[key], key);
    checks.push(check(key, () => `${otherType} || ${comparison} ${bound}`));
  }
  if (usable('multipleOf')) {
    const divisor = assertSafeNumericConstraint(
      schema.multipleOf,
      'multipleOf',
    );
    checks.push(
      check(
        'multipleOf',
        (isEffectV4) =>
          `typeof value !== 'number' || S.is(S.Number.${isEffectV4 ? `check(S.isMultipleOf(${divisor}))` : `pipe(S.multipleOf(${divisor}))`})(value)`,
      ),
    );
  }
  const regexp = usable('pattern')
    ? regExpOf(schema.pattern as string, true)
    : undefined;
  if (regexp) {
    checks.push(
      check(
        'pattern',
        () => `typeof value !== 'string' || ${regExpName}.test(value)`,
        `export const ${regExpName} = ${regexp};\n`,
      ),
    );
  }
  return checks;
};

const isNullableType = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  // A null-only type already renders `S.Null`; `S.NullOr` around it is redundant.
  resolveEffectType(schema) !== 'null' &&
  Array.isArray(schema.type) &&
  schema.type.includes('null');

// Whether the schema renders as the literal of its number or boolean const.
// `NaN` and `Infinity` have no literal, so they keep the plain type.
const rendersConstLiteral = (
  schema: OpenApiNonBooleanSchemaObject,
): boolean => {
  const type = resolveEffectType(schema);
  return (
    !(schema.allOf || schema.oneOf || schema.anyOf) &&
    type !== 'tuple' &&
    type !== 'array' &&
    type !== 'string' &&
    Object.keys(schema.properties ?? {}).length === 0 &&
    !(type === 'object' && schema.additionalProperties === undefined) &&
    !schema.additionalProperties &&
    !schema.enum &&
    'const' in schema &&
    ((isNumber(schema.const) && Number.isFinite(schema.const)) ||
      isBoolean(schema.const))
  );
};

// Whether decoding fills in the default of a missing value. A kept ref and a
// union of types render without it. A literal accepts the const alone, so a
// default that differs from it could never decode, nor would it compile.
const keepsDefault = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): boolean =>
  schema.default !== undefined &&
  !generateRefDefinition(schema, context, false) &&
  !isObject(resolveEffectType(schema)) &&
  (!rendersConstLiteral(schema) ||
    schema.default === schema.const ||
    (isNullableType(schema) && schema.default === null));

const defaultedKeys = new WeakMap<ContextSpec, WeakMap<object, string[]>>();
const defaultedKeysOf = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): string[] => {
  if (!isObject(schema)) return [];
  const known = defaultedKeys.get(context) ?? new WeakMap<object, string[]>();
  defaultedKeys.set(context, known);
  let found = known.get(schema);
  if (!found) {
    const node = schema as OpenApiNonBooleanSchemaObject;
    found = unique([
      ...Object.entries(node.properties ?? {}).flatMap(([key, property]) =>
        isObject(property) &&
        keepsDefault(property as OpenApiNonBooleanSchemaObject, context)
          ? [key]
          : [],
      ),
      ...compositionMembersOf(node).flatMap((member) =>
        defaultedKeysOf(member, context),
      ),
    ]);
    known.set(schema, found);
  }
  return found;
};

// What the members of a merge know about its keys.
interface MergedKeys {
  declared: ReadonlySet<string>;
  defaulted: ReadonlySet<string>;
  // Keys that every instance has, or that may be left out of one direction.
  exempt: ReadonlySet<string>;
  unchecked: Set<string>;
  assertions: CheckedAssertions;
}

// The keywords of the assertions a definition checks.
const assertionsIn = ({
  functions,
}: EffectValidationSchemaDefinition): string[] =>
  functions.flatMap(([fn, arg]) => {
    if (fn === 'check') {
      const { assertion } = arg as Check;
      return assertion ? [assertion] : [];
    }
    return fn === 'allOf' || fn === 'oneOf' || fn === 'anyOf'
      ? membersOf(arg).flatMap(assertionsIn)
      : [];
  });

// A branch that requires a key it does not declare gets no check from its
// struct, so the branches of such a union check their required keys.
const checkBranchKeys = (
  branches: (OpenApiSchemaObject | OpenApiReferenceObject)[],
  definitions: EffectValidationSchemaDefinition[],
  name: string,
  { declared, defaulted, exempt, unchecked }: MergedKeys,
): EffectValidationSchemaDefinition[] => {
  const keys = branches.map((branch) => {
    const own = new Set(sharedKeysOf(branch));
    const required = listedKeysOf(branch, name).filter(
      (key) => !exempt.has(key),
    );
    return {
      undeclared: required.filter((key) => !own.has(key)),
      checkable: required.filter(
        (key) => declared.has(key) && !defaulted.has(key),
      ),
    };
  });
  // A union that matches anything checks nothing, so neither do the unions
  // nested in its branches.
  const matchesAnything = definitions.map(isUnconstrained);
  const unchecking = () =>
    definitions.map((definition, index) =>
      rendersNothing(branches[index])
        ? withoutNestedChecks(definition)
        : definition,
    );
  if (
    keys.some(
      ({ undeclared }, index) =>
        undeclared.length === 0 && matchesAnything[index],
    )
  ) {
    return unchecking();
  }
  if (keys.every(({ undeclared }) => undeclared.length === 0)) {
    return definitions;
  }
  const open = keys.some(
    ({ checkable }, index) => checkable.length === 0 && matchesAnything[index],
  );
  for (const { undeclared, checkable } of keys) {
    for (const key of undeclared) {
      if (open || !checkable.includes(key)) unchecked.add(`required "${key}"`);
    }
  }
  if (open) {
    // The union could match something else, so its assertions go unchecked too.
    for (const [index, branch] of branches.entries()) {
      if (!rendersNothing(branch)) continue;
      for (const assertion of assertionsIn(definitions[index])) {
        unchecked.add(`"${assertion}"`);
      }
    }
    return unchecking();
  }
  return definitions.map((definition, index) => {
    const { checkable } = keys[index];
    if (checkable.length === 0) return definition;
    const check = checkable
      .map((key) => `${JSON.stringify(key)} in value`)
      .join(' && ');
    return {
      ...definition,
      functions: [
        ...definition.functions,
        ['check', { keys: true, code: () => check } satisfies Check],
      ],
    };
  });
};

const requireField = (
  field: EffectValidationSchemaDefinition,
): EffectValidationSchemaDefinition => ({
  ...field,
  functions: field.functions.flatMap(([fn, arg]): [string, unknown][] => {
    if (fn === 'optional') return [];
    if (fn === 'nullish') return [['nullable', arg]];
    return [[fn, arg]];
  }),
});

const requireFields = (
  definition: EffectValidationSchemaDefinition,
  keys: ReadonlySet<string> | undefined,
): EffectValidationSchemaDefinition => {
  if (!keys?.size) return definition;
  return {
    ...definition,
    functions: definition.functions.map(([fn, arg]): [string, unknown] => {
      if (fn === 'object' || fn === 'strictObject' || fn === 'looseObject') {
        return [
          fn,
          Object.fromEntries(
            Object.entries(
              arg as Record<string, EffectValidationSchemaDefinition>,
            ).map(([key, field]) => [
              key,
              keys.has(key) ? requireField(field) : field,
            ]),
          ),
        ];
      }
      if (fn === 'allOf' || fn === 'oneOf' || fn === 'anyOf') {
        return [
          fn,
          (arg as EffectValidationSchemaDefinition[]).map((member) =>
            requireFields(member, keys),
          ),
        ];
      }
      return [fn, arg];
    }),
  };
};

export const generateEffectValidationSchemaDefinition = (
  schemaInput: OpenApiSchemaObject | undefined,
  context: ContextSpec,
  name: string,
  strict: boolean,
  rules?: {
    required?: boolean;
    propertyOverrides?: Record<string, EffectValidationSchemaDefinition>;
    constNameRegistry?: Record<string, number>;
    /**
     * Set for `application/x-www-form-urlencoded` bodies, which serialize via
     * `URLSearchParams` (strings only), so binary fields stay `string` at any
     * depth instead of becoming `File`.
     */
    urlEncoded?: boolean;
    // Set for the members of an allOf merge, which warns for all of them.
    merged?: boolean;
    // Set for the schemas that are merged into a struct.
    mergedKeys?: MergedKeys;
  },
): EffectValidationSchemaDefinition => {
  if (schemaInput == null || typeof schemaInput !== 'object') {
    const functions: [string, unknown][] =
      schemaInput === true
        ? [['unknown', undefined]]
        : schemaInput === false
          ? [['never', undefined]]
          : [];
    if (functions.length > 0 && !rules?.required) {
      functions.push(['optional', undefined]);
    }
    return { functions, consts: [] };
  }

  const schema: OpenApiNonBooleanSchemaObject = schemaInput;

  const keptRef = generateRefDefinition(
    schema,
    context,
    rules?.required ?? false,
  );
  if (keptRef) return keptRef;

  const consts: string[] = [];
  const constNameRegistry =
    rules?.constNameRegistry ??
    (isReusableSchemasEnabled(context) ? seedConstNameRegistry(context) : {});
  const urlEncoded = rules?.urlEncoded ?? false;
  const constsCounter = isNumber(constNameRegistry[name])
    ? constNameRegistry[name] + 1
    : 0;

  const constsCounterValue = constsCounter
    ? pascal(getNumberWord(constsCounter))
    : '';

  constNameRegistry[name] = constsCounter;

  const functions: [string, unknown][] = [];
  const type = resolveEffectType(schema);
  const required = rules?.required ?? false;
  const nullable = isNullableType(schema);
  const isList = type === 'array' || isOpenTuple(schema);
  const min =
    type === 'number'
      ? schema.minimum
      : type === 'string'
        ? schema.minLength
        : isList
          ? schema.minItems
          : undefined;
  const max =
    type === 'number'
      ? schema.maximum
      : type === 'string'
        ? schema.maxLength
        : isList
          ? schema.maxItems
          : undefined;

  // `exclusiveMinimum`/`exclusiveMaximum` are the bound itself, not a boolean
  // flag on `minimum`/`maximum`: `resolveSpec` rewrites the OpenAPI 3.0
  // boolean form before the document reaches here.
  const exclusiveMin =
    type === 'number' && 'exclusiveMinimum' in schema
      ? schema.exclusiveMinimum
      : undefined;
  const exclusiveMax =
    type === 'number' && 'exclusiveMaximum' in schema
      ? schema.exclusiveMaximum
      : undefined;

  const multipleOf = schema.multipleOf;
  const matches = schema.pattern ?? undefined;
  const hasNonArrayEnum = !!schema.enum && type !== 'array';

  let skipSwitchStatement = false;
  if (schema.allOf || schema.oneOf || schema.anyOf) {
    const composedFormatType = getCustomFormatType(
      schema,
      context.output.override,
    );
    if (composedFormatType) {
      throw getFormatTypeError(
        schema.format,
        composedFormatType,
        "Effect schemas can't convert it next to allOf/oneOf/anyOf",
      );
    }
    const separator = schema.allOf ? 'allOf' : schema.oneOf ? 'oneOf' : 'anyOf';

    const schemas = (schema.allOf ?? schema.oneOf ?? schema.anyOf) as (
      | OpenApiSchemaObject
      | OpenApiReferenceObject
    )[];

    // An instance of an allOf satisfies every member, so a key that the parent
    // or any member requires is required wherever it is declared. The keys that
    // the parent of a oneOf or anyOf requires apply to each member as well.
    const requiredKeys = new Set(
      separator === 'allOf'
        ? requiredKeysOf(schema, name)
        : listedKeysOf(schema, name),
    );

    // Only one of allOf, oneOf and anyOf is rendered. A union beside it that
    // only requires keys is merged as one more member.
    const sideUnions =
      separator === 'allOf' || schema.properties || rules?.mergedKeys
        ? [compositionOf(schema).oneOf, compositionOf(schema).anyOf].flatMap(
            (anyOf) =>
              anyOf.length > 0 &&
              anyOf !== schemas &&
              anyOf.every(rendersNothing)
                ? [{ anyOf } as OpenApiSchemaObject]
                : [],
          )
        : [];

    const isMerge =
      separator === 'allOf' &&
      schemas.length + sideUnions.length + (schema.properties ? 1 : 0) > 1;
    const inherited = rules?.mergedKeys;
    const assertions =
      inherited?.assertions ?? checkedAssertionsOf(schema, context, urlEncoded);
    if ((isMerge || schema.properties) && !rules?.merged) {
      const declared = new Set(declaredKeysOf(schema));
      const unchecked = unique([
        ...[...schemas, ...sideUnions]
          .flatMap((member) =>
            (assertions === 'none' ? allAssertionsOf : uncheckedAssertionsOf)(
              member,
            ),
          )
          .map((key) => `"${key}"`),
        ...(isMerge ? [...requiredKeys] : [])
          .filter((key) => !declared.has(key))
          .map((key) => `required "${key}"`),
      ]);
      if (unchecked.length > 0) {
        warnOnce(
          `The allOf of ${name} does not check ${unchecked.join(', ')} of its members`,
        );
      }
    }

    // A union next to `properties` is merged with them.
    const mergedKeys: MergedKeys | undefined =
      inherited || isMerge || schema.properties
        ? {
            declared: new Set([
              ...(inherited?.declared ?? []),
              ...sharedKeysOf(schema),
            ]),
            defaulted: new Set([
              ...(inherited?.defaulted ?? []),
              ...defaultedKeysOf(schema, context),
            ]),
            exempt: new Set([
              ...(inherited?.exempt ?? []),
              ...listedKeysOf(schema, name),
              ...directionalKeysOf(schema),
            ]),
            unchecked: inherited?.unchecked ?? new Set(),
            assertions,
          }
        : undefined;

    const generateMember = (
      member: OpenApiSchemaObject | OpenApiReferenceObject,
      index: number,
    ) =>
      requireFields(
        generateEffectValidationSchemaDefinition(
          member as OpenApiSchemaObject,
          context,
          `${camel(name)}${pascal(getNumberWord(index + 1))}`,
          strict,
          {
            required: true,
            constNameRegistry,
            urlEncoded,
            merged: rules?.merged || isMerge,
            mergedKeys,
          },
        ),
        exceptKeys(requiredKeys, directionalKeysOf(member)),
      );
    let baseSchemas = schemas.map(generateMember);
    const sideSchemas = sideUnions.map((side, index) => ({
      ...generateMember(side, schemas.length + index),
      sideUnion: true,
    }));

    if (mergedKeys) {
      if (separator !== 'allOf') {
        baseSchemas = checkBranchKeys(schemas, baseSchemas, name, mergedKeys);
      }
      // Only one of allOf, oneOf and anyOf is rendered.
      const { oneOf, anyOf } = compositionOf(schema);
      for (const branches of [oneOf, anyOf]) {
        if (branches === schemas) continue;
        if (branches.every(rendersNothing)) continue;
        const keys = branches.map((branch) =>
          listedKeysOf(branch, name).filter(
            (key) => !mergedKeys.exempt.has(key),
          ),
        );
        if (keys.length > 0 && keys.every((required) => required.length > 0)) {
          for (const key of keys.flat()) {
            mergedKeys.unchecked.add(`required "${key}"`);
          }
        }
      }
      if (!inherited && mergedKeys.unchecked.size > 0) {
        warnOnce(
          `The allOf of ${name} does not check ${[...mergedKeys.unchecked].join(', ')} of its members`,
        );
      }
    }

    if ((schema.allOf || schema.oneOf || schema.anyOf) && schema.properties) {
      const additionalPropertiesSchema = {
        properties: schema.properties,
        required: schema.required,
        additionalProperties: schema.additionalProperties,
        type: schema.type,
      } as OpenApiSchemaObject;

      const additionalIndex = baseSchemas.length + 1;
      const additionalPropertiesDefinition = requireFields(
        generateEffectValidationSchemaDefinition(
          additionalPropertiesSchema,
          context,
          `${camel(name)}${pascal(getNumberWord(additionalIndex))}`,
          strict,
          {
            required: true,
            constNameRegistry,
            urlEncoded,
          },
        ),
        exceptKeys(
          requiredKeys,
          directionalKeysOf({ properties: schema.properties }),
        ),
      );

      if (schema.oneOf || schema.anyOf) {
        const members: EffectValidationSchemaDefinition = {
          functions: [[separator, baseSchemas]],
          consts: [],
        };
        // The schemas module assigns the members last, so a member that
        // narrows a property of the schema (a discriminator) keeps its value.
        functions.push([
          'allOf',
          isSchemasOutput(context)
            ? [additionalPropertiesDefinition, members, ...sideSchemas]
            : [members, additionalPropertiesDefinition, ...sideSchemas],
        ]);
      } else {
        baseSchemas.push(additionalPropertiesDefinition, ...sideSchemas);
        functions.push([separator, baseSchemas]);
      }
    } else if (separator === 'allOf' || sideSchemas.length === 0) {
      functions.push([separator, [...baseSchemas, ...sideSchemas]]);
    } else {
      const members = { functions: [[separator, baseSchemas]], consts: [] };
      functions.push(['allOf', [members, ...sideSchemas]]);
    }
    skipSwitchStatement = true;
  }

  let defaultVarName: string | undefined;
  let defaultConst: string | undefined;
  if (schema.default !== undefined) {
    defaultVarName = `${name}Default${constsCounterValue}`;
    let defaultValue: string | undefined;

    if (
      schema.type === 'string' &&
      isDateFormatType(schema.format, context.output.override)
    ) {
      defaultValue = `new Date(${JSON.stringify(schema.default)})`;
    } else if (isObject(schema.default) || Array.isArray(schema.default)) {
      const toLiteral = (value: unknown): string | undefined => {
        if (isString(value)) {
          return `${JSON.stringify(value)} as const`;
        }
        if (Array.isArray(value)) {
          return `[${value.map((item) => toLiteral(item)).join(', ')}]`;
        }
        if (isObject(value)) {
          const entries = Object.entries(value)
            .map(([key, entry]) => {
              const literal = toLiteral(entry);
              // A plain `__proto__` key sets the prototype; a computed one
              // keeps it as a property.
              const safeKey =
                key === '__proto__' ? '["__proto__"]' : JSON.stringify(key);
              return literal === undefined
                ? undefined
                : `${safeKey}: ${literal}`;
            })
            .filter((entry): entry is string => entry !== undefined)
            .join(', ');
          return entries.length === 0 ? `{}` : `{ ${entries} }`;
        }
        // A const or enum renders as literals, which a widened `number` or
        // `boolean` is not assignable to.
        if (isBoolean(value) || (isNumber(value) && Number.isFinite(value))) {
          return `${value} as const`;
        }
        if (value === null || value === undefined || isNumber(value)) {
          return `${value}`;
        }
        return;
      };
      defaultValue = toLiteral(schema.default);
    } else {
      const rawStringified = stringify(schema.default);
      // `stringify` already escapes string leaves for the single-quoted
      // literal it emits them in. Swapping those quotes for backticks
      // (as this used to do) does NOT re-escape the content for the
      // template-literal context: a default value containing a literal
      // backtick or `${...}` re-arms live interpolation in generated
      // source. Keep the delimiter `stringify` actually escaped for.
      defaultValue = rawStringified === undefined ? 'null' : rawStringified;
    }
    if (defaultValue) {
      defaultConst = `export const ${defaultVarName} = ${defaultValue};`;
      consts.push(defaultConst);
    }
  }

  if (isObject(type) && 'multiType' in type) {
    const types = type.multiType;
    functions.push([
      'oneOf',
      types.map((t) => {
        const memberContext =
          t === 'string'
            ? getUnionMemberContext(context, schema.format)
            : context;
        return generateEffectValidationSchemaDefinition(
          {
            ...(schema as Record<string, unknown>),
            type: t === 'number' && isInteger(schema) ? 'integer' : t,
            // An unmapped `binary` format would check a `File`, not the
            // string the member is typed as.
            ...(memberContext !== context &&
              schema.format === 'binary' && { format: undefined }),
          } as OpenApiSchemaObject,
          memberContext,
          name,
          strict,
          {
            required: true,
            constNameRegistry,
            urlEncoded,
          },
        );
      }),
    ]);

    if (!required && nullable) {
      functions.push(['nullish', undefined]);
    } else if (nullable) {
      functions.push(['nullable', undefined]);
    } else if (!required) {
      functions.push(['optional', undefined]);
    }

    return { functions, consts };
  }

  if (!skipSwitchStatement) {
    switch (type) {
      case 'tuple': {
        if (schema.prefixItems) {
          const prefixItems = Array.isArray(schema.prefixItems)
            ? schema.prefixItems
            : [];

          if (prefixItems.length > 0) {
            const members = prefixItems.map((item, idx) =>
              generateEffectValidationSchemaDefinition(
                // The prefix items went through the ref policy with the
                // tuple, so dereferencing again would inline kept refs.
                isReusableSchemasEnabled(context)
                  ? item
                  : dereference(item, context),
                context,
                camel(`${name}-${idx}-item`),
                strict,
                {
                  required: true,
                  constNameRegistry,
                  urlEncoded,
                },
              ),
            );
            if (isOpenTuple(schema)) {
              // The last member is the schema of every item after the prefix.
              functions.push([
                'openTuple',
                [
                  ...members,
                  generateEffectValidationSchemaDefinition(
                    schema.items,
                    context,
                    camel(`${name}-item`),
                    strict,
                    {
                      required: true,
                      constNameRegistry,
                      urlEncoded,
                    },
                  ),
                ],
              ]);
            } else {
              functions.push(['tuple', members]);
            }
          }
        }
        break;
      }
      case 'array': {
        functions.push([
          'array',
          generateEffectValidationSchemaDefinition(
            schema.items,
            context,
            camel(`${name}-item`),
            strict,
            {
              required: true,
              constNameRegistry,
              urlEncoded,
            },
          ),
        ]);
        break;
      }
      case 'string': {
        if (schema.enum) {
          break;
        }

        const formatType = getCustomFormatType(schema, context.output.override);
        if (formatType) {
          if (!formatType.effect) {
            throw getFormatTypeError(
              schema.format,
              formatType,
              'Effect schemas need `effect.schema`',
            );
          }
          // The user schema replaces the string schema and its checks. A
          // constant names it, so a declared type can read it by `typeof`.
          const formatSchema = formatType.effect.schema;
          if (
            isReusableSchemasEnabled(context) &&
            !isIdentifierPath(formatSchema)
          ) {
            const formatName = `${name}Format${constsCounterValue}`;
            consts.push(`export const ${formatName} = ${formatSchema};`);
            functions.push(['formatSchema', formatName]);
          } else {
            functions.push(['formatSchema', formatSchema]);
          }
          break;
        }

        if (isDateFormatType(schema.format, context.output.override)) {
          functions.push(['date', undefined]);
          break;
        }

        if (isFileString(schema, urlEncoded)) {
          functions.push(['instanceof', 'File']);
          break;
        }

        if ('const' in schema) {
          functions.push(['literal', JSON.stringify(String(schema.const))]);
        } else {
          functions.push([type as string, undefined]);
        }

        if (schema.format === 'date') {
          functions.push(['dateFormat', undefined]);
          break;
        }

        if (schema.format === 'date-time') {
          functions.push(['dateTimeFormat', undefined]);
          break;
        }

        if (schema.format === 'email') {
          functions.push(['email', undefined]);
          break;
        }

        if (schema.format === 'uri') {
          functions.push(['url', undefined]);
          break;
        }

        if (schema.format === 'uuid') {
          functions.push(['uuid', undefined]);
          break;
        }

        break;
      }
      default: {
        // A number or boolean const allows that one value, like a string const.
        if (rendersConstLiteral(schema)) {
          functions.push(['literal', toJsLiteral(schema.const)]);
          break;
        }

        const hasProperties = !!schema.properties;
        const properties = schema.properties ?? {};
        const hasDefinedProperties = Object.keys(properties).length > 0;
        const hasAdditionalPropertiesSchema =
          !!schema.additionalProperties &&
          !isBoolean(schema.additionalProperties);

        const shouldUseLooseObject =
          type === 'object' &&
          !hasDefinedProperties &&
          schema.additionalProperties === undefined &&
          !hasAdditionalPropertiesSchema;

        if (hasProperties && hasDefinedProperties) {
          // Effect checks an index signature against declared keys too, so a
          // typed `additionalProperties` would reject them: any extra key is
          // left unknown.
          functions.push([
            schema.additionalProperties
              ? 'looseObject'
              : strict
                ? 'strictObject'
                : 'object',
            Object.keys(properties)
              .map((key) => ({
                [key]:
                  rules?.propertyOverrides?.[key] ??
                  generateEffectValidationSchemaDefinition(
                    properties[key] as OpenApiSchemaObject | undefined,
                    context,
                    camel(`${name}-${key}`),
                    strict,
                    {
                      required: schema.required?.includes(key),
                      constNameRegistry,
                      urlEncoded,
                    },
                  ),
              }))
              .reduce((acc, curr) => ({ ...acc, ...curr }), {}),
          ]);

          break;
        }

        if (shouldUseLooseObject) {
          functions.push(['looseObject', {}]);
          break;
        }

        if (schema.additionalProperties) {
          functions.push([
            'additionalProperties',
            generateEffectValidationSchemaDefinition(
              isBoolean(schema.additionalProperties)
                ? {}
                : (schema.additionalProperties as OpenApiSchemaObject),
              context,
              name,
              strict,
              {
                required: true,
                constNameRegistry,
                urlEncoded,
              },
            ),
          ]);

          break;
        }

        if (schema.enum) {
          break;
        }

        // A closed object without properties has no fields to declare. An empty
        // struct accepts any value but `null` and `undefined`.
        functions.push([type, type === 'object' ? {} : undefined]);
        if (type === 'number' && isInteger(schema)) {
          functions.push(['integer', undefined]);
        }

        break;
      }
    }
  }

  const hasFixedValue =
    hasNonArrayEnum ||
    functions.some(([fn]) => fn === 'literal' || fn === 'formatSchema');

  if (
    !hasFixedValue &&
    isString(type) &&
    (minAndMaxTypes.has(type) || isList)
  ) {
    // Effect 3 rejects 0 as the argument of `S.minItems` and `S.maxItems`. A
    // minimum of 0 checks nothing and a maximum of 0 is an empty array. Only
    // reusable schemas and open tuples apply this.
    const isCountBound =
      isOpenTuple(schema) ||
      (type === 'array' && isReusableSchemasEnabled(context));
    const shouldUseExclusiveMin = exclusiveMin !== undefined;
    const shouldUseExclusiveMax = exclusiveMax !== undefined;

    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (shouldUseExclusiveMin && exclusiveMin !== undefined) {
      const safeExclusiveMin = assertSafeNumericConstraint(
        exclusiveMin,
        'exclusiveMinimum',
      );
      consts.push(
        `export const ${name}ExclusiveMin${constsCounterValue} = ${safeExclusiveMin};`,
      );
      functions.push(['gt', `${name}ExclusiveMin${constsCounterValue}`]);
    }
    if (min !== undefined && !(isCountBound && min === 0)) {
      const safeMin = assertSafeNumericConstraint(min, 'minimum');
      // Export every bound, 1 included, so consumers can read any of them.
      consts.push(`export const ${name}Min${constsCounterValue} = ${safeMin};`);
      functions.push(['min', `${name}Min${constsCounterValue}`]);
    }

    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (shouldUseExclusiveMax && exclusiveMax !== undefined) {
      const safeExclusiveMax = assertSafeNumericConstraint(
        exclusiveMax,
        'exclusiveMaximum',
      );
      consts.push(
        `export const ${name}ExclusiveMax${constsCounterValue} = ${safeExclusiveMax};`,
      );
      functions.push(['lt', `${name}ExclusiveMax${constsCounterValue}`]);
    }
    if (max !== undefined) {
      const safeMax = assertSafeNumericConstraint(max, 'maximum');
      if (isCountBound && safeMax === 0) {
        functions.push(['empty', undefined]);
      } else {
        consts.push(
          `export const ${name}Max${constsCounterValue} = ${safeMax};`,
        );
        functions.push(['max', `${name}Max${constsCounterValue}`]);
      }
    }

    if (multipleOf !== undefined) {
      const safeMultipleOf = assertSafeNumericConstraint(
        multipleOf,
        'multipleOf',
      );
      consts.push(
        `export const ${name}MultipleOf${constsCounterValue} = ${safeMultipleOf.toString()};`,
      );
      functions.push(['multipleOf', `${name}MultipleOf${constsCounterValue}`]);
    }
    if (
      exclusiveMin !== undefined ||
      min !== undefined ||
      exclusiveMax !== undefined ||
      multipleOf !== undefined ||
      max !== undefined
    ) {
      consts.push(`\n`);
    }
  }

  if (matches && !hasFixedValue && type === 'string') {
    const regexp = regExpOf(matches, isSchemasOutput(context));
    if (regexp) {
      consts.push(
        `export const ${name}RegExp${constsCounterValue} = ${regexp};\n`,
      );
      functions.push(['regex', `${name}RegExp${constsCounterValue}`]);
    }
  }

  if (rules?.mergedKeys && isUntyped(schema)) {
    for (const check of assertionChecksOf(
      schema,
      `${name}RegExp${constsCounterValue}`,
      rules.mergedKeys.assertions,
    )) {
      functions.push(['check', check]);
    }
  }

  if (schema.enum && type !== 'array') {
    // `getEnumMembers` dedupes and drops non-primitive members: the document is
    // untrusted, and an array or object member would otherwise be spliced raw
    // into `S.Literal(...)` (GHSA-f96w-763g-hg7v).
    const uniqueEnumValues = getEnumMembers(schema).map(
      (member) => member.value,
    );

    if (uniqueEnumValues.every((value) => isString(value))) {
      functions.push([
        'enum',
        `[${uniqueEnumValues.map((value) => `'${jsStringLiteralEscape(value)}'`).join(', ')}]`,
      ]);
    } else {
      functions.push([
        'oneOf',
        uniqueEnumValues.map((value) => ({
          functions: [
            [
              'literal',
              // `null` stays raw so Effect 4 can render it as `S.Null`.
              value === null ? null : toJsLiteral(value),
            ],
          ],
          consts: [],
        })),
      ]);
    }
  }

  // A `null` default does not type-check on an allOf that rejects `null`.
  const hasKeptDefault =
    keepsDefault(schema, context) &&
    !(
      schema.default === null &&
      !nullable &&
      functions.some(([fn]) => fn === 'allOf') &&
      !admitsNull({ functions, consts })
    );
  if (!hasKeptDefault && defaultConst !== undefined) {
    consts.splice(consts.indexOf(defaultConst), 1);
  }

  if (!required && nullable) {
    functions.push(['nullish', undefined]);
  } else if (nullable) {
    functions.push(['nullable', undefined]);
  } else if (!required && !hasKeptDefault) {
    functions.push(['optional', undefined]);
  }

  if (hasKeptDefault) {
    // The spec default is wire-shaped: one that holds a mapped format is
    // decoded through the schema instead of being taken as the decoded value.
    functions.push([
      findCustomFormatType(schema, context) ? 'encodedDefault' : 'default',
      defaultVarName,
    ]);
  }

  if (schema.description) {
    functions.push(['describe', `'${jsStringEscape(schema.description)}'`]);
  }

  return { functions, consts: unique(consts) };
};

/**
 * Categorize a function name so the parser can decide how to render it
 * (constructor base, pipe filter, or schema wrapper).
 */
const CONSTRUCTORS = new Set([
  'never',
  'string',
  'number',
  'boolean',
  'null',
  'unknown',
  'any',
  'array',
  'tuple',
  'openTuple',
  'object',
  'strictObject',
  'looseObject',
  'additionalProperties',
  'literal',
  'enum',
  'oneOf',
  'anyOf',
  'allOf',
  'instanceof',
  'fileOrString',
  'date',
  'formatSchema',
  'ref',
]);

const FILTERS = new Set([
  'min',
  'max',
  'empty',
  'gt',
  'lt',
  'integer',
  'check',
  'multipleOf',
  'regex',
  'email',
  'uuid',
  'url',
  'dateFormat',
  'dateTimeFormat',
]);

/**
 * Renders a single filter for a `.pipe(...)` (Effect 3) or `.check(...)`
 * (Effect 4) group, choosing the right Effect Schema function based on the
 * base type (string/number/array).
 */
const renderFilter = (
  fn: string,
  arg: string,
  baseType: 'string' | 'number' | 'array' | 'unknown',
  isEffectV4: boolean,
  isSchemas: boolean,
): string => {
  const filter = (v3Name: string, v4Name: string, filterArg = arg) =>
    `S.${isEffectV4 ? v4Name : v3Name}(${filterArg})`;

  switch (fn) {
    case 'min': {
      if (baseType === 'string') return filter('minLength', 'isMinLength');
      if (baseType === 'array') return filter('minItems', 'isMinLength');
      return filter('greaterThanOrEqualTo', 'isGreaterThanOrEqualTo');
    }
    case 'max': {
      if (baseType === 'string') return filter('maxLength', 'isMaxLength');
      if (baseType === 'array') return filter('maxItems', 'isMaxLength');
      return filter('lessThanOrEqualTo', 'isLessThanOrEqualTo');
    }
    case 'empty': {
      return isEffectV4 ? 'S.isMaxLength(0)' : 'S.itemsCount(0)';
    }
    case 'gt': {
      return filter('greaterThan', 'isGreaterThan');
    }
    case 'lt': {
      return filter('lessThan', 'isLessThan');
    }
    case 'integer': {
      // A whole number beyond the safe range is an integer too, and an `int64`
      // id is one. `S.Int` takes safe integers only.
      return isEffectV4
        ? "S.makeFilter(Number.isInteger, { expected: 'an integer' })"
        : "S.filter(Number.isInteger, { description: 'an integer' })";
    }
    case 'multipleOf': {
      return filter('multipleOf', 'isMultipleOf');
    }
    case 'regex': {
      return filter('pattern', 'isPattern');
    }
    case 'email': {
      return filter(
        'pattern',
        'isPattern',
        String.raw`/^[^\s@]+@[^\s@]+\.[^\s@]+$/`,
      );
    }
    case 'uuid': {
      return filter(
        'pattern',
        'isPattern',
        '/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/',
      );
    }
    case 'url': {
      // A URI of the schemas module has any scheme, as `URL` reads it.
      return filter(
        'pattern',
        'isPattern',
        isSchemas
          ? String.raw`/^[A-Za-z][A-Za-z0-9+.-]*:/`
          : String.raw`/^https?:\/\/.+/`,
      );
    }
    case 'dateFormat': {
      return filter('pattern', 'isPattern', String.raw`/^\d{4}-\d{2}-\d{2}$/`);
    }
    case 'dateTimeFormat': {
      // RFC 3339 allows a space between the date and the time.
      return filter(
        'pattern',
        'isPattern',
        String.raw`/^\d{4}-\d{2}-\d{2}${isSchemas ? '[T ]' : 'T'}\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/`,
      );
    }
    default: {
      return '';
    }
  }
};

const determineBaseType = (
  functions: [string, unknown][],
): 'string' | 'number' | 'array' | 'unknown' => {
  for (const [fn] of functions) {
    if (fn === 'string') return 'string';
    if (fn === 'number') return 'number';
    if (fn === 'array' || fn === 'openTuple') return 'array';
  }
  return 'unknown';
};

export interface ParseEffectOptions {
  /**
   * When emitting inside a Struct property, wrap optionals/defaults with
   * `S.optional` / `S.optionalWith` so they describe an optional field
   * rather than `T | undefined`.
   */
  asStructProperty?: boolean;
  brandName?: string;
}

/**
 * Parse the intermediate definition into Effect Schema source code.
 * `lazyRefs` maps each component on a cycle to the name of its encoded type;
 * references to them are read through `S.suspend`. `typeNames` names their
 * decoded type where it is not the name of the component, and `bases` the
 * constant the getter reads where it is not the component's own. `label`
 * names the schema or operation in a warning.
 */
export const parseEffectValidationSchemaDefinition = (
  input: EffectValidationSchemaDefinition,
  context: ContextSpec,
  strict: boolean,
  brandName?: string,
  exactOptional = false,
  isEffectV4 = false,
  lazyRefs: ReadonlyMap<string, string> = new Map(),
  typeNames: ReadonlyMap<string, string> = new Map(),
  bases: ReadonlyMap<string, string> = new Map(),
  label?: string,
): {
  effect: string;
  consts: string;
  conditionOf?: (definition: EffectValidationSchemaDefinition) => unknown;
} => {
  if (input.functions.length === 0) {
    return { effect: '', consts: '' };
  }

  let consts = '';

  const appendConstsChunk = (chunk: string) => {
    if (!chunk) return;
    if (
      consts.length > 0 &&
      !consts.endsWith('\n') &&
      !chunk.startsWith('\n')
    ) {
      consts += '\n';
    }
    consts += chunk;
  };

  const renderSchema = (
    definition: EffectValidationSchemaDefinition,
    isStructProperty: boolean,
  ): string => {
    const { functions } = definition;
    if (functions.length === 0) return 'S.Unknown';

    appendConstsChunk(definition.consts.join('\n'));

    const baseType = determineBaseType(functions);
    let base = '';
    const filters: string[] = [];
    const wrappers: [
      (
        | 'nullable'
        | 'nullish'
        | 'optional'
        | 'default'
        | 'encodedDefault'
        | 'describe'
      ),
      unknown,
    ][] = [];

    for (const [fn, arg] of functions) {
      if (CONSTRUCTORS.has(fn) && !base) {
        base = renderConstructor(fn, arg);
        continue;
      }
      if (FILTERS.has(fn)) {
        filters.push(
          fn === 'check'
            ? checkFilter([conditionFor(arg as Check)])
            : renderFilter(
                fn,
                formatArg(arg),
                baseType,
                isEffectV4,
                isSchemasOutput(context),
              ),
        );
        continue;
      }
      if (
        fn === 'nullable' ||
        fn === 'nullish' ||
        fn === 'optional' ||
        fn === 'default' ||
        fn === 'encodedDefault' ||
        fn === 'describe'
      ) {
        wrappers.push([fn, arg]);
        continue;
      }
      // Unknown function — emit as a comment-free no-op (skip).
    }

    if (!base) base = 'S.Unknown';

    let out =
      filters.length > 0
        ? `${base}.${isEffectV4 ? 'check' : 'pipe'}(${filters.join(', ')})`
        : base;

    let hasDefault = false;
    let isEncodedDefault = false;
    let defaultValue: unknown;
    let isOptional = false;
    let isNullable = false;
    let isNullish = false;
    let description: unknown;

    for (const [fn, arg] of wrappers) {
      switch (fn) {
        case 'default':
        case 'encodedDefault': {
          hasDefault = true;
          isEncodedDefault = fn === 'encodedDefault';
          defaultValue = arg;

          break;
        }
        case 'optional': {
          isOptional = true;

          break;
        }
        case 'nullable': {
          isNullable = true;

          break;
        }
        case 'nullish': {
          isNullish = true;

          break;
        }
        case 'describe': {
          description = arg;

          break;
        }
        // No default
      }
    }

    if (isNullable || isNullish) {
      out = `S.NullOr(${out})`;
    }

    if (isStructProperty) {
      if (hasDefault) {
        const value = defaultValue as string;
        if (isEffectV4) {
          out = `${out}.pipe(S.${isEncodedDefault ? 'withDecodingDefault' : 'withDecodingDefaultType'}(Effect.succeed(${value})))`;
        } else {
          // Effect 3 takes a decoded default only.
          out = `S.optionalWith(${out}, { default: () => ${isEncodedDefault ? `S.decodeSync(${out})(${value})` : value} })`;
        }
      } else if (isOptional || isNullish) {
        // `{ exact: true }` narrows an optional property to `{ x?: T }` for
        // `exactOptionalPropertyTypes` consumers instead of `{ x?: T | undefined }`.
        // A nullish property is narrowed to `{ x?: T | null }`, so the
        // schema's type stays assignable to the generated model.
        if (exactOptional) {
          out = isEffectV4
            ? `S.optionalKey(${out})`
            : `S.optionalWith(${out}, { exact: true })`;
        } else {
          out = `S.optional(${out})`;
        }
      }
    } else {
      if (hasDefault) {
        const value = defaultValue as string;
        out = isEffectV4
          ? `${out}.pipe(S.${isEncodedDefault ? 'withDecodingDefault' : 'withDecodingDefaultType'}(Effect.succeed(${value})))`
          : `S.transform(S.UndefinedOr(${out}), S.typeSchema(${out}), { decode: (value) => (value === undefined ? ${isEncodedDefault ? `S.decodeSync(${out})(${value})` : value} : value), encode: (value) => value })`;
      } else if (isNullish) {
        out = `S.UndefinedOr(${out})`;
      } else if (isOptional) {
        out = `S.UndefinedOr(${out})`;
      }
    }

    if (description !== undefined) {
      out = `${out}.${isEffectV4 ? 'annotate' : 'annotations'}({ description: ${description as string} })`;
    }

    return out;
  };

  const formatArg = (value: unknown): string => {
    if (value === undefined) return '';
    if (value === null) return 'null';
    if (isString(value)) return value;
    if (Array.isArray(value)) {
      return value.map((item) => formatArg(item)).join(', ');
    }
    if (isObject(value)) return stringify(value) ?? '';
    if (isNumber(value) || isBoolean(value)) return `${value}`;
    return '';
  };

  // A member open to extra keys (`{ type: 'object' }`, `additionalProperties`)
  // leaves the merged struct open, and adds its own fields when it declares
  // any. Returns `undefined` for a member that is not open.
  const openMember = (
    definition: EffectValidationSchemaDefinition,
    functions: [string, unknown][],
  ): { struct?: string; open: true } | undefined => {
    const [fn, arg] = functions[0] ?? [];
    if (functions.length !== 1) return undefined;
    if (fn === 'looseObject') {
      const fields = arg as Record<string, EffectValidationSchemaDefinition>;
      return {
        struct:
          Object.keys(fields).length > 0
            ? renderSchema(
                { ...definition, functions: [['object', fields]] },
                false,
              )
            : undefined,
        open: true,
      };
    }
    return fn === 'additionalProperties' &&
      (arg as EffectValidationSchemaDefinition).functions.every(
        ([value]) => value === 'unknown',
      )
      ? { open: true }
      : undefined;
  };

  // A union decodes as its first matching alternative and drops the other keys,
  // so a variant that adds no field, and keeps no other key, goes last.
  const addsNoField = ({
    fields,
    open,
  }: {
    fields: ReadonlyMap<string, unknown>;
    open: boolean;
  }) => !open && fields.size === 0;

  const conditionFor = ({ keys, code, declaration }: Check): Condition => ({
    keys,
    code: () => code(isEffectV4),
    declarations: declaration ? [declaration] : [],
  });

  const checksOf = ({ functions }: EffectValidationSchemaDefinition) =>
    functions.flatMap(([fn, arg]) =>
      fn === 'check' ? [conditionFor(arg as Check)] : [],
    );

  // A conjunction of conditions, with those of keys alone made one.
  const conjunctionOf = (conditions: Condition[]): Condition[] => {
    const keys = conditions.filter((condition) => condition.keys);
    if (keys.length < 2) return conditions;
    return [
      {
        keys: true,
        code: (arrays) => keys.map(({ code }) => code(arrays)).join(' && '),
        declarations: [],
      },
      ...conditions.filter((condition) => !condition.keys),
    ];
  };

  // A condition of keys holds for what is not an object, which a check says.
  const bodyOf = ({ keys, code }: Condition, arrays: boolean): string =>
    keys
      ? `typeof value !== 'object' || value === null || ${arrays ? 'Array.isArray(value) || ' : ''}${code(arrays)}`
      : code(arrays);

  // An operand of an OR reads `value` in functions of its own, so that
  // TypeScript does not narrow it for one condition by another.
  const operandOf = (conditions: Condition[], arrays: boolean): string =>
    conditions
      .map((condition) => {
        if (!condition.or) {
          return `((value: unknown) => ${bodyOf(condition, arrays)})(value)`;
        }
        const code = condition.code(arrays);
        return conditions.length > 1 ? `(${code})` : code;
      })
      .join(' && ');

  const withoutChecks = (
    definition: EffectValidationSchemaDefinition,
  ): EffectValidationSchemaDefinition => ({
    ...definition,
    functions: definition.functions.filter(([fn]) => fn !== 'check'),
  });

  // Whether a definition can match while it constrains nothing but keys, and
  // so adds no field.
  const canMatchAnything = (
    definition: EffectValidationSchemaDefinition,
  ): boolean =>
    isUnconstrained(withoutChecks(definition)) ||
    definition.functions.some(
      ([fn, arg]) =>
        (fn === 'allOf' && membersOf(arg).every(canMatchAnything)) ||
        ((fn === 'oneOf' || fn === 'anyOf') &&
          membersOf(arg).some(canMatchAnything)),
    );

  // The same for the alternatives of an `S.extend`.
  const unconstrainedLast = (members: EffectValidationSchemaDefinition[]) =>
    [...members].sort(
      (a, b) => Number(canMatchAnything(a)) - Number(canMatchAnything(b)),
    );

  // The alternatives of a union, with those of the unions nested in it.
  const alternativesOf = (
    definition: EffectValidationSchemaDefinition,
  ): EffectValidationSchemaDefinition[] => {
    const functions = definition.functions.filter(([fn]) => fn !== 'describe');
    const [fn, arg] = functions[0] ?? [];
    return functions.length === 1 &&
      (fn === 'oneOf' ||
        fn === 'anyOf' ||
        (fn === 'allOf' && membersOf(arg).length === 1))
      ? membersOf(arg).flatMap(alternativesOf)
      : [definition];
  };

  // Reads each definition once: the merges ask again at every level.
  function perDefinition<T>(
    read: (definition: EffectValidationSchemaDefinition) => T,
  ): (definition: EffectValidationSchemaDefinition) => T {
    const known = new WeakMap<EffectValidationSchemaDefinition, { found: T }>();
    return (definition) => {
      let entry = known.get(definition);
      if (!entry) {
        entry = { found: read(definition) };
        known.set(definition, entry);
      }
      return entry.found;
    };
  }

  // A side union, or an allOf that holds nothing else to merge.
  const isSide = perDefinition((definition): boolean => {
    if (definition.sideUnion) return true;
    const [fn, arg] =
      definition.functions.find(([fn]) => CONSTRUCTORS.has(fn)) ?? [];
    if (fn !== 'allOf') return false;
    const members = membersOf(arg);
    return members.some(isSide) && mergedOf(members).length === 0;
  });

  // The members that a merge builds its result from.
  const mergedOf = (members: EffectValidationSchemaDefinition[]) =>
    members.filter(
      (member) =>
        !isSide(member) &&
        !isUnconstrained(member) &&
        conditionOf(member) === undefined,
    );

  const isStruct = perDefinition((definition): boolean => {
    const [fn, arg] =
      definition.functions.find(([fn]) => CONSTRUCTORS.has(fn)) ?? [];
    if (fn === 'allOf') {
      const merged = mergedOf(membersOf(arg));
      return merged.length > 0 && merged.every(isStruct);
    }
    if (fn === 'oneOf' || fn === 'anyOf') {
      return mergedOf(membersOf(arg))
        .filter((member) => member.functions[0]?.[0] !== 'null')
        .every(isStruct);
    }
    return (
      fn === 'object' ||
      fn === 'strictObject' ||
      fn === 'looseObject' ||
      fn === 'additionalProperties'
    );
  });

  const takesArrays = ({
    functions,
  }: EffectValidationSchemaDefinition): boolean => {
    const [fn, arg] = functions.find(([fn]) => CONSTRUCTORS.has(fn)) ?? [];
    return fn === 'allOf' || fn === 'oneOf' || fn === 'anyOf'
      ? membersOf(arg).some(takesArrays)
      : fn === 'array' || fn === 'tuple' || fn === 'openTuple';
  };

  // A side union that checks is a filter on the result. Any other one renders
  // as an empty struct, which only structs merge with.
  const renderedMembers = (members: EffectValidationSchemaDefinition[]) => {
    if (!members.some(isSide)) return members;
    const besideStructs = mergedOf(members).every(isStruct);
    return members.filter(
      (member) =>
        !isSide(member) || besideStructs || conditionOf(member) !== undefined,
    );
  };

  // The conditions of a definition that only checks. It adds no struct, so a
  // merge applies them to its result.
  const conditionOf = perDefinition((definition) => readConditions(definition));
  function readConditions(
    definition: EffectValidationSchemaDefinition,
  ): Condition[] | undefined {
    const checks = checksOf(definition);
    const rest = withoutChecks(definition);
    if (isUnconstrained(rest)) {
      return checks.length > 0 ? conjunctionOf(checks) : undefined;
    }
    const [[fn, arg] = [], ...others] = rest.functions.filter(
      ([fn]) => fn !== 'describe' && fn !== 'default',
    );
    if (others.length > 0) return undefined;
    if (fn !== 'allOf' && fn !== 'oneOf' && fn !== 'anyOf') return undefined;
    const members =
      fn === 'allOf'
        ? renderedMembers(membersOf(arg)).filter(
            (member) => !isUnconstrained(member),
          )
        : membersOf(arg);
    const joined = members.map(conditionOf);
    // A union without members has no condition to join.
    if (joined.length === 0) return;
    if (!joined.every((condition) => condition !== undefined)) return;
    const all = joined.flat();
    const keys = all.every((condition) => condition.keys);
    if (!keys && fn === 'allOf') return conjunctionOf([...checks, ...all]);
    return conjunctionOf([
      ...checks,
      {
        keys,
        // Each member of keys alone has one condition.
        code: (arrays) =>
          keys
            ? `(${all.map(({ code }) => code(arrays)).join(fn === 'allOf' ? ' && ' : ' || ')})`
            : joined.map((item) => operandOf(item, arrays)).join(' || '),
        declarations: all.flatMap(({ declarations }) => declarations),
        or: !keys,
      },
    ]);
  }

  const declared = new Set<string>();
  // One filter for the keys, and one for each assertion.
  const checkFilter = (conditions: Condition[], arrays = false): string => {
    for (const declaration of conditions.flatMap((item) => item.declarations)) {
      if (!declared.has(declaration)) appendConstsChunk(declaration);
      declared.add(declaration);
    }
    const keys = unique(
      conditions.filter((item) => item.keys).map(({ code }) => code(arrays)),
    ).join(' && ');
    const assertions = unique(
      conditions.filter((item) => !item.keys).map(({ code }) => code(arrays)),
    );
    const filter = (predicate: string, expected: string) =>
      isEffectV4
        ? `S.makeFilter(${predicate}, { expected: '${expected}' })`
        : `S.filter(${predicate})`;
    return [
      ...(keys
        ? [
            filter(
              // A required list says nothing about a value that is not an object.
              `(value${assertions.length > 0 ? ': unknown' : ''}) => ${bodyOf({ keys: true, code: () => keys, declarations: [] }, arrays)}`,
              'the required keys',
            ),
          ]
        : []),
      ...assertions.map((code) =>
        filter(`(value: unknown) => ${code}`, 'the assertions of its members'),
      ),
      // Effect 3 types a `pipe` of 20 functions at most.
    ].reduce(
      (all, item, index) =>
        `${all}${!isEffectV4 && index % 20 === 0 ? ').pipe(' : ', '}${item}`,
    );
  };

  // Effect 3 cannot extend a refinement, so the members of a nested allOf that
  // checks an assertion, or is not a struct, merge with their siblings.
  const flattened = (
    definition: EffectValidationSchemaDefinition,
  ): EffectValidationSchemaDefinition[] => {
    const [[fn, arg] = [], ...others] = definition.functions;
    // A constructor after the first one is not rendered.
    return fn === 'allOf' &&
      (hasAssertions(definition) ||
        (checksWithin(definition) && !isStruct(definition))) &&
      others.every(
        ([name]) =>
          name === 'check' ||
          name === 'describe' ||
          name === 'default' ||
          CONSTRUCTORS.has(name),
      )
      ? [
          ...renderedMembers(membersOf(arg)).flatMap(flattened),
          {
            functions: others.filter(([name]) => name === 'check'),
            consts: definition.consts,
          },
        ]
      : [definition];
  };

  const checksWithin = ({
    functions,
  }: EffectValidationSchemaDefinition): boolean =>
    functions.some(
      ([fn, arg]) =>
        fn === 'check' ||
        ((fn === 'allOf' || fn === 'oneOf' || fn === 'anyOf') &&
          membersOf(arg).some(checksWithin)),
    );

  // The keys of the structs a member merges as.
  const keysOf = ({ functions }: EffectValidationSchemaDefinition): string[] =>
    functions.flatMap(([fn, arg]) => {
      if (fn === 'allOf' || fn === 'oneOf' || fn === 'anyOf') {
        return membersOf(arg).flatMap(keysOf);
      }
      return fn === 'object' || fn === 'strictObject' || fn === 'looseObject'
        ? fieldsOf(arg).map(([key]) => key)
        : [];
    });

  // Drops the assertion checks of a field, at any depth.
  const withoutAssertions = (
    definition: EffectValidationSchemaDefinition,
    dropped: Set<string>,
  ): EffectValidationSchemaDefinition => {
    const visit = (child: unknown): unknown =>
      isDefinition(child) ? withoutAssertions(child, dropped) : child;
    return {
      ...definition,
      functions: definition.functions.flatMap(
        ([fn, arg]): [string, unknown][] => {
          if (fn === 'check') {
            const { assertion } = arg as Check;
            if (assertion) dropped.add(assertion);
            return assertion ? [] : [[fn, arg]];
          }
          if (Array.isArray(arg)) return [[fn, arg.map(visit)]];
          if (isDefinition(arg) || !isObject(arg)) return [[fn, visit(arg)]];
          return [
            [
              fn,
              Object.fromEntries(
                Object.entries(arg).map(([key, value]) => [key, visit(value)]),
              ),
            ],
          ];
        },
      ),
    };
  };

  // `S.extend` of Effect 3 cannot unify a refinement with another definition of
  // a key, so a key that two members declare goes without assertion checks.
  const withoutSharedAssertions = (
    definition: EffectValidationSchemaDefinition,
    shared: ReadonlySet<string>,
  ): EffectValidationSchemaDefinition => ({
    ...definition,
    functions: definition.functions.map(([fn, arg]): [string, unknown] => {
      if (fn === 'allOf' || fn === 'oneOf' || fn === 'anyOf') {
        return [
          fn,
          membersOf(arg).map((member) =>
            withoutSharedAssertions(member, shared),
          ),
        ];
      }
      if (fn !== 'object' && fn !== 'strictObject' && fn !== 'looseObject') {
        return [fn, arg];
      }
      return [
        fn,
        Object.fromEntries(
          fieldsOf(arg).map(([key, field]) => {
            if (!shared.has(key)) return [key, field];
            const dropped = new Set<string>();
            const unchecked = withoutAssertions(field, dropped);
            if (dropped.size > 0) {
              warnOnce(
                `The allOf${label ? ` of ${label}` : ''} does not check "${[...dropped].join('", "')}" of "${key}", which its members declare more than once`,
              );
            }
            return [key, unchecked];
          }),
        ),
      ];
    }),
  });

  // `S.extend` fails on `S.Unknown`, so an alternative that constrains nothing
  // extends as an empty struct.
  const extendable = (
    definition: EffectValidationSchemaDefinition,
  ): EffectValidationSchemaDefinition => ({
    ...definition,
    functions: (checksOf(definition).length > 0 &&
    isUnconstrained(withoutChecks(definition))
      ? [
          ['object', {}] as [string, unknown],
          ...definition.functions.filter(([fn]) => fn === 'check'),
        ]
      : definition.functions
    ).map(([fn, arg]): [string, unknown] => {
      if (fn === 'allOf') {
        return [fn, renderedMembers(membersOf(arg)).map(extendable)];
      }
      if (fn !== 'oneOf' && fn !== 'anyOf') return [fn, arg];
      return [
        fn,
        unconstrainedLast(membersOf(arg).flatMap(alternativesOf)).map(
          (member) =>
            isUnconstrained(member)
              ? { functions: [['object', {}]], consts: [] }
              : extendable(member),
        ),
      ];
    }),
  });

  // A description, default or `null` on an allOf member does not stop the
  // member from being spread, and a `null` branch of a union adds no struct:
  // `admitsNull` decides whether the merge admits `null`. A variant also holds
  // the fields it declares, and the keys its merges declared again.
  const structVariants = (
    definition: EffectValidationSchemaDefinition,
  ): {
    struct?: string;
    open: boolean;
    fields: ReadonlyMap<string, EffectValidationSchemaDefinition>;
    clashes: string[];
    checks: Condition[];
  }[] => {
    const conditions = conditionOf(definition);
    if (conditions !== undefined) {
      return [
        { open: false, fields: new Map(), clashes: [], checks: conditions },
      ];
    }
    const own = checksOf(definition);
    if (own.length > 0) {
      return structVariants(withoutChecks(definition)).map((variant) => ({
        ...variant,
        checks: [...own, ...variant.checks],
      }));
    }
    if (isUnconstrained(definition)) {
      return [{ open: false, fields: new Map(), clashes: [], checks: [] }];
    }
    const functions = definition.functions.filter(
      ([fn]) =>
        fn !== 'describe' &&
        fn !== 'default' &&
        fn !== 'encodedDefault' &&
        fn !== 'nullable' &&
        fn !== 'nullish',
    );
    const [fn, arg] = functions[0] ?? [];
    if (
      functions.length === 1 &&
      (fn === 'oneOf' || fn === 'anyOf' || fn === 'allOf')
    ) {
      appendConstsChunk(definition.consts.join('\n'));
      const members = arg as EffectValidationSchemaDefinition[];
      return fn === 'allOf'
        ? allOfVariants(members)
        : members
            .filter((member) => member.functions[0]?.[0] !== 'null')
            .flatMap((member) => structVariants(member))
            .sort((a, b) => Number(addsNoField(a)) - Number(addsNoField(b)));
    }
    const open = openMember(definition, functions);
    if (open) {
      const fields = fn === 'looseObject' ? fieldsOf(arg) : [];
      return [{ ...open, fields: new Map(fields), clashes: [], checks: [] }];
    }
    const rendered = renderSchema({ ...definition, functions }, false);
    if (functions.length !== 1 || (fn !== 'object' && fn !== 'strictObject')) {
      throw new Error(
        `Effect ${isEffectV4 ? 4 : 3} output merges allOf members as structs, and this member is not one: ${rendered}`,
      );
    }
    return [
      {
        struct: rendered,
        open: false,
        fields: new Map(fieldsOf(arg)),
        clashes: [],
        checks: [],
      },
    ];
  };

  // Members merge by their fields: Effect 4 has no `extend`, and `S.extend` of
  // Effect 3 fails on members it cannot merge when the module loads. A member
  // that is not a struct fails when the schemas are generated instead.
  const assignFields = (target: string, source: string) =>
    isEffectV4
      ? `${target}.pipe(S.fieldsAssign(${source}.fields))`
      : `S.Struct({ ...${target}.fields, ...${source}.fields })`;

  const withRest = (struct: string) =>
    isEffectV4
      ? `S.StructWithRest(${struct}, [S.Record(S.String, S.Unknown)])`
      : `S.extend(${struct}, S.Record({ key: S.String, value: S.Unknown }))`;

  const allOfVariants = (members: EffectValidationSchemaDefinition[]) =>
    renderedMembers(members)
      .map((member) => structVariants(member))
      .reduce((targets, sources) =>
        targets.flatMap((target) =>
          sources.map((source) => ({
            struct:
              target.struct && source.struct
                ? assignFields(target.struct, source.struct)
                : (target.struct ?? source.struct),
            open: target.open || source.open,
            fields: new Map([...target.fields, ...source.fields]),
            clashes: [
              ...target.clashes,
              ...source.clashes,
              ...overlappingKeys(target.fields, source.fields),
            ],
            checks: [...target.checks, ...source.checks],
          })),
        ),
      );

  const renderConstructor = (fn: string, arg: unknown): string => {
    switch (fn) {
      case 'never': {
        return 'S.Never';
      }
      case 'string': {
        return 'S.String';
      }
      case 'number': {
        return 'S.Number';
      }
      case 'boolean': {
        return 'S.Boolean';
      }
      case 'null': {
        return 'S.Null';
      }
      case 'unknown': {
        return 'S.Unknown';
      }
      case 'any': {
        return 'S.Any';
      }
      case 'date': {
        // Only `S.Date` of Effect 3 rejects a string that is not a date, as the
        // schemas module of Valibot does.
        return isSchemasOutput(context) && !isEffectV4
          ? 'S.Date'
          : 'S.DateFromString';
      }
      case 'formatSchema': {
        return arg as string;
      }
      case 'ref': {
        if (!isString(arg)) return 'S.Unknown';
        const encodedName = lazyRefs.get(arg);
        if (encodedName === undefined) return arg;
        return `S.suspend((): S.${isEffectV4 ? 'Codec' : 'Schema'}<${typeNames.get(arg) ?? arg}, ${encodedName}> => ${bases.get(arg) ?? arg})`;
      }
      case 'literal': {
        // Effect 4 has no `null` literal: `S.Null` takes its place.
        if (isEffectV4 && arg === null) return 'S.Null';
        return `S.Literal(${arg as string})`;
      }
      case 'enum': {
        // arg is "[ 'a', 'b' ]": Effect 4 takes the array, Effect 3 the spread.
        if (isEffectV4) return `S.Literals(${arg as string})`;
        return `S.Literal(${(arg as string).replaceAll(/^\[|\]$/g, '')})`;
      }
      case 'instanceof': {
        return `S.instanceOf(${arg as string})`;
      }
      case 'fileOrString': {
        return isEffectV4
          ? 'S.Union([S.instanceOf(File), S.String])'
          : 'S.Union(S.instanceOf(File), S.String)';
      }
      case 'array': {
        const inner = renderSchema(
          arg as EffectValidationSchemaDefinition,
          false,
        );
        // An array that rejects every item only accepts `[]`. Effect 3's
        // `S.Array` does not type-check with `S.Never`.
        if (inner === 'S.Never') {
          return isEffectV4 ? 'S.Tuple([])' : 'S.Tuple()';
        }
        return `S.Array(${inner})`;
      }
      case 'tuple': {
        const items = (arg as EffectValidationSchemaDefinition[])
          .map((d) => renderSchema(d, false))
          .join(', ');
        return isEffectV4 ? `S.Tuple([${items}])` : `S.Tuple(${items})`;
      }
      case 'openTuple': {
        const members = (arg as EffectValidationSchemaDefinition[]).map((d) =>
          renderSchema(d, false),
        );
        const items = members.slice(0, -1).join(', ');
        const rest = members.at(-1);
        return isEffectV4
          ? `S.TupleWithRest(S.Tuple([${items}]), [${rest}])`
          : `S.Tuple([${items}], ${rest})`;
      }
      case 'object':
      case 'strictObject':
      case 'looseObject': {
        const props = arg as Record<string, EffectValidationSchemaDefinition>;
        const entries = Object.entries(props).map(([key, def]) => {
          const value = renderSchema(def, true);
          return `  ${JSON.stringify(key)}: ${value}`;
        });
        // Only a closed object renders inline: an open one keeps its layout.
        const struct =
          entries.length === 0 && fn !== 'looseObject'
            ? 'S.Struct({})'
            : `S.Struct({\n${entries.join(',\n')}\n})`;
        if (fn === 'looseObject') {
          return isEffectV4
            ? `S.StructWithRest(${struct}, [S.Record(S.String, S.Unknown)])`
            : `S.extend(${struct}, S.Record({ key: S.String, value: S.Unknown }))`;
        }
        return struct;
      }
      case 'additionalProperties': {
        const inner = renderSchema(
          arg as EffectValidationSchemaDefinition,
          false,
        );
        return isEffectV4
          ? `S.Record(S.String, ${inner})`
          : `S.Record({ key: S.String, value: ${inner} })`;
      }
      case 'oneOf':
      case 'anyOf': {
        const args = arg as EffectValidationSchemaDefinition[];
        if (args.length === 1) {
          return renderSchema(args[0], false);
        }
        const items = args.map((d) => renderSchema(d, false)).join(', ');
        return isEffectV4 ? `S.Union([${items}])` : `S.Union(${items})`;
      }
      case 'allOf': {
        // A member that constrains nothing adds nothing to the merge. One that
        // is alone still renders, as it may hold a default.
        const members = renderedMembers(allOfMembersOf(arg));
        const args =
          members.length === 1
            ? members
            : members.filter((member) => !isUnconstrained(member));
        if (args.length === 0) return 'S.Unknown';
        if (args.length === 1) {
          return renderSchema(args[0], false);
        }
        // Only members to merge with each other are flattened: a member that
        // is alone keeps its default.
        const parts =
          args.filter((member) => conditionOf(member) === undefined).length > 1
            ? args
                .flatMap(flattened)
                .filter((member) => !isUnconstrained(member))
            : args;
        const conditions = parts.map(conditionOf);
        const checks = conditions.flatMap((item) => item ?? []);
        const structs = parts.filter((_, i) => conditions[i] === undefined);
        // An assertion is not about keys, so the other members need not be
        // structs: they merge as they do without it.
        if (checks.some(({ keys }) => !keys)) {
          const merged =
            structs.length > 0
              ? renderConstructor('allOf', structs)
              : 'S.Unknown';
          return `${merged}.${isEffectV4 ? 'check' : 'pipe'}(${checkFilter(checks, structs.some(takesArrays))})`;
        }
        // A member that is not a struct takes the key checks as it is.
        if (
          structs.length === 1 &&
          checks.length > 0 &&
          !isStruct(structs[0])
        ) {
          return `${renderSchema(structs[0], false)}.${isEffectV4 ? 'check' : 'pipe'}(${checkFilter(checks, takesArrays(structs[0]))})`;
        }
        if (!isEffectV4 && !isSchemasOutput(context)) {
          // S.extend takes pairs; chain via reduce. Effect 3 throws on a second
          // string index signature, so an open member adds only its fields and
          // the merge adds the index signature once. It also throws on the
          // transformation a default renders, so a member's default is dropped.
          // A member left alone renders as it does without the checks.
          if (structs.length === 1) {
            return `${renderSchema(structs[0], false)}.pipe(${checkFilter(checks)})`;
          }
          const keys = structs.flatMap((member) => unique(keysOf(member)));
          const shared = new Set(
            keys.filter((key, index) => keys.indexOf(key) !== index),
          );
          const merging = structs.map((member) =>
            extendable(withoutSharedAssertions(member, shared)),
          );
          const members = merging.map(
            (member) =>
              openMember(
                member,
                member.functions.filter(
                  ([fn]) =>
                    fn !== 'describe' &&
                    fn !== 'default' &&
                    fn !== 'encodedDefault',
                ),
              ) ?? {
                struct: renderSchema(
                  {
                    ...member,
                    functions: member.functions.filter(
                      ([fn]) => fn !== 'default',
                    ),
                  },
                  false,
                ),
                open: false,
              },
          );
          const parts = [
            ...members.flatMap(({ struct }) => (struct ? [struct] : [])),
            ...(members.some(({ open }) => open)
              ? ['S.Record({ key: S.String, value: S.Unknown })']
              : []),
          ];
          const extended =
            parts.length > 0
              ? parts.reduce((acc, cur) => `S.extend(${acc}, ${cur})`)
              : 'S.Struct({})';
          return checks.length > 0
            ? `${extended}.pipe(${checkFilter(checks)})`
            : extended;
        }
        // Assign each later member's fields to the first, distributed over
        // union members, into a struct or a union of structs. The result
        // admits `null` only when every member does.
        const allOf = allOfVariants(parts);
        // The merge keeps only the last definition of a key, which loses the
        // checks of the earlier ones.
        const clashes = unique(allOf.flatMap((variant) => variant.clashes));
        if (clashes.length > 0) {
          warnOnce(
            `allOf members${label ? ` of ${label}` : ''} declare "${clashes.join('", "')}" with different definitions, so only the last one is checked`,
          );
        }
        const variants = allOf.map(
          ({ struct = 'S.Struct({})', open, checks }) => {
            const variant = open ? withRest(struct) : struct;
            if (checks.length === 0) return variant;
            return `${variant}.${isEffectV4 ? 'check' : 'pipe'}(${checkFilter(checks)})`;
          },
        );
        const merged =
          variants.length === 1
            ? variants[0]
            : isEffectV4
              ? `S.Union([${variants.join(', ')}])`
              : `S.Union(${variants.join(', ')})`;
        return parts.every(admitsNull) ? `S.NullOr(${merged})` : merged;
      }
      default: {
        return 'S.Unknown';
      }
    }
  };

  let effect = renderSchema(input, false);

  if (brandName) {
    effect = `${effect}.pipe(S.brand("${brandName}"))`;
  }

  return { effect, consts, conditionOf };
};

const dereferenceOptions: DereferenceOptions = {
  // `dereference(false)` returns `{ not: {} }`, which the generator renders as
  // unknown. A boolean property is kept so it renders `S.Never`.
  keepBooleanProperties: true,
  falseTargetIsUnresolved: true,
  mergeArrayTargets: true,
  onResolveError: (message) => logger.verbose(message),
};

/**
 * Inlines every `$ref` the policy does not keep. A circular `$ref` becomes an
 * empty schema.
 *
 * The result may share nested objects between calls, so treat it as read-only.
 */
export const dereference = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  policy?: RefPolicy,
  // Where the schema is used, named in the error of an expansion that is too
  // large.
  label?: string,
): OpenApiNonBooleanSchemaObject =>
  policy
    ? dereferenceWithPolicy(schema, context, policy, {
        label,
        suggestReusable: false,
        reporter,
      })
    : coreDereference(schema, context, dereferenceOptions);

export const generateFormDataEffectSchema = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  name: string,
  strict: boolean,
  encoding?: Record<string, { contentType?: string }>,
): EffectValidationSchemaDefinition => {
  if (typeof schema !== 'object') {
    return generateEffectValidationSchemaDefinition(
      schema,
      context,
      name,
      strict,
      { required: true },
    );
  }

  const propertyOverrides: Record<string, EffectValidationSchemaDefinition> =
    {};

  if (schema.properties) {
    for (const key of Object.keys(schema.properties)) {
      const propSchema = schema.properties[key];
      const resolvedPropSchema = propSchema
        ? dereference(
            propSchema as OpenApiSchemaObject | OpenApiReferenceObject,
            context,
          )
        : undefined;

      const fileType = resolvedPropSchema
        ? getFormDataFieldFileType(
            resolvedPropSchema,
            encoding?.[key]?.contentType,
          )
        : undefined;

      if (fileType) {
        const isRequired = schema.required?.includes(key);
        // This override replaces the whole property definition, so the usual
        // nullable/nullish handling never runs for it. A nullable part would
        // otherwise validate as non-null while the type generator emits
        // `Blob | File | null` (#4141). Same precedence as the main path.
        const isNullable =
          !!resolvedPropSchema && isSchemaNullable(resolvedPropSchema);
        const fileFunctions: [string, unknown][] = [
          fileType === 'binary'
            ? ['instanceof', 'File']
            : ['fileOrString', undefined],
        ];
        if (!isRequired && isNullable) {
          fileFunctions.push(['nullish', undefined]);
        } else if (isNullable) {
          fileFunctions.push(['nullable', undefined]);
        } else if (!isRequired) {
          fileFunctions.push(['optional', undefined]);
        }
        propertyOverrides[key] = { functions: fileFunctions, consts: [] };
      }
    }
  }

  return generateEffectValidationSchemaDefinition(
    schema,
    context,
    name,
    strict,
    {
      required: true,
      propertyOverrides:
        Object.keys(propertyOverrides).length > 0
          ? propertyOverrides
          : undefined,
    },
  );
};

const isMediaType =
  (pattern: string) =>
  ([contentType]: [string, unknown]): boolean =>
    new RegExp(pattern).test(contentType.split(';')[0].trim().toLowerCase());

const parseBodyAndResponse = ({
  data,
  context,
  name,
  strict,
  generate,
  parseType,
  policy,
}: {
  data:
    | OpenApiResponseObject
    | OpenApiRequestBodyObject
    | OpenApiReferenceObject
    | undefined;
  context: ContextSpec;
  name: string;
  strict: boolean;
  generate: boolean;
  parseType: 'body' | 'response';
  // The refs kept as references; form bodies inline every one.
  policy?: RefPolicy;
}): {
  input: EffectValidationSchemaDefinition;
  isArray: boolean;
  rules?: { min?: number; max?: number };
} => {
  if (!data || !generate) {
    return { input: { functions: [], consts: [] }, isArray: false };
  }

  const resolvedRef = resolveRef(data, context).schema as
    | OpenApiResponseObject
    | OpenApiRequestBodyObject;

  // Only JSON (including `+json` vendor types), form-data and form-urlencoded
  // are handled. Media type parameters (`; charset=utf-8`) are ignored and
  // names match case-insensitively (RFC 9110 §8.3.1), as in `@orval/zod`.
  const contentEntries = Object.entries(resolvedRef.content ?? {});
  const jsonMedia = contentEntries.find(
    isMediaType(String.raw`^application\/([^/;]+\+)?json$`),
  )?.[1];
  const formDataMedia = contentEntries.find(
    isMediaType(String.raw`^multipart\/form-data$`),
  )?.[1];
  // form-urlencoded bodies are plain objects serialized via URLSearchParams,
  // so they validate like JSON (no file fields).
  const formUrlEncodedMedia = contentEntries.find(
    isMediaType(String.raw`^application\/x-www-form-urlencoded$`),
  )?.[1];
  const [contentType, mediaType] = jsonMedia
    ? (['application/json', jsonMedia] as const)
    : formDataMedia
      ? (['multipart/form-data', formDataMedia] as const)
      : formUrlEncodedMedia
        ? (['application/x-www-form-urlencoded', formUrlEncodedMedia] as const)
        : [undefined, undefined];

  const urlEncoded = contentType === 'application/x-www-form-urlencoded';

  const schema = mediaType?.schema;
  if (!schema) {
    return { input: { functions: [], consts: [] }, isArray: false };
  }

  const encoding = mediaType.encoding;
  const resolvedJsonSchema = dereference(
    schema,
    context,
    contentType === 'application/json'
      ? createRootRefPolicy(policy, schema, context)
      : undefined,
  );

  if (resolvedJsonSchema.items && !isTuple(resolvedJsonSchema)) {
    // Emitted as bare expressions (`S.minItems(${min})`), so they get the same
    // finite-number assertion the scalar constraint block applies — nothing
    // upstream validates them.
    const rawMin =
      resolvedJsonSchema.minimum ??
      resolvedJsonSchema.minLength ??
      resolvedJsonSchema.minItems;
    const rawMax =
      resolvedJsonSchema.maximum ??
      resolvedJsonSchema.maxLength ??
      resolvedJsonSchema.maxItems;
    const min = safeNumericConstraint(rawMin, 'minimum/minLength/minItems');
    const max = safeNumericConstraint(rawMax, 'maximum/maxLength/maxItems');

    return {
      input: generateEffectValidationSchemaDefinition(
        parseType === 'body'
          ? removeReadOnlyProperties(
              resolvedJsonSchema.items as OpenApiSchemaObject,
            )
          : (resolvedJsonSchema.items as OpenApiSchemaObject),
        context,
        name,
        strict,
        { required: true, urlEncoded },
      ),
      isArray: true,
      rules: {
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
      },
    };
  }

  const effectiveSchema =
    parseType === 'body'
      ? removeReadOnlyProperties(resolvedJsonSchema)
      : resolvedJsonSchema;

  const isFormData = contentType === 'multipart/form-data';

  return {
    input: isFormData
      ? generateFormDataEffectSchema(
          effectiveSchema,
          context,
          name,
          strict,
          encoding,
        )
      : generateEffectValidationSchemaDefinition(
          effectiveSchema,
          context,
          name,
          strict,
          { required: true, urlEncoded },
        ),
    isArray: false,
  };
};

const getSingleResponse = (
  responses:
    | Record<string, OpenApiResponseObject | OpenApiReferenceObject | undefined>
    | undefined,
) => {
  if (!responses) return;
  return responses['200'] ?? responses['2XX'] ?? responses['2xx'];
};

export const parseParameters = ({
  data,
  context,
  operationName,
  strict,
  generate,
}: {
  data: (OpenApiParameterObject | OpenApiReferenceObject)[] | undefined;
  context: ContextSpec;
  operationName: string;
  strict: {
    param: boolean;
    query: boolean;
    header: boolean;
    body: boolean;
    response: boolean;
  };
  generate: {
    param: boolean;
    query: boolean;
    header: boolean;
    body: boolean;
    response: boolean;
  };
}): {
  headers: EffectValidationSchemaDefinition;
  queryParams: EffectValidationSchemaDefinition;
  params: EffectValidationSchemaDefinition;
} => {
  if (!data) {
    return {
      headers: { functions: [], consts: [] },
      queryParams: { functions: [], consts: [] },
      params: { functions: [], consts: [] },
    };
  }

  const initialDefinitionsByParameters: Record<
    'headers' | 'queryParams' | 'params',
    Record<string, EffectValidationSchemaDefinition>
  > = { headers: {}, queryParams: {}, params: {} };

  // Parameter names can normalize to one constant name, so with reusable
  // schemas every parameter allocates its constants from one registry.
  const constNameRegistry = isReusableSchemasEnabled(context)
    ? seedConstNameRegistry(context)
    : undefined;

  const defs = data.reduce((acc, val) => {
    const { schema: parameter }: { schema: OpenApiParameterObject } =
      resolveRef(val, context);

    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (!('schema' in parameter) || !parameter.in || !parameter.name) {
      return acc;
    }

    const parameterSchema =
      typeof parameter.schema === 'boolean'
        ? toObjectSchema(parameter.schema)
        : parameter.schema;
    const resolvedSchema = {
      ...dereference(parameterSchema, context),
      description: parameter.description,
    };

    const mapStrict = {
      path: strict.param,
      query: strict.query,
      header: strict.header,
    };
    const mapGenerate = {
      path: generate.param,
      query: generate.query,
      header: generate.header,
    };

    if (
      parameter.in !== 'path' &&
      parameter.in !== 'query' &&
      parameter.in !== 'header'
    ) {
      return acc;
    }

    const definition = generateEffectValidationSchemaDefinition(
      resolvedSchema,
      context,
      camel(`${operationName}-${parameter.in}-${parameter.name}`),
      mapStrict[parameter.in],
      { required: parameter.required, constNameRegistry },
    );

    if (parameter.in === 'header' && mapGenerate.header) {
      return {
        ...acc,
        headers: { ...acc.headers, [parameter.name]: definition },
      };
    }
    if (parameter.in === 'query' && mapGenerate.query) {
      return {
        ...acc,
        queryParams: { ...acc.queryParams, [parameter.name]: definition },
      };
    }
    if (parameter.in === 'path' && mapGenerate.path) {
      return {
        ...acc,
        params: { ...acc.params, [parameter.name]: definition },
      };
    }
    return acc;
  }, initialDefinitionsByParameters);

  const toStruct = (
    props: Record<string, EffectValidationSchemaDefinition>,
    isStrict: boolean,
  ): EffectValidationSchemaDefinition => {
    if (Object.keys(props).length === 0) {
      return { functions: [], consts: [] };
    }
    return {
      functions: [[isStrict ? 'strictObject' : 'object', props]],
      consts: [],
    };
  };

  return {
    headers: toStruct(defs.headers, strict.header),
    queryParams: toStruct(defs.queryParams, strict.query),
    params: toStruct(defs.params, strict.param),
  };
};

const generateEffectRoute = (
  { typeName, verb, override }: GeneratorVerbOptions,
  { pathRoute, context }: GeneratorOptions,
) => {
  startRun(context.spec);
  const spec: OpenApiPathItemObject | undefined =
    context.spec.paths?.[pathRoute];

  if (spec == undefined) {
    throw new Error(`No such path ${pathRoute} in ${context.projectName}`);
  }

  const operation = spec[verb];
  const parameters = [
    ...(spec.parameters ?? []),
    ...(operation?.parameters ?? []),
  ];
  const effectOptions = override.effect;

  const parsedParameters = parseParameters({
    data: parameters,
    context,
    operationName: typeName,
    strict: effectOptions.strict,
    generate: effectOptions.generate,
  });

  // A request body drops readOnly keys, so it reads every ref that holds one.
  const policy = createRefPolicy({
    context,
    exactOptional: effectOptions.exactOptional,
  });
  const bodyPolicy = createRefPolicy({
    context,
    exactOptional: effectOptions.exactOptional,
    direction: 'readOnly',
  });
  const requestBody = operation?.requestBody;
  const parsedBody = parseBodyAndResponse({
    data: requestBody,
    context,
    name: camel(`${typeName}-body`),
    strict: effectOptions.strict.body,
    generate: effectOptions.generate.body,
    parseType: 'body',
    policy: bodyPolicy,
  });

  const responses = (
    effectOptions.generateEachHttpStatus
      ? Object.entries(operation?.responses ?? {})
      : [['', getSingleResponse(operation?.responses)]]
  ) as [string, OpenApiResponseObject | OpenApiReferenceObject][];
  const parsedResponses = responses.map(([code, response]) =>
    parseBodyAndResponse({
      data: response,
      context,
      name: camel(`${typeName}-${code}-response`),
      strict: effectOptions.strict.response,
      generate: effectOptions.generate.response,
      parseType: 'response',
      policy,
    }),
  );

  const pascalTypeName = pascal(typeName);
  const useBrandedTypes = effectOptions.useBrandedTypes;
  const brand = (name: string) => (useBrandedTypes ? name : undefined);
  // `version` is output-wide, like `override.zod.version`: an operation or tag
  // override must not switch one file between Effect 3 and Effect 4.
  const isEffectV4 = resolveIsEffectV4(
    context.output.override.effect.version,
    context.output.packageJson,
  );
  const arrayRules = (rules?: { min?: number; max?: number }) => {
    const checks = [
      ...(rules?.min
        ? [
            isEffectV4
              ? `S.isMinLength(${rules.min})`
              : `S.minItems(${rules.min})`,
          ]
        : []),
      ...(rules?.max
        ? [
            isEffectV4
              ? `S.isMaxLength(${rules.max})`
              : `S.maxItems(${rules.max})`,
          ]
        : []),
    ];
    if (checks.length === 0) return '';
    return isEffectV4
      ? `.check(${checks.join(', ')})`
      : checks.map((check) => `.pipe(${check})`).join('');
  };

  const inputParams = parseEffectValidationSchemaDefinition(
    parsedParameters.params,
    context,
    effectOptions.strict.param,
    brand(`${pascalTypeName}Params`),
    effectOptions.exactOptional,
    isEffectV4,
    undefined,
    undefined,
    undefined,
    typeName,
  );
  const inputQueryParams = parseEffectValidationSchemaDefinition(
    parsedParameters.queryParams,
    context,
    effectOptions.strict.query,
    brand(`${pascalTypeName}QueryParams`),
    effectOptions.exactOptional,
    isEffectV4,
    undefined,
    undefined,
    undefined,
    typeName,
  );
  const inputHeaders = parseEffectValidationSchemaDefinition(
    parsedParameters.headers,
    context,
    effectOptions.strict.header,
    brand(`${pascalTypeName}Header`),
    effectOptions.exactOptional,
    isEffectV4,
    undefined,
    undefined,
    undefined,
    typeName,
  );
  const inputBody = parseEffectValidationSchemaDefinition(
    parsedBody.input,
    context,
    effectOptions.strict.body,
    brand(`${pascalTypeName}Body`),
    effectOptions.exactOptional,
    isEffectV4,
    undefined,
    undefined,
    undefined,
    typeName,
  );
  const inputResponses = parsedResponses.map((parsedResponse, idx) =>
    parseEffectValidationSchemaDefinition(
      parsedResponse.input,
      context,
      effectOptions.strict.response,
      brand(pascal(`${typeName}-${responses[idx][0]}-response`)),
      effectOptions.exactOptional,
      isEffectV4,
      undefined,
      undefined,
      undefined,
      typeName,
    ),
  );

  if (
    !inputParams.effect &&
    !inputQueryParams.effect &&
    !inputHeaders.effect &&
    !inputBody.effect &&
    !inputResponses.some((r) => r.effect)
  ) {
    return {
      implementation: '',
      usedComponents: new Set<string>(),
      mutators: [],
    };
  }

  // A constant must not take the name of a component.
  const componentNames = isReusableSchemasEnabled(context)
    ? new Set(getComponentNames(context).values())
    : undefined;
  // Nor a name the module binds by import.
  const taken = componentNames
    ? new Set([...componentNames, ...getReservedNames(context)])
    : undefined;
  if (componentNames) {
    assertNoNameClash(
      [
        inputParams,
        inputQueryParams,
        inputHeaders,
        inputBody,
        ...inputResponses,
      ]
        .map(({ consts }) => consts)
        .join('\n'),
      `operation ${typeName}`,
      componentNames,
      context,
    );
  }
  const constName = (baseName: string) =>
    taken ? allocateConstName(baseName, taken) : baseName;
  const paramsName = constName(`${pascalTypeName}Params`);
  const queryParamsName = constName(`${pascalTypeName}QueryParams`);
  const headerName = constName(`${pascalTypeName}Header`);
  const bodyName = constName(`${pascalTypeName}Body`);
  const bodyItemName = constName(`${pascalTypeName}BodyItem`);
  const responseNames = responses.map(([code]) => {
    const baseName = pascal(`${typeName}-${code}-response`);
    return {
      name: constName(baseName),
      itemName: constName(`${baseName}Item`),
    };
  });
  // Parameters inline every ref, so only the body and responses keep any.
  const usedComponents = new Set(
    [parsedBody.input, ...parsedResponses.map(({ input }) => input)].flatMap(
      (definition) => [...collectRefNames(definition)],
    ),
  );

  return {
    usedComponents,
    implementation: [
      ...(inputParams.consts ? [inputParams.consts] : []),
      ...(inputParams.effect
        ? [`export const ${paramsName} = ${inputParams.effect}`]
        : []),
      ...(inputQueryParams.consts ? [inputQueryParams.consts] : []),
      ...(inputQueryParams.effect
        ? [`export const ${queryParamsName} = ${inputQueryParams.effect}`]
        : []),
      ...(inputHeaders.consts ? [inputHeaders.consts] : []),
      ...(inputHeaders.effect
        ? [`export const ${headerName} = ${inputHeaders.effect}`]
        : []),
      ...(inputBody.consts ? [inputBody.consts] : []),
      ...(inputBody.effect
        ? [
            parsedBody.isArray
              ? `export const ${bodyItemName} = ${inputBody.effect}
export const ${bodyName} = S.Array(${bodyItemName})${arrayRules(parsedBody.rules)}`
              : `export const ${bodyName} = ${inputBody.effect}`,
          ]
        : []),
      ...inputResponses.flatMap((inputResponse, index) => {
        const { name: operationResponse, itemName } = responseNames[index];
        return [
          ...(inputResponse.consts ? [inputResponse.consts] : []),
          ...(inputResponse.effect
            ? [
                parsedResponses[index].isArray
                  ? `export const ${itemName} = ${inputResponse.effect}
export const ${operationResponse} = S.Array(${itemName})${arrayRules(parsedResponses[index].rules)}`
                  : `export const ${operationResponse} = ${inputResponse.effect}`,
              ]
            : []),
        ];
      }),
    ].join('\n\n'),
    mutators: [],
  };
};

export const generateEffect: ClientBuilder = (verbOptions, options) => {
  const { implementation, usedComponents, mutators } = generateEffectRoute(
    verbOptions,
    options,
  );

  return {
    implementation: implementation ? `${implementation}\n\n` : '',
    imports: [
      // Component schemas are runtime values, so they are imported as values.
      ...[...usedComponents].toSorted().map((componentName) => ({
        name: componentName,
        schemaName: componentName,
        values: true,
      })),
      ...getReferencedFormatTypeImports(
        implementation,
        options.context.output.override,
        (config) => [config.effect?.schemaImport],
      ),
    ],
    mutators,
  };
};

const effectClientBuilder: ClientGeneratorsBuilder = {
  client: generateEffect,
  dependencies: getEffectDependencies,
};

export const builder = () => () => effectClientBuilder;

export default builder;
