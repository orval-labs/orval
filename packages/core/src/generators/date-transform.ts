import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import {
  callFormatTypeFunction,
  findModelFormatType,
  getFormatTypeConfig,
  getFormatTypeError,
  getModelFormatType,
  getNamedValueContext,
  getRefInfo,
  getUnnamedValueContext,
  hasNarrowedPropertyNames,
  isBinaryResponseType,
  isPlainStringFormatType,
  isSchemaParameter,
} from '../getters';
import { getGlobalTypeNames, hasScalarEnum } from '../getters/scalar';
import { resolveRef } from '../resolvers/ref';
import {
  getProjectedDiscriminatorMember,
  getWritableDiscriminatorMapping,
} from '../schema-graph/read-only';
import { getRef } from '../schema-graph/refs';
import { getReadonlyRequestBodyView } from '../schema-graph/request-projection';
import type {
  ContextSpec,
  GetterBody,
  GetterParameters,
  GetterProps,
  GetterQueryParam,
  GetterResponse,
  OpenApiNonBooleanSchemaObject,
  OpenApiReferenceObject,
  OpenApiRequestBodyObject,
  OpenApiSchemaObject,
  ResReqTypesValue,
} from '../types';
import {
  getBaseMediaType,
  getMediaTypeKind,
  getUniqueName,
  isInlineSchema,
  isJsonOrNdjsonContentType,
  logger,
  pascal,
  toObjectSchema,
} from '../utils';

type SchemaOrRef = OpenApiSchemaObject | OpenApiReferenceObject;

interface NormalizedSchema {
  schema: OpenApiNonBooleanSchemaObject;
  /** Set when the schema was reached through a `$ref`; drives cycle detection. */
  ref?: string;
  /** True when the schema admits `null`, in either OAS 3.0 or 3.1 spelling. */
  nullable: boolean;
}

const isDateSchema = (schema: OpenApiSchemaObject): boolean =>
  !isBooleanJsonSchema(schema) &&
  schema.const === undefined &&
  schema.enum === undefined &&
  (schema.format === 'date' || schema.format === 'date-time');

/** A date typed as `Date`: unmapped, or mapped to `Date` by `formatType`. */
const isDateTypedSchema = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): boolean =>
  isDateSchema(schema) &&
  (getFormatTypeConfig(
    (schema as OpenApiNonBooleanSchemaObject).format,
    context.output.override,
  )?.type ?? 'Date') === 'Date';

const getDateFormatTypeConfig = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
) =>
  isDateTypedSchema(schema, context)
    ? getFormatTypeConfig(
        (schema as OpenApiNonBooleanSchemaObject).format,
        context.output.override,
      )
    : undefined;

const isNullTypeSchema = (schemaOrRef: SchemaOrRef): boolean => {
  if (!isInlineSchema(schemaOrRef) || isBooleanJsonSchema(schemaOrRef))
    return false;
  const { type } = schemaOrRef;
  return (
    type === 'null' ||
    (Array.isArray(type) && type.length > 0 && type.every((t) => t === 'null'))
  );
};

const hasNullableType = (schema: OpenApiSchemaObject): boolean =>
  !isBooleanJsonSchema(schema) && [schema.type ?? []].flat().includes('null');

/**
 * True when the schema itself names at least one property. An empty
 * `properties: {}` names none: the object getter types it — alongside a
 * schema-valued `additionalProperties` — as the same index signature as a bare
 * map, so it must not count as declaring keys or as needing an object copy.
 */
const hasOwnProperties = (schema: OpenApiSchemaObject): boolean =>
  !isBooleanJsonSchema(schema) &&
  schema.properties !== undefined &&
  Object.keys(schema.properties).length > 0;

/**
 * True when this schema, or any of its `allOf` branches (recursively,
 * through `$ref`s), declares its own `properties` — or is itself a `oneOf`/
 * `anyOf` union whose variants declare theirs. Mirrors `needsObjectCopy`'s
 * `allOf` recursion, but is asked before that function exists in the file, so
 * it stays a narrower, standalone check.
 *
 * Exists so Rule 1 (below) can mean "does this level declare any keys at
 * all" rather than "does this exact schema object have a `properties` key"
 * — an intersection built from `allOf` merges every branch's properties into
 * the same object, and a discriminated (or undiscriminated) union's variants
 * are merged into the same level's type by the getter just as surely, so
 * either is just as unsafe to combine with a map loop as a literal
 * `properties` block on the schema being asked about directly. A `oneOf`/
 * `anyOf` reaching this point is a genuine union, not a nullable wrapper:
 * `normalizeSchema` (called first, below) already unwraps the nullable
 * spellings (`anyOf: [T, null]`, `type: [T, 'null']`) to the bare
 * schema before this check ever sees them, so a nullable map or a nullable
 * map value is unaffected.
 */
const declaresProperties = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
  seenRefs: Set<string> = new Set(),
): boolean => {
  const { schema, ref } = normalizeSchema(schemaOrRef, context);
  if (ref) {
    if (seenRefs.has(ref)) return false;
    seenRefs.add(ref);
  }
  if (isBooleanJsonSchema(schema)) return false;
  if (hasOwnProperties(schema)) return true;
  if (schema.oneOf || schema.anyOf) return true;
  return (schema.allOf ?? []).some((branch: SchemaOrRef) =>
    declaresProperties(branch, context, seenRefs),
  );
};

/**
 * Whether the schema types tuple positions with `prefixItems`, directly or
 * through `allOf`.
 */
const declaresPrefixItems = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
  seenRefs: Set<string> = new Set(),
): boolean => {
  const { schema, ref } = normalizeSchema(schemaOrRef, context);
  if (ref) {
    if (seenRefs.has(ref)) return false;
    seenRefs.add(ref);
  }
  if (isBooleanJsonSchema(schema)) return false;
  if ((schema.prefixItems ?? []).length > 0) return true;
  return (schema.allOf ?? []).some((branch: SchemaOrRef) =>
    declaresPrefixItems(branch, context, seenRefs),
  );
};

/**
 * The effective extra-property schema when this level of the object is a map
 * of same-shaped values, or undefined when it is not.
 *
 * Several shapes contribute nothing (Rule 2): `additionalProperties: true`
 * and `additionalProperties: false` are a permissive/forbidding flag, not a
 * value schema, and an absent `additionalProperties` obviously isn't one
 * either. An array (`additionalProperties: []`, invalid JSON Schema but seen
 * in the wild) and a keyless object (`additionalProperties: {}`, the common
 * "extra keys are allowed, of any shape" idiom) are rejected too: neither
 * has a format, a `$ref`, or any nested shape this walk could ever turn into
 * a statement, so treating either as a real map value schema would only
 * make the items/map conflict check in `buildResolvedStatements` fire on a
 * purely syntactic `!= null` and silently drop an array walk that used to
 * run. Only a non-empty object (a schema, possibly a `$ref` to one) counts
 * as a map's value type.
 *
 * A schema that also declares `properties` — directly, via an `allOf`
 * branch (Rule 1), or as a `oneOf`/`anyOf` union sitting beside
 * `additionalProperties` — is never walked as a map, full stop:
 * `additionalProperties` only governs the keys `properties` doesn't name,
 * and a blind loop over every key would revisit — and, since not every
 * declared property holds a date, potentially corrupt — the composition's
 * own declared properties (or, for a union, whichever variant's properties
 * the discriminator switch just converted). The `allOf` check here only sees
 * branches nested inside *this* schema's own `allOf` array (`{ allOf: [Base],
 * additionalProperties }`); the sibling spelling, where this schema is
 * itself one of a *parent's* `allOf` branches (`allOf: [Base,
 * { additionalProperties }]`), is caught separately in
 * `buildResolvedStatements`, which has visibility into the parent's other
 * branches that this function does not. Distinguishing "the extra keys" from
 * the named ones would need the full set of sibling property names threaded
 * through the walk for no real-world payoff, so a schema declaring both is
 * left to its `properties` statements only. A `oneOf`/`anyOf` whose values
 * are the map's *value* type (`additionalProperties: { oneOf: [...] }`) is
 * unaffected — that union lives one object level down, on the schema
 * `mapValueSchema` returns, not on the schema it's asked about.
 *
 * A `propertyNames` that narrows the key type to a finite set of literals
 * (`enum`, `const`, or a `$ref` to a string enum/const) also disqualifies a
 * schema from map traversal: `getters/object.ts` (`hasNarrowedPropertyNames`)
 * types that combination as `Partial<Record<K, V>>`, not an index signature,
 * so `Object.keys()` (typed `string`) can't index it without a `TS7053`, and
 * even a correctly-typed key would read a value typed `V | undefined` that
 * this walk has no way to narrow. Emit nothing rather than code that doesn't
 * compile. Any other `propertyNames` constraint — `format`, `pattern`,
 * `minLength`, or none at all — still types as a plain index signature
 * (`[key: string]: V`), which a blind `Object.keys` loop indexes fine, so
 * those cases fall through to the traversal below.
 */
const mapValueSchema = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): SchemaOrRef | undefined => {
  if (isBooleanJsonSchema(schema)) return undefined;
  if (declaresProperties(schema, context)) return undefined;
  if (schema.propertyNames && hasNarrowedPropertyNames(schema, context)) {
    return undefined;
  }
  const values = schema.additionalProperties ?? schema.unevaluatedProperties;
  if (!values || typeof values !== 'object') {
    return undefined;
  }
  if (Array.isArray(values)) return undefined;
  if (Object.keys(values).length === 0) return undefined;
  return values as SchemaOrRef;
};

/**
 * Resolves `$ref`s and unwraps the OAS 3.1 spelling of a nullable schema
 * (`anyOf: [<schema>, { type: 'null' }]`) so a nullable date is recognised
 * whichever spelling the document uses, instead of being skipped as an
 * undiscriminated union.
 */
const normalizeSchema = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
  nullable = false,
  seenRefs: Set<string> = new Set(),
): NormalizedSchema => {
  if (isBooleanJsonSchema(schemaOrRef)) {
    return {
      schema: toObjectSchema(schemaOrRef),
      nullable: schemaOrRef,
    };
  }

  if (!isInlineSchema(schemaOrRef) && schemaOrRef.$ref) {
    const ref: string = schemaOrRef.$ref;
    // Guard against a self-referential nullable wrapper (`A: anyOf [A, null]`)
    // sending this resolution loop infinite.
    if (seenRefs.has(ref)) {
      return { schema: {}, ref, nullable };
    }
    seenRefs.add(ref);
    const { schema } = resolveRef<OpenApiSchemaObject>(schemaOrRef, context);
    return {
      ...normalizeSchema(schema, context, nullable, seenRefs),
      ref,
    };
  }

  const schema = schemaOrRef as OpenApiNonBooleanSchemaObject;
  const variants = schema.oneOf ?? schema.anyOf;

  if (
    variants &&
    !schema.discriminator &&
    !schema.properties &&
    !schema.allOf &&
    // The enum types the value, so the variant must not stand in for it.
    !hasScalarEnum(schema)
  ) {
    const nonNullVariants = variants.filter(
      (variant: SchemaOrRef) => !isNullTypeSchema(variant),
    );
    if (
      nonNullVariants.length === 1 &&
      nonNullVariants.length < variants.length
    ) {
      return normalizeSchema(nonNullVariants[0], context, true, seenRefs);
    }
  }

  const allowsNull = (branch: SchemaOrRef): boolean => {
    try {
      return normalizeSchema(branch, context, false, seenRefs).nullable;
    } catch {
      // An unresolvable branch says nothing about `null`.
      return false;
    }
  };
  return {
    schema,
    nullable:
      nullable ||
      hasNullableType(schema) ||
      // A branch without a type, a description for one, allows `null` as well.
      [...(variants ?? []), ...(schema.allOf ?? [])].some(allowsNull),
  };
};

const IDENTIFIER_REGEX = /^[A-Za-z_$][\w$]*$/;

const propertyAccessor = (parent: string, key: string): string =>
  IDENTIFIER_REGEX.test(key)
    ? `${parent}.${key}`
    : `${parent}[${JSON.stringify(key)}]`;

/**
 * `readOnly` schema properties are generated with a `readonly` modifier, so
 * the deserializer cannot assign to them directly. Casting the container to
 * its mutable twin keeps the assignment type-checked — the assigned value
 * must still be a `Date` — without widening anything to `any`.
 */
const mutableCast = (accessor: string): string =>
  // Type queries cannot follow a bracket access with a dotted property.
  // Infer the narrowed container type for paths with quoted keys.
  accessor.includes('[')
    ? `(<T,>(value: T) => value as { -readonly [K in keyof T]: T[K] })(${accessor})`
    : `(${accessor} as { -readonly [K in keyof typeof ${accessor}]: (typeof ${accessor})[K] })`;

const indent = (statements: string[]): string[] =>
  statements.map((statement) => `  ${statement}`);

/**
 * A discriminator mapping value is either a `$ref` or a bare component schema
 * name (OpenAPI allows both); bare names are expanded to the component ref.
 */
const discriminatorMappingRef = (value: string): string =>
  value.startsWith('#') || value.includes('/')
    ? value
    : `#/components/schemas/${value}`;

interface BuildResult {
  statements: string[];
  /**
   * Refs whose expansion re-entered themselves. Propagated up so the schema
   * that closes a cycle can drop its statements entirely — see buildStatements.
   */
  cyclicRefs: Set<string>;
  /**
   * True when the value is handed to a converter, which on the request side
   * copies it itself, so the caller must not.
   */
  delegated?: boolean;
  /** The converter the value is handed to, when that is all that happens. */
  converter?: string;
}

const emptyResult = (): BuildResult => ({
  statements: [],
  cyclicRefs: new Set(),
});

const mergeResults = (results: BuildResult[]): BuildResult => {
  const contributing = results.filter((result) => result.statements.length > 0);
  return {
    statements: contributing.flatMap((result) => result.statements),
    cyclicRefs: new Set(results.flatMap((result) => [...result.cyclicRefs])),
    delegated:
      contributing.length > 0 &&
      contributing.every((result) => result.delegated),
  };
};

interface BuildParams {
  schema: SchemaOrRef;
  /** Expression the statements read from, e.g. `data.log` */
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  /** Assignment target when it differs from `accessor` (readOnly properties). */
  writeAccessor?: string;
  mode: DateTransformMode;
  /**
   * True when an ancestor's `allOf` composition already declares
   * `properties` somewhere in it, so this schema's own `additionalProperties`
   * (if it has one) must not be walked as a map even though, examined in
   * isolation, it looks like a plain map — see the sibling-`allOf` note on
   * `mapValueSchema`. Set when recursing into an `allOf` branch, and also
   * when recursing into a discriminated-union variant: unlike `items`, map
   * values and object properties (which do start a fresh object level and
   * leave this unset), a variant is resolved against the very same accessor
   * as the `switch` itself — that level is guaranteed at runtime to carry
   * the discriminator property, so a variant that is a bare map is exactly
   * as unsafe to walk with a blind `Object.keys` loop as an `allOf` branch
   * sitting beside a properties-declaring sibling is.
   */
  mapSuppressed?: boolean;
  /**
   * The TypeScript type of the value at `accessor`, spelled from the helper's
   * own type, when it can be: it types a recursive schema's converter. Unset
   * under a union, whose members a property can't be looked up on.
   */
  typePath?: string;
  /**
   * Expands a recursive schema here rather than calling its converter: the
   * converter's own body, and a discriminator mapping target, whose value the
   * `switch` narrows from the union.
   */
  inlineRef?: boolean;
  /**
   * The value is shared with other `allOf` branches, so it is typed as more
   * than the `$ref`: a request converter's result is cast back to it, and its
   * type doesn't type the converter.
   */
  castConverterResult?: boolean;
  /**
   * True when the caller already skips a `null` or `undefined` value at
   * `accessor` (an optional property's `if (x != null)`, a nullable element's
   * early return), so a leaf there needs no check of its own.
   */
  nullGuarded?: boolean;
  /**
   * Accessors already converted by a plain-string `formatType` `decode`/`encode`
   * along the current execution path, so overlapping `allOf` / union branches
   * do not apply a string-to-string transform twice to the same accessor.
   */
  seenStringLeaves?: Set<string>;
}

/**
 * The recursive schemas one `deserialize{Op}Response` or
 * `serialize{Op}Request` reaches. Expanding a schema that refers back to
 * itself would never end, so each is converted by a `convert{Type}` function
 * declared inside the helper, which calls itself and the others.
 *
 * Whether a converter converts anything and the type to declare it with are
 * only known once the walk has seen its schema, so the walk runs again until
 * neither changes. A converter is first assumed to convert nothing. One whose
 * type can't be spelled, because the schema is only reached through a union or
 * beside other `allOf` branches, is expanded in place as before, and dropped
 * where its cycle closes.
 */
interface RecursionScope {
  /** The type names the helper imports, which a converter's type uses as is. */
  typeNames: Set<string>;
  /**
   * The type names the helper's types refer to, which a local alias must not
   * shadow, its own aliases included.
   */
  usedTypeNames: Set<string>;
  /** Whether each schema refers back to itself. */
  recursive: Map<string, boolean>;
  /** Whether each converter converts something, as far as is known. */
  nonEmpty: Map<string, boolean>;
  /** Each converter's type, the schema's type name. */
  types: Map<string, string>;
  /**
   * The local aliases declaring the type names the helper doesn't import,
   * spelled from the first value whose type could be.
   */
  aliases: Map<string, string>;
  /** Converters without a type, whose schemas are expanded in place. */
  untyped: Set<string>;
  /**
   * The converters built by the current walk, by ref, with the leaves each
   * converts relative to the value it is called on (`.at`, `.child{=>…}`).
   */
  built: Map<
    string,
    { name: string; implementation: string; leaves: Set<string> }
  >;
  /** Refs whose converter is being built. */
  building: Set<string>;
  /** Refs whose converter was assumed empty while it was being built. */
  assumedEmpty: Set<string>;
  /** Converters typed after the walk had built them untyped. */
  typedLate: Set<string>;
  /** Recursive schemas with dates the walk dropped where their cycle closed. */
  dropped: Set<string>;
  /**
   * How often a converter had no type, up to twice. What a union reaches could
   * then close a cycle and drop dates outside it. From the first time on, a
   * union with an array or `null` variant is skipped, and one that can be
   * `null` gets no `switch` on its tag. The second time, no union gets one.
   */
  untypedRounds: 0 | 1 | 2;
}

const COMPONENT_SCHEMA_REF_REGEX = /^#\/components\/schemas\/[^/]+$/;

/** The schemas directly inside `schema`, `$ref`s left unresolved. */
const getSubschemas = (schema: OpenApiNonBooleanSchemaObject): unknown[] => [
  ...Object.values(schema.properties ?? {}),
  ...(Array.isArray(schema.items) ? schema.items : [schema.items]),
  ...(schema.prefixItems ?? []),
  schema.additionalProperties ?? schema.unevaluatedProperties,
  ...(schema.allOf ?? []),
  ...(schema.oneOf ?? []),
  ...(schema.anyOf ?? []),
];

/**
 * True when `schemaOrRef`, or anything it refers to, satisfies `matches`:
 * `$ref` the schema it is asked about, for recursion, or a value the walk
 * converts, for the warning on a dropped recursive schema and to skip a walk
 * that converts nothing.
 */
const reachesSchema = (
  schemaOrRef: unknown,
  context: ContextSpec,
  matches: (schema: OpenApiNonBooleanSchemaObject, ref?: string) => boolean,
  seenRefs: Set<string> = new Set(),
): boolean => {
  if (schemaOrRef === null || typeof schemaOrRef !== 'object') return false;
  if ('$ref' in schemaOrRef && typeof schemaOrRef.$ref === 'string') {
    const ref = schemaOrRef.$ref;
    if (matches({}, ref)) return true;
    if (seenRefs.has(ref)) return false;
    seenRefs.add(ref);
    try {
      const { schema } = resolveRef<OpenApiSchemaObject>(
        schemaOrRef as OpenApiReferenceObject,
        context,
      );
      return reachesSchema(schema, context, matches, seenRefs);
    } catch {
      return false;
    }
  }
  const schema = schemaOrRef as OpenApiNonBooleanSchemaObject;
  return (
    matches(schema) ||
    getSubschemas(schema).some((child) =>
      reachesSchema(child, context, matches, seenRefs),
    )
  );
};

/**
 * True when the walk calls a converter for this `$ref`: a component schema
 * that refers back to itself, with a plain model type (not a generic alias
 * bound through `$defs` or `$dynamicAnchor`). Under Zod schema types, which
 * stop at the recursion and so don't match from one level to the next, a
 * recursive schema is still expanded in place and dropped.
 */
const callsConverter = (
  recursion: RecursionScope,
  schemaOrRef: SchemaOrRef,
  schema: OpenApiNonBooleanSchemaObject,
  ref: string,
  context: ContextSpec,
): boolean => {
  if (
    !COMPONENT_SCHEMA_REF_REGEX.test(ref) ||
    recursion.untyped.has(ref) ||
    (typeof schemaOrRef === 'object' && '$defs' in schemaOrRef) ||
    '$dynamicAnchor' in schema
  ) {
    return false;
  }
  const namedContext = getNamedValueContext(context);
  // getUnnamedValueContext only makes a new context under Zod schema types.
  if (getUnnamedValueContext(namedContext) !== namedContext) return false;
  let recursive = recursion.recursive.get(ref);
  if (recursive === undefined) {
    recursive = reachesSchema(
      schema,
      namedContext,
      (_, childRef) => childRef === ref,
    );
    recursion.recursive.set(ref, recursive);
  }
  return recursive;
};

/**
 * True when the schema, or an `allOf` branch of it, walks its
 * `additionalProperties` as a map. Only such a schema converts differently
 * under `mapSuppressed`, so only it is expanded in place there.
 */
const walksOwnMap = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
  seenRefs: Set<string> = new Set(),
): boolean => {
  const { schema, ref } = normalizeSchema(schemaOrRef, context);
  if (ref) {
    if (seenRefs.has(ref)) return false;
    seenRefs.add(ref);
  }
  return (
    mapValueSchema(schema, context) !== undefined ||
    (schema.allOf ?? []).some((branch: SchemaOrRef) =>
      walksOwnMap(branch, context, seenRefs),
    )
  );
};

/**
 * The name of the converter for the recursive schema `ref`, building it first
 * if this walk hasn't, or undefined when it converts nothing. See
 * {@link RecursionScope}.
 */
const useConverter = (
  recursion: RecursionScope,
  ref: string,
  typePath: string | undefined,
  context: ContextSpec,
  mode: DateTransformMode,
): string | undefined => {
  const namedContext = getNamedValueContext(context);
  const typeName = getRefInfo(ref, namedContext).name;
  const name = `convert${typeName}`;
  const { schema, nullable } = normalizeSchema({ $ref: ref }, namedContext);
  if (!recursion.types.has(ref)) {
    if (recursion.typeNames.has(typeName)) {
      recursion.types.set(
        ref,
        nullable ? `NonNullable<${typeName}>` : typeName,
      );
    } else if (typePath) {
      let alias = typeName;
      for (let n = 2; recursion.usedTypeNames.has(alias); n++) {
        alias = `${typeName}${n}`;
      }
      recursion.usedTypeNames.add(alias);
      recursion.types.set(ref, alias);
      recursion.aliases.set(ref, `type ${alias} = NonNullable<${typePath}>;`);
    }
    if (
      recursion.types.has(ref) &&
      (recursion.built.has(ref) || recursion.building.has(ref))
    ) {
      recursion.typedLate.add(ref);
    }
  }
  if (recursion.building.has(ref)) {
    if (!recursion.nonEmpty.get(ref)) recursion.assumedEmpty.add(ref);
  } else if (!recursion.built.has(ref)) {
    recursion.building.add(ref);
    try {
      const type = recursion.types.get(ref);
      const bodyLeaves = new Set<string>();
      const body = buildStatements({
        schema: { $ref: ref },
        accessor: mode.converterAccessor,
        context: namedContext,
        visitedRefs: new Set(),
        depth: 0,
        mode,
        typePath: type,
        inlineRef: true,
        seenStringLeaves: bodyLeaves,
      });
      if (body.statements.length > 0) recursion.nonEmpty.set(ref, true);
      const root = mode.converterAccessor;
      recursion.built.set(ref, {
        name,
        leaves: new Set(
          [...bodyLeaves]
            .filter((leaf) => isWithin(leaf, root))
            .map((leaf) => leaf.slice(root.length)),
        ),
        implementation: mode.converterDeclaration({
          name,
          type: type ?? 'never',
          schema,
          context: namedContext,
          body,
        }),
      });
    } finally {
      recursion.building.delete(ref);
    }
  }
  return recursion.nonEmpty.get(ref) ? name : undefined;
};

/**
 * Whether the tracker key `leaf` is `accessor` itself or a leaf below it.
 */
const isWithin = (leaf: string, accessor: string) =>
  leaf === accessor ||
  leaf.startsWith(`${accessor}.`) ||
  leaf.startsWith(`${accessor}[`) ||
  leaf.startsWith(`${accessor}{`);

/**
 * The tracker key of a converter call on `accessor`. It extends the accessor
 * the way a nested leaf does (`{` as a map's `{*}`), so the container walks
 * carry it with the value's other leaves.
 */
const converterLeaf = (accessor: string, name: string) =>
  `${accessor}{=>${name}}`;

const buildStatements = ({
  schema: schemaOrRef,
  accessor,
  context,
  visitedRefs,
  depth,
  writeAccessor,
  mode,
  mapSuppressed,
  typePath,
  inlineRef,
  castConverterResult,
  nullGuarded,
  seenStringLeaves = new Set(),
}: BuildParams): BuildResult => {
  const { schema, ref } = normalizeSchema(schemaOrRef, context);
  const { recursion } = mode;
  if (
    ref &&
    recursion &&
    !inlineRef &&
    !mode.discovering &&
    !(mapSuppressed && walksOwnMap(schemaOrRef, context)) &&
    callsConverter(recursion, schemaOrRef, schema, ref, context)
  ) {
    const name = useConverter(recursion, ref, typePath, context, mode);
    if (!name) return emptyResult();
    // A converter converts the whole value, so an overlapping walk that
    // reaches the same value (an `items` loop and a tuple position, or two
    // `items` branches) calls it once; the tracker records it like a leaf,
    // keyed by the converter too, so a different converter (`allOf` of two
    // recursive schemas) still runs.
    const converterKey = converterLeaf(accessor, name);
    if (seenStringLeaves.has(converterKey)) return emptyResult();
    seenStringLeaves.add(converterKey);
    // The leaves the converter converts are recorded too, so an inline walk
    // of the same value (a tuple position typed apart) skips them.
    for (const leaf of recursion.built.get(ref)?.leaves ?? []) {
      seenStringLeaves.add(accessor + leaf);
    }
    return {
      statements: mode.converterStatements({
        read: accessor,
        write: writeAccessor ?? accessor,
        name,
        schema: schemaOrRef,
        context,
        cast: castConverterResult,
      }),
      cyclicRefs: new Set(),
      delegated: true,
      converter: name,
    };
  }
  if (ref) {
    if (visitedRefs.has(ref)) {
      return { statements: [], cyclicRefs: new Set([ref]) };
    }
    visitedRefs.add(ref);
  }

  // `finally` (rather than a delete on the success path) keeps the shared
  // visitedRefs set consistent even when a nested resolution throws — a
  // leaked entry would make a later, non-cyclic branch look cyclic and
  // silently drop its conversions.
  try {
    return buildResolvedStatements({
      schema,
      ref,
      accessor,
      context: ref ? getNamedValueContext(context) : context,
      visitedRefs,
      depth,
      writeAccessor,
      mode,
      mapSuppressed,
      typePath,
      castConverterResult,
      nullGuarded,
      seenStringLeaves,
    });
  } finally {
    if (ref) visitedRefs.delete(ref);
  }
};

const buildResolvedStatements = ({
  schema,
  ref,
  accessor,
  context,
  visitedRefs,
  depth,
  writeAccessor,
  mode,
  mapSuppressed,
  typePath,
  castConverterResult,
  nullGuarded = false,
  seenStringLeaves,
}: {
  schema: OpenApiSchemaObject;
  ref?: string;
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  writeAccessor?: string;
  mode: DateTransformMode;
  mapSuppressed?: boolean;
  typePath?: string;
  castConverterResult?: boolean;
  nullGuarded?: boolean;
  seenStringLeaves: Set<string>;
}): BuildResult => {
  if (isBooleanJsonSchema(schema)) return emptyResult();
  // The enum types the value as its literals, so a date in the composition
  // beside it must not convert the value.
  if (hasScalarEnum(schema)) return emptyResult();

  const scopedSeenStringLeaves = ref
    ? new Set(seenStringLeaves)
    : seenStringLeaves;

  let result: BuildResult;
  // An ancestor allOf branch declaring `properties` makes a map loop unsafe
  // at every branch of the composition, including one — like this schema —
  // that has no properties/allOf of its own to show that on its own account
  // (the "idiomatic spelling" bypass: `allOf: [Base, { additionalProperties }]`,
  // where Base is a *sibling* array element, invisible to `mapValueSchema`
  // when it only looks at the schema it's given). Recomputing it here (rather
  // than only trusting the inherited flag) also makes this schema's own
  // `allOf` branches (nested one level deeper) covered without relying on
  // `mapValueSchema`'s own narrower check.
  const mapSuppressedHere =
    mapSuppressed || declaresProperties(schema, context);
  const mapValue = mapSuppressedHere
    ? undefined
    : mapValueSchema(schema, context);

  if (mode.isLeaf(schema, context)) {
    const formatType = getModelFormatType(schema, context);
    if (isPlainStringFormatType(formatType)) {
      if (scopedSeenStringLeaves.has(accessor)) {
        result = emptyResult();
      } else {
        scopedSeenStringLeaves.add(accessor);
        result = {
          statements: [
            mode.leafStatement(
              accessor,
              writeAccessor ?? accessor,
              schema,
              context,
              nullGuarded,
            ),
          ],
          cyclicRefs: new Set(),
        };
      }
    } else {
      result = {
        statements: [
          mode.leafStatement(
            accessor,
            writeAccessor ?? accessor,
            schema,
            context,
            nullGuarded,
          ),
        ],
        cyclicRefs: new Set(),
      };
    }
  } else if (
    isArrayShaped(schema, context) &&
    ((mode.dropArrayObjectConflict && needsObjectCopy(schema, context)) ||
      mapValue != null)
  ) {
    // An array-shaped schema (`items`, directly or through `allOf`) that is
    // also object-shaped cannot be walked as both, so it emits nothing:
    // - with `properties`, only the request direction drops it — its copy
    //   would spread the value as an object and then reassign it via `.map()`
    //   (a runtime TypeError, or a `const` reassignment at the body root),
    //   whereas the response walk's in-place loops merely coexist;
    // - with a map-valued `additionalProperties`, both directions drop it —
    //   an index-based loop and a key-based loop over the same value cannot
    //   be combined, and the request copy would turn the array into a plain
    //   object at runtime.
    // `needsObjectCopy` is coarse on purpose (see its own docstring), so an
    // array-shaped schema carrying a sibling `oneOf`/`anyOf`/`discriminator`
    // that itself ends up emitting nothing still trips this drop in the
    // request direction — an exotic spelling, and no worse than the
    // pre-existing `schema.discriminator` arm already being just as coarse.
    result = emptyResult();
  } else {
    // allOf, items and properties are siblings in JSON Schema, not
    // mutually-exclusive branches — a schema can combine `allOf` with its
    // own `properties` (or, less commonly, `items`), and every one of them
    // must contribute its date statements.
    const allOf: SchemaOrRef[] = schema.allOf ?? [];
    // A lone `allOf` branch, the OAS 3.0 spelling of a nullable or described
    // `$ref`, has the whole value to itself.
    const shared =
      allOf.length > 1 ||
      hasOwnProperties(schema) ||
      !!(schema.items ?? schema.oneOf ?? schema.anyOf ?? mapValue);
    const buildBranch = (branch: SchemaOrRef) =>
      buildStatements({
        schema: branch,
        accessor,
        context,
        visitedRefs,
        depth,
        writeAccessor,
        mode,
        mapSuppressed: mapSuppressedHere,
        typePath: shared ? undefined : typePath,
        castConverterResult: castConverterResult || shared,
        nullGuarded,
        seenStringLeaves: scopedSeenStringLeaves,
      });
    // Tuple walks are generated after every `items` walk at this level, so a
    // position an items loop also converts is left to the loop whichever
    // branch comes first. The statements keep their schema order.
    const tupleBranches = allOf.map((branch) =>
      declaresPrefixItems(branch, context),
    );
    const allOfResults = allOf.map((branch, index) =>
      tupleBranches[index] ? emptyResult() : buildBranch(branch),
    );

    const propertiesResult = schema.properties
      ? buildPropertiesStatements({
          properties: schema.properties,
          required: schema.required,
          accessor,
          context,
          visitedRefs,
          depth,
          mode,
          typePath,
          seenStringLeaves: scopedSeenStringLeaves,
        })
      : emptyResult();

    const unionResult = buildUnionStatements({
      schema,
      shared: castConverterResult || allOf.length > 0,
      accessor,
      context,
      visitedRefs,
      depth,
      writeAccessor,
      mode,
      seenStringLeaves: scopedSeenStringLeaves,
    });

    // A tuple's `prefixItems` positions are typed one by one, and `items`
    // only types the elements after them.
    const prefixItems: SchemaOrRef[] = mode.prefixItemsStatements
      ? (schema.prefixItems ?? [])
      : [];
    const itemsResult = schema.items
      ? mode.arrayStatements({
          items: schema.items,
          accessor,
          writeAccessor,
          context,
          visitedRefs,
          depth,
          mode,
          typePath: typePath && `NonNullable<${typePath}>[number]`,
          seenStringLeaves: scopedSeenStringLeaves,
          start: prefixItems.length,
        })
      : emptyResult();

    allOf.forEach((branch, index) => {
      if (tupleBranches[index]) allOfResults[index] = buildBranch(branch);
    });
    const prefixItemsResult =
      prefixItems.length > 0 && mode.prefixItemsStatements
        ? mode.prefixItemsStatements({
            prefixItems,
            accessor,
            context,
            visitedRefs,
            depth,
            mode,
            typePath,
            seenStringLeaves: scopedSeenStringLeaves,
          })
        : emptyResult();

    const mapResult = mapValue
      ? mode.mapStatements({
          values: mapValue,
          accessor,
          writeAccessor,
          context: getNamedValueContext(context),
          visitedRefs,
          depth,
          mode,
          typePath: typePath && `NonNullable<${typePath}>[string]`,
          seenStringLeaves: scopedSeenStringLeaves,
        })
      : emptyResult();

    result = mergeResults([
      ...allOfResults,
      unionResult,
      prefixItemsResult,
      itemsResult,
      mapResult,
      propertiesResult,
    ]);
  }

  if (ref) {
    if (result.cyclicRefs.has(ref)) {
      // Recursive schema. Converting only the levels reached before the cycle
      // closes would leave deeper dates as strings while the generated types
      // claim `Date`, so emit nothing for the whole subtree instead. Sibling
      // (non-recursive) fields are unaffected.
      if (
        mode.recursion &&
        reachesSchema(schema, context, (child) => mode.isLeaf(child, context))
      ) {
        mode.recursion.dropped.add(ref);
      }
      const cyclicRefs = new Set(result.cyclicRefs);
      cyclicRefs.delete(ref);
      result = { statements: [], cyclicRefs };
    } else {
      for (const seen of scopedSeenStringLeaves) {
        seenStringLeaves.add(seen);
      }
    }
  }

  return result;
};

/**
 * True when the subtree assigns to the accessor itself (a date, possibly
 * wrapped in `allOf` or a nullable union) rather than into its properties or
 * elements.
 *
 * Callers: the response direction's in-place array and map builders, where
 * such elements must be written back through the array or map slot (a
 * hoisted `const` would make the generated assignment reassign a const); and
 * the shared property builder (both directions), where it distinguishes a
 * required date leaf (unguarded — a response's `typeof x === 'string'` check
 * leaves `undefined` as it is, and a request's `instanceof Date` or
 * `formatType` encode passes it through) from a required container (object
 * copy or shallow mutation, array `.map` or in-place loop, map copy or key
 * loop, or union dispatch), which must be null-guarded in both directions so
 * an omitted container isn't turned into `{}`, thrown on, or dereferenced
 * before the caller can handle it. Every use asks the same question — "does
 * this write straight to the accessor, or into something reached through
 * it?" — regardless of which formats a given direction converts, so it
 * checks the format directly rather than taking a `mode` parameter.
 */
const writesToAccessorItself = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
  seenRefs: Set<string> = new Set(),
): boolean => {
  const { schema, ref } = normalizeSchema(schemaOrRef, context);
  if (ref) {
    if (seenRefs.has(ref)) return false;
    seenRefs.add(ref);
  }
  const schemaContext = ref ? getNamedValueContext(context) : context;
  const formatType = getModelFormatType(schema, schemaContext);
  if (
    isDateTypedSchema(schema, schemaContext) ||
    (formatType !== undefined &&
      (!isPlainStringFormatType(formatType) ||
        formatType.decode !== undefined ||
        formatType.encode !== undefined))
  ) {
    return true;
  }
  return (schema.allOf ?? []).some((branch: SchemaOrRef) =>
    writesToAccessorItself(branch, schemaContext, seenRefs),
  );
};

/**
 * Responses and requests walk the same schema: ref resolution, cycle guards,
 * `allOf` merging, property iteration and discriminated-union dispatch are
 * identical in both directions. They differ in which formats convert, what a
 * leaf converts to, and how containers are traversed — a response mutates the
 * payload it just parsed, a request must copy what it touches because the
 * object belongs to the caller.
 */
interface DateTransformMode {
  /** Schemas this direction converts. */
  isLeaf: (schema: OpenApiSchemaObject, context: ContextSpec) => boolean;
  /**
   * Conversion statement. `write` differs from `read` only for readOnly props.
   * `nullGuarded` is the `BuildParams` flag of the same name.
   */
  leafStatement: (
    read: string,
    write: string,
    schema: OpenApiSchemaObject,
    context: ContextSpec,
    nullGuarded: boolean,
  ) => string;
  /**
   * Statements emitted once per property whose subtree produced statements,
   * immediately before those statements. Never invoked for the root
   * accessor (the caller's own copy is handled outside this walk), for
   * array elements (handled by `arrayStatements`), or for discriminated-
   * union variants (covered by the parent property's own prelude).
   */
  objectPrelude: (
    accessor: string,
    schema: SchemaOrRef,
    context: ContextSpec,
    writeAccessor?: string,
  ) => string[];
  /** Traversal of an array container. */
  arrayStatements: (params: ArrayStatementsParams) => BuildResult;
  /**
   * Traversal of a tuple's `prefixItems` positions. Unset in a direction
   * that does not walk them.
   */
  prefixItemsStatements?: (params: PrefixItemsStatementsParams) => BuildResult;
  /** Traversal of an `additionalProperties` map container. */
  mapStatements: (params: MapStatementsParams) => BuildResult;
  /** Assignment target for a property when it differs from the read accessor. */
  propertyWriteAccessor: (
    accessor: string,
    key: string,
    propertySchema: OpenApiSchemaObject,
  ) => string | undefined;
  /**
   * Properties this direction must not touch. The two directions disagree on
   * purpose: a response is the server's own payload, so a `readOnly`
   * property is exactly the kind of field it must convert (through its
   * mutable cast); a request body is written by the client, and OpenAPI
   * `readOnly` means the field is server-populated and response-only, so
   * writing it into a request is semantically wrong, not merely untypeable.
   */
  skipProperty: (schema: OpenApiSchemaObject) => boolean;
  /**
   * When true, a schema that is both array-shaped (`items`) and
   * object-shaped (own `properties`, a discriminator, or an `allOf` branch
   * that is either) emits no statements at all, rather than combining an
   * array walk with an object walk. The response direction can freely
   * combine the two — `items` becomes a for-loop over the array in place and
   * `properties` becomes plain field writes, and neither touches the
   * other's code. The request direction cannot: it reassigns the container
   * itself to build the transformed array (`copy = copy.map(...)`), which
   * cannot also be the object the object branch shallow-copies and writes
   * into. Emitting both breaks compilation at the root (`copy` is declared
   * `const`) and crashes at runtime when nested under a property (an array
   * spread into `{ ...copy.x }`, then `.map` called on the result). Emitting
   * nothing instead follows the same rule already applied to recursive
   * schemas: emit nothing rather than wrong code.
   */
  dropArrayObjectConflict: boolean;
  /**
   * Leaves an absent property absent, even a required one, since the body may
   * be of another media type.
   */
  guardsRequired?: boolean;
  /** Set when recursive schemas are converted, see {@link RecursionScope}. */
  recursion?: RecursionScope;
  /**
   * Set while a union variant is walked only to learn its cycles: recursive
   * schemas are expanded in place there, so that their cycles are found.
   */
  discovering?: boolean;
  /** The value a converter's statements work on. */
  converterAccessor: string;
  /** Statements calling a converter. */
  converterStatements: (call: {
    read: string;
    write: string;
    name: string;
    schema: SchemaOrRef;
    context: ContextSpec;
    /** See `BuildParams.castConverterResult`. */
    cast?: boolean;
  }) => string[];
  /** Declaration of a converter. */
  converterDeclaration: (converter: {
    name: string;
    type: string;
    schema: OpenApiSchemaObject;
    context: ContextSpec;
    body: BuildResult;
  }) => string;
}

interface ArrayStatementsParams {
  items: SchemaOrRef;
  accessor: string;
  writeAccessor?: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  mode: DateTransformMode;
  /** The type of an element, see `BuildParams.typePath`. */
  typePath?: string;
  seenStringLeaves: Set<string>;
  /**
   * Index of the first element `items` applies to: the number of the tuple's
   * `prefixItems`, which type the elements before it.
   */
  start?: number;
}

interface PrefixItemsStatementsParams {
  prefixItems: SchemaOrRef[];
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  mode: DateTransformMode;
  /** The type of the tuple, see `BuildParams.typePath`. */
  typePath?: string;
  seenStringLeaves: Set<string>;
}

interface MapStatementsParams {
  /** The `additionalProperties` value schema. */
  values: SchemaOrRef;
  accessor: string;
  writeAccessor?: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  mode: DateTransformMode;
  /** The type of a value, see `BuildParams.typePath`. */
  typePath?: string;
  seenStringLeaves: Set<string>;
}

/** The elements an `items` loop over `accessor` visits: those from `start` on. */
interface ElementRange {
  accessor: string;
  start: number;
  /**
   * The element the loop stops before, when it does not run to the end. A
   * loop over the single element `start` also skips the leaves a tuple walk
   * recorded at that position (`accessor[N]`).
   */
  until?: number;
}

/**
 * The key an `items` loop records its string leaves under: `accessor[*]` for
 * a loop over every element, `accessor[N..]` for one that starts after a
 * tuple's `N` `prefixItems`.
 */
const elementsKey = (accessor: string, start: number) =>
  start === 0 ? `${accessor}[*]` : `${accessor}[${start}..]`;

/**
 * If `leaf` was recorded by an `items` loop over `accessor` whose elements
 * include every element from `from` on, returns the rest of the leaf after
 * the loop's key. A loop that starts later does not cover `from`.
 */
const coveredElementLeaf = (
  accessor: string,
  from: number,
  leaf: string,
): string | undefined => {
  const open = `${accessor}[`;
  if (!leaf.startsWith(open)) return undefined;
  const tail = leaf.slice(open.length);
  if (tail.startsWith('*]')) return tail.slice(2);
  const match = /^(\d+)\.\.\]/.exec(tail);
  if (!match || Number(match[1]) > from) return undefined;
  return tail.slice(match[0].length);
};

/**
 * Walks a container's elements under a loop-local name with the string
 * leaves the caller's tracker holds for that container. Unrelated containers
 * share loop-local names, so the tracker keys each leaf by the container's
 * own path instead, and a second walk of the same container skips the leaves
 * the first one converted.
 */
const walkElements = (
  container: string,
  local: string,
  seenStringLeaves: Set<string>,
  walk: (elementLeaves: Set<string>) => BuildResult,
  range?: ElementRange,
): BuildResult => {
  const elementLeaves = new Set<string>();
  for (const leaf of seenStringLeaves) {
    if (range) {
      const covered = coveredElementLeaf(range.accessor, range.start, leaf);
      if (covered !== undefined) elementLeaves.add(local + covered);
      const position = `${range.accessor}[${range.start}]`;
      if (range.until === range.start + 1 && isWithin(leaf, position)) {
        elementLeaves.add(local + leaf.slice(position.length));
      }
    } else if (leaf.startsWith(container)) {
      elementLeaves.add(local + leaf.slice(container.length));
    }
  }
  const result = walk(elementLeaves);
  // A loop that stops early records a leaf from its start on only where the
  // elements from its end on hold it too: the leaves it skipped at a single
  // position, or converted in its range only, do not hold beyond it.
  const { until } = range ?? {};
  const beyond = new Set<string>();
  if (range && until !== undefined) {
    for (const leaf of seenStringLeaves) {
      const covered = coveredElementLeaf(range.accessor, until, leaf);
      if (covered !== undefined) beyond.add(covered);
    }
  }
  for (const leaf of elementLeaves) {
    if (!isWithin(leaf, local)) continue;
    const suffix = leaf.slice(local.length);
    if (until !== undefined && !beyond.has(suffix)) continue;
    seenStringLeaves.add(container + suffix);
  }
  return result;
};

/**
 * Where an `items` loop over `accessor` from `start` on must be split, in
 * ascending order: the start of each other loop over the same array that
 * starts later (`accessor[N..]`), which has converted its leaves from there
 * on only, and both sides of each position a tuple walk converted
 * (`accessor[N]`), whose leaves hold at that position only.
 */
const elementBounds = (
  accessor: string,
  start: number,
  seenStringLeaves: Set<string>,
): number[] => {
  const open = `${accessor}[`;
  const bounds = new Set<number>([start]);
  for (const leaf of seenStringLeaves) {
    if (!leaf.startsWith(open)) continue;
    const tail = leaf.slice(open.length);
    const later = /^(\d+)\.\.\]/.exec(tail);
    if (later && Number(later[1]) > start) bounds.add(Number(later[1]));
    const position = /^(\d+)\](?=$|[.[{])/.exec(tail);
    if (position && Number(position[1]) >= start) {
      bounds.add(Number(position[1]));
      bounds.add(Number(position[1]) + 1);
    }
  }
  return [...bounds].toSorted((a, b) => a - b);
};

const buildInPlaceItemsStatements = (
  params: ArrayStatementsParams,
): BuildResult => {
  const { accessor, seenStringLeaves, start = 0 } = params;
  // The elements a loop over the same array converted only in part are
  // walked apart: one loop per range, each skipping what reached all of it.
  const bounds = elementBounds(accessor, start, seenStringLeaves);
  if (bounds.length === 1) return buildInPlaceItemsLoop(params, start);
  // Built from the last range back: a range records a leaf from its start
  // on only where the ranges after it hold it, and they must not read it.
  const results: BuildResult[] = [];
  for (let segment = bounds.length - 1; segment >= 0; segment--) {
    results[segment] = buildInPlaceItemsLoop(
      params,
      bounds[segment],
      bounds[segment + 1],
    );
  }
  return mergeResults(results);
};

/**
 * One in-place loop over the elements of `accessor` from `from` up to, but
 * not including, `to` (the end of the array when unset).
 */
const buildInPlaceItemsLoop = (
  {
    items,
    accessor,
    context,
    visitedRefs,
    depth,
    mode,
    typePath,
    seenStringLeaves,
  }: ArrayStatementsParams,
  from: number,
  to?: number,
): BuildResult => {
  const index = `i${depth}`;
  const elements = elementsKey(accessor, from);
  const range = {
    accessor,
    start: from,
    until: to,
  };
  const { nullable } = normalizeSchema(items, context);
  const bound =
    to === undefined
      ? `${index} < ${accessor}.length`
      : `${index} < ${to} && ${index} < ${accessor}.length`;
  const loopHeader = `for (let ${index} = ${from}; ${bound}; ${index}++) {`;

  if (writesToAccessorItself(items, context)) {
    const element = `${accessor}[${index}]`;
    const inner = walkElements(
      elements,
      `${element}!`,
      seenStringLeaves,
      (elementLeaves) =>
        buildStatements({
          schema: items,
          // The loop bound keeps the index in range, so the read is asserted
          // non-null for `noUncheckedIndexedAccess`; the write stays
          // unasserted.
          accessor: `${element}!`,
          writeAccessor: context.output.override.useReadonlyArrays
            ? `${mutableCast(accessor)}[${index}]`
            : element,
          context,
          visitedRefs,
          depth: depth + 1,
          mode,
          typePath,
          seenStringLeaves: elementLeaves,
        }),
      range,
    );
    if (inner.statements.length === 0) return inner;

    const body = nullable
      ? [`if (${element} != null) {`, ...indent(inner.statements), '}']
      : inner.statements;

    return {
      statements: [loopHeader, ...indent(body), '}'],
      cyclicRefs: inner.cyclicRefs,
    };
  }

  // Object/array elements are hoisted into a const: TypeScript does not
  // carry `!= null` narrowing across statements for variable-indexed
  // accesses (`data[i0].at`), but does for a hoisted local. Mutating the
  // local's properties mutates the same object, so in-place semantics
  // are unchanged.
  const item = `item${depth}`;
  const inner = walkElements(
    elements,
    item,
    seenStringLeaves,
    (elementLeaves) =>
      buildStatements({
        schema: items,
        accessor: item,
        context,
        visitedRefs,
        depth: depth + 1,
        mode,
        typePath,
        seenStringLeaves: elementLeaves,
      }),
    range,
  );
  if (inner.statements.length === 0) return inner;

  const body = nullable
    ? [`if (${item} != null) {`, ...indent(inner.statements), '}']
    : inner.statements;

  return {
    statements: [
      loopHeader,
      `  const ${item} = ${accessor}[${index}]!;`,
      ...indent(body),
      '}',
    ],
    cyclicRefs: inner.cyclicRefs,
  };
};

/**
 * The response direction's tuple traversal: each `prefixItems` position is
 * converted in place through its own index, guarded so that a tuple shorter
 * than its `prefixItems` is not padded with `undefined`.
 */
const buildInPlacePrefixItemsStatements = ({
  prefixItems,
  accessor,
  context,
  visitedRefs,
  depth,
  mode,
  typePath,
  seenStringLeaves,
}: PrefixItemsStatementsParams): BuildResult =>
  mergeResults(
    prefixItems.map((item, position) => {
      const element = `${accessor}[${position}]`;
      // An `items` loop over the same array that reaches this position
      // (see `elementsKey`) has converted its leaves here too.
      const positionLeaves = new Set(seenStringLeaves);
      for (const leaf of seenStringLeaves) {
        const covered = coveredElementLeaf(accessor, position, leaf);
        if (covered !== undefined) positionLeaves.add(element + covered);
      }
      const inner = buildStatements({
        schema: item,
        accessor: element,
        writeAccessor: context.output.override.useReadonlyArrays
          ? `${mutableCast(accessor)}[${position}]`
          : element,
        context,
        visitedRefs,
        depth,
        mode,
        typePath: typePath && `NonNullable<${typePath}>[${position}]`,
        nullGuarded: true,
        seenStringLeaves: positionLeaves,
      });
      // Only this position's own leaves are recorded: a later tuple walk
      // must still convert the other positions.
      for (const leaf of positionLeaves) {
        if (isWithin(leaf, element)) seenStringLeaves.add(leaf);
      }
      if (inner.statements.length === 0) return inner;
      return {
        statements: [
          `if (${element} != null) {`,
          ...indent(inner.statements),
          '}',
        ],
        cyclicRefs: inner.cyclicRefs,
      };
    }),
  );

/**
 * The response direction's map traversal: an in-place `for...of` loop over
 * `Object.keys(accessor)`, mirroring `buildInPlaceItemsStatements` with a
 * key lookup in place of an index. A value that writes to the accessor
 * itself (a date leaf, or an `allOf`-wrapped one) is written back through
 * the key slot directly; anything else is hoisted into a `const` so
 * `!= null` narrowing survives, exactly as the array builder hoists an
 * object element.
 */
const buildInPlaceMapStatements = ({
  values,
  accessor,
  context,
  visitedRefs,
  depth,
  mode,
  typePath,
  seenStringLeaves,
}: MapStatementsParams): BuildResult => {
  const key = `key${depth}`;
  const entries = `${accessor}{*}`;
  const { nullable } = normalizeSchema(values, context);
  const loopHeader = `for (const ${key} of Object.keys(${accessor})) {`;

  if (writesToAccessorItself(values, context)) {
    const element = `${accessor}[${key}]`;
    const inner = walkElements(
      entries,
      `${element}!`,
      seenStringLeaves,
      (elementLeaves) =>
        buildStatements({
          schema: values,
          // `key` comes from `Object.keys`, so the read is asserted non-null
          // for `noUncheckedIndexedAccess`; the write stays unasserted.
          accessor: `${element}!`,
          writeAccessor: context.output.override.useReadonly
            ? `${mutableCast(accessor)}[${key}]`
            : element,
          context,
          visitedRefs,
          depth: depth + 1,
          mode,
          typePath,
          seenStringLeaves: elementLeaves,
        }),
    );
    if (inner.statements.length === 0) return inner;

    const body = nullable
      ? [`if (${element} != null) {`, ...indent(inner.statements), '}']
      : inner.statements;

    return {
      statements: [loopHeader, ...indent(body), '}'],
      cyclicRefs: inner.cyclicRefs,
    };
  }

  const item = `item${depth}`;
  const inner = walkElements(entries, item, seenStringLeaves, (elementLeaves) =>
    buildStatements({
      schema: values,
      accessor: item,
      context,
      visitedRefs,
      depth: depth + 1,
      mode,
      typePath,
      seenStringLeaves: elementLeaves,
    }),
  );
  if (inner.statements.length === 0) return inner;

  const body = nullable
    ? [`if (${item} != null) {`, ...indent(inner.statements), '}']
    : inner.statements;

  return {
    statements: [
      loopHeader,
      `  const ${item} = ${accessor}[${key}]!;`,
      ...indent(body),
      '}',
    ],
    cyclicRefs: inner.cyclicRefs,
  };
};

const responseMode: DateTransformMode = {
  isLeaf: (schema, context) => {
    if (isDateTypedSchema(schema, context)) return true;
    const formatType = getModelFormatType(schema, context);
    return (
      formatType !== undefined &&
      (!isPlainStringFormatType(formatType) || formatType.decode !== undefined)
    );
  },
  // Only a string is converted. Anything else is left as it is: a value
  // converted already (an accessor reached twice, see
  // `serializeLeafStatement`), and a `null` or number the schema doesn't
  // allow, which `new Date()` would turn into a valid `Date` that hides it
  // from validation.
  leafStatement: (read, write, schema, context) => {
    const formatType = getModelFormatType(schema, context);
    if (!formatType) {
      const decode = getDateFormatTypeConfig(schema, context)?.decode;
      return decode
        ? `${write} = typeof ${read} === 'string' ? ${callFormatTypeFunction(decode, `${read} as unknown as string`)} : ${read};`
        : `${write} = typeof ${read} === 'string' ? new Date(${read}) : ${read};`;
    }
    if (!formatType.decode) {
      throw getFormatTypeError(
        (schema as OpenApiNonBooleanSchemaObject).format,
        formatType,
        '`useDatesTransform` needs `decode`',
      );
    }
    if (isPlainStringFormatType(formatType)) {
      return `${write} = typeof ${read} === 'string' ? ${callFormatTypeFunction(formatType.decode, read)} : ${read};`;
    }
    // The value is typed as the mapped type already, hence the cast.
    return `${write} = typeof ${read} === 'string' ? ${callFormatTypeFunction(formatType.decode, `${read} as unknown as string`)} : ${read};`;
  },
  objectPrelude: () => [],
  arrayStatements: buildInPlaceItemsStatements,
  prefixItemsStatements: buildInPlacePrefixItemsStatements,
  mapStatements: buildInPlaceMapStatements,
  propertyWriteAccessor: (accessor, key, propertySchema) =>
    !isBooleanJsonSchema(propertySchema) && propertySchema.readOnly
      ? propertyAccessor(mutableCast(accessor), key)
      : undefined,
  skipProperty: () => false,
  dropArrayObjectConflict: false,
  converterAccessor: 'data',
  // The value is converted in place, so only a converter replacing the value
  // itself has a result to write back.
  converterStatements: ({ read, write, name, schema, context }) =>
    writesToAccessorItself(schema, context)
      ? [`${write} = ${name}(${read});`]
      : [`${name}(${read});`],
  converterDeclaration: ({ name, type, body }) =>
    [
      `const ${name} = (data: ${type}): ${type} => {`,
      ...indent(body.statements),
      '  return data;',
      '};',
    ].join('\n'),
};

const buildPropertiesStatements = ({
  properties,
  required,
  accessor,
  context: valueContext,
  visitedRefs,
  depth,
  mode,
  presenceGuarded,
  typePath,
  seenStringLeaves,
}: {
  properties: Record<string, SchemaOrRef>;
  required: string[] | undefined;
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  mode: DateTransformMode;
  /**
   * Set when the accessor is typed as a whole undiscriminated union, so each
   * property must first narrow it with `'key' in accessor` (see the guard
   * below).
   */
  presenceGuarded?: boolean;
  /** The type of the object, see `BuildParams.typePath`. */
  typePath?: string;
  seenStringLeaves: Set<string>;
}): BuildResult => {
  // An object level has a named type.
  const context = getNamedValueContext(valueContext);
  const requiredSet = new Set(required ?? []);
  return mergeResults(
    Object.entries(properties).map(([key, property]) => {
      const target = propertyAccessor(accessor, key);
      const { schema: propertySchema, nullable } = normalizeSchema(
        property,
        context,
      );
      if (mode.skipProperty(propertySchema)) return emptyResult();

      // Under an undiscriminated union the accessor's type is the whole
      // union, so a property only some variants declare cannot be read
      // without narrowing first. `'key' in accessor` is what narrows it,
      // and it is needed even for a required, non-nullable leaf — required
      // in one variant says nothing about the others.
      const needsGuard =
        presenceGuarded ||
        mode.guardsRequired ||
        !requiredSet.has(key) ||
        nullable ||
        !writesToAccessorItself(property, context);

      const writeAccessor = context.output.override.useReadonly
        ? propertyAccessor(mutableCast(accessor), key)
        : mode.propertyWriteAccessor(accessor, key, propertySchema);
      const inner = buildStatements({
        schema: property,
        accessor: target,
        context,
        visitedRefs,
        depth,
        writeAccessor,
        mode,
        typePath:
          typePath && !presenceGuarded
            ? `NonNullable<${typePath}>[${JSON.stringify(key)}]`
            : undefined,
        nullGuarded: needsGuard,
        seenStringLeaves,
      });
      if (inner.statements.length === 0) return inner;

      const statements = [
        ...(inner.delegated
          ? []
          : mode.objectPrelude(target, property, context, writeAccessor)),
        ...inner.statements,
      ];

      if (!needsGuard) return { statements, cyclicRefs: inner.cyclicRefs };

      const condition = presenceGuarded
        ? `${JSON.stringify(key)} in ${accessor} && ${target} != null`
        : `${target} != null`;

      return {
        statements: [`if (${condition}) {`, ...indent(statements), '}'],
        cyclicRefs: inner.cyclicRefs,
      };
    }),
  );
};

/**
 * Emits a `switch` on the discriminator property for a `oneOf`/`anyOf` that
 * carries an OpenAPI `discriminator` with an explicit `mapping`.
 */
const buildMappedUnionStatements = ({
  schema,
  accessor,
  context,
  visitedRefs,
  depth,
  mode,
  seenStringLeaves,
}: {
  schema: OpenApiSchemaObject;
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  mode: DateTransformMode;
  seenStringLeaves: Set<string>;
}): BuildResult => {
  if (isBooleanJsonSchema(schema)) return emptyResult();

  const variants = schema.oneOf ?? schema.anyOf;
  const discriminator = schema.discriminator as
    | { propertyName?: unknown; mapping?: Record<string, unknown> }
    | undefined;
  const propertyName = discriminator?.propertyName;
  const mapping =
    schema.discriminator &&
    getWritableDiscriminatorMapping(schema.discriminator);
  if (
    !variants ||
    typeof propertyName !== 'string' ||
    !mapping ||
    typeof mapping !== 'object'
  ) {
    return emptyResult();
  }

  const explicitMapping = Boolean(discriminator?.mapping);
  // Nested partial unions can occur inside the same labeled block.
  const variantDepth = explicitMapping ? depth : depth + 1;
  const cases = Object.entries(mapping).map(
    ([value, target]): [string, BuildResult] => {
      try {
        return [
          value,
          buildStatements({
            schema: {
              $ref: discriminatorMappingRef(target as string),
            } as OpenApiReferenceObject,
            accessor,
            context,
            visitedRefs,
            depth: variantDepth,
            mode,
            // The mapping target shares the switch's accessor, which already
            // carries the tag. A bare map must not iterate over that tag.
            mapSuppressed: true,
            inlineRef: true,
            seenStringLeaves: new Set(seenStringLeaves),
          }),
        ];
      } catch {
        // An unresolvable mapping target contributes no conversion.
        return [value, emptyResult()];
      }
    },
  );

  let fallback = emptyResult();
  if (!explicitMapping) {
    // Projected requests can contain variants missing a server-assigned tag
    // as well as variants whose tag has no explicit mapping.
    const mappedRefs = new Set(
      Object.values(mapping)
        .filter((target): target is string => typeof target === 'string')
        .map(discriminatorMappingRef),
    );
    const fallbackVariants = variants.filter(
      (member) => !mappedRefs.has(getRef(member) ?? ''),
    );
    const params = {
      accessor,
      context,
      visitedRefs,
      depth: variantDepth,
      mode,
      seenStringLeaves: new Set(seenStringLeaves),
    };
    fallback =
      fallbackVariants.length === 1
        ? buildStatements({
            ...params,
            schema: fallbackVariants[0],
            inlineRef: true,
            mapSuppressed: true,
          })
        : buildUndiscriminatedUnionStatements({
            ...params,
            schema: { anyOf: fallbackVariants },
          });
  }

  // Match every writable key, including variants that emit no conversion.
  // Exiting the block preserves TypeScript narrowing for the fallback.
  const label = fallback.statements.length ? `afterUnion${depth}` : undefined;
  const endCase = label ? `break ${label};` : 'break;';
  const tagged = mergeResults(
    cases.map(([value, inner]): BuildResult => {
      if (inner.statements.length === 0 && !label) return inner;
      return {
        statements: [
          `case ${JSON.stringify(value)}: {`,
          ...indent(inner.statements),
          `  ${endCase}`,
          '}',
        ],
        cyclicRefs: inner.cyclicRefs,
      };
    }),
  );
  const result = mergeResults([tagged, fallback]);
  if (!result.statements.length) return result;

  const dispatch = [
    `switch (${propertyAccessor(accessor, propertyName)}) {`,
    ...indent(tagged.statements),
    '}',
  ];
  if (explicitMapping) return { ...result, statements: dispatch };

  const hasTag = `typeof ${accessor} === 'object' && ${accessor} !== null && ${JSON.stringify(propertyName)} in ${accessor}`;
  const guardedDispatch = [`if (${hasTag}) {`, ...indent(dispatch), '}'];
  result.statements = label
    ? [
        `${label}: {`,
        ...indent([...guardedDispatch, ...fallback.statements]),
        '}',
      ]
    : guardedDispatch;
  return result;
};

/**
 * A union's variant must declare its own `properties` for the structural
 * walk: it reads properties off the union accessor, which an array or
 * scalar variant has none of. An `allOf` variant reaches here already
 * flattened by `flattenAllOf` when its branches are plain objects; one it
 * could not flatten still has its `allOf` and, unless it declares an object
 * `type` itself, disqualifies the whole union even with own `properties`:
 * its branches may allow a value the `in` guard throws on. With an object
 * `type`, only its own properties are walked, as before flattening.
 *
 * A `type` allowing anything but an object or null disqualifies the variant
 * too, since the `in` guard throws on a string or number.
 *
 * `items` (or `type: 'array'`) is checked first and disqualifies the variant
 * outright, even when it also declares `properties`: `needsObjectCopy`
 * treats any union as needing a shallow-object copy, and a hybrid
 * array-and-object variant spread as `{ ...value }` in the request direction
 * would silently drop its array-ness at runtime.
 *
 * A `type: 'null'` variant is rejected too, but the walk leaves it out, since
 * its callers skip a `null` value (except in `RecursionScope.untypedRounds`).
 */
const isObjectVariant = (schema: OpenApiNonBooleanSchemaObject): boolean => {
  if (
    schema.items ||
    allowsNonObject(schema) ||
    (schema.allOf?.length && schema.type === undefined)
  ) {
    return false;
  }
  return hasOwnProperties(schema);
};

const allowsNonObject = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  [schema.type ?? []]
    .flat()
    .some((type) => type !== 'object' && type !== 'null');

/**
 * How a variant was judged *before* any variant of the union was walked.
 * Only a `walkable` variant is resolvable and not already being expanded by
 * an ancestor; `objectShaped` says whether it also qualifies the union for
 * the structural walk, and a variant that fails it is still walked (for what
 * it can teach about cycles) while disqualifying the union's statements.
 */
type ClassifiedVariant =
  | {
      kind: 'walkable';
      schema: OpenApiNonBooleanSchemaObject;
      ref?: string;
      inheritedRefs: string[];
      declarations: ReadonlyMap<string, InheritedDeclaration[]>;
      objectShaped: boolean;
    }
  | { kind: 'unresolvable' }
  | { kind: 'cyclic'; ref: string };

/**
 * One declaration of a property, with the `allOf` refs that lead to the level
 * declaring it. The walk registers those refs only while it walks this
 * declaration, as it would walking the branch itself.
 */
interface InheritedDeclaration {
  schema: SchemaOrRef;
  refs: string[];
}

/**
 * Folds a variant's `allOf` branches into one object, so the walk reaches the
 * properties it inherits. Returns `undefined` unless every branch, at any
 * depth, is a plain object: one whose `type` allows anything but an object
 * or null, or that is array-shaped, a union or a map, is left as it was. Some
 * level must also declare `type: 'object'`, so the value the `in` guard reads
 * is known to be an object. A key declared by more than one level keeps every
 * declaration, each walked on its own.
 */
const flattenAllOf = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
):
  | {
      schema: OpenApiNonBooleanSchemaObject;
      refs: string[];
      declarations: Map<string, InheritedDeclaration[]>;
    }
  | undefined => {
  if (!schema.allOf?.length) return undefined;

  const declarations = new Map<string, InheritedDeclaration[]>();
  const required = new Set<string>();
  const refs: string[] = [];
  const levels: OpenApiNonBooleanSchemaObject[] = [];

  const merge = (
    level: OpenApiNonBooleanSchemaObject,
    path: string[],
  ): boolean => {
    if (allowsNonObject(level)) return false;
    levels.push(level);
    for (const branch of level.allOf ?? []) {
      const { schema: branchSchema, ref } = normalizeSchema(branch, context);
      if (ref) {
        if (refs.includes(ref)) continue;
        refs.push(ref);
      }
      if (
        branchSchema.items ||
        branchSchema.oneOf ||
        branchSchema.anyOf ||
        mapValueSchema(branchSchema, context) ||
        !merge(branchSchema, ref ? [...path, ref] : path)
      ) {
        return false;
      }
    }
    for (const [key, value] of Object.entries(level.properties ?? {})) {
      declarations.set(key, [
        ...(declarations.get(key) ?? []),
        { schema: value, refs: path },
      ]);
    }
    for (const key of level.required ?? []) required.add(key);
    return true;
  };

  if (
    !merge(schema, []) ||
    !levels.some((level) => [level.type ?? []].flat().includes('object'))
  ) {
    return undefined;
  }

  const { allOf: _allOf, ...rest } = schema;
  return {
    schema: {
      ...rest,
      properties: Object.fromEntries(
        [...declarations].map(([key, declared]) => [
          key,
          declared[declared.length - 1].schema,
        ]),
      ),
      required: [...required],
    },
    refs,
    declarations,
  };
};

/**
 * Judges one variant without walking it.
 *
 * Asking `visitedRefs` here, before the walk, reads the same answer the walk
 * would: no variant's ref is registered during classification, and the walk
 * registers a variant's ref only for the duration of that one variant
 * (released in a `finally` before the next), so no variant can hide a
 * sibling's ref from another.
 */
const classifyUnionVariant = (
  variant: SchemaOrRef,
  context: ContextSpec,
  visitedRefs: Set<string>,
): ClassifiedVariant => {
  let variantSchema: OpenApiNonBooleanSchemaObject;
  let ref: string | undefined;
  let inheritedTag: OpenApiNonBooleanSchemaObject | undefined;
  let inheritedRefs: string[] = [];
  let declarations = new Map<string, InheritedDeclaration[]>();
  try {
    ({ schema: variantSchema, ref } = normalizeSchema(variant, context));
    const projected = getProjectedDiscriminatorMember(variantSchema);
    if (projected) {
      const member = normalizeSchema(projected.member, context);
      variantSchema = member.schema;
      ref = member.ref ?? ref;
      inheritedTag = projected.tag;
    }
    const flattened = flattenAllOf(variantSchema, context);
    if (flattened) {
      variantSchema = flattened.schema;
      inheritedRefs = flattened.refs;
      declarations = flattened.declarations;
    }
  } catch {
    // An unresolvable $ref target: not a cycle, just a broken variant.
    return { kind: 'unresolvable' };
  }

  const cyclicRef = [ref, ...inheritedRefs].find(
    (owned) => owned !== undefined && visitedRefs.has(owned),
  );
  if (cyclicRef) return { kind: 'cyclic', ref: cyclicRef };

  const objectShaped = isObjectVariant(variantSchema);
  if (objectShaped && inheritedTag) {
    // Only peel the projection's own tag intersection. The wrapped member
    // must qualify on its own before inheriting the tag for the property walk.
    variantSchema = {
      ...variantSchema,
      properties: { ...inheritedTag.properties, ...variantSchema.properties },
      required: [
        ...(variantSchema.required ?? []),
        ...(inheritedTag.required ?? []),
      ],
    };
  }

  return {
    kind: 'walkable',
    schema: variantSchema,
    ref,
    inheritedRefs,
    declarations,
    objectShaped,
  };
};

/**
 * Walks a variant for the sole purpose of learning which refs it sees close
 * a cycle, and throws its statements away.
 *
 * The structural walk reads a variant's `properties` and nothing else, so a
 * cycle reachable only through the parts it ignores — most concretely a
 * disqualifying variant's `items` — is invisible to it, while the
 * discriminated spelling of the same schema, which resolves every variant
 * through `buildStatements`, finds it and drops the whole subtree. Running
 * that very call (with the same `mapSuppressed: true` the mapped path
 * passes, so the two also agree about a bare-map variant, whose values
 * neither of them walks) and keeping only its `cyclicRefs` leaves "is this
 * schema recursive?" answered identically in both spellings, whatever each
 * then chooses to convert.
 *
 * ## Two callers, with different stakes
 *
 * The first caller is a union that is *already disqualified* and so emits no
 * statements of its own. There, nothing learned can change what that union
 * converts — it converts nothing either way — and the refs only travel
 * upwards, where at most they make a recursive ancestor drop its subtree,
 * which is this file's standing rule.
 *
 * The second caller is an *admitted* variant of a *qualified* union, walked
 * for the branches the per-property walk never reads (`hasUnwalkedBranches`:
 * an `allOf`, or a nested union beside the variant's own `properties`).
 * There what is learned very much does change what converts: the returned
 * refs become that variant's `branchRefs`, and `branchRefs.has(variantRef)`
 * is half of the variant's own cycle-closing check — a hit wipes every
 * statement the variant contributed. The statements this function throws
 * away are still never emitted; it is the *refs* that carry weight on that
 * path.
 *
 * A throw — an unresolvable `$ref` nested somewhere inside the variant —
 * yields an empty set, so the caller proceeds as if the walk found no cycle.
 * `buildStatements` restores `visitedRefs` through its own `finally` before
 * the throw gets here, so the caller's bookkeeping is intact either way.
 * That choice matches how the rest of the file treats a broken corner of a
 * spec — `buildMappedUnionStatements` around a mapping target,
 * `classifyUnionVariant` around a variant's own `$ref` — rather than turning
 * it into a failed generation of the whole document. It is not free on the
 * second caller: a cycle reachable only *past* the unresolvable ref goes
 * unreported, and the variant keeps converting its own properties. It is the
 * same trade the other two catches already make, over a spec that cannot be
 * resolved as written.
 */
const discoverVariantCycles = ({
  variant,
  accessor,
  context,
  visitedRefs,
  depth,
  mode,
}: {
  variant: SchemaOrRef;
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  mode: DateTransformMode;
}): Set<string> => {
  try {
    return buildStatements({
      schema: variant,
      accessor,
      context,
      visitedRefs,
      depth,
      mode: { ...mode, discovering: true },
      mapSuppressed: true,
      inlineRef: true,
    }).cyclicRefs;
  } catch {
    return new Set<string>();
  }
};

/**
 * True when an admitted variant carries branches the per-property walk does
 * not read, and which therefore have to be walked separately for what they
 * can say about cycles: an `allOf`, or a `oneOf`/`anyOf` sitting beside the
 * variant's own `properties`.
 *
 * Two shapes are deliberately absent. `items` never reaches here — it
 * disqualifies the variant outright, and a disqualified union already takes
 * the statement-free walk. And `additionalProperties` beside `properties` is
 * suppressed for *every* path in this file by Rule 1 (`mapValueSchema`
 * returns nothing for a properties-declaring schema), the mapped spelling
 * included: a cycle hiding under such a map is invisible to both spellings,
 * which agree by converting the variant's declared properties and leaving
 * the map's values alone, cycle or no cycle. Walking it here would make this
 * spelling alone drop the schema — a disagreement where there is currently
 * none, over a branch neither spelling ever converts.
 */
const hasUnwalkedBranches = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  (schema.allOf ?? []).length > 0 ||
  schema.oneOf != null ||
  schema.anyOf != null;

/**
 * The strings `enum` or `const` limit a schema to, or none when it allows any
 * other value, `null` included.
 */
const getStringLiterals = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
): string[] => {
  const { schema, nullable } = normalizeSchema(schemaOrRef, context);
  const literals: unknown[] =
    schema.const === undefined ? (schema.enum ?? []) : [schema.const];
  return !nullable && literals.every((literal) => typeof literal === 'string')
    ? literals
    : [];
};

/**
 * Finds the first property every variant requires and limits to strings no
 * other variant allows, with each variant's strings. A tag that can be missing
 * or `null`, or that is converted, would leave some payloads of its variant
 * unmatched, so it is not one.
 */
const findUnionTag = (
  variants: {
    schema: OpenApiNonBooleanSchemaObject;
    declarations: ReadonlyMap<string, InheritedDeclaration[]>;
  }[],
  context: ContextSpec,
): { key: string; values: string[][] } | undefined => {
  for (const key of Object.keys(variants[0].schema.properties ?? {})) {
    const values = variants.map(({ schema, declarations }) => {
      const property = schema.properties?.[key];
      if (property === undefined || !schema.required?.includes(key)) return [];
      const declared = declarations.get(key) ?? [{ schema: property }];
      if (
        declared.some(
          (declaration) =>
            writesToAccessorItself(declaration.schema, context) ||
            // A request leaves it out.
            normalizeSchema(declaration.schema, context).schema.readOnly,
        )
      ) {
        return [];
      }
      // A variant can narrow the `enum` it inherits.
      const [first = [], ...rest] = declared
        .map((declaration) => getStringLiterals(declaration.schema, context))
        .filter(({ length }) => length > 0);
      return first.filter((value) =>
        rest.every((literals) => literals.includes(value)),
      );
    });
    const all = values.flat();
    if (
      values.every(({ length }) => length > 0) &&
      new Set(all).size === all.length
    ) {
      return { key, values };
    }
  }
  return undefined;
};

/**
 * Walks a union that carries no usable `discriminator.mapping` by property
 * presence instead of by discriminator value.
 *
 * For each property name any variant declares, the shared property builder
 * runs once per variant declaring it, against the same accessor, and the
 * resulting statements are compared. Identical statements mean the variants
 * agree on what that property is, so one block is emitted, guarded by
 * `'key' in accessor` — which is also what lets TypeScript narrow the union
 * so the generated assignment type-checks. Statements that differ mean the
 * variants disagree (a scalar against an array, an object against a string,
 * or any nested divergence that changes what gets emitted). Such a property
 * is converted in a `switch` on the union's tag (`findUnionTag`), each case
 * with its own variant's statements, and skipped when the union has no tag,
 * while the rest of the union converts either way. Comparing
 * generated statements rather than schemas makes the check semantic: two
 * spellings of the same shape agree, and no schema comparator has to exist.
 *
 * ## Two passes, and why they cannot be one
 *
 * Every variant is classified before any variant is walked, and then every
 * classification that *can* be walked is walked — including the ones that
 * already disqualified the union. Only afterwards is it decided whether the
 * collected statements are emitted at all.
 *
 * Deciding and walking in a single interleaved pass would make the union's
 * answer depend on the order the spec happens to list its variants in: a
 * disqualifying variant (unresolvable, not object-shaped, or one an ancestor
 * is already expanding) would abandon the loop, so a cycle reachable only
 * through a *later* variant would never be discovered, and an ancestor
 * holding the cyclic ref would convert its own levels while everything under
 * the union silently stayed a string. The discriminated spelling of that same
 * schema walks every mapping target regardless, finds the cycle and drops the
 * whole subtree — so the two spellings would disagree on whether a schema is
 * safe to convert. Splitting classification from walking is what makes the
 * two passes independent of variant order.
 *
 * ## What each variant contributes
 *
 * Three classifications disqualify the union's *statements* — an
 * unresolvable `$ref` target (the whole spec's generation must not abort
 * over one bad variant, mirroring `buildMappedUnionStatements`'s own
 * try/catch around a mapping target), a variant that is not object-shaped,
 * and a variant whose ref an ancestor is already expanding. None of the
 * three excuses discarding what the *other* variants learned: every
 * `cyclicRefs` collected by any variant is merged into the union's result
 * whatever becomes of its statements, because a cycle is no less real for
 * having been found beside a variant that disqualified the union.
 *
 * A ref that is already registered when a variant is classified can only be
 * an ancestor cycle (this same union nested inside a schema one of its own
 * variants refers back to, directly or transitively) — a *sibling* variant's
 * ref (`anyOf: [Cat, Dog]` where `Cat.pal: { $ref: Dog }`) is never
 * registered while a different variant is being walked, so referring to a
 * sibling is ordinary, not cyclic. It is reported the way every other
 * recursive shape in this file reports one, `cyclicRefs: new Set([ref])`,
 * and that ref is *added* to what propagates rather than consumed here: the
 * ancestor that registered it is the one that closes the cycle and drops its
 * subtree.
 *
 * A cycle can also surface without ever hitting that check — not at a
 * variant's own ref, but deeper inside one of its properties (a variant
 * referring to a *different* schema that itself, transitively, refers back
 * to an ancestor, or back to this same variant through another path). Two
 * things make that case work, mirroring what
 * `buildStatements`/`buildResolvedStatements` already do for every non-union
 * shape:
 *
 * - Every declaring variant's `cyclicRefs` for a key are always merged into
 *   that key's result, even when the property contributes no statements or
 *   the variants disagree — dropping them there would silently swallow a
 *   cycle detected below a variant rather than at its own ref, leaving an
 *   ancestor with no way to learn its own subtree needs to close.
 * - After a variant's own properties are all walked, if its *own* ref shows
 *   back up among the `cyclicRefs` they collected, the cycle closes right
 *   here — the same `if (result.cyclicRefs.has(ref))` check
 *   `buildResolvedStatements` runs for every ref-reached schema, just run by
 *   hand here since a union manages its variants' ref bookkeeping itself
 *   rather than going through `buildStatements`. That variant's contribution
 *   is wiped (its subtree is exactly as internally inconsistent as any other
 *   recursive schema reaching this point) and its own ref is removed from
 *   what propagates further, while any other refs survive.
 */
const buildUndiscriminatedUnionStatements = ({
  schema,
  accessor,
  context,
  visitedRefs,
  depth,
  mode,
  seenStringLeaves,
  shared,
}: {
  schema: OpenApiNonBooleanSchemaObject;
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  mode: DateTransformMode;
  seenStringLeaves: Set<string>;
  /** The value is shared with `allOf` branches beside the union. */
  shared?: boolean;
}): BuildResult => {
  const variants = (schema.oneOf ?? schema.anyOf ?? []).filter(
    (variant: SchemaOrRef) =>
      mode.recursion?.untypedRounds || !isNullTypeSchema(variant),
  );
  if (variants.length === 0) return emptyResult();

  // Pass 1: judge every variant, walk none of them.
  const classified = variants.map((variant: SchemaOrRef) =>
    classifyUnionVariant(variant, context, visitedRefs),
  );

  const disqualified = classified.some(
    (variant: ClassifiedVariant) =>
      variant.kind !== 'walkable' || !variant.objectShaped,
  );

  // Pass 2: walk everything that can be walked, disqualified or not — a
  // variant that cannot contribute statements can still be the only place a
  // cycle is visible from, and that is exactly what the ancestor above needs
  // to hear about. A disqualified union walks its variants only for that:
  // it emits nothing either way, so it takes the wider, statement-free walk
  // (`discoverVariantCycles`) instead of the property-by-property one.
  const perVariant: {
    schema: OpenApiNonBooleanSchemaObject;
    declarations: ReadonlyMap<string, InheritedDeclaration[]>;
    perKey: Map<string, BuildResult>;
    /** The string leaves each key's walk converted. */
    perKeyLeaves: Map<string, Set<string>>;
    /** Refs seen only in branches this walk reads for cycles, never converts. */
    branchRefs: Set<string>;
  }[] = [];
  const discoveredRefs = new Set<string>();

  for (const [index, variant] of classified.entries()) {
    if (variant.kind !== 'walkable') continue;

    if (disqualified) {
      for (const cyclicRef of discoverVariantCycles({
        variant: variants[index],
        accessor,
        context,
        visitedRefs,
        depth,
        mode,
      })) {
        discoveredRefs.add(cyclicRef);
      }
      continue;
    }

    const { schema: variantSchema, ref, inheritedRefs, declarations } = variant;
    const ownedRefs = ref ? [ref, ...inheritedRefs] : inheritedRefs;

    if (ref) visitedRefs.add(ref);
    try {
      const perKey = new Map<string, BuildResult>();
      const perKeyLeaves = new Map<string, Set<string>>();
      for (const key of Object.keys(variantSchema.properties ?? {})) {
        const declared = declarations.get(key) ?? [
          { schema: (variantSchema.properties ?? {})[key], refs: [] },
        ];
        // Each declaration is walked on its own, under the refs of the branch
        // declaring it. Identical statements, a key redeclared unchanged, are
        // kept once so the variants still agree on it.
        const emitted = new Set<string>();
        // One set for every declaration of the key, so a plain-string hook
        // runs once on a leaf several of them declare.
        const keyStringLeaves = new Set(seenStringLeaves);
        const results = declared.map(({ schema: declaration, refs }) => {
          const entered = refs.filter(
            (inherited) => !visitedRefs.has(inherited),
          );
          for (const inherited of entered) visitedRefs.add(inherited);
          try {
            const result = buildPropertiesStatements({
              properties: { [key]: declaration },
              required: variantSchema.required,
              accessor,
              context,
              visitedRefs,
              depth,
              mode,
              presenceGuarded: true,
              seenStringLeaves: keyStringLeaves,
            });
            const text = result.statements.join('\n');
            if (emitted.has(text)) return { ...result, statements: [] };
            emitted.add(text);
            return result;
          } finally {
            for (const inherited of entered) visitedRefs.delete(inherited);
          }
        });
        perKey.set(key, mergeResults(results));
        perKeyLeaves.set(key, keyStringLeaves);
      }
      // The walk above reads `variantSchema.properties` and nothing else, so
      // a cycle reachable only through an `allOf` branch or a nested union
      // beside them is invisible to it, while the mapped spelling of the
      // same schema walks those branches, finds the cycle and drops the
      // subtree. Walk them the way the mapped path walks a mapping target
      // and keep only the refs: detect without converting. No statement
      // from those branches is emitted — the union simply stops converting
      // when a cycle is reachable through a branch it is not allowed to
      // convert, and keeps converting its own properties when there is none.
      // An `allOf` that `flattenAllOf` merged is gone by now: its properties
      // are walked above, and its refs are among `ownedRefs`.
      let branchRefs = hasUnwalkedBranches(variantSchema)
        ? discoverVariantCycles({
            variant: variantSchema,
            accessor,
            context,
            visitedRefs,
            depth,
            mode,
          })
        : new Set<string>();

      // Mirror buildResolvedStatements's own cycle-closing check
      // (`if (result.cyclicRefs.has(ref))`), by hand, per variant: if this
      // variant's own ref, or a ref it inherits through a flattened `allOf`,
      // shows back up among the cyclicRefs its own
      // properties or its unwalked branches collected — directly, or
      // transitively through some other schema that refers back to it — the
      // cycle closes exactly here. The variant is as internally
      // inconsistent as any other recursive schema reaching this point, so
      // it contributes nothing, and its own ref is consumed rather than
      // propagated further (other refs, if any, are left untouched).
      const closingRefs = ownedRefs.filter(
        (owned) =>
          branchRefs.has(owned) ||
          [...perKey.values()].some((result) => result.cyclicRefs.has(owned)),
      );
      if (closingRefs.length > 0) {
        if (
          mode.recursion &&
          reachesSchema(variantSchema, context, (child) =>
            mode.isLeaf(child, context),
          )
        ) {
          for (const closing of closingRefs) {
            mode.recursion.dropped.add(closing);
          }
        }
        for (const [key, result] of perKey) {
          const cyclicRefs = new Set(result.cyclicRefs);
          for (const closing of closingRefs) cyclicRefs.delete(closing);
          perKey.set(key, { statements: [], cyclicRefs });
        }
        branchRefs = new Set(branchRefs);
        for (const closing of closingRefs) branchRefs.delete(closing);
      }

      perVariant.push({
        schema: variantSchema,
        declarations,
        perKey,
        perKeyLeaves,
        branchRefs,
      });
    } finally {
      // Release this variant's ref before moving on to the next one, so a
      // sibling variant's own (unrelated) reference to it is never mistaken
      // for a cycle.
      if (ref) visitedRefs.delete(ref);
    }
  }

  // Everything the two passes learned about cycles, whatever becomes of the
  // statements below: the refs an ancestor is already expanding (added to,
  // never consumed here — the ancestor that registered one is the one that
  // closes it), every ref a disqualified union's statement-free walk
  // uncovered, and, for each walked variant, every ref that survived its
  // cycle-closing check — from its properties and from the branches read
  // for cycles alone.
  const learned: BuildResult = {
    statements: [],
    cyclicRefs: new Set<string>([
      ...classified.flatMap((variant: ClassifiedVariant) =>
        variant.kind === 'cyclic' ? [variant.ref] : [],
      ),
      ...discoveredRefs,
      ...perVariant.flatMap(({ perKey, branchRefs }) => [
        ...branchRefs,
        ...[...perKey.values()].flatMap((result) => [...result.cyclicRefs]),
      ]),
    ]),
  };

  if (disqualified) return learned;

  // Property order follows the spec's own declaration order: each variant's
  // own properties, in the order the variants themselves appear in the
  // `oneOf`/`anyOf` array.
  //
  // A property named after an `Object.prototype` member (`constructor`,
  // `toString`, `valueOf`, `hasOwnProperty`, `__proto__`, …) is dropped
  // outright. The emitted guard has to be `'key' in accessor` — that is the
  // only form TypeScript narrows the union by, and `Object.hasOwn`, which
  // would answer correctly at runtime, narrows nothing — but `in` walks the
  // prototype chain, so `'constructor' in payload` is true for every object
  // alive. Emitting a block for such a key would run the conversion on a
  // payload of a variant that never declared it and overwrite the inherited
  // member with `Invalid Date`. There is no guard that both narrows and
  // tells the truth here, so the union converts nothing for that name and
  // every other property still converts.
  const keys: string[] = [];
  for (const { schema: variantSchema } of perVariant) {
    for (const key of Object.keys(variantSchema.properties ?? {})) {
      if (Object.hasOwn(Object.prototype, key)) continue;
      if (!keys.includes(key)) keys.push(key);
    }
  }

  const conflictingKeys: string[] = [];
  const results = keys.map((key): BuildResult => {
    // Which variants declared this key is read from `perKey` itself, never
    // re-derived from `variantSchema.properties[key]`: that lookup walks the
    // prototype chain, so for an `Object.prototype`-named key a variant that
    // never declared it would answer as though it had, and `perKey` — keyed
    // by `Object.keys`, own keys only — would then hand back `undefined`.
    // One source of truth, and no unsound non-null assertion.
    const declaringResults = perVariant.flatMap(({ perKey }) => {
      const result = perKey.get(key);
      return result ? [result] : [];
    });
    const declaringLeaves = perVariant.flatMap(({ perKeyLeaves }) => {
      const leaves = perKeyLeaves.get(key);
      return leaves ? [leaves] : [];
    });

    // Every declaring variant's cyclicRefs propagate regardless of whether
    // this property ends up converting: a cycle detected below a variant's
    // own ref (rather than at it) must still reach whatever ancestor is
    // holding that ref, even when this property contributes no statements
    // or the variants disagree on it.
    const cyclicRefs = new Set(
      declaringResults.flatMap((result) => [...result.cyclicRefs]),
    );

    const [first, ...rest] = declaringResults;
    const agreed = rest.every(
      (result: BuildResult) =>
        result.statements.join('\n') === first.statements.join('\n'),
    );
    if (!agreed) {
      conflictingKeys.push(key);
      return { statements: [], cyclicRefs };
    }
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (!first || first.statements.length === 0) {
      return { statements: [], cyclicRefs };
    }
    // The `in` guard runs these statements whenever the key is present, so a
    // later branch of an enclosing `allOf` must not convert its leaves again.
    for (const leaf of declaringLeaves[0]) seenStringLeaves.add(leaf);
    return { statements: first.statements, cyclicRefs };
  });

  const switchedKeys = conflictingKeys.filter(
    (key) =>
      // A declaration beside the union can give the property another type.
      !shared &&
      !Object.hasOwn(schema.properties ?? {}, key) &&
      perVariant.every(({ perKeyLeaves }) =>
        // Nor can a plain-string hook that ran in one case be told to a
        // walk of the same value in another `allOf` branch.
        [...(perKeyLeaves.get(key) ?? [])].every(
          (leaf) => seenStringLeaves.has(leaf) || leaf.includes('{=>'),
        ),
      ),
  );
  // A union that can be `null` loses its `switch` before the others do.
  const untypedRounds = mode.recursion?.untypedRounds ?? 0;
  const canSwitch =
    untypedRounds === 0 ||
    (untypedRounds === 1 &&
      !variants.some(
        (variant: SchemaOrRef) => normalizeSchema(variant, context).nullable,
      ));
  const tag =
    switchedKeys.length > 0 && canSwitch
      ? findUnionTag(perVariant, context)
      : undefined;
  if (tag) {
    const cases = perVariant.flatMap(({ perKey }, index) => {
      const statements = switchedKeys.flatMap(
        (key) => perKey.get(key)?.statements ?? [],
      );
      if (statements.length === 0) return [];
      const labels = tag.values[index].map(
        (value) => `case ${JSON.stringify(value)}:`,
      );
      return [`${labels.join(' ')} {`, ...indent(statements), '  break;', '}'];
    });
    results.push({
      statements: [
        `switch (${propertyAccessor(accessor, tag.key)}) {`,
        ...indent(cases),
        '}',
      ],
      cyclicRefs: new Set(),
    });
  }

  // `learned` is required on this exit, not merely symmetrical with the
  // disqualified one. `results` is built from `perKey` alone, so the refs a
  // variant's unwalked branches uncovered (`branchRefs`) reach the caller
  // through `learned` and through nothing else — as do the refs of a key
  // dropped above for being named after an `Object.prototype` member.
  // Returning `results` by itself would hide a recursive schema from the
  // ancestor holding its ref, which would then convert its own levels while
  // this subtree stayed a string: exactly the partial conversion the
  // two-pass walk exists to prevent.
  return mergeResults([learned, ...results]);
};

/** Whether a schema is a plain array, `null` aside. */
const isArrayVariant = (
  variant: SchemaOrRef,
  context: ContextSpec,
): boolean => {
  try {
    const { schema } = normalizeSchema(variant, context);
    return (
      schema.items != null &&
      !schema.readOnly &&
      !normalizeSchema(schema.items, context).schema.readOnly &&
      [schema.type ?? []]
        .flat()
        .every((type) => type === 'array' || type === 'null') &&
      // A request does not walk a tuple's positions, though a response does.
      !(
        schema.prefixItems ??
        schema.properties ??
        schema.allOf ??
        schema.oneOf ??
        schema.anyOf
      )
    );
  } catch {
    return false;
  }
};

/**
 * Splits a union into its one array variant and its object variants, which
 * `Array.isArray` tells apart. Returns undefined when any other variant is not
 * surely an object, with readonly arrays, which that check does not narrow, and
 * with `readOnly` objects, whose properties cannot be assigned.
 */
const splitArrayVariant = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): { array: SchemaOrRef; objects: SchemaOrRef[] } | undefined => {
  const variants: SchemaOrRef[] = schema.oneOf ?? schema.anyOf ?? [];
  const array = variants.find((variant) => isArrayVariant(variant, context));
  if (
    !array ||
    (schema.discriminator ?? schema.properties ?? schema.items) ||
    schema.allOf ||
    context.output.override.useReadonlyArrays
  ) {
    return undefined;
  }
  const objects = variants.filter(
    (variant) => variant !== array && !isNullTypeSchema(variant),
  );
  return objects.every((variant) => {
    const object = classifyUnionVariant(variant, context, new Set());
    return (
      object.kind === 'walkable' &&
      object.objectShaped &&
      !object.schema.readOnly
    );
  })
    ? { array, objects }
    : undefined;
};

/**
 * Emits the statements for a `oneOf`/`anyOf`. An explicit mapping dispatches
 * by the discriminator value. A partial mapping on a projected request uses
 * that dispatch for its writable keys and falls back to the remaining variants.
 * With no usable mapping, the variants are walked by property presence, after
 * `Array.isArray` when one of them is an array (`splitArrayVariant`).
 */
const buildUnionStatements = ({
  schema,
  writeAccessor,
  ...params
}: {
  schema: OpenApiNonBooleanSchemaObject;
  accessor: string;
  context: ContextSpec;
  visitedRefs: Set<string>;
  depth: number;
  writeAccessor?: string;
  mode: DateTransformMode;
  seenStringLeaves: Set<string>;
  shared?: boolean;
}): BuildResult => {
  if (
    schema.discriminator?.propertyName &&
    getWritableDiscriminatorMapping(schema.discriminator)
  ) {
    return buildMappedUnionStatements({ schema, ...params });
  }

  const { accessor, context, mode } = params;
  const split =
    params.shared || mode.recursion?.untypedRounds
      ? undefined
      : splitArrayVariant(schema, context);
  if (!split) return buildUndiscriminatedUnionStatements({ schema, ...params });

  const guard = (
    condition: string,
    { statements, cyclicRefs }: BuildResult,
    prelude: string[] = [],
  ): BuildResult => ({
    statements:
      statements.length === 0
        ? []
        : [`if (${condition}) {`, ...indent([...prelude, ...statements]), '}'],
    cyclicRefs,
  });
  const objects = { anyOf: split.objects };
  const { array: arrayName } = getGlobalTypeNames(context);
  return mergeResults([
    guard(
      `${arrayName}.isArray(${accessor})`,
      buildStatements({ ...params, schema: split.array, writeAccessor }),
    ),
    guard(
      `!${arrayName}.isArray(${accessor})`,
      buildUndiscriminatedUnionStatements({ ...params, schema: objects }),
      mode.objectPrelude(accessor, objects, context, writeAccessor),
    ),
  ]);
};

export interface BuildDateTransformParams {
  schema: SchemaOrRef;
  /** Expression the statements mutate in place, e.g. `data.log` */
  accessor: string;
  context: ContextSpec;
  visitedRefs?: Set<string>;
  /** Nesting level, used for unique loop index names (i0, i1, …) */
  depth?: number;
}

export const buildDateTransformStatements = ({
  schema,
  accessor,
  context,
  visitedRefs = new Set(),
  depth = 0,
}: BuildDateTransformParams): string[] =>
  buildStatements({
    schema,
    accessor,
    context,
    visitedRefs,
    depth,
    mode: responseMode,
  }).statements;

const isDateOnlySchema = (schema: OpenApiSchemaObject): boolean =>
  !isBooleanJsonSchema(schema) && schema.format === 'date';

/**
 * OpenAPI `format: date` is a calendar day, but JavaScript has no date-only
 * type and `Date.prototype.toJSON()` always renders an instant. The value is
 * read as its UTC calendar day, matching what the mock generator emits for the
 * same format (mock/src/faker/constants.ts).
 *
 * Guarded on `instanceof Date`: the same accessor can be reached twice (an
 * `allOf` branch re-declaring a property its base already declares, or a
 * discriminated-union variant re-declaring one its parent schema's own
 * `properties` also converts), and this conversion produces a string. Running
 * it twice without the guard would call `.toISOString()` on that string and
 * throw at runtime. The guard makes a second pass a no-op instead, like the
 * response leaf's `typeof` check.
 */
const serializeLeafStatement = (read: string, write: string): string =>
  `${write} = ${read} instanceof Date ? (${read}.toISOString().slice(0, 10) as unknown as Date) : ${read};`;

/**
 * True when the subtree writes into the accessor's own properties, so the
 * accessor must be shallow-copied before those writes. A bare array (`items`
 * with no sibling `properties`/`allOf` contributing any) is excluded: `.map`
 * already produces a new array, and spreading one would turn it into an
 * object. `items`, `properties` and `allOf` are siblings in JSON Schema (see
 * buildResolvedStatements), so `items` being present must not short-circuit
 * before `allOf` is checked — a schema combining the two still needs a copy
 * for whichever branch writes properties.
 *
 * A `oneOf`/`anyOf` counts too, mapped or not: a discriminated union's own
 * `switch` writes into the accessor's properties exactly like a plain
 * `properties` block does (hence `schema.discriminator` below), and the
 * structural walk (`buildUndiscriminatedUnionStatements`) does the same
 * for an undiscriminated one — it has no `properties` of its own for
 * `hasOwnProperties` to see, so without this it would go uncopied and the
 * generated request serializer would write straight into the caller's
 * object. This is deliberately coarse, matching the existing
 * `schema.discriminator` check: it doesn't ask whether the union actually
 * ends up emitting a write, only whether it structurally could, since a
 * copy nobody ends up needing is harmless where a missing one is a
 * mutation bug.
 */
const needsObjectCopy = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
  seenRefs: Set<string> = new Set(),
): boolean => {
  const { schema, ref } = normalizeSchema(schemaOrRef, context);
  if (ref) {
    if (seenRefs.has(ref)) return false;
    seenRefs.add(ref);
  }
  if (isDateOnlySchema(schema)) return false;
  // Its walk copies the value itself, once it knows that it is an object.
  if (splitArrayVariant(schema, context)) return false;
  if (
    hasOwnProperties(schema) ||
    schema.discriminator ||
    schema.oneOf ||
    schema.anyOf
  ) {
    return true;
  }
  return (schema.allOf ?? []).some((branch: SchemaOrRef) =>
    needsObjectCopy(branch, context, seenRefs),
  );
};

/**
 * True when the schema is array-shaped — carries `items`, either directly or
 * through an `allOf` branch. Mirrors `needsObjectCopy`'s own `allOf`
 * recursion (and its `seenRefs` cycle guard) so the two predicates agree on
 * shape: `needsObjectCopy` already looks through `allOf` to find an object
 * shape, and the array/object conflict guard above must see an array shape
 * the same way, or a schema combining an array `allOf` branch with an object
 * `allOf` branch (rather than a sibling `items` and `properties`) slips past
 * the guard and emits both an array reassignment and an object-copy
 * property write, which crashes at runtime.
 */
const isArrayShaped = (
  schemaOrRef: SchemaOrRef,
  context: ContextSpec,
  seenRefs: Set<string> = new Set(),
): boolean => {
  const { schema, ref } = normalizeSchema(schemaOrRef, context);
  if (ref) {
    if (seenRefs.has(ref)) return false;
    seenRefs.add(ref);
  }
  if (schema.items) return true;
  return (schema.allOf ?? []).some((branch: SchemaOrRef) =>
    isArrayShaped(branch, context, seenRefs),
  );
};

const buildCopyingItemsStatements = ({
  items,
  accessor,
  writeAccessor = accessor,
  context,
  visitedRefs,
  depth,
  mode,
  typePath,
  seenStringLeaves,
}: ArrayStatementsParams): BuildResult => {
  const element = `item${depth}`;
  const value = `value${depth}`;
  const { nullable } = normalizeSchema(items, context);

  const inner = walkElements(
    `${accessor}[*]`,
    value,
    seenStringLeaves,
    (elementLeaves) =>
      buildStatements({
        schema: items,
        accessor: value,
        context,
        visitedRefs,
        depth: depth + 1,
        mode,
        typePath,
        nullGuarded: nullable,
        seenStringLeaves: elementLeaves,
      }),
  );
  if (inner.statements.length === 0) return inner;
  if (inner.converter && !nullable) {
    return {
      statements: [`${writeAccessor} = ${accessor}.map(${inner.converter});`],
      cyclicRefs: inner.cyclicRefs,
    };
  }

  // A `let` alias lets the recursion reassign the element itself (a date
  // leaf, or a nested array's `.map` result) as well as write into a copy
  // of it.
  const body = [
    ...(nullable ? [`if (${element} == null) return ${element};`] : []),
    `let ${value} = ${element};`,
    ...(needsObjectCopy(items, context) && !inner.delegated
      ? [`${value} = { ...${value} };`]
      : []),
    ...inner.statements,
    `return ${value};`,
  ];

  return {
    statements: [
      `${writeAccessor} = ${accessor}.map((${element}) => {`,
      ...indent(body),
      '});',
    ],
    cyclicRefs: inner.cyclicRefs,
  };
};

/**
 * The request direction's map traversal. Unlike the response direction, a
 * request-mode map never needs the `writesToAccessorItself` distinction:
 * every value is bound to a `let`, so a date leaf reassigns that `let`
 * exactly the way `buildCopyingItemsStatements` reassigns its own `value`
 * binding — no in-place key write is ever required.
 *
 * The map itself is shallow-copied unconditionally, up front, before the
 * loop — mirroring the array builder's copy-on-path discipline, but on the
 * container itself rather than inside a `.map()` callback, since a map has
 * no built-in traversal that already produces a fresh copy the way `.map`
 * does for arrays. Each value is then read into its own `let`, optionally
 * spread-copied when it needs its own writable copy (an object, exactly the
 * same `needsObjectCopy` check the array builder makes for its elements),
 * mutated by the recursive walk, and written back through the key.
 *
 * A nullable value is skipped with `continue` rather than wrapped in an
 * `if`: the map has already been copied, so the original (possibly null)
 * value is already sitting at that key and needs no rewrite.
 */
const buildCopyingMapStatements = ({
  values,
  accessor,
  writeAccessor = accessor,
  context,
  visitedRefs,
  depth,
  mode,
  typePath,
  seenStringLeaves,
}: MapStatementsParams): BuildResult => {
  const key = `key${depth}`;
  const value = `value${depth}`;
  const { nullable } = normalizeSchema(values, context);

  const inner = walkElements(
    `${accessor}{*}`,
    value,
    seenStringLeaves,
    (elementLeaves) =>
      buildStatements({
        schema: values,
        accessor: value,
        context,
        visitedRefs,
        depth: depth + 1,
        mode,
        typePath,
        nullGuarded: nullable,
        seenStringLeaves: elementLeaves,
      }),
  );
  if (inner.statements.length === 0) return inner;

  const body = [
    `let ${value} = ${accessor}[${key}]!;`,
    ...(nullable ? [`if (${value} == null) continue;`] : []),
    ...(needsObjectCopy(values, context) && !inner.delegated
      ? [`${value} = { ...${value} };`]
      : []),
    ...inner.statements,
    `${context.output.override.useReadonly ? mutableCast(accessor) : accessor}[${key}] = ${value};`,
  ];

  return {
    statements: [
      `${writeAccessor} = { ...${accessor} };`,
      `for (const ${key} of Object.keys(${accessor})) {`,
      ...indent(body),
      '}',
    ],
    cyclicRefs: inner.cyclicRefs,
  };
};

/**
 * A request statement encoding a value that is not a string already. A
 * missing value is left as it is, for `JSON.stringify` to drop, like the
 * `instanceof Date` check of `serializeLeafStatement` does, unless the caller
 * has already ruled it out.
 */
const encodeLeafStatement = (
  read: string,
  write: string,
  encode: string,
  nullGuarded: boolean,
) =>
  `${write} = typeof ${read} === 'string'${nullGuarded ? '' : ` || ${read} == null`} ? ${read} : (${callFormatTypeFunction(encode, read)} as unknown as typeof ${read});`;

const encodeDateLeafStatement = (read: string, write: string, encode: string) =>
  `${write} = ${read} instanceof Date ? (${callFormatTypeFunction(encode, read)} as unknown as Date) : ${read};`;

const encodeStringLeafStatement = (
  read: string,
  write: string,
  encode: string,
) =>
  `${write} = typeof ${read} === 'string' ? ${callFormatTypeFunction(encode, read)} : ${read};`;

/**
 * Declares `copy`, the request value the statements write into: a shallow
 * copy when they write into its properties, the value itself when they
 * replace it (an array's `.map`, a date, or a converter's own copy).
 */
const copyDeclaration = (
  schema: SchemaOrRef,
  context: ContextSpec,
  body: BuildResult,
  workingType = '',
): string => {
  if (body.delegated || !needsObjectCopy(schema, context)) {
    return `let copy = data${workingType};`;
  }
  // An `allOf` branch's converter replaces the copy.
  const reassigned = body.statements.some((statement) =>
    statement.trimStart().startsWith('copy = '),
  );
  return `${reassigned ? 'let' : 'const'} copy = { ...data }${workingType};`;
};

const requestMode: DateTransformMode = {
  isLeaf: (schema, context) =>
    (isDateOnlySchema(schema) && isDateTypedSchema(schema, context)) ||
    (getModelFormatType(schema, context)?.encode ??
      getDateFormatTypeConfig(schema, context)?.encode) !== undefined,
  // A `formatType` value without `encode` is left to its `toJSON`. A string
  // is encoded already, see `serializeLeafStatement`.
  leafStatement: (read, write, schema, context, nullGuarded) => {
    const formatType = getModelFormatType(schema, context);
    if (formatType?.encode) {
      return isPlainStringFormatType(formatType)
        ? encodeStringLeafStatement(read, write, formatType.encode)
        : encodeLeafStatement(read, write, formatType.encode, nullGuarded);
    }
    const dateEncode = getDateFormatTypeConfig(schema, context)?.encode;
    if (dateEncode) {
      return encodeDateLeafStatement(read, write, dateEncode);
    }
    return serializeLeafStatement(read, write);
  },
  objectPrelude: (accessor, schema, context, writeAccessor = accessor) =>
    needsObjectCopy(schema, context)
      ? [
          `${context.output.override.useReadonly ? writeAccessor : accessor} = { ...${accessor} };`,
        ]
      : [],
  arrayStatements: buildCopyingItemsStatements,
  mapStatements: buildCopyingMapStatements,
  // No write accessor is needed in this direction: readOnly properties are
  // skipped outright (see skipProperty below), and every property that is
  // still walked is written into a fresh copy the caller already owns, so a
  // plain assignment through `accessor` is always writable.
  propertyWriteAccessor: () => undefined,
  skipProperty: (schema) =>
    !isBooleanJsonSchema(schema) && schema.readOnly === true,
  dropArrayObjectConflict: true,
  converterAccessor: 'copy',
  // A converter returns a copy, which replaces the value.
  converterStatements: ({ read, write, name, cast, context }) => {
    if (cast && context.output.override.useReadonly) {
      // The local preserves the narrowed intersection type through quoted
      // paths and keeps the mutable assignment expression out of the query.
      return [
        '{',
        `  const value = ${read};`,
        `  ${write} = ${name}(value) as typeof value;`,
        '}',
      ];
    }
    return [`${write} = ${name}(${read})${cast ? ` as typeof ${read}` : ''};`];
  },
  converterDeclaration: ({ name, type, schema, context, body }) =>
    [
      `const ${name} = (data: ${type}): ${type} => {`,
      `  ${copyDeclaration(schema, context, body)}`,
      ...indent(body.statements),
      '  return copy;',
      '};',
    ].join('\n'),
};

export interface BuildRequestDateSerializeParams {
  schema: SchemaOrRef;
  /** Expression the statements mutate; must already be a copy the caller owns. */
  accessor: string;
  context: ContextSpec;
  visitedRefs?: Set<string>;
  depth?: number;
  /** True when the caller already returns early on a `null` or `undefined` accessor. */
  nullGuarded?: boolean;
}

export const buildRequestDateSerializeStatements = ({
  schema,
  accessor,
  context,
  visitedRefs = new Set(),
  depth = 0,
  nullGuarded,
}: BuildRequestDateSerializeParams): string[] =>
  buildStatements({
    schema,
    accessor,
    context,
    visitedRefs,
    depth,
    mode: requestMode,
    nullGuarded,
  }).statements;

/**
 * The {@link GetterQueryParam.formatTypeEncoding} of an operation's query
 * parameters. A value without `encode` goes through `String()`, with a warning
 * from the clients that read it, since HTTP libraries stringify params
 * themselves.
 */
export const getQueryParamsFormatTypeEncoding = ({
  parameters,
  operationName,
  context,
}: {
  parameters: GetterParameters['query'];
  operationName: string;
  context: ContextSpec;
}): GetterQueryParam['formatTypeEncoding'] => {
  const warnings: string[] = [];
  const statements = parameters.flatMap(({ parameter }) => {
    if (!isSchemaParameter(parameter)) return [];
    const mode: DateTransformMode = {
      ...requestMode,
      // Unlike a request body's, a query object's readOnly properties are in
      // its type and sent.
      propertyWriteAccessor: responseMode.propertyWriteAccessor,
      skipProperty: () => false,
      isLeaf: (schema, context) => {
        const formatType = getModelFormatType(schema, context);
        return (
          (formatType !== undefined &&
            (!isPlainStringFormatType(formatType) ||
              formatType.encode !== undefined)) ||
          getDateFormatTypeConfig(schema, context)?.encode !== undefined
        );
      },
      leafStatement: (read, write, schema, context, nullGuarded) => {
        const formatType = getModelFormatType(schema, context);
        if (formatType) {
          if (isPlainStringFormatType(formatType) && formatType.encode) {
            return encodeStringLeafStatement(read, write, formatType.encode);
          }
          if (!formatType.encode) {
            warnings.push(
              getFormatTypeError(
                (schema as OpenApiNonBooleanSchemaObject).format,
                formatType,
                `operation \`${operationName}\`, query parameter \`${parameter.name}\` has no \`encode\` and is sent through \`String()\``,
              ).message,
            );
          }
          return encodeLeafStatement(
            read,
            write,
            formatType.encode ?? 'String',
            nullGuarded,
          );
        }
        const dateEncode = getDateFormatTypeConfig(schema, context)?.encode;
        return encodeDateLeafStatement(read, write, dateEncode ?? 'String');
      },
    };
    // The walk takes every path through schemas that refer to each other, so a
    // parameter without a value to encode skips it. A discriminator can map to
    // a schema that its union doesn't list, which the walk encodes too.
    const seenRefs = new Set<string>();
    const reachesLeaf = (schemaOrRef: unknown): boolean =>
      reachesSchema(
        schemaOrRef,
        context,
        (schema) =>
          mode.isLeaf(schema, context) ||
          Object.values(schema.discriminator?.mapping ?? {}).some((target) =>
            reachesLeaf({ $ref: discriminatorMappingRef(target as string) }),
          ),
        seenRefs,
      );
    if (!reachesLeaf(parameter.schema)) return [];
    return buildStatements({
      schema: {
        type: 'object',
        properties: { [parameter.name]: parameter.schema },
      },
      accessor: 'encodedParams',
      context,
      visitedRefs: new Set(),
      depth: 0,
      mode,
    }).statements;
  });
  return statements.length > 0 ? { statements, warnings } : undefined;
};

/**
 * Statements declaring `encodedParams`, a copy of the query params
 * `paramsExpression` with their `formatType` values encoded, for clients that
 * build the query string themselves. Returns undefined when none needs it.
 */
export const getQueryParamsEncoding = (
  queryParams: GetterQueryParam | undefined,
  paramsExpression: string,
): string | undefined => {
  const encoding = queryParams?.formatTypeEncoding;
  if (!encoding) return undefined;
  for (const warning of encoding.warnings ?? []) logger.warn(warning);
  return [
    `const encodedParams = { ...${paramsExpression} };`,
    ...encoding.statements,
  ].join('\n');
};

const CONVERTER_REFERENCE_REGEX = /(?<![\w$.])(convert[\w$]+)(?![\w$])/g;

/** The warnings already given, per spec, see `buildWithRecursion`. */
const warnedDroppedSchemas = new WeakMap<object, Set<string>>();

/**
 * Runs `build` until the converters of the recursive schemas it reaches stop
 * changing (see {@link RecursionScope}), and returns its result with the
 * declarations of the converters it calls, directly or through each other,
 * for the top of the helper. Warns, once per operation and schema, about a
 * recursive schema whose dates stay strings.
 */
const buildWithRecursion = (
  mode: DateTransformMode,
  {
    operationName,
    typeNames,
    helperTypes,
    context,
  }: {
    operationName: string;
    typeNames: string[];
    /** The helper's own type annotations. */
    helperTypes: string[];
    context: ContextSpec;
  },
  build: (mode: DateTransformMode) => BuildResult,
): { result: BuildResult; declarations: string[] } => {
  const recursion: RecursionScope = {
    typeNames: new Set(typeNames),
    usedTypeNames: new Set([
      'Date',
      'NonNullable',
      'NonReadonly',
      ...typeNames,
      ...helperTypes.flatMap((type) => type.match(/[A-Za-z_$][\w$]*/g) ?? []),
    ]),
    recursive: new Map(),
    nonEmpty: new Map(),
    types: new Map(),
    aliases: new Map(),
    untyped: new Set(),
    built: new Map(),
    building: new Set(),
    assumedEmpty: new Set(),
    typedLate: new Set(),
    dropped: new Set(),
    untypedRounds: 0,
  };
  for (;;) {
    recursion.built.clear();
    recursion.assumedEmpty.clear();
    recursion.typedLate.clear();
    recursion.dropped.clear();
    const result = build({ ...mode, recursion });
    if (
      recursion.typedLate.size > 0 ||
      [...recursion.assumedEmpty].some((ref) => recursion.nonEmpty.get(ref))
    ) {
      continue;
    }

    const refsByName = new Map(
      [...recursion.built].map(([ref, { name }]) => [name, ref]),
    );
    const called: string[] = [];
    const findCalls = (code: string) => {
      for (const [, name] of code.matchAll(CONVERTER_REFERENCE_REGEX)) {
        const ref = refsByName.get(name);
        if (ref === undefined || called.includes(ref)) continue;
        called.push(ref);
        findCalls(recursion.built.get(ref)?.implementation ?? '');
      }
    };
    findCalls(result.statements.join('\n'));
    const untyped = called.filter((ref) => !recursion.types.has(ref));
    if (untyped.length > 0) {
      if (recursion.untypedRounds < 2) {
        recursion.untypedRounds++;
        recursion.nonEmpty.clear();
        continue;
      }
      for (const ref of untyped) recursion.untyped.add(ref);
      continue;
    }

    const warned = warnedDroppedSchemas.get(context.spec) ?? new Set();
    warnedDroppedSchemas.set(context.spec, warned);
    for (const ref of recursion.dropped) {
      const schemaName = getRefInfo(ref, context).name;
      const key = `${operationName} ${schemaName}`;
      if (warned.has(key)) continue;
      warned.add(key);
      logger.warn(
        `operation \`${operationName}\`: \`useDatesTransform\` leaves the dates of recursive schema \`${schemaName}\` as strings`,
      );
    }
    // An alias can be spelled from another's, whose converter may not be
    // called, so the aliases the emitted ones refer to are emitted too.
    const aliasRefs = new Map(
      [...recursion.aliases.keys()].map((ref) => [
        recursion.types.get(ref),
        ref,
      ]),
    );
    const aliased: string[] = [];
    const addAlias = (ref: string) => {
      const declaration = recursion.aliases.get(ref);
      if (declaration === undefined || aliased.includes(ref)) return;
      aliased.push(ref);
      const typeExpression = declaration.replaceAll(/"(?:[^"\\]|\\.)*"/g, '');
      for (const [name] of typeExpression.matchAll(/[A-Za-z_$][\w$]*/g)) {
        const dependency = aliasRefs.get(name);
        if (dependency !== undefined) addAlias(dependency);
      }
    };
    for (const ref of called) addAlias(ref);
    return {
      result,
      declarations: [
        ...aliased.flatMap((ref) => recursion.aliases.get(ref) ?? []),
        ...called.flatMap((ref) => {
          const converter = recursion.built.get(ref);
          return converter ? [converter.implementation] : [];
        }),
      ],
    };
  }
};

/** Whether `json` occurs anywhere in the media type, parameters included. */
const mentionsJson = (contentType: string) =>
  contentType.toLowerCase().includes('json');

/**
 * Resolves a request body down to its single JSON content schema. Returns
 * undefined for non-JSON bodies and for bodies offering several JSON media
 * types, where there is no one schema to walk.
 */
const resolveJsonBodySchema = (
  body: GetterBody,
  context: ContextSpec,
): OpenApiSchemaObject | undefined => {
  const requestBody = !isInlineSchema(body.originalSchema)
    ? resolveRef<OpenApiRequestBodyObject>(body.originalSchema, context).schema
    : body.originalSchema;

  const content = requestBody.content;
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (!content) return undefined;

  const jsonEntries = Object.entries(content).filter(([mediaType]) =>
    mentionsJson(mediaType),
  );
  if (jsonEntries.length !== 1) return undefined;

  return jsonEntries[0][1].schema;
};

/**
 * The module-level `structuralSharing` helper the TanStack Query clients emit
 * under `useDatesTransform` (#4644). Spec-derived operation names go through
 * `sanitize`, which strips `$`; the name is also pre-reserved for operation
 * names so a custom `operationName` override cannot produce a second binding.
 */
export const DATE_STRUCTURAL_SHARING_HELPER_NAME =
  '$dateAwareStructuralSharing';

/**
 * The module-level helper the TanStack Query clients emit for a streamed query
 * (`experimental_streamedQuery`), named and reserved like the one above.
 */
export const STREAMED_QUERY_HELPER_NAME = '$toQueryStream';

/**
 * The names of an operation's date helpers. A parameter of the operation
 * function would shadow a helper of the same name where the function calls
 * it, so such a name is numbered past the parameters in `props`.
 */
export const getDateHelperNames = (
  operationName: string,
  props: GetterProps = [],
) => {
  const parameterNames = new Set(props.map(({ name }) => name));
  return {
    deserializer: getUniqueName(
      `deserialize${pascal(operationName)}Response`,
      parameterNames,
    ),
    serializer: getUniqueName(
      `serialize${pascal(operationName)}Request`,
      parameterNames,
    ),
  };
};

export interface GeneratedDateSerializer {
  name: string;
  implementation: string;
}

/**
 * Builds a `serialize{Op}Request` function rendering schema-declared
 * `format: date` fields of a JSON request body as `YYYY-MM-DD`, and
 * `formatType` values with their `encode`. `format: date-time` is left
 * alone — `Date.prototype.toJSON()` already produces the right thing for an
 * instant. Returns undefined when there is nothing to serialize, so callers
 * emit no code.
 *
 * The returned value is still typed as the model type (`Date` fields and
 * all), but at runtime those `format: date` fields hold `YYYY-MM-DD`
 * strings, not `Date` instances — a wire-level lie that is harmless when the
 * result is passed straight to `data:`, but a caller that reads the result
 * back (rather than only forwarding it) must know the type does not match
 * the value.
 */
export const generateRequestDateSerializer = ({
  operationName,
  body,
  context,
  props,
  wrapValueBody = false,
}: {
  operationName: string;
  body: GetterBody;
  context: ContextSpec;
  /** See {@link getDateHelperNames}. */
  props?: GetterProps;
  /**
   * For a client that sends a string body as it is rather than as JSON, such
   * as Angular's `HttpClient`: a body that is itself a converted value is
   * returned in an object whose `toJSON` gives the value, so the client still
   * sends it as a JSON string.
   */
  wrapValueBody?: boolean;
}): GeneratedDateSerializer | undefined => {
  if (body.isBlob || !body.definition || !body.implementation) return undefined;

  // A body offering several media types (e.g. `application/json` alongside
  // `multipart/form-data`) is typed against the union of every surviving
  // type's TS value — `GetterBody.contentType` is only populated when
  // exactly one body type survived, and is `''` otherwise. A JSON-shaped
  // walk cannot be typed against that union, so bail out symmetrically with
  // `generateResponseDateDeserializer`'s single-success-type guard below.
  // Angular sends an object as JSON whatever its media type, so a parameter
  // that names JSON counts here.
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (!mentionsJson(body.contentType ?? '')) return undefined;

  const bodyView = getReadonlyRequestBodyView(body.originalSchema, context);
  const requestContext = bodyView.context;
  const schema = resolveJsonBodySchema(
    { ...body, originalSchema: bodyView.requestBody },
    requestContext,
  );
  if (!schema) return undefined;

  // Its `toJSON` may send an instant where an unmapped `Date` sends a day.
  const dateFormatType = getFormatTypeConfig('date', context.output.override);
  if (
    dateFormatType &&
    !dateFormatType.encode &&
    !isPlainStringFormatType(dateFormatType) &&
    findModelFormatType(
      schema,
      requestContext,
      (config) => config === dateFormatType,
    )
  ) {
    logger.warn(
      getFormatTypeError(
        'date',
        dateFormatType,
        `operation \`${operationName}\`: \`useDatesTransform\` sends a request body's value through its \`toJSON\` for lack of \`encode\``,
      ).message,
    );
  }

  const bodyContext = isInlineSchema(body.originalSchema)
    ? getUnnamedValueContext(requestContext)
    : requestContext;

  const dataType = body.definition;

  // A body type carrying any readOnly property is emitted as `NonReadonly<T>`,
  // whose mapped type recurses through `T[P] extends object` — which `Date`
  // satisfies — replacing every Date with a structural twin whose methods are
  // typed `{}`, so `.toISOString()` and `.map()` stop compiling. Casting the
  // copy back to the model type once keeps the conversions type-checked.
  // readOnly properties are skipped by the walk, so nothing writes to a key
  // `NonReadonly` dropped.
  const modelType = /^NonReadonly<(.+)>$/s.exec(dataType)?.[1];
  const workingType = modelType ? ` as unknown as ${modelType}` : '';
  const isObjectShaped = needsObjectCopy(schema, requestContext);
  // A root that is neither object- nor array-shaped is a value the walk
  // converted, directly or through an `allOf` branch.
  const returnValue =
    wrapValueBody && !isObjectShaped && !isArrayShaped(schema, requestContext)
      ? `{ toJSON: () => copy } as unknown as ${dataType}`
      : modelType
        ? `copy as unknown as ${dataType}`
        : 'copy';

  const { result, declarations } = buildWithRecursion(
    requestMode,
    {
      operationName,
      typeNames: body.imports.map(({ name }) => name),
      helperTypes: [dataType],
      context: requestContext,
    },
    (mode) =>
      buildStatements({
        schema,
        accessor: 'copy',
        context: bodyContext,
        visitedRefs: new Set(),
        depth: 0,
        mode,
        typePath: modelType ?? dataType,
        nullGuarded: true,
      }),
  );
  if (result.statements.length === 0) return undefined;

  // The root is reassigned rather than spread when the body is an array, a
  // bare date or a recursive schema: `.map` and a converter build the new
  // value themselves, and spreading any of them would be wrong.
  const declaration = copyDeclaration(
    schema,
    requestContext,
    result,
    workingType,
  );

  const name = getDateHelperNames(operationName, props).serializer;

  // An operation prop generated from a `requestBody` that isn't `required: true`
  // (the OpenAPI default) is typed `T | undefined` at the call site
  // (`getProps` in `getters/props.ts`). Mirroring that in the serializer's own
  // signature keeps the emitted call `serializeXRequest(<possibly undefined
  // body>)` type-checking, while `if (data == null) return data;` above already
  // makes this correct at runtime and gives TypeScript the narrowing it needs
  // for the rest of the body.
  const optionalSuffix = body.isOptional ? ' | undefined' : '';

  const implementation = `const ${name} = (data: ${dataType}${optionalSuffix}): ${dataType}${optionalSuffix} => {
  if (data == null) return data;
${indent(declarations.flatMap((it) => it.split('\n'))).join('\n')}${declarations.length > 0 ? '\n' : ''}  ${declaration}
${indent(result.statements).join('\n')}
  return ${returnValue};
};
`;

  return { name, implementation };
};

export interface GeneratedDateDeserializer {
  name: string;
  implementation: string;
  /**
   * The deserializer picks the conversion by the response's `Content-Type`,
   * its optional second argument.
   */
  takesContentType?: boolean;
}

/** The `Content-Type` in a plain object of headers, whose casing can vary. */
export const getContentTypeExpression = (headers: string) =>
  `Object.entries(${headers} ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1]`;

/** Splits a content type on each `;` outside quotes. */
const MEDIA_TYPE_PARTS_REGEX = /(?:"(?:\\.|[^"\\])*"|[^";])+/g;

/** A parameter whose value needs no quotes: `a = "b"` equals `a=b`. */
const TOKEN_PARAMETER_REGEX = /^([^\s=]+)\s*=\s*("?)([^\s";\\]*)\2$/;

/** The media type, then its parameters. `charset` says nothing of the body. */
const getMediaTypeParts = ({ contentType }: ResReqTypesValue) =>
  (contentType.toLowerCase().match(MEDIA_TYPE_PARTS_REGEX) ?? [])
    .map((part) => part.trim().replace(TOKEN_PARAMETER_REGEX, '$1=$3'))
    .filter((part) => part && !part.startsWith('charset='));

/**
 * The deserializer of a referenced response with several media types. It takes
 * the response's alias, which joins them, converts a JSON body as its own type
 * and returns any other body as it is.
 */
const generateRepresentationsDeserializer = ({
  operationName,
  name,
  response,
  representations,
  siblingOthers = [],
  context,
  isParsed,
}: {
  operationName: string;
  name: string;
  response: GetterResponse;
  representations: ResReqTypesValue[];
  /** Non-JSON media types of sibling statuses, which pass through as well. */
  siblingOthers?: ResReqTypesValue[];
  context: ContextSpec;
  /** Whether the client parses a body of this media type as JSON. */
  isParsed: (contentType: string) => boolean;
}): GeneratedDateDeserializer | undefined => {
  const aliasType = response.definition.success;
  const isJson = (type: ResReqTypesValue) =>
    isParsed(type.contentType) &&
    getMediaTypeKind(type.contentType) !== 'ndjson' &&
    !isBinaryResponseType(type);
  const others = [
    ...representations.filter((type) => !isJson(type)),
    ...siblingOthers,
  ];
  const binaryCheck = others.some((type) => isBinaryResponseType(type))
    ? ` || body instanceof ${getGlobalTypeNames(context).blob} || ArrayBuffer.isView(body) || (body as unknown) instanceof ArrayBuffer`
    : '';

  const convert = ({
    value: bodyType,
    originalSchema: schema = {},
  }: ResReqTypesValue) => {
    const { result, declarations } = buildWithRecursion(
      { ...responseMode, guardsRequired: true },
      {
        operationName,
        typeNames: response.imports.map(({ name }) => name),
        helperTypes: [aliasType, bodyType],
        context,
      },
      (mode) =>
        buildStatements({
          schema,
          accessor: 'data',
          context,
          visitedRefs: new Set(),
          depth: 0,
          mode,
          typePath: bodyType,
        }),
    );
    const convertsRoot = writesToAccessorItself(schema, context);
    return {
      convertsRoot,
      converts: result.statements.length > 0,
      lines:
        result.statements.length === 0
          ? ['return body;']
          : [
              `${convertsRoot ? 'let' : 'const'} data = body as ${bodyType};`,
              `if (${convertsRoot ? 'data == null' : "typeof data !== 'object' || data === null"}${binaryCheck}) return body;`,
              ...declarations.flatMap((it) => it.split('\n')),
              ...result.statements,
              // Anything but the root is converted in place.
              `return ${convertsRoot ? 'data' : 'body'};`,
            ],
    };
  };

  // JSON media types with the same schema share a conversion.
  const groups = [
    ...Map.groupBy(representations.filter(isJson), ({ originalSchema }) =>
      JSON.stringify(originalSchema),
    ).values(),
  ];
  const conversions = groups.map(([type]) => convert(type));
  if (!conversions.some(({ converts }) => converts)) return undefined;

  const takesContentType =
    groups.length > 1 ||
    others.some(
      (type) =>
        // A string can be a root value as well as a text body, and axios
        // parses an ndjson body of one line.
        !isBinaryResponseType(type) &&
        (conversions[0].convertsRoot ||
          getMediaTypeKind(type.contentType) === 'ndjson'),
    );
  let { lines } = conversions[0];
  if (takesContentType) {
    const jsonTypes = groups.flatMap((types, index) =>
      types.map((type) => ({
        parts: getMediaTypeParts(type),
        body: conversions[index].lines,
      })),
    );
    // Types that only a parameter such as `profile` tells apart, the most
    // specific one first.
    const parameterized = jsonTypes
      .filter(({ parts: [base], body }) =>
        jsonTypes.some(
          (other) => other.parts[0] === base && other.body !== body,
        ),
      )
      .toSorted((a, b) => b.parts.length - a.parts.length);
    // Not every client knows the media type, a header can lack the parameter,
    // and a mocked response calls JSON `text/plain`. Then the first JSON type
    // applies.
    const bodies = new Map([['', lines]]);
    for (const type of jsonTypes) {
      const label = parameterized.includes(type)
        ? type.parts.join(';')
        : type.parts[0];
      if (!bodies.has(label)) bodies.set(label, type.body);
    }
    for (const { parts } of parameterized) {
      if (!bodies.has(parts[0])) bodies.set(parts[0], lines);
    }
    const known = [
      `type.includes('json')`,
      ...new Set(
        others
          .map(({ contentType }) => getBaseMediaType(contentType))
          .filter((type) => !type.includes('json'))
          .map((type) => `type === ${JSON.stringify(type)}`),
      ),
    ].join(' || ');
    lines = [
      ...(parameterized.length > 0
        ? [
            `const parts = (String(contentType ?? '').toLowerCase().match(${MEDIA_TYPE_PARTS_REGEX}) ?? []).map((it) => it.trim().replace(${TOKEN_PARAMETER_REGEX}, '$1=$3'));`,
            `const declared = ${JSON.stringify(parameterized.map(({ parts }) => parts))};`,
            `const type = declared.find((it) => it.every((part) => parts.includes(part)))?.join(';') ?? parts[0] ?? '';`,
          ]
        : [
            `const type = String(contentType ?? '').replace(/;.*/, '').trim().toLowerCase();`,
          ]),
      `switch (${known} ? type : '') {`,
      ...indent([
        ...[...Map.groupBy(bodies, ([, body]) => body)].flatMap(
          ([body, entries]) => [
            `${entries.map(([label]) => `case ${JSON.stringify(label)}:`).join(' ')} {`,
            ...indent(body),
            '}',
          ],
        ),
        'default: return body;',
      ]),
      '}',
    ];
  }

  return {
    name,
    implementation: `const ${name} = (body: ${aliasType}${takesContentType ? ', contentType?: unknown' : ''}): ${aliasType} => {
${indent(lines).join('\n')}
};
`,
    takesContentType,
  };
};

/**
 * Builds a `deserialize{Op}Response` function converting schema-declared
 * date fields of the JSON success response in place. Returns undefined when
 * there is nothing to transform, so callers emit no code.
 *
 * Success responses with different bodies are walked as a union, since not
 * every client passes the status on. The media types of a referenced response
 * are told apart instead, see {@link generateRepresentationsDeserializer}.
 */
export const generateResponseDateDeserializer = ({
  operationName,
  response,
  context,
  props,
  name = getDateHelperNames(operationName, props).deserializer,
  eventStream = false,
  parsesJsonParameters = false,
  parsesJsonBranch = false,
}: {
  operationName: string;
  response: GetterResponse;
  context: ContextSpec;
  /** See {@link getDateHelperNames}. */
  props?: GetterProps;
  /** For a client that declares several deserializers for one operation. */
  name?: string;
  /**
   * Builds the deserializer for one `text/event-stream` event or ndjson line
   * instead of the whole body: the schema of the single streamed success
   * response describes each of them, so the client calls it once per event.
   */
  eventStream?: boolean;
  /**
   * For the fetch client, which also parses a body as JSON when only a
   * parameter of its media type names JSON, as in `text/plain; profile=json`.
   */
  parsesJsonParameters?: boolean;
  /**
   * For a client that dispatches on `Accept` and parses the JSON branch of a
   * referenced response as JSON even when another media type is listed
   * first. Other clients read the body as the first media type.
   */
  parsesJsonBranch?: boolean;
}): GeneratedDateDeserializer | undefined => {
  // A binary media type listed first makes the whole response `isBlob`, but
  // a client that dispatches on `Accept` still parses the JSON branch of a
  // referenced response. A `default`-only response has no further media
  // types left here and is read as the Blob it starts with (#5053).
  const parsesReferencedJsonBranch =
    parsesJsonBranch &&
    response.types.success.some(
      (type) => type.representations && type.additionalRepresentations?.length,
    );
  if (response.isBlob && !eventStream && !parsesReferencedJsonBranch) {
    return undefined;
  }

  // A bodyless success status yields no value and no events, so only the
  // entries with a body count.
  const { success } = response.types;
  const successTypes = success.filter(({ value, contentType }) =>
    eventStream
      ? ['event-stream', 'ndjson'].includes(getMediaTypeKind(contentType))
      : value !== 'void' && contentType !== '',
  );
  if (successTypes.length === 0) return undefined;

  const [successType] = successTypes;
  const { originalSchema, contentType } = successType;
  const isShared = !eventStream && success.length > 1;
  const isParsed = parsesJsonParameters
    ? mentionsJson
    : isJsonOrNdjsonContentType;
  // A client that parses the JSON branch converts a referenced response by
  // representation below, whatever media type is listed first (#5053).
  const isJsonRepresentation = (type: ResReqTypesValue) =>
    isParsed(type.contentType) &&
    getMediaTypeKind(type.contentType) !== 'ndjson' &&
    !isBinaryResponseType(type) &&
    type.originalSchema !== undefined;
  const referencedType =
    !eventStream && parsesJsonBranch
      ? successTypes.find(
          (type) =>
            type.additionalRepresentations?.length &&
            type.representations?.some(isJsonRepresentation),
        )
      : undefined;
  const byRepresentation = !!referencedType;
  // Another status converts by the same representation conversion only when
  // each JSON media type it answers with carries the schema that media type
  // converts there, parameters included: a `profile` value the referenced
  // response converts by another schema would dispatch to that schema. A
  // parameter value it does not declare still converts when every type of
  // that media type carries the sibling schema. A bodyless sibling (a 204)
  // is filtered out above (#5053).
  const schemaKey = (schema: unknown) =>
    JSON.stringify(schema, (_key, value: unknown) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
          )
        : value,
    );
  const pairKey = (type: ResReqTypesValue) => {
    const [base, ...parameters] = getMediaTypeParts(type);
    return `${[base, ...parameters.toSorted()].join(';')}\n${schemaKey(type.originalSchema)}`;
  };
  const jsonRepresentations = (referencedType?.representations ?? []).filter(
    isJsonRepresentation,
  );
  const representationPairs = new Set(jsonRepresentations.map(pairKey));
  const baseSchemas = new Map<string, Set<string>>();
  for (const type of jsonRepresentations) {
    const [base] = getMediaTypeParts(type);
    const schemas = baseSchemas.get(base) ?? new Set<string>();
    schemas.add(schemaKey(type.originalSchema));
    baseSchemas.set(base, schemas);
  }
  const convertsPair = (type: ResReqTypesValue) => {
    if (representationPairs.has(pairKey(type))) return true;
    const [base] = getMediaTypeParts(type);
    const schemas = baseSchemas.get(base);
    return schemas?.size === 1 && schemas.has(schemaKey(type.originalSchema));
  };
  // A JSON media type without a schema still counts here, unlike in
  // `isJsonRepresentation`: its body is unconstrained, so `convertsPair`
  // rejects it instead of the empty list passing every check (#5053).
  const isJsonMedia = (type: ResReqTypesValue) =>
    isParsed(type.contentType) &&
    getMediaTypeKind(type.contentType) !== 'ndjson' &&
    !isBinaryResponseType(type);
  // A schema-less JSON media type of a sibling status is dropped from
  // its types (inline) or from `representations` (referenced), but its
  // unconstrained body still reaches the shared deserializer (#5053).
  const hasUntypedJson = (type: ResReqTypesValue) =>
    (type.untypedMediaTypes ?? []).some((contentType) =>
      isJsonMedia({ contentType } as ResReqTypesValue),
    ) ||
    (type.additionalRepresentations ?? []).some(
      (representation) =>
        !representation.originalSchema &&
        getMediaTypeKind(representation.contentType) !== 'event-stream' &&
        isJsonMedia(representation as ResReqTypesValue),
    );
  const siblingsConvert =
    byRepresentation &&
    successTypes.every((type) => {
      if (type === referencedType) return true;
      if (hasUntypedJson(type)) return false;
      const jsonTypes = type.representations?.length
        ? type.representations.filter(isJsonMedia)
        : isJsonMedia(type)
          ? [type]
          : [];
      return (
        (type.representations?.length ||
          getMediaTypeKind(type.contentType) !== 'ndjson') &&
        jsonTypes.every(convertsPair)
      );
    });
  // A non-JSON body of a sibling status reaches the same deserializer, so
  // it passes through by its media type like a non-JSON representation: a
  // root conversion would otherwise turn a text date string into a `Date`.
  const siblingOthers = successTypes
    .filter((type) => type !== referencedType)
    .flatMap((type) => [
      ...(type.representations?.length ? type.representations : [type]),
      // A schema-less non-JSON media type of a sibling is dropped from
      // its types, but its body still passes through here (#5053).
      ...(type.untypedMediaTypes ?? []).map(
        (contentType) => ({ contentType }) as ResReqTypesValue,
      ),
    ])
    .filter((type) => type.contentType && !isJsonMedia(type));
  if (
    // A schema-less JSON body anywhere in the success responses is
    // unconstrained; when no typed media type survives to carry that
    // declaration, only the response-level flag still sees it (#5053).
    (!eventStream && response.hasUntypedJson) ||
    (!originalSchema && !byRepresentation) ||
    (eventStream && successTypes.length > 1) ||
    (!eventStream && !isParsed(contentType) && !byRepresentation) ||
    // The client reads each media type its own way, and ndjson as text. A
    // bodyless sibling (a 204) leaves the one referenced response to
    // convert by representation, as without it.
    (isShared &&
      !siblingsConvert &&
      (getMediaTypeKind(contentType) === 'ndjson' ||
        successTypes.some(
          (type) =>
            type.contentType !== contentType ||
            type.additionalRepresentations?.length,
        )))
  ) {
    return undefined;
  }

  const representations = (referencedType ?? successType).representations;
  if (!eventStream && representations) {
    return generateRepresentationsDeserializer({
      operationName,
      name,
      response,
      representations,
      siblingOthers: referencedType ? siblingOthers : [],
      context,
      isParsed,
    });
  }

  // Types of the same name can still differ in the `format` they decode.
  const schemas = new Map(
    successTypes.map((type) => [
      JSON.stringify(type.originalSchema),
      type.originalSchema ?? {},
    ]),
  );
  const isUnion = schemas.size > 1;
  const schema: SchemaOrRef = isUnion
    ? { anyOf: [...schemas.values()] }
    : (originalSchema ?? {});
  const dataType = eventStream
    ? successType.value || 'unknown'
    : response.definition.success || 'unknown';
  const bodyType = isShared ? successType.value : dataType;
  const { result, declarations } = buildWithRecursion(
    responseMode,
    {
      operationName,
      typeNames: [
        ...response.imports.map(({ name }) => name),
        ...successTypes
          .flatMap(({ imports }) => imports)
          .map(({ name }) => name),
      ],
      helperTypes: [dataType],
      context,
    },
    (mode) =>
      buildStatements({
        schema,
        accessor: 'data',
        context:
          successType.isRef && !isUnion
            ? context
            : getUnnamedValueContext(context),
        visitedRefs: new Set(),
        depth: 0,
        mode,
        typePath: isUnion || bodyType === 'unknown' ? undefined : bodyType,
      }),
  );
  if (result.statements.length === 0) return undefined;

  // An empty body can reach the function as `''`.
  const skipped = !isShared
    ? 'data == null'
    : writesToAccessorItself(schema, context)
      ? '!data'
      : "typeof data !== 'object' || data === null";
  const implementation = `const ${name} = (data: ${dataType}): ${dataType} => {
  if (${skipped}) return data;
${indent([...declarations.flatMap((it) => it.split('\n')), ...result.statements]).join('\n')}
  return data;
};
`;

  return { name, implementation };
};
