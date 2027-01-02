/* oxlint-disable unicorn/no-array-reduce */

import {
  assertSafeNumericConstraint,
  callFormatTypeFunction,
  camel,
  type CircularRefTarget,
  conventionName,
  type BoundRefinement,
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientGeneratorsBuilder,
  type ContextSpec,
  type DecodeStep,
  type DereferenceOptions,
  type JsonInputContext,
  allocateConstName,
  buildDynamicScope,
  findCustomFormatType,
  findMediaType,
  generateMutator,
  type GeneratorDependency,
  type GeneratorImport,
  type GeneratorMutator,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getAtPath,
  getModuleIdentifiers,
  getDynamicAnchorName,
  getCustomFormatType,
  getOptionalKeys,
  getFormatTypeError,
  getFormDataFieldFileType,
  getGlobalTypeNames,
  getKey,
  getNumberWord,
  getPatternSource,
  getPropertyNamingConvention,
  FACTORY_MARKER,
  getReferencedFormatTypeImports,
  getRefInfo,
  getRenamedPropertyKeys,
  getUnionMemberContext,
  getRequiredKeys,
  isBindingIdentifier,
  isBrandablePrimitiveSchema,
  isBigIntModel,
  isBoolean,
  isDateFormatType,
  isDynamicReference,
  isNumber,
  isObject,
  isSchemaNullable,
  isString,
  jsStringEscape,
  jsStringLiteralEscape,
  type NormalizedOverrideOutput,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiParameterObject,
  type OpenApiPathItemObject,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiResponseObject,
  type OpenApiSchemaObject,
  OutputClient,
  pascal,
  toObjectSchema,
  resolveDynamicRef,
  resolveRef,
  safeNumericConstraint,
  schemaRenamesKeys,
  stringify,
  type ZodCoerceType,
  type ZodVariantOption,
  getEnumMembers,
  hasEnumMetadata,
  getEnumValueInfo,
  getEnumImplementation,
  EnumGeneration,
  type SchemaExtension,
  isOctetStreamContentType,
} from '@orval/core';
import {
  COMPONENT_SCHEMAS_PREFIX,
  dereference as coreDereference,
  encodeJsonPointerSegment,
  tryResolveRefSchema as coreTryResolveRefSchema,
  unique,
  unsupportedError,
} from '@orval/core';
import jsesc from 'jsesc';

import { getRefinementImports } from './callable-serializer';
import {
  type CircularRef,
  getCircularRef,
  isCircularRefKey,
  keepCircularRef,
  resolveCircularRef,
  toPropertyRef,
} from './circular-refs';
import {
  getLooseObjectFunctionName,
  getObjectFunctionName,
  getZodImportSource,
  getParameterFunctions,
  getZodDateFormat,
  getZodDateTimeFormat,
  getZodTimeFormat,
  getZodTypeName,
  assertZodTarget,
  resolveIsZodV4,
  supportsZodXor,
} from './compatible-v4';
import {
  assertZodMethodName,
  PURE_COMMENT,
  renderZodExport,
  renderZodBrand,
  renderZodRefine,
  appendZodRefinements,
  zodMiniCall,
} from './export-emitter';
import {
  childDefinitions,
  type DecodeArgs,
  decodesInput,
  getBlobFunctions,
  type GetCircularDefinition,
  getBigIntFunctions,
  getComponentInput,
  getItemContext,
  getPropertyContext,
  isObjectFunction,
  isUnionFunction,
  type NamedRefArgs,
  someEntry,
} from './json-input';
import { logger } from './logger';
import {
  areExclusive,
  isUnsupportedError,
  withoutUnsupportedError,
  joinPath,
  haveDistinctDiscriminators,
  hasRenderablePropertyNames,
  reportIgnoredKeywords,
  reportUncheckedConstraints,
  reportUncheckedEncoding,
  reportUncheckedFormat,
  reportUnsupported,
} from './unsupported';
import {
  isWireStep,
  renderDecode,
  renderDecodeAllOf,
  toOpenDefinition,
  toPartStep,
  toWireDefinition,
} from './zod-intersection-workaround';

export const getZodDependencies: ClientDependenciesBuilder = (
  _hasGlobalMutator,
  _hasParamsSerializerOptions,
  _packageJson,
  _httpClient,
  _hasTagsMutator,
  override,
): GeneratorDependency[] => [
  {
    exports: [
      {
        default: false,
        name: 'zod',
        syntheticDefaultImport: false,
        namespaceImport: true,
        values: true,
      },
    ],
    dependency: getZodImportSource(override?.zod.variant),
  },
];

/**
 * values that may appear in "type". Equals SchemaObjectType
 */
const possibleSchemaTypes = new Set([
  'integer',
  'number',
  'string',
  'boolean',
  'object',
  'strictObject',
  'null',
  'array',
]);

export const predefinedZodFormats = new Set([
  'date',
  'time',
  'time-local',
  'date-time',
  'date-time-local',
  'email',
  'uri',
  'hostname',
  'uuid',
  'ipv4',
  'ipv6',
]);

type ResolvedZodType =
  | string
  | {
      multiType: string[];
    };

// An empty `prefixItems` is invalid and constrains nothing, so the schema is a
// plain array.
const isTupleSchema = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0;

const resolveZodType = (schema: OpenApiSchemaObject): ResolvedZodType => {
  // JSON Schema booleans: `true` admits every instance, `false` admits none.
  if (typeof schema !== 'object') {
    return schema ? 'unknown' : 'never';
  }

  // An empty `not` admits no value, whatever else the schema says.
  if (isObject(schema.not) && Object.keys(schema.not).length === 0) {
    return 'never';
  }

  const schemaTypeValue = schema.type;

  // Handle array of types (OpenAPI 3.1+)
  if (Array.isArray(schemaTypeValue)) {
    // Filter out 'null' type as it's handled separately via nullable
    const nonNullTypes = schemaTypeValue.filter(
      (t) => t !== 'null' && possibleSchemaTypes.has(t),
    );

    // If multiple types, return a special marker for union handling
    if (nonNullTypes.length > 1) {
      return { multiType: nonNullTypes };
    }

    if (nonNullTypes.length === 0 && schemaTypeValue.includes('null')) {
      return 'null';
    }

    // Single type
    const type = nonNullTypes[0];

    // Handle prefixItems for tuples
    if (type === 'array' && isTupleSchema(schema)) {
      return 'tuple';
    }

    return type;
  }

  // Handle single type value.
  //
  // The resolved type becomes a Zod *method name* — a top-level schema renders
  // as `export const XResponse = zod.<type>()` at module scope — so an
  // unrecognized value here is not a bad type, it is arbitrary code that runs
  // when the generated module is imported. The array branch above already
  // filters against `possibleSchemaTypes`; applying it here too closes the
  // asymmetry, and anything outside the set falls back to `unknown` below.
  // See GHSA-v263-cp2v-vrrx.
  const type =
    isString(schemaTypeValue) && possibleSchemaTypes.has(schemaTypeValue)
      ? schemaTypeValue
      : undefined;

  // TODO: if "prefixItems" exists and type is "array", then generate a "tuple"
  if (schema.type === 'array' && isTupleSchema(schema)) {
    return 'tuple';
  }

  // Infer type from const value when type is not explicitly specified
  if (!type && 'const' in schema) {
    const constValue = schema.const;
    if (isString(constValue)) return 'string';
    if (isNumber(constValue)) return 'number';
    if (isBoolean(constValue)) return 'boolean';
    if (constValue === null) return 'null';
  }

  return type ?? 'unknown';
};

// The pattern Zod 4's `.hostname()` checks against (`z.regexes.hostname`).
const ZOD_V4_HOSTNAME_REGEXP =
  '/^(?=.{1,253}\\.?$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\\.[a-zA-Z0-9](?:[-0-9a-zA-Z]{0,61}[0-9a-zA-Z])?)*\\.?$/';

// https://github.com/colinhacks/zod#coercion-for-primitives
const COERCIBLE_TYPES = new Set([
  'string',
  'number',
  'boolean',
  'bigint',
  'date',
]);

const zodMiniCoerceCall = (fn: string, args = '') => {
  assertZodMethodName(fn);
  return `${PURE_COMMENT}zod.coerce.${fn}(${args})`;
};

// Unicode property escapes (`\p{...}`) require the `u` flag; without it they
// match the literal characters `p{...}`, so the generated validator silently
// rejects valid input (#3841). Only patterns that use them get the flag,
// leaving existing outputs unchanged.
const hasUnicodePropertyEscape = (pattern: string) =>
  /(^|[^\\])(?:\\\\)*\\[pP]\{/.test(pattern);

const buildRegExpLiteral = (pattern: string) => {
  const innerPattern = getPatternSource(pattern);
  const unicodeFlag = hasUnicodePropertyEscape(innerPattern) ? ", 'u'" : '';
  return `new RegExp('${jsStringLiteralEscape(innerPattern)}'${unicodeFlag})`;
};

/** Escapes string defaults for safe embedding in template literals. */
function formatDefaultValue(value: unknown): string {
  if (isString(value)) {
    return jsesc(value, { quotes: 'backtick', wrap: true });
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item) =>
        isString(item)
          ? jsesc(item, { quotes: 'backtick', wrap: true })
          : formatDefaultValue(item),
      )
      .join(', ')}]`;
  }
  return stringify(value) ?? 'null';
}

/**
 * Formats a default that is emitted inline, spreading every object. An inline
 * literal is checked for excess properties, which a spread is exempt from,
 * while its literal values still get their contextual type.
 */
function formatSpreadDefault(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => formatSpreadDefault(item)).join(', ')}]`;
  }
  if (!isObject(value)) return formatDefaultValue(value);
  const entries = Object.entries(value).map(([key, entry]) => {
    // A plain `__proto__` key would set the prototype of the literal.
    const safeKey = key === '__proto__' ? '["__proto__"]' : JSON.stringify(key);
    return `${safeKey}: ${isString(entry) ? stringify(entry) : formatSpreadDefault(entry)}`;
  });
  return entries.length === 0 ? '{}' : `{ ...{ ${entries.join(', ')} } }`;
}

export interface ZodValidationSchemaDefinition {
  functions: [string, unknown][];
  consts: string[];
  /**
   * Decodes the JSON text of a query parameter before validating it, or only
   * when the text itself is not valid.
   */
  decodeJson?: 'always' | 'fallback';
  /**
   * Key schema of an `additionalProperties` record, rendered from a string
   * `propertyNames`.
   */
  propertyNames?: ZodValidationSchemaDefinition;
}

const minAndMaxTypes = new Set(['number', 'integer', 'string', 'array']);

const NUMERIC_BOUNDS = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
];
const BOUNDS_BY_TYPE: Record<string, string[] | undefined> = {
  number: NUMERIC_BOUNDS,
  integer: NUMERIC_BOUNDS,
  string: ['minLength', 'maxLength'],
  array: ['minItems', 'maxItems'],
};
const ALL_BOUNDS = new Set(Object.values(BOUNDS_BY_TYPE).flat());

/** Drops the bounds that belong to the other types of a `type` array. */
const withOwnBounds = (schema: OpenApiSchemaObject, type: string) =>
  Object.fromEntries(
    Object.entries(schema).filter(
      ([key]) => !ALL_BOUNDS.has(key) || BOUNDS_BY_TYPE[type]?.includes(key),
    ),
  );

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

/**
 * Whether a schema's default has to be emitted inline rather than hoisted into
 * a named const.
 *
 * Hoisting throws away the contextual type, which matters for two shapes: a
 * tuple widens to `T[]`, and an array of `$ref` items widens its literal
 * properties to their base types (#4023, #4024). Neither can be repaired after
 * the fact — unlike an array of `enum` items, where the hoisted const narrows
 * each element with `as const` and so must keep hoisting.
 *
 * The walk covers `properties` and `items`, so a tuple nested at any depth is
 * still found.
 *
 * @param schema Schema node to inspect, from anywhere in the document
 * @param seen Nodes already visited, guarding against a self-referential schema
 */
function needsInlineDefault(
  schema: unknown,
  seen = new Set<object>(),
): boolean {
  if (!schema || typeof schema !== 'object') {
    return false;
  }
  if (seen.has(schema)) {
    return false;
  }
  seen.add(schema);

  const node = schema as Record<string, unknown>;

  // A tuple anywhere below the default is enough on its own.
  if ('prefixItems' in node) {
    return true;
  }

  const items = node.items;
  if (items && typeof items === 'object') {
    // An array of `$ref` items cannot be narrowed here without resolving the
    // ref, so its literal types only survive inline.
    if ('$ref' in (items as Record<string, unknown>)) {
      return true;
    }
    if (needsInlineDefault(items, seen)) {
      return true;
    }
  }

  const properties = node.properties;
  if (properties && typeof properties === 'object') {
    return Object.values(properties as Record<string, unknown>).some((child) =>
      needsInlineDefault(child, seen),
    );
  }

  return false;
}

/** Whether a schema reaches a circular ref through its nested sub-schemas. */
const holdsCircularRef = (
  schema: unknown,
  seen = new Set<object>(),
): boolean => {
  if (!isObject(schema) || seen.has(schema)) return false;
  if (getCircularRef(schema)) return true;
  seen.add(schema);
  const list = (value: unknown): unknown[] =>
    Array.isArray(value) ? (value as unknown[]) : [];
  const children: unknown[] = [
    schema.items,
    schema.additionalProperties,
    ...list(schema.prefixItems),
    ...list(schema.allOf),
    ...list(schema.oneOf),
    ...list(schema.anyOf),
    ...(isObject(schema.properties) ? Object.values(schema.properties) : []),
  ];
  return children.some((child) => holdsCircularRef(child, seen));
};

/** Whether a default is an object or an array with a value in it. */
const isFilledDefault = (value: unknown): boolean =>
  (isObject(value) || Array.isArray(value)) && Object.keys(value).length > 0;

type DirectionalFlag = 'readOnly' | 'writeOnly';

const hasDirectionalFlag = (value: unknown, flag: DirectionalFlag) =>
  isObject(value) && value[flag] === true;

// Keys that don't constrain a value, so an `allOf` member made only of them
// (plus `properties` that were all removed) adds nothing to the merge.
const NON_CONSTRAINING_OBJECT_KEYS = new Set([
  'type',
  'properties',
  'required',
  'title',
  'description',
  'example',
  'examples',
  'deprecated',
  'externalDocs',
  '$comment',
]);

const isEmptiedBy = (schema: OpenApiSchemaObject, flag: DirectionalFlag) =>
  isObject(schema) &&
  isObject(schema.properties) &&
  Object.keys(schema.properties).length > 0 &&
  Object.values(schema.properties).every((value) =>
    hasDirectionalFlag(value, flag),
  ) &&
  Object.keys(schema).every((key) => NON_CONSTRAINING_OBJECT_KEYS.has(key));

// readOnly properties must not be sent in a request and writeOnly properties
// are not returned in a response, so request body schemas drop readOnly ones
// and response schemas drop writeOnly ones at every level: nested properties,
// array items and composition members (e.g. an `allOf` with a base entity that
// has a readOnly `id`).
const removeDirectionalProperties = (
  schema: OpenApiSchemaObject,
  flag: DirectionalFlag,
  isAllOfMember = false,
): OpenApiNonBooleanSchemaObject => {
  if (typeof schema !== 'object') {
    return toObjectSchema(schema);
  }

  const result: Record<string, unknown> = {
    ...(schema as Record<string, unknown>),
  };

  if (schema.properties && isObject(schema.properties)) {
    const filteredProperties: Record<string, OpenApiSchemaObject> = {};
    const removedKeys = new Set<string>();

    for (const [key, value] of Object.entries(schema.properties)) {
      if (hasDirectionalFlag(value, flag)) {
        removedKeys.add(key);
        continue;
      }
      filteredProperties[key] = isObject(value)
        ? removeDirectionalProperties(value as OpenApiSchemaObject, flag)
        : value;
    }

    result.properties = filteredProperties;
    // An object whose properties were all removed is still a known, closed
    // shape, not an open dictionary, so it keeps rejecting unknown keys in
    // strict mode instead of falling back to a loose object.
    if (
      !isAllOfMember &&
      removedKeys.size > 0 &&
      Object.keys(filteredProperties).length === 0 &&
      schema.additionalProperties === undefined
    ) {
      result.additionalProperties = false;
    }
    if (Array.isArray(schema.required) && removedKeys.size > 0) {
      result.required = schema.required.filter(
        (key: string) => !removedKeys.has(key),
      );
    }
  }

  if (isObject(schema.items)) {
    result.items = removeDirectionalProperties(schema.items, flag);
  }
  if (Array.isArray(schema.prefixItems)) {
    result.prefixItems = schema.prefixItems.map((item: OpenApiSchemaObject) =>
      typeof item === 'boolean'
        ? item
        : removeDirectionalProperties(item, flag),
    );
  }
  if (isObject(schema.additionalProperties)) {
    result.additionalProperties = removeDirectionalProperties(
      schema.additionalProperties as OpenApiSchemaObject,
      flag,
    );
  }
  for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
    const members = schema[key];
    if (!Array.isArray(members)) continue;
    if (key === 'allOf') {
      // A member whose properties were all removed constrains nothing once
      // they are gone. Rendered, it would be an empty loose object that keeps
      // the members from merging, so the schema would fall back to an
      // intersection that accepts unknown keys in strict mode. Drop it, unless
      // nothing else is left: then keep it as a closed empty object.
      const kept = members.filter(
        (member: OpenApiSchemaObject) => !isEmptiedBy(member, flag),
      );
      // A dropped member still constrains the value: it can require properties
      // that another member declares, and its `type` can rule out null.
      // `required` means the same next to `allOf`, so it is kept here, and null
      // is taken out of the types of the members that are kept.
      const dropped =
        kept.length > 0
          ? members.filter(
              (
                member: OpenApiSchemaObject,
              ): member is OpenApiNonBooleanSchemaObject =>
                typeof member !== 'boolean' && isEmptiedBy(member, flag),
            )
          : [];
      const carriedRequired = dropped.flatMap((member) =>
        (member.required ?? []).filter(
          (name: string) => !Object.hasOwn(member.properties ?? {}, name),
        ),
      );
      if (carriedRequired.length > 0) {
        result.required = [
          ...new Set([
            ...((result.required as string[] | undefined) ?? []),
            ...carriedRequired,
          ]),
        ];
      }
      const excludesNull = dropped.some(
        ({ type }) =>
          type !== undefined &&
          type !== 'null' &&
          !(Array.isArray(type) && type.includes('null')),
      );
      result[key] =
        kept.length > 0
          ? kept.map((member: OpenApiSchemaObject) => {
              if (typeof member === 'boolean') return member;
              const filtered = removeDirectionalProperties(member, flag, true);
              const nonNull = Array.isArray(filtered.type)
                ? filtered.type.filter((type: string) => type !== 'null')
                : [];
              return excludesNull && nonNull.length > 0
                ? { ...filtered, type: nonNull }
                : filtered;
            })
          : [
              removeDirectionalProperties(
                members[0] as OpenApiSchemaObject,
                flag,
              ),
            ];
      continue;
    }
    result[key] = members.map((member: OpenApiSchemaObject) =>
      typeof member === 'boolean'
        ? member
        : removeDirectionalProperties(member, flag),
    );
  }

  return result as OpenApiNonBooleanSchemaObject;
};

interface DateTimeOptions {
  offset?: boolean;
  local?: boolean;
  precision?: number;
}

interface TimeOptions {
  precision?: -1 | 0 | 1 | 2 | 3;
}

/* oxlint-disable typescript/no-unsafe-assignment */

const COMPONENT_SCHEMAS_REF_PATTERN = /^#\/components\/schemas\/[^/]+$/;

const isComponentSchemaRef = (ref: string): boolean =>
  COMPONENT_SCHEMAS_REF_PATTERN.test(ref);

// --- Discriminated unions -------------------------------------------------
//
// A `oneOf`/`anyOf` carrying an OpenAPI `discriminator` maps naturally onto
// `zod.discriminatedUnion(key, [...])`, which gives per-branch validation
// errors instead of the useless "no union member matched" that a plain
// `zod.union` produces. Orval shipped this once (PR #1907) but reverted it
// (PR #2118, issue #2085) because `zod.discriminatedUnion` only accepts
// *object* options: an inheritance branch (`allOf`) renders as a
// `zod.object().and(...)` intersection, which zod rejects at construction and
// crashes the generated module.
//
// The fix is to only emit a discriminated union when every branch can be
// rendered as a single `ZodObject`, and fall back to a plain union otherwise.
// The go/no-go decision is made here (against the resolved spec, where we have
// full type information); the render side just trusts the marker and forces
// `allOf` branches to merge into one object.
//
// The property name is smuggled through the definition's function name because
// the definition tuple only carries `[name, args]` (see PR #1907, which used
// the same approach).
const DISCRIMINATOR_MARK = '::discriminator::';

const encodeDiscriminatorSeparator = (base: string, property: string): string =>
  `${base}${DISCRIMINATOR_MARK}${property}`;

const decodeDiscriminatorSeparator = (
  fn: string,
): { base: string; property: string } | null => {
  const index = fn.indexOf(DISCRIMINATOR_MARK);
  if (index === -1) return null;
  return {
    base: fn.slice(0, index),
    property: fn.slice(index + DISCRIMINATOR_MARK.length),
  };
};

// Whether a schema declares properties or closes its object shape at its own
// object level, directly or through `allOf`.
const isObjectLevel = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): boolean => {
  if (
    Object.keys(getObjectLevel(schema, 'schema', context).properties).length > 0
  ) {
    return true;
  }
  if (seen.has(schema)) return false;
  seen.add(schema);
  if (
    schema.additionalProperties === false &&
    (schema.type === undefined ||
      schema.type === 'object' ||
      (Array.isArray(schema.type) && schema.type.includes('object')))
  ) {
    return true;
  }
  return (schema.allOf ?? []).some((member) => {
    const resolved = resolveUnionMemberSchema(member, context);
    return !!resolved && isObjectLevel(resolved, context, seen);
  });
};

// Whether a schema's own object level holds a union of objects, directly,
// through `allOf` members, via constraint-only union branches, or as an
// OpenAPI 3.1 multi-type schema containing `'object'`.
const hasObjectUnion = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): boolean => {
  if (seen.has(schema)) return false;
  seen.add(schema);
  if (schema.allOf || schema.oneOf || schema.anyOf) {
    const members = schema.allOf ?? schema.oneOf ?? schema.anyOf ?? [];
    const hasOwnProperties =
      !schema.allOf &&
      isObject(schema.properties) &&
      Object.keys(schema.properties).length > 0;
    return members.some((member) => {
      if (hasOwnProperties && isConstraintOnlyMember(member)) return true;
      const resolved = resolveUnionMemberSchema(member, context);
      return (
        !!resolved &&
        ((!schema.allOf && isObjectLevel(resolved, context)) ||
          hasObjectUnion(resolved, context, seen))
      );
    });
  }
  const type = resolveZodType(schema);
  return (
    isObject(type) &&
    'multiType' in type &&
    type.multiType.includes('object') &&
    isObjectLevel(schema, context)
  );
};

// Whether a sibling `allOf` member requires a key that `target` declares but
// leaves optional.
const isRequiredBySibling = (
  target: OpenApiSchemaObject | undefined,
  refLabel: string,
  additionalRequired: string[],
  context: ContextSpec,
): boolean => {
  if (typeof target !== 'object') return false;
  const { required } = getObjectLevel(target, refLabel, context);
  const optional = getOptionalKeys(target, (member) =>
    resolveUnionMemberSchema(member, context),
  );
  return additionalRequired.some(
    (key) => optional.has(key) && !required.includes(key),
  );
};

// The properties that a cycle leaves out: readOnly ones in a request body and
// writeOnly ones in a response.
const getCircularDirectionalFlag = (
  context: ContextSpec,
): DirectionalFlag | undefined =>
  context.circularRefs?.isBody
    ? 'readOnly'
    : context.circularRefs?.isResponse
      ? 'writeOnly'
      : undefined;

/** One level of a component that is part of a cycle. */
const dereferenceCircular = (
  target: CircularRefTarget,
  context: ContextSpec,
  path?: string,
): OpenApiNonBooleanSchemaObject => {
  const { ref, property } = target;
  if (property) return property.schema;
  const merged = target.hasSiblings
    ? resolveCircularRef(target, context)
    : undefined;
  const schema = merged
    ? dereference(
        // The scope below has the anchors, as those of the component.
        { ...merged, $dynamicAnchor: undefined, $defs: undefined },
        {
          ...context,
          parents: [ref],
          dynamicScope: buildDynamicScope(
            getRefInfo(ref, context).originalName,
            merged,
            context,
          ),
        },
        path,
      )
    : dereference(
        { $ref: ref },
        { ...context, parents: [], dynamicScope: undefined },
        path,
      );
  const flag = getCircularDirectionalFlag(context);
  return flag ? removeDirectionalProperties(schema, flag) : schema;
};

// The keys that the `allOf` around a circular ref requires and the component
// itself leaves optional.
const getRequiredByMember = (
  circularRef: CircularRef,
  additionalRequired: string[],
  context: ContextSpec,
): string[] => {
  if (additionalRequired.length === 0) return [];
  const schema = resolveCircularRef(circularRef, context);
  const flag = getCircularDirectionalFlag(context);
  const resolved =
    schema !== undefined && flag
      ? removeDirectionalProperties(schema, flag)
      : schema;
  return [...new Set(additionalRequired)]
    .filter((key) =>
      isRequiredBySibling(resolved, circularRef.ref, [key], context),
    )
    .toSorted();
};

const UNION_KEYS = ['oneOf', 'anyOf'] as const;

// Whether the members under `key` need the properties of a circular ref.
const needsMemberProperties = (
  node: OpenApiNonBooleanSchemaObject,
  key: 'allOf' | 'oneOf' | 'anyOf',
): boolean =>
  key === 'allOf'
    ? (node.allOf?.length ?? 0) > 1 || isObject(node.properties)
    : node.discriminator !== undefined ||
      isObject(node.properties) ||
      Array.isArray(node.required);

/** Whether a value holds a composition that inlines a circular ref. */
const inlinesCircularMember = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(inlinesCircularMember);
  if (!isObject(value) || getCircularRef(value)) return false;
  const node = value as OpenApiNonBooleanSchemaObject;
  return (
    (['allOf', ...UNION_KEYS] as const).some((key) => {
      const members: unknown[] = node[key] ?? [];
      return (
        members.some(inlinesCircularMember) ||
        (needsMemberProperties(node, key) &&
          members.some((member) => getCircularRef(member)))
      );
    }) ||
    [
      node.items,
      node.prefixItems,
      node.additionalProperties,
      ...Object.values(node.properties ?? {}),
    ].some(inlinesCircularMember)
  );
};

/**
 * Inlines the circular refs that are members of an `allOf`, or of a union with
 * a discriminator, `properties` or `required` next to it. Those need the
 * properties of their members. A ref is inlined once on each path, so that a
 * composition that contains itself ends.
 *
 * `mergesNested` does the same for the compositions in nested values. Those of
 * an inlined component get a schema of their own, as inlining them too would
 * repeat them on every path. Without the option nested compositions keep their
 * refs, which validates the same unless the members have to merge.
 */
const inlineCircularMembers = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  path: string,
  mergesNested: boolean,
): OpenApiNonBooleanSchemaObject => {
  if (
    !context.circularRefs ||
    context.circularRefs.isInlined ||
    !(schema.allOf || schema.oneOf || schema.anyOf)
  ) {
    return schema;
  }

  // `inlined` are the refs around the node, the closest one last.
  const inlineItems = (
    value: unknown,
    inlined: readonly CircularRef[],
  ): unknown => {
    if (!inlinesCircularMember(value)) return value;
    return Array.isArray(value)
      ? value.map((item: unknown) => inlineItems(item, inlined))
      : inline(value as OpenApiNonBooleanSchemaObject, inlined);
  };

  const inlineProperty = (
    value: unknown,
    inlined: readonly CircularRef[],
    name?: string,
  ): unknown => {
    const owner = inlined.at(-1);
    return owner && inlinesCircularMember(value)
      ? toPropertyRef(owner, name, value as OpenApiNonBooleanSchemaObject)
      : inlineItems(value, inlined);
  };

  const inline = (
    node: OpenApiNonBooleanSchemaObject,
    inlined: readonly CircularRef[],
  ): OpenApiNonBooleanSchemaObject => {
    const result: Record<string, unknown> = { ...node };
    for (const key of ['allOf', ...UNION_KEYS] as const) {
      const members = node[key];
      if (!Array.isArray(members)) continue;
      const needsProperties = needsMemberProperties(node, key);
      result[key] = members.map((member: OpenApiSchemaObject) => {
        if (!isObject(member)) return member;
        const ref = getCircularRef(member);
        if (ref === undefined) return inline(member, inlined);
        return needsProperties && !inlined.some(({ key }) => key === ref.key)
          ? inline(dereferenceCircular(ref, context, path), [...inlined, ref])
          : member;
      });
    }
    if (mergesNested) {
      for (const key of ['items', 'prefixItems']) {
        if (key in node) result[key] = inlineItems(node[key], inlined);
      }
      if (node.additionalProperties) {
        result.additionalProperties = inlineProperty(
          node.additionalProperties,
          inlined,
        );
      }
      if (isObject(node.properties)) {
        result.properties = Object.fromEntries(
          Object.entries(node.properties).map(([name, value]) => [
            name,
            inlineProperty(value, inlined, name),
          ]),
        );
      }
    }
    return result as OpenApiNonBooleanSchemaObject;
  };

  if (!inlinesCircularMember(schema)) return schema;
  const result = inline(schema, []);
  // A member can require a key that is readOnly or writeOnly in an inlined one.
  const flag = getCircularDirectionalFlag(context);
  return flag ? removeDirectionalProperties(result, flag) : result;
};

const isOpenObjectSchema = (
  schema: OpenApiNonBooleanSchemaObject | undefined,
): boolean => {
  if (!schema) return false;
  if (
    schema.additionalProperties === true ||
    (isObject(schema.additionalProperties) &&
      Object.keys(schema.additionalProperties).length === 0)
  ) {
    return true;
  }
  const hasProps =
    isObject(schema.properties) && Object.keys(schema.properties).length > 0;
  const isObjectType =
    schema.type === 'object' ||
    (Array.isArray(schema.type) && schema.type.includes('object'));
  return isObjectType && !hasProps && schema.additionalProperties === undefined;
};

// Whether a referenced schema has to be inlined one level to merge with strict
// siblings. Zod 3 rejects every key that one side of an intersection lacks, and
// `namingConvention.properties` wraps objects in a `.transform(...)` pipe that
// drops renamed keys across `.and()`, so a plain object has to merge there too.
const shouldInlineForStrictSiblings = (
  target: OpenApiSchemaObject | undefined,
  hasStrictSiblings: boolean,
  isZodV4: boolean,
  context: ContextSpec,
): boolean =>
  hasStrictSiblings &&
  isObject(target) &&
  (hasObjectUnion(target, context) ||
    ((!isZodV4 || !!context.output.override.namingConvention.properties) &&
      (isObjectLevel(target, context) ||
        (!!context.output.override.namingConvention.properties &&
          isOpenObjectSchema(target as OpenApiNonBooleanSchemaObject)))));

// Follow a single `$ref` or `$dynamicRef` to its target; pass concrete schemas
// through as-is.
const resolveUnionMemberSchema = (
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject | undefined => {
  if (typeof member !== 'object') {
    return toObjectSchema(member);
  }
  const circularRef = getCircularRef(member);
  if (circularRef) return resolveCircularRef(circularRef, context);
  if ('$ref' in member && typeof member.$ref === 'string') {
    const resolved = tryResolveRefSchema(member.$ref, context);
    return resolved ? toObjectSchema(resolved) : undefined;
  }
  if (isDynamicReference(member)) {
    const anchorName = getDynamicAnchorName(member.$dynamicRef);
    if (!anchorName) return undefined;
    const { resolvedTypeName, schema: resolved } = resolveDynamicRef(
      anchorName,
      context,
    );
    return resolvedTypeName !== 'unknown'
      ? toObjectSchema(resolved)
      : undefined;
  }
  return member;
};

// Keys an `allOf` member may carry besides `enum`/`const` and still be fully
// described by a sibling `enum` that it accepts: `type` (checked per value),
// `nullable` (only widens) and annotations. `default` is not one: the member
// renders `.default(...)`, which changes what a missing value parses to.
const ENUM_MEMBER_KEYS = new Set([
  'enum',
  'const',
  'type',
  'nullable',
  'title',
  'description',
  'deprecated',
  'example',
  'examples',
  'readOnly',
  'writeOnly',
  'externalDocs',
  '$comment',
]);

const matchesJsonType = (value: unknown, type: unknown): boolean => {
  switch (type) {
    case 'string': {
      return typeof value === 'string';
    }
    case 'number': {
      return typeof value === 'number';
    }
    case 'integer': {
      return Number.isInteger(value);
    }
    case 'boolean': {
      return typeof value === 'boolean';
    }
    case 'null': {
      return value === null;
    }
    default: {
      return false;
    }
  }
};

// `allOf: [$ref]` narrowed by a sibling `enum: ['A']` is the OpenAPI 3.0 way to
// constrain a ref. When every member is an enum (or const) that accepts all of
// the sibling values and asserts nothing else, the composition adds nothing,
// so the enum is emitted alone. That keeps it usable as a `discriminatedUnion`
// discriminator, which an intersection with the ref is not.
const enumNarrowsComposition = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): boolean => {
  const siblingValues = schema.enum;
  if (
    !Array.isArray(siblingValues) ||
    schema.oneOf ||
    schema.anyOf ||
    !schema.allOf
  ) {
    return false;
  }
  return schema.allOf.every((member) => {
    const resolved = resolveUnionMemberSchema(member, context);
    if (!resolved) return false;
    // Keys beside a `$ref` are generated on top of its target, so they are
    // checked as their own layer rather than letting the target hide them.
    const layers = [resolved];
    if (isObject(member) && typeof member.$ref === 'string') {
      const siblings = Object.fromEntries(
        Object.entries(member as Record<string, unknown>).filter(
          ([key]) => key !== '$ref',
        ),
      ) as OpenApiNonBooleanSchemaObject;
      layers.push(siblings);
    }
    if (
      !layers.some((layer) => Array.isArray(layer.enum) || 'const' in layer)
    ) {
      return false;
    }
    return layers.every((layer) => acceptsEnumValues(layer, siblingValues));
  });
};

const acceptsEnumValues = (
  layer: OpenApiNonBooleanSchemaObject,
  values: unknown[],
): boolean => {
  // Any other assertion (`pattern`, `minLength`, ...) could reject an enum
  // value, so such a member is kept and intersected instead.
  if (
    Object.keys(layer).some(
      (key) => !key.startsWith('x-') && !ENUM_MEMBER_KEYS.has(key),
    )
  ) {
    return false;
  }
  const enumKeys = Array.isArray(layer.enum)
    ? new Set((layer.enum as unknown[]).map((v) => JSON.stringify(v)))
    : undefined;
  const hasConst = 'const' in layer;
  const types =
    layer.type === undefined
      ? undefined
      : Array.isArray(layer.type)
        ? layer.type
        : [layer.type];
  return values.every(
    (value) =>
      (!enumKeys || enumKeys.has(JSON.stringify(value))) &&
      (!hasConst || JSON.stringify(value) === JSON.stringify(layer.const)) &&
      (!types || types.some((t) => matchesJsonType(value, t))),
  );
};

/**
 * The properties and `required` keys a schema contributes to its own object
 * level: its own, plus those of its resolved `allOf` members, at any depth.
 * JSON Schema applies every `allOf` member to the same instance, so a
 * `required` in one member covers properties declared by another.
 *
 * Properties: a later member overrides an earlier one, and the schema's own
 * win. They are also what an object default is formatted against: an `allOf`
 * wrapper (e.g. `allOf: [$ref]` plus a sibling `default`) has none of its own,
 * and without them a tuple property is hoisted as a plain array and widens to
 * `T[]` (#4255).
 *
 * @param name Used in the error for a misplaced boolean `required`. A `$ref`
 *   member is named by its `$ref`, an inline one by its position.
 */
const getObjectLevel = (
  schema: OpenApiNonBooleanSchemaObject,
  name: string,
  context: ContextSpec,
): { properties: Record<string, unknown>; required: string[] } => {
  // Pass 1 (iterative forward post-order): preserves exact JS key insertion
  // order and first-forward `getRequiredKeys` error reporting in O(V + E).
  const orderedKeys: string[] = [];
  const seenKeyOrder = new Set<string>();
  const emittedKeys = new Set<object>();
  const requiredSet = new Set<string>();
  const forwardVisited = new Set<object>();
  const forwardStack: Array<{
    node: OpenApiNonBooleanSchemaObject;
    label: string;
    expanded: boolean;
  }> = [{ node: schema, label: name, expanded: false }];

  const recordOwnKeys = (node: OpenApiNonBooleanSchemaObject) => {
    if (emittedKeys.has(node)) return;
    emittedKeys.add(node);
    if (!isObject(node.properties)) return;
    for (const key of Object.keys(node.properties)) {
      if (!seenKeyOrder.has(key)) {
        seenKeyOrder.add(key);
        orderedKeys.push(key);
      }
    }
  };

  while (forwardStack.length > 0) {
    const frame = forwardStack.pop();
    if (!frame) break;
    const { node, label, expanded } = frame;
    if (expanded) {
      recordOwnKeys(node);
      continue;
    }
    if (forwardVisited.has(node)) {
      recordOwnKeys(node);
      continue;
    }
    forwardVisited.add(node);

    for (const key of getRequiredKeys(node, label) as string[]) {
      requiredSet.add(key);
    }
    forwardStack.push({ node, label, expanded: true });
    if (node.allOf) {
      for (let index = node.allOf.length - 1; index >= 0; index--) {
        const member = node.allOf[index];
        const resolved = resolveUnionMemberSchema(member, context);
        if (!resolved) continue;
        const memberName =
          isObject(member) && typeof member.$ref === 'string'
            ? member.$ref
            : `${label}.allOf[${index}]`;
        forwardStack.push({
          node: resolved,
          label: memberName,
          expanded: false,
        });
      }
    }
  }

  // Pass 2 (iterative reverse pre-order, first-write-wins): matches forward
  // post-order precedence (later allOf members and own properties win) without
  // recursion or exponential re-traversal on diamond/cyclic allOf graphs.
  const winners = new Map<string, unknown>();
  const reverseVisited = new Set<object>();
  const reverseStack: OpenApiNonBooleanSchemaObject[] = [schema];

  while (reverseStack.length > 0) {
    const current = reverseStack.pop();
    if (!current || reverseVisited.has(current)) continue;
    reverseVisited.add(current);

    if (isObject(current.properties)) {
      const own = current.properties as Record<string, unknown>;
      for (const [key, value] of Object.entries(own)) {
        if (!winners.has(key)) {
          winners.set(key, value);
        }
      }
    }
    if (current.allOf) {
      for (const member of current.allOf) {
        const resolved = resolveUnionMemberSchema(member, context);
        if (resolved) {
          reverseStack.push(resolved);
        }
      }
    }
  }

  const properties: Record<string, unknown> = {};
  for (const key of orderedKeys) {
    if (key === '__proto__') {
      Object.defineProperty(properties, key, {
        value: winners.get(key),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      properties[key] = winners.get(key);
    }
  }
  return { properties, required: [...requiredSet] };
};

// The schema a default is read with. Keywords beside a ref narrow its target.
const resolveDefaultSchema = (
  node: unknown,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject | undefined => {
  if (!isObject(node)) return undefined;
  const anchorName = isDynamicReference(node)
    ? getDynamicAnchorName(node.$dynamicRef)
    : undefined;
  const target = anchorName
    ? toObjectSchema(resolveDynamicRef(anchorName, context).schema)
    : resolveUnionMemberSchema(node as OpenApiSchemaObject, context);
  const { $ref: _ref, $dynamicRef: _dynamicRef, ...siblings } = node;
  return { ...target, ...siblings } as OpenApiNonBooleanSchemaObject;
};

// Whether a string is validated as a `Date`. An enum is validated as its
// literal values, so it stays a string.
const isDateSchema = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): boolean =>
  !schema.enum &&
  [schema, ...(schema.allOf ?? [])].some((layer) => {
    const own = resolveDefaultSchema(layer, context);
    return (
      own &&
      !own.enum &&
      [own.type].flat().includes('string') &&
      isDateFormatType(own.format, context.output.override)
    );
  });

// Whether a property has a default that the generated schema fills in.
const hasNestedDefault = (property: unknown, context: ContextSpec): boolean => {
  const schema = resolveDefaultSchema(property, context);
  return !!schema && hasEmittedZod3Default(schema, context);
};

// Whether an object in a default leaves out a property that has a default of its
// own. Zod fills such a property in for an input value only, see `prefault`.
const omitsNestedDefault = (
  value: unknown,
  schema: unknown,
  name: string,
  context: ContextSpec,
  // The result of each union that read this value.
  results = new Map<unknown, boolean>(),
): boolean => {
  const own = resolveDefaultSchema(schema, context);
  if (!own || (!isObject(value) && !Array.isArray(value))) return false;

  for (const { members, key } of collectUnions(schema, context)) {
    const known = results.get(key);
    if (known) return true;
    if (known === false) continue;
    results.set(key, false);
    const fitting = members.filter(({ resolved }) =>
      canBeUnionMember(value, resolved, name, context, PARSED_MEMBER),
    );
    // A member that fits the default as it is makes it a valid output value.
    const omits =
      fitting.length > 0 &&
      fitting.every(({ raw }) =>
        omitsNestedDefault(value, raw, name, context, results),
      );
    results.set(key, omits);
    if (omits) return true;
  }

  if (Array.isArray(value)) {
    const prefixItems = (own.prefixItems ?? []) as unknown[];
    return value.some((item, index) =>
      omitsNestedDefault(item, prefixItems[index] ?? own.items, name, context),
    );
  }
  return Object.entries(getObjectLevel(own, name, context).properties).some(
    ([key, property]) =>
      Object.hasOwn(value, key)
        ? omitsNestedDefault(value[key], property, name, context)
        : hasNestedDefault(property, context),
  );
};

// Whether a string is validated as a `Blob`.
const isBinarySchema = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  schema.format === 'binary' ||
  (isOctetStreamContentType(schema.contentMediaType) &&
    !schema.contentEncoding);

// Whether the `enum` and `const` of a schema allow a value. The generated schema
// leaves out one with only objects and arrays, so that allows any of those.
const allowsValue = (
  value: unknown,
  schema: OpenApiNonBooleanSchemaObject,
): boolean => {
  const isContainer = (entry: unknown) =>
    isObject(entry) || Array.isArray(entry);
  return [schema.enum, schema.const === undefined ? undefined : [schema.const]]
    .filter((allowed) => allowed !== undefined)
    .every(
      (allowed) =>
        allowed.includes(value) ||
        (isContainer(value) && allowed.every((entry) => isContainer(entry))),
    );
};

// Whether each layer of a schema, itself and its `allOf` members, takes a value of
// this type. A layer without a type takes any value, or an object if it has
// properties.
const acceptsType = (
  value: unknown,
  schema: unknown,
  context: ContextSpec,
): boolean => {
  const valueTypes =
    value === null
      ? ['null']
      : Array.isArray(value)
        ? ['array']
        : Number.isInteger(value)
          ? ['integer', 'number']
          : [typeof value];
  const seen = new Set<unknown>();
  const pending: unknown[] = [schema];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === false) return false;
    const layer = resolveDefaultSchema(current, context);
    if (!layer || !isObject(current)) continue;
    const key = getSchemaNodeKey(current);
    if (seen.has(key)) continue;
    seen.add(key);
    const types =
      layer.type ?? (isObject(layer.properties) ? 'object' : undefined);
    if (
      types !== undefined &&
      ![types].flat().some((type) => valueTypes.includes(type))
    ) {
      return false;
    }
    if (
      (isObject(layer.not) && Object.keys(layer.not).length === 0) ||
      !allowsValue(value, layer)
    ) {
      return false;
    }
    pending.push(...(layer.allOf ?? []));
  }
  return true;
};

// Whether a default can belong to a union member, going by its type and, for an
// object, by the member's required keys and enum properties. With `fillsDefaults`
// a required key can also come from the default of its property. With
// `readsUntyped` the member does not need a type of its own, and the types of its
// properties and items count too.
const canBeUnionMember = (
  value: unknown,
  member: OpenApiNonBooleanSchemaObject | undefined,
  name: string,
  context: ContextSpec,
  { fillsDefaults = false, readsUntyped = false } = {},
): boolean => {
  const valueType = Array.isArray(value) ? 'array' : typeof value;
  if (!member) return false;
  const hasType =
    member.type === undefined && readsUntyped
      ? acceptsType(value, member, context)
      : [member.type].flat().some((type) => type === valueType);
  if (!hasType) return false;
  if (readsUntyped && Array.isArray(value)) {
    const layer = findArrayLayer(member, context);
    const prefixItems = (layer?.prefixItems ?? []) as unknown[];
    return value.every((item, index) =>
      acceptsType(item, prefixItems[index] ?? layer?.items, context),
    );
  }
  if (!isObject(value)) return true;
  const { properties, required } = getObjectLevel(member, name, context);
  return (
    required.every(
      (key) =>
        Object.hasOwn(value, key) ||
        (fillsDefaults && hasNestedDefault(properties[key], context)),
    ) &&
    Object.entries(properties).every(([key, property]) => {
      const schema = resolveDefaultSchema(property, context);
      return (
        !Object.hasOwn(value, key) ||
        ((!schema || allowsValue(value[key], schema)) &&
          (!readsUntyped || acceptsType(value[key], property, context)))
      );
    })
  );
};

// For a default that the member parses.
const PARSED_MEMBER = { fillsDefaults: true, readsUntyped: true };

const getSchemaNodeKey = (node: Record<string, unknown>): unknown =>
  getCircularRef(node)?.key ??
  (typeof node.$ref === 'string'
    ? node.$ref
    : isDynamicReference(node)
      ? node.$dynamicRef
      : node);

/**
 * Collects declared property names and whether additional keys are explicitly
 * allowed across a schema and its reachable composition members.
 */
const collectReachableObjectKeys = (
  node: unknown,
  context: ContextSpec,
  declaredKeys = new Set<string>(),
  seen = new Set<unknown>(),
): { declaredKeys: Set<string>; hasAdditionalProperties: boolean } => {
  let hasAdditionalProperties = false;
  const stack: unknown[] = [node];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!isObject(current)) continue;
    const key = getSchemaNodeKey(current);
    if (seen.has(key)) continue;
    seen.add(key);

    const schema = resolveDefaultSchema(current, context);
    if (!schema) continue;

    if (
      schema.additionalProperties !== undefined &&
      schema.additionalProperties !== false
    ) {
      hasAdditionalProperties = true;
    }

    if (isObject(schema.properties)) {
      for (const propKey of Object.keys(schema.properties)) {
        declaredKeys.add(propKey);
      }
    }

    for (const composition of ['anyOf', 'oneOf', 'allOf'] as const) {
      const members = schema[composition];
      if (!Array.isArray(members)) continue;
      for (let index = members.length - 1; index >= 0; index--) {
        stack.push(members[index]);
      }
    }
  }

  return { declaredKeys, hasAdditionalProperties };
};

// Reads each nested union once. With its own set of `leaves`, a member that is not
// a union is kept for each nested union that has schemas beside it.
const collectUnionMembers = (
  members: readonly unknown[],
  context: ContextSpec,
  seen = new Set<unknown>(),
  leaves = seen,
): { raw: unknown; resolved: OpenApiNonBooleanSchemaObject | undefined }[] => {
  const result: {
    raw: unknown;
    resolved: OpenApiNonBooleanSchemaObject | undefined;
  }[] = [];
  for (const raw of members) {
    const resolved = resolveDefaultSchema(raw, context);
    const nested = resolved?.oneOf ?? resolved?.anyOf;
    if (isObject(raw)) {
      const key = getSchemaNodeKey(raw);
      const read = nested ? seen : leaves;
      if (read.has(key)) continue;
      read.add(key);
    }
    if (resolved && Array.isArray(nested)) {
      // The properties beside the nested union apply to each of its members.
      const { type, properties, required, allOf, additionalProperties } =
        resolved;
      const siblings =
        isObject(properties) || allOf || isObject(additionalProperties)
          ? { type, properties, required, allOf, additionalProperties }
          : undefined;
      const nestedLeaves =
        siblings && leaves !== seen ? new Set<unknown>() : leaves;
      for (const member of collectUnionMembers(
        nested,
        context,
        seen,
        nestedLeaves,
      )) {
        if (!siblings || !isObject(member.raw)) {
          result.push(member);
          continue;
        }
        // `canBeUnionMember` reads the type of the member itself.
        // The formatter reads the catchall of the member itself too.
        const merged = {
          type: member.resolved?.type ?? type,
          allOf: [siblings, member.raw],
          additionalProperties:
            member.resolved?.additionalProperties ?? additionalProperties,
        } as OpenApiNonBooleanSchemaObject;
        result.push({ raw: merged, resolved: merged });
      }
    } else {
      result.push({ raw, resolved });
    }
  }
  return result;
};

// Identifies a schema node by its content, so that a node matches its copies. A
// component read through a circular ref has the original nodes, but one that was
// inlined has copies with circular refs in place of each `$ref`.
const getSchemaContentKey = (node: unknown): string =>
  JSON.stringify(node, (_, value: unknown) => {
    if (!isObject(value)) return value;
    const ref = getCircularRef(value);
    const entries = Object.entries<unknown>({
      ...value,
      ...(ref && { $ref: ref.ref, ...ref.siblings }),
    }).filter(([, entry]) => !(ref && entry === ref));
    return Object.fromEntries(
      entries.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });

// Whether a schema is sure to accept a value. It is not for a keyword that this
// does not check, nor for a key that strict mode can reject. Zod also checks the
// defaults of the properties that the value leaves out.
const surelyAccepts = (
  value: unknown,
  schema: OpenApiNonBooleanSchemaObject | undefined,
  context: ContextSpec,
  applied: readonly string[] = [],
): boolean => {
  if (!schema || Array.isArray(value)) return false;
  const { default: _default, ...own } = schema;
  if (!isObject(value)) return acceptsEnumValues(own, [value]);
  const {
    type,
    properties = {},
    required = [],
    additionalProperties: _additional,
    ...others
  } = own;
  return (
    [type].flat().includes('object') &&
    acceptsEnumValues(others, [value]) &&
    (required as string[]).every(
      (key) =>
        Object.hasOwn(value, key) ||
        resolveDefaultSchema(
          (properties as Record<string, unknown>)[key],
          context,
        )?.default !== undefined,
    ) &&
    Object.keys(value).every((key) => Object.hasOwn(properties, key)) &&
    Object.entries(properties as Record<string, unknown>).every(
      ([key, property]) => {
        const resolved = resolveDefaultSchema(property, context);
        if (Object.hasOwn(value, key)) {
          return surelyAccepts(value[key], resolved, context, applied);
        }
        if (resolved?.default === undefined) return true;
        const contentKey = getSchemaContentKey(property);
        return (
          !applied.includes(contentKey) &&
          surelyAccepts(resolved.default, resolved, context, [
            ...applied,
            contentKey,
          ])
        );
      },
    )
  );
};

// Whether a union can parse the members after the one that accepts a value, as
// `zod.xor` does for a `oneOf`. Assumes so for a nested union, of which the
// members are read as those of the outer one.
const canParseAllMembers = (
  { oneOf, anyOf }: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  isZodV4: boolean,
): boolean =>
  isZodV4 &&
  !!context.output.override.zod.generateXor &&
  supportsZodXor(context.output.packageJson) &&
  (oneOf !== undefined ||
    (anyOf ?? []).some((member) => {
      const resolved = resolveDefaultSchema(member, context);
      return !!(resolved?.oneOf ?? resolved?.anyOf);
    }));

/**
 * The unions that parse the value of a node: its own and those in its `allOf`.
 * A member can hold the same union again, or share another one with the next
 * member. So read each `key` once for a value, or the walk may not end.
 */
const collectUnions = (node: unknown, context: ContextSpec) => {
  const unions: {
    schema: OpenApiNonBooleanSchemaObject;
    members: ReturnType<typeof collectUnionMembers>;
    key: unknown;
  }[] = [];
  const seen = new Set<unknown>();
  // A stack, as a long `allOf` chain is too deep for recursion.
  const pending = [node];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!isObject(current)) continue;
    const key = getSchemaNodeKey(current);
    const schema = resolveDefaultSchema(current, context);
    if (!schema || seen.has(key)) continue;
    seen.add(key);
    const members = schema.oneOf ?? schema.anyOf;
    if (members) {
      unions.push({
        schema,
        members: collectUnionMembers(
          members,
          context,
          new Set([key]),
          new Set(),
        ),
        key: members,
      });
    }
    pending.push(...(schema.allOf ?? []).toReversed());
  }
  return unions;
};

/**
 * Whether parsing the default of a schema applies that same default again, so
 * that a parse of it never ends. That is the case for a property that refers to
 * its own component and has the default `{}`.
 */
const isEndlessDefault = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  name: string,
  context: ContextSpec,
  isZodV4: boolean,
): boolean => {
  const start: unknown = resolveDefaultSchema(schema, context)?.default;
  // Only an object or a filled array can lead to another default.
  if (!isObject(start) && !isFilledDefault(start)) return false;
  const startKey = getSchemaContentKey(schema);
  const applied = new Set<string>();

  const appliesDefault = (node: unknown): boolean => {
    const value: unknown = resolveDefaultSchema(node, context)?.default;
    if (!isObject(value) && !Array.isArray(value)) return false;
    const key = getSchemaContentKey(node);
    if (key === startKey) return true;
    if (applied.has(key)) return false;
    applied.add(key);
    return reachesStart(value, node);
  };

  const reachesStart = (
    value: unknown,
    node: unknown,
    readUnions = new Set<unknown>(),
  ): boolean => {
    const own = resolveDefaultSchema(node, context);
    if (!own) return false;
    for (const { schema: union, members, key } of collectUnions(
      node,
      context,
    )) {
      if (readUnions.has(key)) continue;
      readUnions.add(key);
      const stopsEarly = !canParseAllMembers(union, context, isZodV4);
      for (const { raw, resolved } of members) {
        if (!canBeUnionMember(value, resolved, name, context, PARSED_MEMBER))
          continue;
        if (reachesStart(value, raw, readUnions)) return true;
        if (stopsEarly && surelyAccepts(value, resolved, context)) break;
      }
    }
    if (Array.isArray(value)) {
      const layer = findArrayLayer(node, context);
      const prefixItems = (layer?.prefixItems ?? []) as unknown[];
      return value.some((item, index) =>
        reachesStart(item, prefixItems[index] ?? layer?.items),
      );
    }
    if (!isObject(value)) return false;
    const { properties } = getObjectLevel(own, name, context);
    return (
      Object.entries(properties).some(([key, property]) =>
        Object.hasOwn(value, key)
          ? reachesStart(value[key], property)
          : appliesDefault(property),
      ) ||
      Object.entries(value).some(
        ([key, entry]) =>
          !Object.hasOwn(properties, key) &&
          reachesStart(entry, own.additionalProperties),
      )
    );
  };

  return reachesStart(start, schema);
};

/**
 * Finds the layer describing tuple `prefixItems` or array `items`, walking
 * through `allOf` wrappers. Tracks raw nodes and ref keys before resolving so
 * cyclic `allOf` schemas terminate, and prefers `prefixItems` across all
 * members regardless of order.
 */
const findArrayLayer = (
  node: unknown,
  context: ContextSpec,
  seen = new Set<unknown>(),
): OpenApiNonBooleanSchemaObject | undefined => {
  if (!isObject(node)) return undefined;
  const key = getSchemaNodeKey(node);
  if (seen.has(key)) return undefined;
  seen.add(key);

  const schema = resolveDefaultSchema(node, context);
  if (!schema) return undefined;
  if (schema.prefixItems) return schema;

  let fallback = schema.items !== undefined ? schema : undefined;
  if (schema.allOf) {
    for (const member of schema.allOf) {
      const found = findArrayLayer(member, context, seen);
      if (found?.prefixItems) return found;
      if (found && !fallback) fallback = found;
    }
  }
  return fallback;
};

// Whether the schema or a member of its compositions is a `bigint`.
const canBeBigInt = (
  node: unknown,
  context: ContextSpec,
  parents: readonly unknown[] = [],
): boolean => {
  if (parents.includes(node)) return false;
  const schema = resolveDefaultSchema(node, context);
  return (
    !!schema &&
    (isBigIntModel(schema, context) ||
      [schema.oneOf, schema.anyOf, schema.allOf]
        .flatMap((members) => members ?? [])
        .some((member) => canBeBigInt(member, context, [...parents, node])))
  );
};

/** A date string in a default that `fillNestedDefaults` decoded. */
class DecodedDate {
  constructor(readonly text: string) {}
}

/**
 * Writes a default with its date strings as `Date`s, which is what `zod.date()`
 * takes, and with `renamesKeys` its keys as the model names them. A default
 * that Zod parses, as `.prefault()` and all of Zod 3 do, keeps its keys.
 *
 * `changes` counts the values and keys that changed. `hasTuple` tells whether
 * it sets a tuple, which widens to an array in a named const, or a value of
 * which the schema is not known.
 *
 * With `isOpen` each non-empty object has a spread. An inline default can then
 * set a key that the schema does not declare, and its tuples keep their type.
 */
const formatModelDefault = (
  defaultValue: unknown,
  defaultSchema: OpenApiSchemaObject | OpenApiReferenceObject,
  name: string,
  context: ContextSpec,
  renamesKeys = false,
  isOpen = false,
  // Also count what the model types as a `bigint` or a `Blob`.
  countsEncoded = false,
): { literal: string; changes: number; hasTuple: boolean } => {
  let changes = 0;
  let hasTuple = false;

  const format = (value: unknown, node: unknown): string => {
    if (value instanceof DecodedDate) {
      changes += 1;
      return `new Date(${JSON.stringify(value.text)})`;
    }
    const container = resolveDefaultSchema(node, context);
    // A union only says how to read the value when a single member fits it.
    const rawMembers = container?.oneOf ?? container?.anyOf;
    const matchedMembers = rawMembers
      ? collectUnionMembers(
          rawMembers,
          context,
          isObject(node)
            ? new Set<unknown>([getSchemaNodeKey(node)])
            : new Set(),
        ).filter(({ resolved }) =>
          canBeUnionMember(value, resolved, name, context),
        )
      : undefined;
    const schema =
      matchedMembers?.length === 1 ? matchedMembers[0].resolved : container;
    const arrayLayer = Array.isArray(value)
      ? findArrayLayer(
          matchedMembers?.length === 1 ? matchedMembers[0].raw : node,
          context,
        )
      : undefined;
    if (
      isFilledDefault(value) &&
      isObject(node) &&
      (arrayLayer?.prefixItems ||
        schema?.prefixItems ||
        Object.keys(schema ?? {}).length === 0 ||
        (matchedMembers && matchedMembers.length !== 1))
    ) {
      hasTuple = true;
    }
    // Zod tries every member that fits, so any of them can decode the value.
    if (
      countsEncoded &&
      matchedMembers &&
      matchedMembers.length > 1 &&
      (isObject(value) || Array.isArray(value))
    ) {
      for (const { raw } of matchedMembers) format(value, raw);
    }

    if (isString(value)) {
      if (schema && !context.jsonInput && isDateSchema(schema, context)) {
        changes += 1;
        return `new Date(${JSON.stringify(value)})`;
      }
      if (countsEncoded && schema && isBinarySchema(schema)) changes += 1;
      return `${JSON.stringify(value)} as const`;
    }
    if (isNumber(value)) {
      if (countsEncoded && canBeBigInt(node, context)) {
        changes += 1;
      }
      return `${value} as const`;
    }
    if (isBoolean(value)) return `${value} as const`;
    if (Array.isArray(value)) {
      const prefixItems = (arrayLayer?.prefixItems ?? []) as unknown[];
      return `[${value.map((item, index) => format(item, prefixItems[index] ?? arrayLayer?.items)).join(', ')}]`;
    }
    if (isObject(value)) {
      // The properties beside a union apply along with those of the member.
      const properties: Record<string, unknown> = {
        ...(container && getObjectLevel(container, name, context).properties),
      };
      for (const { members } of collectUnions(node, context)) {
        const fitting = members.filter(({ resolved }) =>
          canBeUnionMember(value, resolved, name, context),
        );
        const member = fitting.length === 1 ? fitting[0].resolved : undefined;
        if (!member) continue;
        Object.assign(
          properties,
          getObjectLevel(member, name, context).properties,
        );
      }
      Object.assign(
        properties,
        schema && getObjectLevel(schema, name, context).properties,
      );
      const renames = [schema, container].map((level) =>
        renamesKeys && level ? getModelRenames(level, context) : undefined,
      );
      const rawEntries = Object.entries(value);
      const entries = rawEntries.map(([key, entry]) => {
        const [modelKey = key] =
          renames.find((names) => names?.has(key))?.get(key) ?? [];
        if (modelKey !== key) changes += 1;
        // A plain `__proto__` key would set the prototype of the literal.
        const safeKey =
          modelKey === '__proto__' ? '["__proto__"]' : JSON.stringify(modelKey);
        const property = Object.hasOwn(properties, key)
          ? properties[key]
          : schema?.additionalProperties;
        return `${safeKey}: ${format(entry, property)}`;
      });
      if (entries.length === 0) return '{}';
      const literal = `{ ${entries.join(', ')} }`;
      if (rawEntries.length > 0) {
        const { declaredKeys, hasAdditionalProperties } =
          collectReachableObjectKeys(node, context);
        // An object default with only undeclared keys shares no properties with
        // an optional-only model type, triggering TS2559. Casting to
        // `Record<never, never>` preserves the runtime value and required-key
        // checks while keeping declared-key validation on objects that set any.
        if (
          declaredKeys.size > 0 &&
          !hasAdditionalProperties &&
          rawEntries.every(([key]) => !declaredKeys.has(key))
        ) {
          return `(${literal} as Record<never, never>)`;
        }
      }
      return isOpen ? `{ ...${literal} }` : literal;
    }
    return String(value);
  };

  const literal = format(defaultValue, defaultSchema);
  return { literal, changes, hasTuple };
};

// Whether a default holds date strings, `bigint`s or binary strings that the
// schema itself decodes.
const hasEncodedValue = (
  defaultValue: unknown,
  defaultSchema: OpenApiSchemaObject | OpenApiReferenceObject,
  name: string,
  context: ContextSpec,
): boolean =>
  !!context.jsonInput &&
  formatModelDefault(
    defaultValue,
    defaultSchema,
    name,
    { ...context, jsonInput: undefined },
    false,
    false,
    true,
  ).changes > 0;

// Whether the schema decodes a value in a default, other than a date.
const decodesDefault = (
  value: unknown,
  node: unknown,
  name: string,
  context: ContextSpec,
): boolean =>
  isObject(node) &&
  (!!findCustomFormatType(node, context) ||
    hasEncodedValue(value, node, name, context));

/** Combines values filled in from the same one, as an intersection does. */
const mergeFilled = (left: unknown, right: unknown): unknown => {
  if (right instanceof DecodedDate) return right;
  if (left instanceof DecodedDate) return left;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.map((item, index) => mergeFilled(item, right[index] ?? item));
  }
  if (!isObject(left) || !isObject(right)) return left;
  const merged: Record<string, unknown> = { ...right, ...left };
  for (const [key, entry] of Object.entries(left)) {
    if (Object.hasOwn(right, key)) merged[key] = mergeFilled(entry, right[key]);
  }
  return merged;
};

/**
 * The value that a parse of a default would return: with its dates decoded and
 * nested defaults filled in, without those that never end. Returns `undefined`
 * if that can leave out a required property, or a value has to be decoded that
 * cannot be written.
 */
const fillNestedDefaults = (
  value: unknown,
  node: unknown,
  name: string,
  context: ContextSpec,
  isZodV4: boolean,
  readUnions = new Set<unknown>(),
): unknown => {
  const fill = (entry: unknown, entryNode: unknown, read?: Set<unknown>) =>
    fillNestedDefaults(entry, entryNode, name, context, isZodV4, read);
  const own = resolveDefaultSchema(node, context);
  if (!own) return value;
  const unions = collectUnions(node, context).filter(
    ({ key }) => !readUnions.has(key),
  );
  for (const { key } of unions) readUnions.add(key);

  if (!isObject(value) && !Array.isArray(value)) {
    for (const { members } of unions) {
      const fitting = members.filter(
        ({ resolved }) =>
          canBeUnionMember(value, resolved, name, context) &&
          (!resolved?.enum || resolved.enum.includes(value)) &&
          (resolved?.const === undefined || resolved.const === value),
      );
      const first = fitting.at(0);
      // A union returns what its first fitting member makes of the value.
      const isFirstDate =
        !!first?.resolved &&
        isDateSchema(first.resolved, context) &&
        !Number.isNaN(Date.parse(String(value)));
      if (first && (fitting.length === 1 || isFirstDate)) {
        return fill(value, first.raw, readUnions);
      }
    }
    if (findCustomFormatType(node as OpenApiSchemaObject, context)) {
      return undefined;
    }
    if (isString(value) && isDateSchema(own, context)) {
      // An MCP tool input keeps a constant as its literal.
      const isLiteral =
        !!context.jsonInput &&
        [own, ...(own.allOf ?? [])].some(
          (layer) => resolveDefaultSchema(layer, context)?.const !== undefined,
        );
      return isLiteral ? value : new DecodedDate(value);
    }
    return decodesDefault(value, node, name, context) ? undefined : value;
  }

  // Each part of the schema fills in the value itself, not what another part made
  // of it. A union does so with the member that accepts the value.
  let memberValue: unknown = value;
  for (const { members } of unions) {
    const fitting = members.filter(({ resolved }) =>
      canBeUnionMember(value, resolved, name, context, PARSED_MEMBER),
    );
    if (
      fitting.length === 1 ||
      surelyAccepts(value, fitting.at(0)?.resolved, context)
    ) {
      const filled = fill(value, fitting[0].raw, readUnions);
      if (filled === undefined) return undefined;
      memberValue = mergeFilled(memberValue, filled);
    } else if (
      fitting.length > 0 &&
      (!fitting.some(({ resolved }) =>
        canBeUnionMember(value, resolved, name, context, {
          readsUntyped: true,
        }),
      ) ||
        (isFilledDefault(value) &&
          fitting.some(({ raw }) => decodesDefault(value, raw, name, context))))
    ) {
      // It is not known which member applies, and each one needs a default or
      // one of them decodes a value.
      return undefined;
    }
  }

  if (Array.isArray(value)) {
    const layer = findArrayLayer(node, context);
    const prefixItems = (layer?.prefixItems ?? []) as unknown[];
    const items = value.map((item, index) =>
      fill(item, prefixItems[index] ?? layer?.items),
    );
    return items.includes(undefined)
      ? undefined
      : mergeFilled(memberValue, items);
  }

  const filled: Record<string, unknown> = {};
  const { properties, required } = getObjectLevel(own, name, context);
  const removedFlag = getCircularDirectionalFlag(context);
  for (const [key, entry] of Object.entries(value)) {
    const property = Object.hasOwn(properties, key)
      ? properties[key]
      : own.additionalProperties;
    filled[key] = fill(entry, property);
    if (filled[key] === undefined) return undefined;
  }
  for (const [key, property] of Object.entries(properties)) {
    const resolved = resolveDefaultSchema(property, context);
    if (
      Object.hasOwn(value, key) ||
      !resolved ||
      !hasEmittedZod3Default(resolved, context) ||
      (removedFlag && hasDirectionalFlag(resolved, removedFlag))
    ) {
      continue;
    }
    const added = isEndlessDefault(
      property as OpenApiSchemaObject,
      name,
      context,
      isZodV4,
    )
      ? undefined
      : fill(resolved.default, property);
    if (added !== undefined) {
      filled[key] = added;
    } else if (
      required.includes(key) &&
      !Object.hasOwn(memberValue as object, key)
    ) {
      return undefined;
    }
  }
  return mergeFilled(memberValue, filled);
};

/**
 * The value to set for a default that never ends, see `isEndlessDefault`. Is
 * `undefined` for other defaults, and for one that cannot be set without
 * parsing it: the schema has to decode a value in it, or `fillNestedDefaults`
 * cannot complete it.
 */
const getUnparsedDefault = (
  schema: OpenApiSchemaObject & { default?: unknown },
  name: string,
  context: ContextSpec,
  isZodV4: boolean,
): unknown =>
  isEndlessDefault(schema, name, context, isZodV4)
    ? fillNestedDefaults(schema.default, schema, name, context, isZodV4)
    : undefined;

// A schema that renders to a single `zod.object({...})` — i.e. not a union,
// not an intersection (`allOf`), and shaped like an object.
const isPlainObjectSchema = (
  schema: OpenApiSchemaObject | undefined,
): boolean => {
  if (!schema || typeof schema !== 'object') return false;
  if (schema.oneOf || schema.anyOf || schema.allOf) return false;
  return (
    schema.type === 'object' ||
    (isObject(schema.properties) && Object.keys(schema.properties).length > 0)
  );
};

// Keywords a member may carry while still describing no shape of its own:
// `title` and `description` only annotate, and `not` is not translated into
// anything by this generator today, so a branch carrying one renders as bare
// `zod.unknown()` either way. Anything outside this set — `enum`, `const`,
// `additionalProperties`, `default`, … — already renders to
// something meaningful on its own and must be left alone.
const SHAPELESS_MEMBER_KEYS = new Set([
  'required',
  'title',
  'description',
  'not',
]);

// A `oneOf`/`anyOf` member that declares no shape of its own and only narrows
// which of the sibling properties must be present — e.g. two branches that each
// `required` a different pair of keys. JSON Schema applies every branch to the
// same instance, so the property types live on the composing schema rather than
// on the branch. Rendered in isolation such a member has no type to resolve and
// falls through to `zod.unknown()`, silently dropping its `required`. (#3780)
const isConstraintOnlyMember = (
  member: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean => {
  if (typeof member !== 'object' || '$ref' in member) return false;
  const schema: OpenApiNonBooleanSchemaObject = member;
  if (!Array.isArray(schema.required) || schema.required.length === 0) {
    return false;
  }
  return Object.keys(schema).every((key) => SHAPELESS_MEMBER_KEYS.has(key));
};

// `dependentRequired: { a: [b] }` means that when `a` is present, `b` must be
// too. Each pair becomes one refinement that reports the missing key at its own
// path, so a consumer sees which field to fill in.
const getDependentRequiredRefinements = (
  schema: OpenApiSchemaObject,
  isZodV4: boolean,
): BoundRefinement[] => {
  const { dependentRequired = {} } = schema as OpenApiSchemaObject & {
    dependentRequired?: Record<string, string[]>;
  };
  return Object.entries(dependentRequired).flatMap(([property, dependents]) =>
    dependents.map((dependent): BoundRefinement => {
      const message = `${dependent} is required when ${property} is present`;
      return {
        callable: (value: Record<string, unknown>) =>
          !(property in value) || dependent in value,
        options: isZodV4
          ? { error: message, path: [dependent] }
          : { message, path: [dependent] },
        bindings: { property, dependent },
      };
    }),
  );
};

// The `zod.never()` overrides for a member rewritten against its parent's
// sibling properties, keyed by the rewritten member. Kept out of the schema
// object itself: anything carried on the schema can also be written by the
// spec, and an override is spliced into the output as code. (#3780)
const siblingPropertyOverrides = new WeakMap<
  OpenApiNonBooleanSchemaObject,
  Record<string, ZodValidationSchemaDefinition>
>();

// Object definitions whose source schema explicitly set
// `additionalProperties: false`, so `lossyAllOfMerge` can tell them apart from
// plain strict objects even inside nested unions.
const explicitlyClosedDefinitions =
  new WeakSet<ZodValidationSchemaDefinition>();

// The value of an object default, keyed by its `default` or
// `prefault` entry, as the entry itself only holds rendered code.
const objectDefaults = new WeakMap<
  [string, unknown],
  Record<string, unknown>
>();

// The `default` entries that Zod 3, which parses each default, has to set
// without `.default()`, see `isEndlessDefault`.
const unparsedDefaults = new WeakSet<readonly [string, unknown]>();

// The parameter gives the default the type of the schema, which keeps its tuples.
const renderZod3UnparsedDefault = (expr: string): string =>
  `.optional().transform((value = ${expr}) => value)`;

// Extracts the property names a member forbids via `not`. JSON Schema forbids a
// key when `not` lists any subschema that `required`s it — i.e.
// `not: { anyOf: [{ required: [X] }, { required: [Y] }] }` means X and Y must
// be absent. Returns `undefined` when the member has no such constraint. (#3780)
const getForbiddenKeys = (
  member: OpenApiSchemaObject,
): string[] | undefined => {
  if (typeof member !== 'object' || typeof member.not !== 'object') {
    return undefined;
  }
  const not = member.not;

  // `not: { anyOf: [ {required:[X]}, {required:[Y]} ] }` is the form emitted by
  // common OpenAPI tooling. A bare `not: { required: [X] }` is accepted too.
  const branches = Array.isArray(not.anyOf)
    ? not.anyOf
    : Array.isArray(not.required)
      ? [not]
      : [];

  const forbidden = new Set<string>();
  for (const branch of branches) {
    if (isObject(branch) && Array.isArray(branch.required)) {
      for (const key of branch.required) {
        forbidden.add(key);
      }
    }
  }
  return forbidden.size > 0 ? [...forbidden] : undefined;
};

const NOT_ANNOTATIONS = new Set(['title', 'description', '$comment']);

// The keys of a schema other than annotations.
const constraintKeys = (value: Record<string, unknown>): string[] =>
  Object.keys(value).filter((key) => !NOT_ANNOTATIONS.has(key));

// Whether a `not` holds nothing but the forbidden-keys form above. A branch
// lists one key: `required: [a, b]` forbids only the pair, while the rewrite
// forbids each key.
const isForbiddenKeysForm = (not: unknown): boolean => {
  if (not === false) return true;
  const forbidsOneKey = (branch: unknown): boolean =>
    isObject(branch) &&
    constraintKeys(branch).length === 1 &&
    Array.isArray(branch.required) &&
    branch.required.length === 1;
  if (!isObject(not)) return false;
  if (forbidsOneKey(not)) return true;
  return (
    constraintKeys(not).length === 1 &&
    Array.isArray(not.anyOf) &&
    not.anyOf.length > 0 &&
    not.anyOf.every(forbidsOneKey)
  );
};

// --- Exclusive unions -----------------------------------------------------
//
// `zod.xor` rejects a value that matches more than one branch, so it is only
// sound when every branch is rendered exactly. Where the rendering is looser
// than the spec, a plain union merely validates loosely, but `xor` sees two
// loose branches both match and rejects valid input: with
// `oneOf: [{ required: ['x'] }, { required: ['y'] }]` and no sibling
// `properties`, both branches render as `zod.unknown()` and every value fails.
// (#4395)

// Keywords this generator does not translate, so a schema carrying one renders
// looser than the spec. `not` is listed too: only an empty `not` (`never`) and
// the forbidden-keys form rewritten by `withSiblingProperties` are honoured.
const DROPPED_KEYWORDS = [
  'not',
  'if',
  'then',
  'else',
  'dependentSchemas',
  'dependentRequired',
  'dependencies',
  'patternProperties',
  'propertyNames',
  'contains',
  'unevaluatedProperties',
] as const;

// A rendered branch that accepts any value: `zod.unknown()` (`{}`, `true`, a
// branch with only `required`/`not`/annotations), or a union with such a member.
const isPermissiveDefinition = (
  definition: ZodValidationSchemaDefinition,
): boolean => {
  const first = definition.functions.at(0);
  if (!first) return true;
  const [fn, args] = first;
  if (fn === 'unknown' || fn === 'any') return true;
  const base = decodeDiscriminatorSeparator(fn)?.base ?? fn;
  if (base === 'oneOf' || base === 'anyOf') {
    return (args as ZodValidationSchemaDefinition[]).some(
      isPermissiveDefinition,
    );
  }
  if (base === 'allOf') {
    return (args as ZodValidationSchemaDefinition[]).every(
      isPermissiveDefinition,
    );
  }
  return false;
};

// Zod has no literal for an object or array, so an `enum` that lists only those
// is left out and the value is checked by its type. An array, tuple or `never`
// doesn't render its `enum` at all, and `null` is in no such `enum`.
const leavesOutObjectEnum = (
  schema: OpenApiNonBooleanSchemaObject,
): boolean => {
  const type = resolveZodType(schema);
  return (
    !['array', 'tuple', 'never', 'null'].includes(type as string) &&
    (schema.const === undefined ||
      isObject(schema.const) ||
      Array.isArray(schema.const)) &&
    Array.isArray(schema.enum) &&
    schema.enum.length > 0 &&
    getEnumMembers(schema).length === 0
  );
};

// Whether a branch, including nested schemas and `$ref` targets, avoids every
// keyword in `DROPPED_KEYWORDS` and every left out `enum`. Unresolvable and
// recursive refs count as lossy: inlining breaks a cycle with `{}`.
const isFaithfullyRendered = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
  seen = new Set<string>(),
): boolean => {
  if (!isObject(schema)) return true;
  if ('$ref' in schema && typeof schema.$ref === 'string') {
    if (seen.has(schema.$ref)) return false;
    const resolved = tryResolveRefSchema(schema.$ref, context);
    if (!resolved) return false;
    // The `enum` may be a sibling of the `$ref`.
    if (isObject(resolved) && leavesOutObjectEnum({ ...resolved, ...schema })) {
      return false;
    }
    return isFaithfullyRendered(
      resolved,
      context,
      new Set([...seen, schema.$ref]),
    );
  }
  const concrete = schema as OpenApiNonBooleanSchemaObject;
  if (
    DROPPED_KEYWORDS.some(
      (key) =>
        key in concrete &&
        !(
          key === 'not' &&
          isObject(concrete.not) &&
          Object.keys(concrete.not).length === 0
        ) &&
        !(key === 'propertyNames' && hasRenderablePropertyNames(concrete)),
    ) ||
    leavesOutObjectEnum(concrete)
  ) {
    return false;
  }
  const children = [
    ...Object.values(isObject(concrete.properties) ? concrete.properties : {}),
    ...(Array.isArray(concrete.items) ? concrete.items : [concrete.items]),
    ...(Array.isArray(concrete.prefixItems) ? concrete.prefixItems : []),
    concrete.additionalProperties,
    ...(concrete.allOf ?? []),
    ...(concrete.oneOf ?? []),
    ...(concrete.anyOf ?? []),
  ] as (OpenApiSchemaObject | OpenApiReferenceObject | undefined)[];
  return children.every((child) => isFaithfullyRendered(child, context, seen));
};

// The branch must declare the discriminator key as a literal value — a `const`
// or an `enum`. Both zod v3 (>=3.20) and v4 build their branch lookup by
// reading discrete literal values off each option, and throw at construction if
// a discriminator resolves to a non-literal (e.g. a free `string`). Requiring a
// literal here keeps such specs on the plain-union path instead. A property
// with a composition renders as that composition (intersected with any sibling
// `enum`), so it only counts when the enum replaces it outright.
const hasLiteralDiscriminator = (
  schema: OpenApiSchemaObject | undefined,
  property: string,
  context: ContextSpec,
): boolean => {
  if (!schema || typeof schema !== 'object' || !isObject(schema.properties)) {
    return false;
  }
  const propertySchema = schema.properties[property];
  if (!isObject(propertySchema)) return false;
  if (
    (propertySchema.allOf || propertySchema.oneOf || propertySchema.anyOf) &&
    !enumNarrowsComposition(propertySchema, context)
  ) {
    return false;
  }
  return (
    (propertySchema as { const?: unknown }).const !== undefined ||
    (Array.isArray((propertySchema as { enum?: unknown }).enum) &&
      !leavesOutObjectEnum(propertySchema))
  );
};

// Read the literal discriminator value(s) a branch declares for `property`
// (a `const` yields one value, an `enum` yields several). Resolves `$ref` and,
// for `allOf`, honours the render-time merge semantics where a later member
// overrides an earlier one — so the last part that declares the property wins.
// Returns null when no literal is found. Used to reject duplicate discriminator
// values across branches, which `zod.discriminatedUnion` throws on at
// construction.
const collectDiscriminatorValues = (
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  property: string,
  context: ContextSpec,
): unknown[] | null => {
  const readValues = (
    schema: OpenApiSchemaObject | undefined,
  ): unknown[] | null => {
    if (!schema || typeof schema !== 'object' || !isObject(schema.properties)) {
      return null;
    }
    const propertySchema = schema.properties[property];
    if (!isObject(propertySchema)) return null;
    const constValue = (propertySchema as { const?: unknown }).const;
    if (constValue !== undefined) return [constValue];
    const enumValues = (propertySchema as { enum?: unknown }).enum;
    // oxlint-disable-next-line typescript/no-unsafe-return
    if (Array.isArray(enumValues)) return enumValues;
    return null;
  };

  const resolved = resolveUnionMemberSchema(member, context);
  if (!resolved) return null;

  if (resolved.allOf) {
    const parts = resolved.allOf.map((part) =>
      resolveUnionMemberSchema(part, context),
    );
    for (let index = parts.length - 1; index >= 0; index--) {
      const values = readValues(parts[index]);
      if (values) return values;
    }
    return null;
  }

  return readValues(resolved);
};

// Whether a union branch renders with a default, set on the member itself, on a
// `$ref` target or beside a `$ref` on the way there. A default wraps the object,
// and Zod v3 and Zod Mini cannot read the discriminator through the wrapper.
const hasObjectLevelDefault = (
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean => {
  const seen = new Set<string>();
  let current: unknown = member;
  while (isObject(current)) {
    if (current.default !== undefined) return true;
    const ref = current.$ref;
    if (!isString(ref) || !isComponentSchemaRef(ref) || seen.has(ref)) break;
    seen.add(ref);
    current =
      context.spec.components?.schemas?.[getRefInfo(ref, context).originalName];
  }
  return resolveUnionMemberSchema(member, context)?.default !== undefined;
};

// Can this union branch be rendered as a `ZodObject` carrying the discriminator
// literal? If not, the whole union must stay a plain `zod.union`.
const isDiscriminatableMember = (
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  property: string,
  useReusableSchemas: boolean,
  context: ContextSpec,
): boolean => {
  const resolved = resolveUnionMemberSchema(member, context);
  if (!resolved) return false;

  if (hasObjectLevelDefault(member, context)) return false;

  // A nested union can't be a discriminated-union option.
  if (resolved.oneOf || resolved.anyOf) return false;

  if (resolved.allOf) {
    // Inheritance: representable only when we can flatten the parts into one
    // object at render time. That needs the parts inlined property-by-property.
    // With `useReusableSchemas` the parts stay `$ref` identifiers to other
    // consts (potentially intersections themselves), so we can't guarantee a
    // ZodObject — leave it as a plain union.
    if (useReusableSchemas) return false;
    const parts = resolved.allOf.map((part) =>
      resolveUnionMemberSchema(part, context),
    );
    if (!parts.every((part) => isPlainObjectSchema(part))) return false;
    return parts.some((part) =>
      hasLiteralDiscriminator(part, property, context),
    );
  }

  if (!isPlainObjectSchema(resolved)) return false;
  return hasLiteralDiscriminator(resolved, property, context);
};

/** An object key renamed by `override.namingConvention.properties`. */
interface PropertyRename {
  /** The key as the spec (and the wire) spells it. */
  from: string;
  /** The key after applying the naming convention. */
  to: string;
  required: boolean;
}

/**
 * The keys of one object that `namingConvention.properties` renames. The Zod
 * schema still validates the original (wire) keys, then a transform hands out
 * the converted ones, so `zod.input` stays wire-shaped and `zod.output` matches
 * the TypeScript models.
 */
const getPropertyRenames = (
  keys: string[],
  requiredKeys: Set<string>,
  context: ContextSpec,
): PropertyRename[] => {
  const convention = getPropertyNamingConvention(context.output);
  if (!convention) return [];
  return getRenamedPropertyKeys(keys, convention).map((rename) => ({
    ...rename,
    required: requiredKeys.has(rename.from),
  }));
};

/**
 * Renames gathered from the parts of a merged `allOf`. A rename is dropped
 * when its target now clashes with another key of the merged object.
 */
const mergePropertyRenames = (
  parts: ZodValidationSchemaDefinition[],
  mergedKeys: string[],
): PropertyRename[] => {
  const renames = new Map<string, PropertyRename>();
  for (const part of parts) {
    for (const [fn, args] of part.functions) {
      if (fn !== 'renameKeys') continue;
      for (const rename of args as PropertyRename[]) {
        renames.set(rename.from, rename);
      }
    }
  }
  const targetCounts = new Map<string, number>();
  for (const key of mergedKeys) {
    const target = renames.get(key)?.to ?? key;
    targetCounts.set(target, (targetCounts.get(target) ?? 0) + 1);
  }
  return [...renames.values()].filter(
    ({ from, to }) => mergedKeys.includes(from) && targetCounts.get(to) === 1,
  );
};

/** Whether a union member's own top-level object keys get renamed. */
const memberRenamesKeys = (
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean => {
  const convention = getPropertyNamingConvention(context.output);
  if (!convention) return false;
  const resolved = resolveUnionMemberSchema(member, context);
  if (!resolved) return false;
  const parts = resolved.allOf
    ? resolved.allOf.map((part) => resolveUnionMemberSchema(part, context))
    : [resolved];
  return parts.some(
    (part) =>
      isObject(part?.properties) &&
      Object.keys(part.properties).some(
        (key) => conventionName(key, convention) !== key,
      ),
  );
};

/**
 * The function passed to `.transform()` / `zod.transform()` that moves each
 * renamed key's value to its converted name. Unrenamed keys (and any extra
 * keys a loose object lets through) travel along in `rest`. An optional key
 * is only set when present, so the output keeps it optional.
 */
const renderRenameTransform = (renames: PropertyRename[]): string => {
  const taken = new Set(['rest']);
  const bindings = renames.map((rename, index) => {
    let binding = rename.to;
    if (!isBindingIdentifier(binding) || taken.has(binding)) {
      binding = `_${index}`;
      while (taken.has(binding)) binding = `_${binding}`;
    }
    taken.add(binding);
    return { ...rename, binding };
  });
  const pattern = bindings
    .map(({ from, binding }) => `${getKey(from)}: ${binding}`)
    .join(', ');
  const entries = bindings.map(({ to, binding, required }) => {
    const key = getKey(to);
    const entry = key === binding ? binding : `${key}: ${binding}`;
    return required ? entry : `...(${binding} !== undefined && { ${entry} })`;
  });
  return `({ ${pattern}, ...rest }) => ({ ...rest, ${entries.join(', ')} })`;
};

export const generateZodValidationSchemaDefinition = (
  schemaInput: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
  name: string,
  strict: boolean,
  isZodV4: boolean,
  rules?: {
    required?: boolean;
    /**
     * Set on the members of a `type` array: the parent already checked its
     * `format` and `contentEncoding` against every type.
     */
    formatChecked?: boolean;
    /**
     * Set for the members of a `type` array. The default rarely fits every
     * type, so it goes on the union, but `schemaExtension` still sees it.
     */
    defaultOnUnion?: boolean;
    /**
     * Required keys inherited from sibling `allOf` members. Per JSON Schema /
     * OpenAPI 3.1, a `required` array in one `allOf` member applies to
     * properties contributed by ANY member, so it is collected at the `allOf`
     * level and applied here. Consumed at THIS object level only — never
     * forwarded into nested property schemas, so a deeper object sharing a key
     * name is unaffected. (#3171)
     */
    additionalRequired?: string[];
    /**
     * `$ref`s that this schema is inlined from, to apply `additionalRequired` or
     * to merge with strict siblings. Forwarded to every nested schema, and kept
     * named if met again, as inlining them once more would never end. (#4402)
     */
    inlinedRefs?: string[];
    /**
     * Set in strict mode when sibling schemas apply to the same object. A `$ref`
     * whose strict schema would reject the siblings' keys is inlined there, so
     * the schemas can merge.
     */
    hasStrictSiblings?: boolean;

    schemaExtension?: SchemaExtension;
    /** The schema `schemaExtension` sees, when keywords were dropped from it. */
    extensionSchema?: OpenApiNonBooleanSchemaObject;

    dateTimeOptions?: DateTimeOptions;
    timeOptions?: TimeOptions;
    /**
     * Override schemas for properties at THIS level only.
     * Not passed to nested schemas. Used by form-data for file type handling.
     */
    propertyOverrides?: Record<string, ZodValidationSchemaDefinition>;
    /**
     * Internal registry to keep generated const names unique within a single
     * schema generation tree without leaking suffixes across unrelated top-level
     * schemas.
     */
    constNameRegistry?: Record<string, number>;
    /**
     * When true, plain `$ref`s into `#/components/schemas/*` emit a `namedRef`
     * placeholder instead of being inlined.
     */
    useReusableSchemas?: boolean;
    /**
     * When true, suppress File/Blob coercion for binary string fields anywhere
     * in the tree (`format: binary` / `contentMediaType: application/octet-stream`),
     * keeping them as `string`. Set for `application/x-www-form-urlencoded` bodies,
     * which serialize via URLSearchParams (string-only) — mirrors core's
     * `formDataContext.urlEncoded` handling in getScalar (#1624). Threaded into
     * every recursive call so nested/array/composed fields are covered too.
     */
    urlEncoded?: boolean;
    /**
     * When true (and `isZodV4`), the top-level (named component) schema emits a
     * `.meta({ id, description?, deprecated? })` instead of `.describe(...)`.
     * Set ONLY for top-level component-schema generation — recursive calls omit
     * it, so nested schemas keep `.describe()` and never get a duplicate `id`.
     */
    emitMeta?: boolean;
    /**
     * Where the schema sits, named in `unsupported` errors: the place it is
     * used (defaults to `name`), then the chain of properties down to it.
     */
    path?: string;
  },
): ZodValidationSchemaDefinition => {
  const path = rules?.path ?? name;
  // Boolean schemas are real schemas: `true` ≡ `{}` (unknown) and
  // `false` ≡ `{ not: {} }` (never), matching the models core emits for them.
  // `false` takes the object form, so it gets the same modifiers and metadata.
  if (schemaInput === false) {
    schemaInput = { not: {} };
  }

  if (schemaInput == null || typeof schemaInput !== 'object') {
    return {
      functions: schemaInput === true ? [['unknown', undefined]] : [],
      consts: [],
    };
  }

  let schema: OpenApiNonBooleanSchemaObject = schemaInput;
  let inlinedRefs = rules?.inlinedRefs ?? [];

  const applyChainableSiblings = (
    functions: [string, unknown][],
    consts: string[],
    siblingSchema: OpenApiSchemaObject & {
      default?: unknown;
      description?: string;
    },
  ): void => {
    const refRequired = rules?.required ?? false;
    const namedRef = functions.find(([fn]) => fn === 'namedRef')?.[1] as
      | { sourceRef: string }
      | undefined;
    // A string const next to the default decides whether the default is kept,
    // so generate the two together.
    const constTarget =
      siblingSchema.default !== undefined && namedRef
        ? resolveNamedSchema(namedRef.sourceRef, context)
        : undefined;
    const refHasDefault =
      siblingSchema.default !== undefined &&
      (!isObject(constTarget) ||
        !isString(constTarget.const) ||
        generateZodValidationSchemaDefinition(
          {
            ...constTarget,
            default: siblingSchema.default,
          } as OpenApiSchemaObject,
          context,
          name,
          strict,
          isZodV4,
          { required: true, useReusableSchemas: true },
        ).functions.some(([fn]) => fn === 'default' || fn === 'prefault'));

    if (!refRequired && !refHasDefault) {
      functions.push(['optional', undefined]);
    }

    if (refHasDefault) {
      const registry = rules?.constNameRegistry ?? {};
      const counter = isNumber(registry[name]) ? registry[name] + 1 : 0;
      registry[name] = counter;
      const suffix = counter ? pascal(getNumberWord(counter)) : '';
      const defaultVarName = `${name}Default${suffix}`;
      const brandedTarget =
        context.output.override.useBrandedTypes &&
        namedRef &&
        isBrandablePrimitiveSchema(
          context.spec.components?.schemas?.[
            getRefInfo(namedRef.sourceRef, context).originalName
          ],
        );
      // Zod 4 defaults take output values; wire values must pass through
      // transforms and acquire the reusable component's output brand.
      const unparsedDefault = getUnparsedDefault(
        siblingSchema,
        name,
        context,
        isZodV4,
      );
      const skipsParsing = unparsedDefault !== undefined;
      if (skipsParsing) {
        siblingSchema = {
          ...(siblingSchema as OpenApiNonBooleanSchemaObject),
          default: unparsedDefault,
        };
      }
      const defaultFn =
        isZodV4 &&
        !skipsParsing &&
        (schemaRenamesKeys(siblingSchema, context) ||
          findCustomFormatType(siblingSchema, context) ||
          hasEncodedValue(
            siblingSchema.default,
            siblingSchema,
            name,
            context,
          ) ||
          omitsNestedDefault(
            siblingSchema.default,
            siblingSchema,
            name,
            context,
          ) ||
          brandedTarget)
          ? 'prefault'
          : 'default';
      const isOpen =
        isFilledDefault(siblingSchema.default) && !!getCircularRef(schema);
      const formatted = formatModelDefault(
        siblingSchema.default,
        siblingSchema,
        name,
        context,
        skipsParsing || (isZodV4 && defaultFn === 'default'),
        isOpen,
      );
      const defaultLiteral =
        isOpen || formatted.changes > 0
          ? formatted.literal
          : stringify(siblingSchema.default);
      if (defaultLiteral !== undefined) {
        if (
          isObject(siblingSchema.default) ||
          Array.isArray(siblingSchema.default)
        ) {
          // Keep literal values and keys out of the subsequent reference-sentinel rewrite.
          const inlineDefault = defaultLiteral.replaceAll(
            '__REF_',
            '\\u005f_REF_',
          );
          // Spreading object defaults preserves contextual types without excess-property checks.
          const entry: [string, unknown] = [
            defaultFn,
            isOpen || Array.isArray(siblingSchema.default)
              ? inlineDefault
              : `{ ...${inlineDefault} }`,
          ];
          if (isObject(siblingSchema.default)) {
            objectDefaults.set(entry, siblingSchema.default);
          }
          if (skipsParsing && !isZodV4) unparsedDefaults.add(entry);
          functions.push(entry);
        } else {
          consts.push(`export const ${defaultVarName} = ${defaultLiteral};`);
          functions.push([defaultFn, defaultVarName]);
        }
      }
    }

    if (typeof siblingSchema.description === 'string') {
      // Use the same single-quoted, fully JS-escaped form as the primitive
      // description path (see `pushDescriptionOrMeta`). `escape` only escapes
      // quote chars, so a multi-line description would emit raw newlines and
      // break the generated string literal (TS1002).
      functions.push([
        'describe',
        `'${jsStringLiteralEscape(siblingSchema.description)}'`,
      ]);
    }
  };

  // Ref-aware path: emit a placeholder that the orchestrator will rewrite into
  // either a direct identifier or `z.lazy(() => Name)`.
  if (
    rules?.useReusableSchemas &&
    '$ref' in schema &&
    typeof schema.$ref === 'string' &&
    isComponentSchemaRef(schema.$ref)
  ) {
    // The factory marker says nothing about what the schema accepts.
    const siblings = Object.keys(schema).filter(
      (k) =>
        k !== '$ref' &&
        !(
          k === FACTORY_MARKER &&
          (schema as Record<string, unknown>)[k] === true
        ),
    );
    const allSiblingsChainable = siblings.every((k) => isChainable(k));

    // A sibling `allOf` member may require a key that the referenced schema
    // declares (in its own object level or in a `oneOf`/`anyOf` branch) but
    // leaves optional. The named schema cannot carry that, so inline it and
    // let `additionalRequired` mark the key. Refs already inlined on this path
    // stay named, so a schema that refers to itself cannot recurse forever.
    const additionalRequired = rules.additionalRequired ?? [];
    const isInlined = inlinedRefs.includes(schema.$ref);
    const target =
      allSiblingsChainable && additionalRequired.length > 0
        ? tryResolveRefSchema(schema.$ref, context)
        : undefined;
    const needsRequired = isRequiredBySibling(
      target,
      schema.$ref,
      additionalRequired,
      context,
    );
    const requiredBySibling = needsRequired && !isInlined;

    const inlineTarget =
      target ??
      (allSiblingsChainable && rules.hasStrictSiblings
        ? tryResolveRefSchema(schema.$ref, context)
        : undefined);
    const mergesWithSiblings =
      !isInlined &&
      shouldInlineForStrictSiblings(
        inlineTarget,
        rules.hasStrictSiblings === true,
        isZodV4,
        context,
      );

    if (allSiblingsChainable && !requiredBySibling && !mergesWithSiblings) {
      const refName = getRefInfo(schema.$ref, context).name;
      const functions: [string, unknown][] = [
        [
          'namedRef',
          {
            name: refName,
            sourceRef: schema.$ref,
            ...(needsRequired && { lacksRequired: true }),
          } satisfies NamedRefArgs,
        ],
      ];
      const consts: string[] = [];

      applyChainableSiblings(
        functions,
        consts,
        schema as OpenApiSchemaObject & {
          $ref: string;
          default?: unknown;
          description?: string;
        },
      );

      return { functions, consts };
    }

    if (requiredBySibling || mergesWithSiblings) {
      // Inline only this level, so nested `$ref`s (recursive ones included)
      // stay named references instead of being dereferenced to `{}`.
      logger.verbose(
        `$ref ${schema.$ref} has to be merged with its sibling schemas; inlining one level.`,
      );
      inlinedRefs = [...inlinedRefs, schema.$ref];
      const { $ref: _, ...refSiblings } = schema;
      schema = {
        ...(inlineTarget as OpenApiNonBooleanSchemaObject),
        ...refSiblings,
      };
    } else {
      logger.verbose(
        `$ref ${schema.$ref} has non-chainable siblings ` +
          `[${siblings.filter((s) => !isChainable(s)).join(', ')}]; falling back to inlining.`,
      );
      schema = dereference(
        schema as OpenApiSchemaObject | OpenApiReferenceObject,
        context,
        path,
      );
    }
  }

  // Dynamic-ref-aware path: when useReusableSchemas is true, resolve the
  // anchor and emit a namedRef sentinel if the target is a concrete component
  // schema. The SCC pipeline then decides direct vs zod.lazy().
  if (rules?.useReusableSchemas && isDynamicReference(schema)) {
    let inlinedDynamicSchema: OpenApiNonBooleanSchemaObject | undefined;
    const anchorName = getDynamicAnchorName(schema.$dynamicRef);
    if (anchorName) {
      const {
        resolvedTypeName,
        schemaName,
        schema: dynamicTarget,
      } = resolveDynamicRef(anchorName, context);

      if (resolvedTypeName !== 'unknown' && schemaName) {
        const sourceRef = `${COMPONENT_SCHEMAS_PREFIX}${encodeJsonPointerSegment(schemaName)}`;
        const siblings = Object.keys(schema).filter((k) => k !== '$dynamicRef');
        const allSiblingsChainable = siblings.every((k) => isChainable(k));
        const additionalRequired = rules.additionalRequired ?? [];
        const canInline =
          allSiblingsChainable && !inlinedRefs.includes(sourceRef);
        const needsRequired =
          additionalRequired.length > 0 &&
          isRequiredBySibling(
            dynamicTarget,
            sourceRef,
            additionalRequired,
            context,
          );
        const requiredBySibling = canInline && needsRequired;
        const mergesWithSiblings =
          canInline &&
          shouldInlineForStrictSiblings(
            dynamicTarget,
            rules.hasStrictSiblings === true,
            isZodV4,
            context,
          );

        if (allSiblingsChainable && !requiredBySibling && !mergesWithSiblings) {
          const functions: [string, unknown][] = [
            [
              'namedRef',
              {
                name: resolvedTypeName,
                sourceRef,
                ...(needsRequired && { lacksRequired: true }),
              } satisfies NamedRefArgs,
            ],
          ];
          const consts: string[] = [];

          applyChainableSiblings(
            functions,
            consts,
            schema as OpenApiSchemaObject & {
              $dynamicRef: string;
              default?: unknown;
              description?: string;
            },
          );

          return { functions, consts };
        }

        if (requiredBySibling || mergesWithSiblings) {
          logger.verbose(
            `$dynamicRef ${schema.$dynamicRef} has to be merged with its sibling schemas; inlining one level.`,
          );
          inlinedRefs = [...inlinedRefs, sourceRef];
          const { $dynamicRef: _, ...refSiblings } = schema;
          inlinedDynamicSchema = {
            ...(dynamicTarget as OpenApiNonBooleanSchemaObject),
            ...refSiblings,
          };
        } else {
          logger.verbose(
            `$dynamicRef ${schema.$dynamicRef} has non-chainable siblings ` +
              `[${siblings.filter((s) => !isChainable(s)).join(', ')}]; falling back to inlining.`,
          );
        }
      }
    }

    // Not emitted as namedRef (non-chainable siblings, unresolvable anchor,
    // or external ref) — dereference now so the main body sees a resolved
    // schema with a proper type instead of the raw $dynamicRef (which
    // resolveZodType classifies as 'unknown').
    schema =
      inlinedDynamicSchema ??
      dereference(
        schema as OpenApiSchemaObject | OpenApiReferenceObject,
        context,
        path,
      );
  }

  const circularRef = getCircularRef(schema);
  if (circularRef) {
    const functions: [string, unknown][] = [
      [
        'namedRef',
        {
          name: getRefInfo(circularRef.ref, context).name,
          sourceRef: circularRef.ref,
          circularRef,
          required: getRequiredByMember(
            circularRef,
            rules?.additionalRequired ?? [],
            context,
          ),
          ...(context.jsonInput && {
            input: getComponentInput(circularRef, context),
          }),
        } satisfies NamedRefArgs,
      ],
    ];
    const consts: string[] = [];
    applyChainableSiblings(functions, consts, schema);
    return { functions, consts };
  }
  const withMembers = inlineCircularMembers(
    schema,
    context,
    path,
    strict && (!isZodV4 || !!getPropertyNamingConvention(context.output)),
  );
  if (withMembers !== schema) {
    schema = withMembers;
    context = {
      ...context,
      circularRefs: { ...context.circularRefs, isInlined: true },
    };
  }

  const useReusableSchemas = rules?.useReusableSchemas ?? false;
  const urlEncoded = rules?.urlEncoded ?? false;
  const consts: string[] = [];
  const constNameRegistry = rules?.constNameRegistry ?? {};
  const constsCounter = isNumber(constNameRegistry[name])
    ? constNameRegistry[name] + 1
    : 0;

  const constsCounterValue = constsCounter
    ? pascal(getNumberWord(constsCounter))
    : '';

  constNameRegistry[name] = constsCounter;

  const functions: [string, unknown][] = [];
  // Set when a `formatType` entry converts this string to its mapped type.
  let formatTypeTransform: string | undefined;
  let decodesDate = false;
  // The bounds, pattern and default of a `Blob` are not about its base64 text.
  let isEncodedBlob = false;

  // Emit the schema's trailing description/metadata. On zod v4 with `emitMeta`
  // (top-level component schemas only) this is a single `.meta({ id, ... })`
  // carrying the schema name as `id` plus description/deprecated when present;
  // otherwise it falls back to the plain `.describe(...)`. Called from both
  // return points (the multi-type union exit and the main exit) so every schema
  // shape is covered. `.meta()` must be the LAST modifier in the chain — zod v4
  // turns `.meta({id}).describe(...)` into a `$ref` wrapper, whereas
  // `.describe(...).meta({id})` (and a lone `.meta`) stay flat.
  const pushDescriptionOrMeta = () => {
    // Empty-string descriptions are treated as absent — preserves the prior
    // `if (schema.description)` falsy-check semantics (which skipped both `''`
    // and `undefined`), so this change never emits a no-op `.describe('')` or
    // `description: ''` in meta.
    const description =
      typeof schema.description === 'string' && schema.description.length > 0
        ? schema.description
        : undefined;
    const deprecated =
      'deprecated' in schema && schema.deprecated === true ? true : undefined;

    // A `const` branch of a `oneOf` renders as `zod.literal(...)` inside an
    // array, where a JSDoc comment is not reachable by an editor, so `title`
    // and `deprecated` have nowhere to go but the registry. Only zod v4 has
    // one; v3 keeps the plain `.describe(...)` it emits today. Branches that
    // carry neither also keep `.describe(...)`, so a spec without member
    // metadata produces the same output as before. (#3835)
    const title =
      typeof schema.title === 'string' && schema.title.length > 0
        ? schema.title
        : undefined;
    const isAnnotatedConst =
      schema.const !== undefined &&
      (title !== undefined || deprecated === true);

    if (rules?.emitMeta && isZodV4) {
      const meta: ZodMetaArgs = { id: name };
      if (description !== undefined) meta.description = description;
      if (deprecated) meta.deprecated = true;
      functions.push(['meta', meta]);
    } else if (isZodV4 && isAnnotatedConst) {
      const meta: ZodMetaArgs = {};
      if (title !== undefined) meta.title = title;
      if (description !== undefined) meta.description = description;
      if (deprecated) meta.deprecated = true;
      functions.push(['meta', meta]);
    } else if (description !== undefined) {
      // `.describe()` embeds the text in a plain string literal, so `/` and
      // `*` carry no meaning and escaping them would trip ESLint's
      // `no-useless-escape` in the generated code (#3985).
      functions.push(['describe', `'${jsStringLiteralEscape(description)}'`]);
    }
  };

  const type = resolveZodType(schema);
  reportIgnoredKeywords(schema, context, path);
  const leavesOutEnum = leavesOutObjectEnum(schema);
  if (leavesOutEnum) {
    reportUnsupported(
      context,
      '`enum` with object or array values is not validated.',
      path,
    );
  }
  if (!rules?.formatChecked) {
    reportUncheckedFormat(schema, context, path, predefinedZodFormats);
    reportUncheckedEncoding(schema, context, path);
  }
  if (type === 'unknown') reportUncheckedConstraints(schema, context, path);
  const required = rules?.required ?? false;
  const hasDefault = !rules?.defaultOnUnion && schema.default !== undefined;
  // `never` rejects null too, so a `null` entry in `type` doesn't widen it.
  const nullable =
    type !== 'never' &&
    Array.isArray(schema.type) &&
    schema.type.includes('null');
  // Strict mode promises the schema checks what the spec says, so `int32` also
  // gets its range there. The default mode keeps checking an integer only. The
  // range is added to an integer validator only, never to the union or
  // intersection a composition renders as, which has no `.min()`.
  const isInt32 =
    isUnsupportedError(context) &&
    type === 'integer' &&
    schema.format === 'int32';
  // An exclusive bound inside the range already limits that side.
  const exclusiveMinWithin =
    'exclusiveMinimum' in schema &&
    typeof schema.exclusiveMinimum === 'number' &&
    schema.exclusiveMinimum >= INT32_MIN;
  const exclusiveMaxWithin =
    'exclusiveMaximum' in schema &&
    typeof schema.exclusiveMaximum === 'number' &&
    schema.exclusiveMaximum <= INT32_MAX;
  // A declared bound is kept as the spec states it. A side with none, or one
  // outside the range, also gets the format's own limit, written inline.
  const min = schema.minimum ?? schema.minLength ?? schema.minItems;
  const max = schema.maximum ?? schema.maxLength ?? schema.maxItems;
  // Written inline: the range comes from the format, not the spec, so no
  // `Min`/`Max` const is exported for it.
  const inlineInt32Min =
    isInt32 &&
    (min === undefined || (typeof min === 'number' && min < INT32_MIN)) &&
    !exclusiveMinWithin;
  const inlineInt32Max =
    isInt32 &&
    (max === undefined || (typeof max === 'number' && max > INT32_MAX)) &&
    !exclusiveMaxWithin;

  // `exclusiveMinimum`/`exclusiveMaximum` are the bound itself, not a boolean
  // flag on `minimum`/`maximum`: `resolveSpec` rewrites the OpenAPI 3.0
  // boolean form before the document reaches here.
  const exclusiveMin =
    'exclusiveMinimum' in schema ? schema.exclusiveMinimum : undefined;
  const exclusiveMax =
    'exclusiveMaximum' in schema ? schema.exclusiveMaximum : undefined;

  const multipleOf = schema.multipleOf;
  const matches = schema.pattern ?? undefined;
  // Enum-based schemas are emitted as `zod.enum(...)` or literal unions, so
  // chaining scalar constraints onto the parent schema would generate invalid
  // Zod output. Arrays and tuples render their own item schemas.
  const hasNonArrayEnum =
    !!schema.enum &&
    !leavesOutEnum &&
    type !== 'array' &&
    type !== 'tuple' &&
    type !== 'never';
  if (type === 'tuple') {
    if (schema.enum) {
      reportUnsupported(context, '`enum` on a tuple is not validated.', path);
    }
    // reportIgnoredKeywords already handles object and array constants.
    if (
      schema.const !== undefined &&
      !isObject(schema.const) &&
      !Array.isArray(schema.const)
    ) {
      reportUnsupported(context, '`const` on a tuple is not validated.', path);
    }
  }

  // A fixed value renders as a literal without the range, so one outside it
  // is reported rather than accepted. A `type` array is checked here, not in
  // its members, and not when it lists `number`, which takes the value.
  const typeList: unknown[] =
    isObject(type) && 'multiType' in type ? type.multiType : [type];
  if (
    isUnsupportedError(context) &&
    schema.format === 'int32' &&
    !rules?.formatChecked &&
    typeList.includes('integer') &&
    !typeList.includes('number')
  ) {
    const fixed: unknown[] = [
      ...(Array.isArray(schema.enum) ? (schema.enum as unknown[]) : []),
      ...(schema.const === undefined ? [] : [schema.const]),
    ];
    for (const value of fixed) {
      if (
        typeof value === 'number' &&
        (value < INT32_MIN || value > INT32_MAX)
      ) {
        reportUnsupported(
          context,
          `\`${schema.const === value ? 'const' : 'enum'}\` value ${String(value)} is outside the int32 range.`,
          path,
        );
      }
    }
  }

  const enumNarrowsAllOf =
    hasNonArrayEnum && enumNarrowsComposition(schema, context);

  // Check for allOf/oneOf/anyOf BEFORE processing by type
  // This ensures these constraints work with any base type (string, number, object, etc.)
  let skipSwitchStatement = false;
  // A resolved `never` (e.g. `not: {}`) admits no value, so its composition
  // members must not widen it.
  if (
    (schema.allOf || schema.oneOf || schema.anyOf) &&
    !enumNarrowsAllOf &&
    type !== 'never'
  ) {
    const composedFormatType = getCustomFormatType(
      schema,
      context.output.override,
    );
    if (composedFormatType) {
      throw getFormatTypeError(
        schema.format,
        composedFormatType,
        "Zod schemas can't convert it next to allOf/oneOf/anyOf",
      );
    }
    const separator = schema.allOf ? 'allOf' : schema.oneOf ? 'oneOf' : 'anyOf';

    const schemas = (schema.allOf ?? schema.oneOf ?? schema.anyOf) as (
      | OpenApiSchemaObject
      | OpenApiReferenceObject
    )[];

    // Emit a discriminated union only when the opt-in flag is set AND the spec
    // asks for one AND every branch can be rendered as a `ZodObject` (see the
    // notes on `isDiscriminatableMember`). Otherwise keep `separator` as-is and
    // fall back to a plain `zod.union`, which accepts any member shape.
    const discriminatorProperty = ((): string | undefined => {
      const propertyName = schema.discriminator?.propertyName;
      if (
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        !context.output?.override?.zod?.generateDiscriminatedUnion ||
        !(schema.oneOf || schema.anyOf) ||
        typeof propertyName !== 'string' ||
        schemas.length <= 1
      ) {
        return undefined;
      }

      const property = propertyName;
      // Zod v3 only accepts `ZodObject` options, and a renamed object is a
      // `ZodEffects`. Zod v4 pipes keep the discriminator metadata.
      if (
        !isZodV4 &&
        schemas.some((member) => memberRenamesKeys(member, context))
      ) {
        return undefined;
      }
      if (
        !schemas.every((member) =>
          isDiscriminatableMember(
            member,
            property,
            useReusableSchemas,
            context,
          ),
        )
      ) {
        return undefined;
      }

      // `zod.discriminatedUnion` builds a value->branch map at construction and
      // throws if two branches share a discriminator value. Require the values
      // to be unique across all branches; otherwise fall back to a plain union.
      const seenValues = new Set<string>();
      for (const member of schemas) {
        const values = collectDiscriminatorValues(member, property, context);
        if (!values || values.length === 0) return undefined;
        for (const value of values) {
          const key = JSON.stringify(value);
          if (seenValues.has(key)) return undefined;
          seenValues.add(key);
        }
      }

      return property;
    })();
    // In JSON Schema / OpenAPI 3.1 a `required` array in any `allOf` member
    // (and on the composing schema itself) applies to properties contributed by
    // any member. Collect them all so each member's own properties can be marked
    // required even when the `required` lives in a sibling member — e.g. props
    // in a `$ref` base + `required` in a constraint-only sibling. (#3171)
    // Keys required by an outer `allOf` this schema is a member of apply to the
    // same object, so they reach these members too, `oneOf`/`anyOf` branches
    // included. (#4402) So do the keys that the union itself requires.
    const mergesProperties =
      strict && !schema.allOf && isObject(schema.properties);
    const memberRequired = [
      ...new Set([
        ...(schema.allOf
          ? getObjectLevel(schema, name, context).required
          : getRequiredKeys(schema, name)),
        ...(rules?.additionalRequired ?? []),
      ]),
    ];
    const hasOpenPartForRename =
      !!getPropertyNamingConvention(context.output) &&
      !!schema.allOf &&
      (isOpenObjectSchema(schema) ||
        schema.allOf.some((member) =>
          isOpenObjectSchema(resolveUnionMemberSchema(member, context)),
        ));
    const hasStrictSiblings =
      rules?.hasStrictSiblings === true ||
      mergesProperties ||
      ((strict || hasOpenPartForRename) &&
        !!schema.allOf &&
        (schema.allOf.length > 1 || isObject(schema.properties)));

    // Constraint-only branches have to be rendered against the composing
    // schema's `properties`, otherwise their `required` is lost. Only for
    // `oneOf`/`anyOf` — an `allOf` member already gets the same effect through
    // `additionalRequired` above. (#3780)
    const withSiblingProperties = (
      member: OpenApiSchemaObject | OpenApiReferenceObject,
      memberPath: string = path,
    ) => {
      const properties = schema.properties;
      if (
        !(schema.oneOf || schema.anyOf) ||
        !isObject(properties) ||
        Object.keys(properties).length === 0 ||
        !isConstraintOnlyMember(member)
      ) {
        return member as OpenApiSchemaObject;
      }

      if (typeof member !== 'object') {
        return member as OpenApiSchemaObject;
      }
      const concreteMember: OpenApiNonBooleanSchemaObject = member;
      const required = concreteMember.required;

      // Every key the branch requires needs a sibling schema to attach to. A key
      // with none cannot be made required in zod — both `unknown` and `any` are
      // treated as optional inside an object, so `{}` would still match — and
      // rewriting would silently drop it. Leave the whole branch as-is rather
      // than emit an object that only looks like it enforces the constraint.
      if (!required?.every((key) => Object.hasOwn(properties, key))) {
        return member as OpenApiSchemaObject;
      }

      const forbidden = getForbiddenKeys(member as OpenApiSchemaObject);
      // The rewrite keeps only forbidden keys, so any other part of `not` is
      // dropped.
      if (
        concreteMember.not !== undefined &&
        !isForbiddenKeysForm(concreteMember.not)
      ) {
        reportUnsupported(
          context,
          '`not` other than forbidden keys is not validated.',
          memberPath,
        );
      }
      // A forbidden key without a sibling property gets no `never` override,
      // so the object would accept it.
      if (forbidden?.some((key) => !Object.hasOwn(properties, key))) {
        reportUnsupported(
          context,
          '`not` forbids a key that has no sibling property, so it is not validated.',
          memberPath,
        );
      }

      // A `not` constraint forbids keys. When the member is rendered against the
      // sibling properties, forbidden keys must be emitted as `zod.never()`
      // (optional, so absence passes and any value fails). These are injected
      // as pre-generated property overrides into the object schema below. (#3780)
      let propertyOverrides:
        | Record<string, ZodValidationSchemaDefinition>
        | undefined;
      if (forbidden) {
        propertyOverrides = {};
        for (const key of forbidden) {
          // A key that is both forbidden and required contradicts itself; emit
          // the required form (no optional) so the `never` still rejects any
          // value while the key is expected to be absent.
          const isForbiddenAndRequired =
            required.includes(key) || memberRequired.includes(key);
          propertyOverrides[key] = {
            functions: [
              ['never', undefined],
              ...(isForbiddenAndRequired
                ? []
                : ([['optional', undefined]] as const)),
            ],
            consts: [],
          } as ZodValidationSchemaDefinition;
        }
      }

      const rewritten: OpenApiNonBooleanSchemaObject = {
        type: 'object',
        properties,
        required,
        // carried over so the branch keeps its `.describe(...)`
        description:
          typeof member === 'object' ? member.description : undefined,
      };
      if (propertyOverrides) {
        siblingPropertyOverrides.set(rewritten, propertyOverrides);
      }
      return rewritten;
    };

    // Every value an `allOf` accepts must also match the composing schema, so
    // an inline member without its own `type` takes a scalar parent's `type`.
    // Without it the member renders as `zod.unknown()`, dropping its `format`
    // and `pattern`, and the parent's checks then chain onto `ZodUnknown`. (#4267)
    const parentScalarType = (() => {
      if (!schema.allOf) return undefined;
      const types = (
        Array.isArray(schema.type) ? schema.type : [schema.type]
      ).filter((t) => t !== 'null');
      return types.length === 1 &&
        ['string', 'number', 'integer', 'boolean'].includes(types[0] as string)
        ? (types[0] as string)
        : undefined;
    })();
    const withParentType = (
      member: OpenApiSchemaObject | OpenApiReferenceObject,
    ) => {
      if (
        !parentScalarType ||
        !isObject(member) ||
        '$ref' in member ||
        'type' in member ||
        member.allOf ||
        member.oneOf ||
        member.anyOf ||
        member.enum ||
        'const' in member
      ) {
        return member;
      }
      return { ...member, type: parentScalarType } as OpenApiSchemaObject;
    };

    // Use index-based naming to ensure uniqueness when processing multiple schemas
    // This prevents duplicate schema names when nullable refs are used
    const pathOf = (index: number): string =>
      joinPath(path, `${separator}[${index}]`);
    const baseSchemas = schemas.map((schema, index) =>
      generateZodValidationSchemaDefinition(
        withSiblingProperties(withParentType(schema), pathOf(index)),
        context,
        `${camel(name)}${pascal(getNumberWord(index + 1))}`,
        strict,
        isZodV4,
        {
          required: true,
          path: pathOf(index),
          additionalRequired: memberRequired,
          inlinedRefs,
          hasStrictSiblings,
          propertyOverrides: (() => {
            const rewritten = withSiblingProperties(schema, pathOf(index));
            return isObject(rewritten)
              ? siblingPropertyOverrides.get(rewritten)
              : undefined;
          })(),
          constNameRegistry,
          useReusableSchemas,
          schemaExtension: rules?.schemaExtension,
          urlEncoded,
        },
      ),
    );

    // In Zod 3 `.refine()` produces a ZodEffects wrapper instead of a
    // ZodObject, so it cannot be used as a discriminated-union branch.
    // Fall back to a regular union if a branch has root-level refinements.
    const hasRootRefinements = (
      definition: ZodValidationSchemaDefinition,
    ): boolean =>
      definition.functions.some(
        ([fn, args]) =>
          fn === 'refine' ||
          (fn === 'allOf' &&
            (args as ZodValidationSchemaDefinition[]).some(hasRootRefinements)),
      );
    const hasPotentialReusableRefinements =
      useReusableSchemas &&
      (rules?.schemaExtension?.length ?? 0) > 0 &&
      schemas.some((member) => isObject(member) && '$ref' in member);
    // `generateXor` renders `oneOf` as `zod.xor`, which is only sound when no
    // branch renders looser than the spec (see `isFaithfullyRendered`). A
    // `discriminator` picks the branch by value instead, and branches sharing a
    // value would both match, so it stays a union too. Demoting to `anyOf`
    // keeps `zod.union`.
    const exclusiveSeparator =
      separator === 'oneOf' &&
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      context.output?.override?.zod?.generateXor &&
      (schema.discriminator !== undefined ||
        baseSchemas.some(isPermissiveDefinition) ||
        !schemas.every((member, index) =>
          isFaithfullyRendered(
            withSiblingProperties(withParentType(member), pathOf(index)),
            context,
          ),
        ))
        ? 'anyOf'
        : separator;
    // A discriminated-union option must stay a plain `ZodObject`, so an `allOf`
    // branch whose merged result is nullable or defaulted falls back to a plain
    // union.
    const hasNonPlainAllOfBranch = baseSchemas.some((member) => {
      if (member.functions[0]?.[0] !== 'allOf') return false;
      const inner = member.functions[0][1] as ZodValidationSchemaDefinition[];
      const merged = mergeAllOfObjectParts(
        flattenAllOf(inner),
        inner.every(isNullablePart),
        mergeAllOfDefaults(inner),
      );
      return merged !== null && (merged.nullable || !!merged.defaultEntry);
    });
    const unionSeparator =
      discriminatorProperty &&
      !hasNonPlainAllOfBranch &&
      (isZodV4 ||
        (!baseSchemas.some(hasRootRefinements) &&
          !hasPotentialReusableRefinements))
        ? encodeDiscriminatorSeparator(
            exclusiveSeparator,
            discriminatorProperty,
          )
        : exclusiveSeparator;

    // Only `zod.xor` and a discriminated union reject a value that matches
    // several alternatives. Settings choose them (`generateXor`,
    // `generateDiscriminatedUnion`), so with the setting off the error names
    // it. Coercion is a setting too, and it only demotes `zod.xor` when the
    // output is rendered. Only evaluated in error mode, so warn mode reads no
    // extra settings.
    const rendersExclusive = (): boolean =>
      !!decodeDiscriminatorSeparator(unionSeparator) ||
      (exclusiveSeparator === 'oneOf' &&
        !!context.output.override.zod.generateXor &&
        isZodV4 &&
        supportsZodXor(context.output.packageJson));
    // Whether turning `generateXor` on would make the union exclusive. A
    // discriminated union only renders when the discriminator values are
    // distinct, and those already pass, so it is never the fix here. A
    // permissive or loosely rendered branch keeps the union either way.
    const settingIsOff = (): boolean =>
      schema.discriminator === undefined &&
      !context.output.override.zod.generateXor &&
      isZodV4 &&
      supportsZodXor(context.output.packageJson) &&
      !baseSchemas.some(isPermissiveDefinition) &&
      schemas.every((member, index) =>
        isFaithfullyRendered(
          withSiblingProperties(withParentType(member), pathOf(index)),
          context,
        ),
      );
    if (
      isUnsupportedError(context) &&
      separator === 'oneOf' &&
      !rendersExclusive() &&
      !areExclusive(
        schemas.map((member) => resolveUnionMemberSchema(member, context)),
      ) &&
      !(
        typeof schema.discriminator?.propertyName === 'string' &&
        haveDistinctDiscriminators(
          schemas,
          schema.discriminator.propertyName,
          (member) => resolveUnionMemberSchema(member, context),
        )
      )
    ) {
      reportUnsupported(
        context,
        '`oneOf` is validated like `anyOf` here, so a value that matches several alternatives is accepted.',
        path,
        settingIsOff()
          ? 'Set `override.zod.generateXor` to check it.'
          : undefined,
      );
    }

    // Handle allOf/oneOf/anyOf with additional properties - merge additional properties into the schema
    if ((schema.allOf || schema.oneOf || schema.anyOf) && schema.properties) {
      const additionalPropertiesSchema = {
        properties: schema.properties,
        required: schema.required,
        additionalProperties: schema.additionalProperties,
        type: schema.type,
      } as OpenApiSchemaObject;

      // Use index-based naming to ensure uniqueness
      const additionalIndex = baseSchemas.length + 1;
      const additionalPropertiesDefinition =
        generateZodValidationSchemaDefinition(
          additionalPropertiesSchema,
          context,
          `${camel(name)}${pascal(getNumberWord(additionalIndex))}`,
          strict,
          isZodV4,
          {
            required: true,
            path,
            additionalRequired: memberRequired,
            inlinedRefs,
            constNameRegistry,
            useReusableSchemas,
            schemaExtension: rules?.schemaExtension,
            urlEncoded,
          },
        );

      // For oneOf/anyOf, use allOf to combine union with common properties
      // This generates: zod.union([...]).and(commonProperties) (zod.xor with generateXor)
      if (schema.oneOf || schema.anyOf) {
        functions.push([
          'allOf',
          [
            { functions: [[unionSeparator, baseSchemas]], consts: [] },
            additionalPropertiesDefinition,
          ],
        ]);
      } else {
        // For allOf, just add to the list
        baseSchemas.push(additionalPropertiesDefinition);
        functions.push([separator, baseSchemas]);
      }
    } else {
      functions.push([unionSeparator, baseSchemas]);
    }
    if (isUnsupportedError(context)) {
      const allOfArgs = (functions.find(([fn]) => fn === 'allOf')?.[1] ??
        []) as ZodValidationSchemaDefinition[];
      if (strict && exceedsDistributionLimit(allOfArgs)) {
        reportUnsupported(
          context,
          `Strict \`allOf\` combines more than ${MAX_DISTRIBUTED_ALTERNATIVES} union alternatives, so the union members are not merged and valid objects are rejected.`,
          path,
        );
      }
      // Strict mode and discriminated union members merge an `allOf` of
      // objects into one object.
      const strictMerges = strict ? strictAllOfMerges(allOfArgs, isZodV4) : [];
      const merged = [
        ...strictMerges,
        ...(decodeDiscriminatorSeparator(unionSeparator)
          ? baseSchemas.flatMap((member) =>
              member.functions[0]?.[0] === 'allOf'
                ? [member.functions[0][1] as ZodValidationSchemaDefinition[]]
                : [],
            )
          : []),
      ];
      // An explicit `additionalProperties: false` on a top-level member, or
      // next to a union, is lost when an open member opens the merge.
      const closed =
        strict &&
        (separator === 'allOf' ? (schema.allOf ?? []) : [schema]).some(
          (member) =>
            isObject(member) &&
            (member as OpenApiNonBooleanSchemaObject).additionalProperties ===
              false,
        );
      for (const [index, parts] of merged.entries()) {
        const isClosed =
          index < strictMerges.length &&
          (closed ||
            flattenAllOf(parts).some((part) =>
              explicitlyClosedDefinitions.has(part),
            ));
        const reason = lossyAllOfMerge(parts, isClosed);
        if (reason) reportUnsupported(context, reason, path);
      }
    }
    skipSwitchStatement = true;
  }

  // The spec default is wire-shaped (original keys, mapped formats as
  // strings). Zod v4 `.default()` short-circuits with an OUTPUT value, which
  // would skip the key renaming or the formats' conversion and not
  // type-check; `.prefault()` feeds the value through them as input
  // instead. Zod v3 `.default()` already behaves that way.
  const unparsedDefault = hasDefault
    ? getUnparsedDefault(schema, name, context, isZodV4)
    : undefined;
  const skipsParsing = unparsedDefault !== undefined;
  if (skipsParsing) schema = { ...schema, default: unparsedDefault };
  const isWireDefault =
    hasDefault &&
    !skipsParsing &&
    (!isZodV4 ||
      schemaRenamesKeys(schema, context) ||
      !!findCustomFormatType(schema, context) ||
      hasEncodedValue(schema.default, schema, name, context) ||
      omitsNestedDefault(schema.default, schema, name, context));
  let defaultVarName: string | undefined;
  if (hasDefault) {
    defaultVarName = `${name}Default${constsCounterValue}`;
    let defaultValue: string | undefined;

    const isCircular =
      !!context.circularRefs &&
      isFilledDefault(schema.default) &&
      holdsCircularRef({
        ...schema,
        properties: getObjectLevel(schema, name, context).properties,
      });
    const formatDefault = (isOpen: boolean) =>
      formatModelDefault(
        schema.default,
        schema,
        name,
        context,
        !isWireDefault,
        isOpen,
      );
    const formatted = formatDefault(false);
    const datedDefault = formatted.changes > 0 ? formatted.literal : undefined;

    // Zod 3 returns an unparsed default itself, so each parse needs its own.
    if ((isCircular && formatted.hasTuple) || (skipsParsing && !isZodV4)) {
      // Keep literal values and keys out of the reference-sentinel rewrite.
      defaultVarName = formatDefault(true).literal.replaceAll(
        '__REF_',
        '\\u005f_REF_',
      );
    } else if (isCircular) {
      // Each literal in it has an `as const`, so it can be a named const.
      defaultValue = formatted.literal;
    } else if (datedDefault && isString(schema.default)) {
      defaultValue = datedDefault;
    } else if (isObject(schema.default)) {
      // Narrow string literals individually with `as const` so `zod.enum([...])`
      // properties accept the emitted default (#3244). Whole-object/array
      // `as const` would make nested arrays `readonly`, which zod v4's
      // `.default()` rejects against its mutable parameter type (#3399).
      // Recursively emit a default value as a TS expression. Strings get `as
      // const` so zod.enum([...]) properties accept the emitted default (#3244);
      // whole-object/array `as const` is avoided because it makes nested arrays
      // readonly, which zod v4's `.default()` rejects (#3399).
      const formatDefaultEntryValue = (
        entryValue: unknown,
        entrySchema?: unknown,
      ): string | undefined => {
        if (isString(entryValue)) {
          return `${JSON.stringify(entryValue)} as const`;
        }

        if (Array.isArray(entryValue)) {
          const entrySchemaObj =
            entrySchema && typeof entrySchema === 'object'
              ? (entrySchema as Record<string, unknown>)
              : undefined;
          const prefixItems =
            entrySchemaObj && Array.isArray(entrySchemaObj.prefixItems)
              ? entrySchemaObj.prefixItems
              : undefined;
          if (prefixItems) {
            // Nested tuple (prefixItems): items must NOT get `as const`
            // on the whole array (that widens to readonly, which zod v4
            // `.default()` rejects — #3399). Emit plain literals so
            // TypeScript contextually types them as the tuple (#4023).
            const tupleItems = entryValue.map((item) => {
              if (isString(item)) {
                return `${JSON.stringify(item)} as const`;
              }
              if (isNumber(item) || isBoolean(item)) {
                return `${item}`;
              }
              if (item === null || item === undefined) {
                return `${item}`;
              }
              const formatted = formatDefaultEntryValue(item);
              return formatted ?? 'null';
            });
            return `[${tupleItems.join(', ')}]`;
          }
          // The items schema describes every element, so pass it down: without
          // it an array of tuples formats its elements through the generic
          // path and picks up per-item `as const`, instead of the plain
          // literals the tuple branch emits.
          const itemsSchema = entrySchemaObj?.items;
          const arrayItems = entryValue.map((item) => {
            if (isString(item)) {
              return `${JSON.stringify(item)} as const`;
            }
            if (isNumber(item)) {
              return `${item} as const`;
            }
            if (Array.isArray(item)) {
              const formatted = formatDefaultEntryValue(item, itemsSchema);
              return formatted ?? '[]';
            }
            // Object items recurse so nested string values get `as const`
            // (e.g. `{ value: 'active' as const }`), which JSON.stringify
            // alone would drop (#3982 CodeRabbit).
            if (isObject(item)) {
              const formatted = formatDefaultEntryValue(item, itemsSchema);
              return formatted ?? 'null';
            }
            return `${JSON.stringify(item)}`;
          });
          return `[${arrayItems.join(', ')}]`;
        }

        // Nested objects recurse: emitting the raw value would stringify to
        // `[object Object]` (#3972) and skipping it would leave a hole in the
        // object literal `{ , , }` (#3974).
        if (isObject(entryValue)) {
          const nestedEntries = Object.entries(entryValue)
            .map(([nestedKey, nestedValue]) => {
              const nestedSchema =
                entrySchema &&
                /* oxlint-disable typescript/no-unnecessary-condition */
                typeof entrySchema === 'object' &&
                entrySchema !== null &&
                'properties' in entrySchema &&
                typeof (entrySchema as Record<string, unknown>).properties ===
                  'object' &&
                (entrySchema as Record<string, unknown>).properties !== null
                  ? /* oxlint-enable typescript/no-unnecessary-condition */
                    (
                      (entrySchema as Record<string, unknown>)
                        .properties as Record<string, unknown>
                    )[nestedKey]
                  : undefined;
              const formatted = formatDefaultEntryValue(
                nestedValue,
                nestedSchema,
              );
              return formatted === undefined
                ? undefined
                : `${JSON.stringify(nestedKey)}: ${formatted}`;
            })
            .filter((entry) => entry !== undefined)
            .join(', ');
          return nestedEntries.length === 0 ? '{}' : `{ ${nestedEntries} }`;
        }

        if (isNumber(entryValue)) {
          return `${entryValue} as const`;
        }

        if (
          entryValue === null ||
          entryValue === undefined ||
          isBoolean(entryValue)
        )
          return `${entryValue}`;

        return undefined;
      };

      const { properties } = getObjectLevel(schema, name, context);
      const entries = Object.entries(schema.default)
        .map(([key, value]) => {
          const formatted = formatDefaultEntryValue(value, properties[key]);
          return formatted === undefined
            ? undefined
            : `${JSON.stringify(key)}: ${formatted}`;
        })
        .filter((entry) => entry !== undefined)
        .join(', ');
      defaultValue =
        datedDefault ?? (entries.length === 0 ? `{}` : `{ ${entries} }`);

      // If the object default contains a tuple (prefixItems), an array of
      // objects (which may have enum-literal props), or any array with enum
      // items — at any depth — keep the whole object inline rather than
      // hoisting it into a named const. A named const loses TypeScript's
      // contextual type information, widening tuple arrays to `T[]` and
      // enum-literal properties to their base type (#4023, #4024).
      if (Object.values(properties).some((p) => needsInlineDefault(p))) {
        defaultVarName = defaultValue;
        defaultValue = undefined;
      }
    } else {
      // OpenApiSchemaObject defines default as 'any'
      defaultValue = datedDefault ?? formatDefaultValue(schema.default);

      // If the schema is an array with enum items, inject inplace to avoid issues with default values.
      // Also keep inline when array items are objects (or $ref to objects)
      // that may contain enum-literal properties — hoisting to a const
      // widens literal values to their base type (#4024).
      // `needsInlineDefault` also catches items that are themselves tuples, or
      // that hide a tuple further down, which an `items`-only check misses
      // (e.g. an array of `[number, number]` pairs).
      const hasEnumOrObjectItems =
        schema.items &&
        typeof schema.items === 'object' &&
        ('enum' in schema.items ||
          schema.items.type === 'object' ||
          '$ref' in schema.items ||
          needsInlineDefault(schema.items));
      // Items that hold objects without being a plain `type: 'object'`. A
      // dated default already narrows its literals, so it can stay hoisted.
      const hasComposedObjectItems =
        !hasEnumOrObjectItems &&
        !datedDefault &&
        schema.items &&
        typeof schema.items === 'object' &&
        ((Array.isArray(schema.items.type) &&
          schema.items.type.includes('object')) ||
          'properties' in schema.items ||
          'allOf' in schema.items ||
          'oneOf' in schema.items ||
          'anyOf' in schema.items);
      const isArrayWithEnumItems =
        Array.isArray(schema.default) &&
        typeList.includes('array') &&
        schema.items &&
        typeof schema.items === 'object' &&
        'enum' in schema.items &&
        schema.default.length > 0;
      const isArrayWithObjectItems =
        Array.isArray(schema.default) &&
        typeList.includes('array') &&
        (hasEnumOrObjectItems || hasComposedObjectItems) &&
        schema.default.length > 0;

      if (isArrayWithEnumItems || isArrayWithObjectItems) {
        // Keep literal values and keys out of the reference-sentinel rewrite.
        defaultVarName = hasComposedObjectItems
          ? formatSpreadDefault(schema.default).replaceAll(
              '__REF_',
              '\\u005f_REF_',
            )
          : defaultValue;
        defaultValue = undefined;
      }

      // Keep tuple defaults inline so TypeScript can infer the tuple shape
      // from the Zod schema, including when the default is an empty tuple.
      const isTupleWithDefault =
        Array.isArray(schema.default) &&
        (typeList.includes('array') || type === 'tuple') &&
        'prefixItems' in schema;

      if (isTupleWithDefault) {
        defaultVarName = defaultValue;
        defaultValue = undefined;
      }
    }
    if (defaultValue) {
      consts.push(`export const ${defaultVarName} = ${defaultValue};`);
    }
  }

  const pushDefault = () => {
    if (!hasDefault) return;
    const blobTypeName = getGlobalTypeNames(context).blob;
    const first = functions.at(0);
    const isBinaryDefaultMismatch =
      (first?.[0] === 'instanceof' && first[1] === blobTypeName) ||
      (first !== undefined &&
        isUnionFunction(first[0]) &&
        isString(schema.default) &&
        hasBinaryMember(
          first[1] as ZodValidationSchemaDefinition[],
          blobTypeName,
        ) &&
        !(first[1] as ZodValidationSchemaDefinition[]).some(
          acceptsStringDefinition,
        ));
    // A JSON default cannot be a Blob. Apply it only to a missing input,
    // keeping the file check intact for values that were supplied. It goes
    // first, as the schema itself may accept `undefined`.
    if (isBinaryDefaultMismatch) {
      functions.splice(0, functions.length, [
        'anyOf',
        [
          {
            functions: [
              ['undefined', undefined],
              ['transform', `() => ${defaultVarName}`],
            ],
            consts: [],
          },
          { functions: functions.slice(), consts: [] },
        ],
      ]);
      return;
    }
    const entry: [string, unknown] = [
      isZodV4 && isWireDefault ? 'prefault' : 'default',
      defaultVarName,
    ];
    if (isObject(schema.default)) {
      objectDefaults.set(entry, schema.default);
    }
    if (skipsParsing && !isZodV4) unparsedDefaults.add(entry);
    functions.push(entry);
  };

  // Handle multi-type schemas (OpenAPI 3.1+ type arrays)
  if (isObject(type) && 'multiType' in type) {
    const types = type.multiType;
    // `type: ['integer', 'number']` overlaps, so this is a plain union, not an
    // exclusive `oneOf`.
    functions.push([
      'anyOf',
      types.map((t) => {
        const memberContext =
          t === 'string'
            ? getUnionMemberContext(context, schema.format)
            : context;
        const member = {
          ...(schema as Record<string, unknown>),
          type: t,
          // An unmapped `binary` format would check a `Blob`, not the
          // string the member is typed as.
          ...(memberContext !== context &&
            schema.format === 'binary' && { format: undefined }),
        } as OpenApiNonBooleanSchemaObject;
        return generateZodValidationSchemaDefinition(
          withOwnBounds(member, t),
          memberContext,
          name,
          strict,
          isZodV4,
          {
            required: true,
            defaultOnUnion: true,
            path,
            additionalRequired: rules?.additionalRequired,
            formatChecked: true,
            inlinedRefs,
            constNameRegistry,
            useReusableSchemas,
            schemaExtension: rules?.schemaExtension,
            extensionSchema: member,
            urlEncoded,
          },
        );
      }),
    ]);

    if (!required && nullable) {
      functions.push(['nullish', undefined]);
    } else if (nullable) {
      functions.push(['nullable', undefined]);
    } else if (!required && !hasDefault) {
      functions.push(['optional', undefined]);
    }
    pushDefault();

    pushDescriptionOrMeta();

    return { functions, consts };
  }

  // Set when a string const renders as its literal.
  let isConstLiteral = false;

  if (!skipSwitchStatement) {
    switch (type) {
      case 'tuple': {
        /**
         *
         * > 10.3.1.1. prefixItems
         * > The value of "prefixItems" MUST be a non-empty array of valid JSON Schemas.
         * >
         * > Validation succeeds if each element of the instance validates against the schema at the same position, if any.
         * > This keyword does not constrain the length of the array. If the array is longer than this keyword's value,
         * > this keyword validates only the prefix of matching length.
         * >
         * > This keyword produces an annotation value which is the largest index to which this keyword applied a subschema.
         * > The value MAY be a boolean true if a subschema was applied to every index of the instance, such as is produced by the "items" keyword.
         * > This annotation affects the behavior of "items" and "unevaluatedItems".
         * >
         * > Omitting this keyword has the same assertion behavior as an empty array.
         */
        if (schema.prefixItems) {
          const prefixItems = Array.isArray(schema.prefixItems)
            ? schema.prefixItems
            : [];

          if (prefixItems.length > 0) {
            const minItems =
              safeNumericConstraint(schema.minItems, 'minItems') ?? null;
            const maxItems =
              safeNumericConstraint(schema.maxItems, 'maxItems') ?? null;
            const items = prefixItems
              .slice(0, Math.max(0, maxItems ?? prefixItems.length))
              .map((item, idx) => {
                const itemPath = joinPath(path, `prefixItems[${idx}]`);
                return generateZodValidationSchemaDefinition(
                  dereference(item, context, itemPath),
                  getItemContext(context, schema.items, item),
                  camel(`${name}-${idx}-item`),
                  strict,
                  isZodV4,
                  {
                    required: true,
                    path: itemPath,
                    inlinedRefs,
                    constNameRegistry,
                    useReusableSchemas,
                    schemaExtension: rules?.schemaExtension,
                    urlEncoded,
                  },
                );
              });
            const tupleFunctions: ZodValidationSchemaDefinition['functions'] = [
              ['tuple', items],
            ];

            const hasRest =
              !!schema.items &&
              (maxItems === null || maxItems > prefixItems.length);
            if (hasRest) {
              // only add zod.rest() if number of tuple elements can exceed provided prefixItems:
              tupleFunctions.push([
                'rest',
                generateZodValidationSchemaDefinition(
                  schema.items as OpenApiSchemaObject | undefined,
                  getItemContext(context, schema.items),
                  camel(`${name}-item`),
                  strict,
                  isZodV4,
                  {
                    required: true,
                    path: joinPath(path, 'items'),
                    inlinedRefs,
                    constNameRegistry,
                    useReusableSchemas,
                    schemaExtension: rules?.schemaExtension,
                    urlEncoded,
                  },
                ),
              ]);
            }

            // Each shorter tuple ends before the rest schema applies.
            const shortest = Math.max(
              0,
              Math.ceil(
                minItems ??
                  (items.length < prefixItems.length ? 0 : items.length),
              ),
            );
            if (shortest < items.length) {
              const shorterTuples = Array.from<
                unknown,
                ZodValidationSchemaDefinition
              >({ length: items.length - shortest }, (_, index) => ({
                functions: [['tuple', items.slice(0, shortest + index)]],
                consts: [],
              }));
              functions.push([
                'anyOf',
                [...shorterTuples, { functions: tupleFunctions, consts: [] }],
              ]);
            } else {
              functions.push(...tupleFunctions);
            }

            // The tuple variants already enforce bounds within the prefix.
            const minLength = (minItems ?? 0) > items.length ? minItems : null;
            const maxLength = hasRest ? maxItems : null;
            if (minLength !== null || maxLength !== null) {
              const lengthRefinement: BoundRefinement = {
                callable: (values: readonly unknown[]) =>
                  (minLength === null || values.length >= minLength) &&
                  (maxLength === null || values.length <= maxLength),
                options: 'Tuple length is outside the allowed bounds',
                bindings: { minLength, maxLength },
              };
              functions.push(['refine', lengthRefinement]);
            }
          }
        }
        break;
      }
      case 'array': {
        functions.push([
          'array',
          generateZodValidationSchemaDefinition(
            // An omitted `items` allows any item, like `items: true`.
            schema.items ?? true,
            getItemContext(context, schema.items),
            camel(`${name}-item`),
            strict,
            isZodV4,
            {
              required: true,
              path: joinPath(path, 'items'),
              inlinedRefs,
              constNameRegistry,
              useReusableSchemas,
              schemaExtension: rules?.schemaExtension,
              urlEncoded,
            },
          ),
        ]);
        break;
      }
      case 'string': {
        if (hasNonArrayEnum) {
          break;
        }

        const formatType = getCustomFormatType(schema, context.output.override);
        if (formatType?.zod?.codec) {
          if (!isZodV4) {
            throw getFormatTypeError(
              schema.format,
              formatType,
              '`zod.codec` needs Zod 4',
            );
          }
          // Replace entire schema with codec reference. Break (not return) so
          // the function's normal optional/nullable/default logic still runs.
          functions.push(['codec', formatType.zod.codec]);
          break;
        }
        if (formatType) {
          formatTypeTransform =
            formatType.zod?.transform ??
            (formatType.decode &&
              `(value) => ${callFormatTypeFunction(formatType.decode, 'value')}`);
          if (!formatTypeTransform) {
            throw getFormatTypeError(
              schema.format,
              formatType,
              'Zod schemas need `zod.codec`, `zod.transform` or `decode`',
            );
          }
        }

        if (isDateFormatType(schema.format, context.output.override)) {
          if (!context.jsonInput) {
            functions.push(['date', undefined]);
            break;
          }
          // The model types a constant as its literal.
          decodesDate = schema.const === undefined;
        }

        // url-encoded bodies serialize via URLSearchParams (strings only), so
        // binary fields stay `string` rather than becoming `File` (#3664). A
        // mapped binary format is a wire string its conversion decodes.
        if (!urlEncoded && schema.format === 'binary' && !formatTypeTransform) {
          functions.push(...getBlobFunctions(context));
          isEncodedBlob = !!context.jsonInput;
          break;
        }

        // The @scalar/openapi-parser upgrader converts format: binary to
        // contentMediaType: application/octet-stream when upgrading
        // Swagger 2.0 / OAS 3.0 → OAS 3.1. Treat it the same as
        // format: binary so $ref-based model types generate Blob validation.
        if (
          !urlEncoded &&
          isOctetStreamContentType(schema.contentMediaType) &&
          !schema.contentEncoding
        ) {
          functions.push(...getBlobFunctions(context));
          isEncodedBlob = !!context.jsonInput;
          break;
        }

        if ('const' in schema) {
          functions.push(['literal', JSON.stringify(String(schema.const))]);
          isConstLiteral = true;
          break;
        }

        if (isZodV4) {
          if (!predefinedZodFormats.has(schema.format ?? '')) {
            if (schema.pattern && schema.format) {
              const regexp = buildRegExpLiteral(schema.pattern);
              consts.push(
                `export const ${name}RegExp${constsCounterValue} = ${regexp};\n`,
              );
              functions.push([
                'stringFormat',
                [
                  `'${jsStringLiteralEscape(schema.format)}'`,
                  `${name}RegExp${constsCounterValue}`,
                ],
              ]);
            } else {
              functions.push([type as string, undefined]);
            }
            break;
          }
        } else {
          functions.push([type as string, undefined]);
        }

        if (schema.format === 'date') {
          const formatAPI = getZodDateFormat(isZodV4);

          functions.push([formatAPI, undefined]);
          break;
        }

        // Zod's time validator rejects offsets, so it matches OpenAPI
        // `time-local` exactly; `time` keeps the same mapping for
        // backwards compatibility.
        if (schema.format === 'time' || schema.format === 'time-local') {
          const options = context.output.override.zod.timeOptions;
          const formatAPI = getZodTimeFormat(isZodV4);

          functions.push([formatAPI, JSON.stringify(options)]);
          break;
        }

        if (
          schema.format === 'date-time' ||
          schema.format === 'date-time-local'
        ) {
          const options =
            schema.format === 'date-time-local'
              ? { local: true }
              : context.output.override.zod.dateTimeOptions;
          const formatAPI = getZodDateTimeFormat(isZodV4);

          functions.push([formatAPI, JSON.stringify(options)]);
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

        if (schema.format === 'hostname') {
          if (isZodV4) {
            functions.push(['hostname', undefined]);
          } else {
            // Zod 3 has no hostname validator, and `.url()` needs a scheme, so
            // it rejects every hostname. Check the pattern Zod 4's `.hostname()`
            // checks against, inline so it adds no constant that could clash
            // with another one. A `pattern` of the schema still applies below.
            functions.push(['regex', ZOD_V4_HOSTNAME_REGEXP]);
          }
          break;
        }

        if (schema.format === 'uuid') {
          functions.push(['uuid', undefined]);
          break;
        }

        if (schema.format === 'ipv4' || schema.format === 'ipv6') {
          // A fixed value is stricter than the format check. Zod 3 already
          // emitted the literal above, and a literal has no `.ip()` method.
          if ('const' in schema) {
            if (isZodV4) {
              functions.push(['literal', JSON.stringify(String(schema.const))]);
            }
            break;
          }
          if (isZodV4) {
            functions.push([schema.format, undefined]);
          } else {
            const version = schema.format === 'ipv4' ? 'v4' : 'v6';
            functions.push(['ip', `{ version: '${version}' }`]);
          }
          break;
        }

        break;
      }
      case 'never': {
        // Optional unless required, like any other type, so a property set to
        // `false` can still be absent.
        functions.push(['never', undefined]);
        break;
      }

      default: {
        if (hasNonArrayEnum) {
          break;
        }

        // Handle const for number, boolean, null, and object types
        if ('const' in schema) {
          const constValue = schema.const;
          if (
            isNumber(constValue) ||
            isBoolean(constValue) ||
            constValue === null
          ) {
            functions.push(['literal', constValue]);
            break;
          }
        }

        const additionalContext = getPropertyContext(context);
        const hasProperties = !!schema.properties;
        const properties = schema.properties ?? {};
        const hasDefinedProperties = Object.keys(properties).length > 0;
        const hasAdditionalPropertiesSchema =
          !!schema.additionalProperties &&
          !isBoolean(schema.additionalProperties);

        // A plain `type: object` without explicit properties/additionalProperties
        // represents an open dictionary-like object in OpenAPI and should not be
        // generated as a strict object.
        const shouldUseLooseObject =
          type === 'object' &&
          !hasDefinedProperties &&
          schema.additionalProperties === undefined &&
          !hasAdditionalPropertiesSchema;

        if (hasProperties && hasDefinedProperties) {
          // `additionalProperties: true` / `{}` keeps undeclared keys, and a
          // schema validates them via `.catchall()` (which only applies to
          // undeclared keys). Without this, zod strips keys the spec allows. (#4305)
          const additionalProperties = schema.additionalProperties;
          const allowsAnyAdditional =
            additionalProperties === true ||
            (isObject(additionalProperties) &&
              Object.keys(additionalProperties).length === 0);
          const additionalPropertiesSchema =
            !allowsAnyAdditional && isObject(additionalProperties)
              ? (additionalProperties as OpenApiSchemaObject)
              : undefined;
          const objectType =
            allowsAnyAdditional && isZodV4
              ? 'looseObject'
              : additionalPropertiesSchema
                ? 'object'
                : getObjectFunctionName(isZodV4, strict);

          // A property is required when this schema requires it OR when a
          // sibling `allOf` member requires it (propagated via additionalRequired). (#3171)
          const requiredKeys = new Set<string>([
            ...getRequiredKeys(schema, name),
            ...(rules?.additionalRequired ?? []),
          ]);

          functions.push([
            objectType,
            Object.keys(properties)
              .map((key) => ({
                [key]:
                  rules?.propertyOverrides?.[key] ??
                  generateZodValidationSchemaDefinition(
                    properties[key] as OpenApiSchemaObject | undefined,
                    getPropertyContext(context, {
                      key,
                      schema: properties[key],
                    }),
                    camel(`${name}-${key}`),
                    strict,
                    isZodV4,
                    {
                      required: requiredKeys.has(key),
                      path: joinPath(path, key),
                      inlinedRefs,
                      constNameRegistry,
                      useReusableSchemas,
                      schemaExtension: rules?.schemaExtension,
                      urlEncoded,
                    },
                  ),
              }))
              .reduce((acc, curr) => ({ ...acc, ...curr }), {}),
          ]);

          if (allowsAnyAdditional) {
            if (!isZodV4) {
              functions.push(['passthrough', undefined]);
            }
          } else if (additionalPropertiesSchema) {
            functions.push([
              'catchall',
              generateZodValidationSchemaDefinition(
                additionalPropertiesSchema,
                additionalContext,
                camel(`${name}-additional-properties`),
                strict,
                isZodV4,
                {
                  required: true,
                  path: joinPath(path, 'additionalProperties'),
                  inlinedRefs,
                  constNameRegistry,
                  useReusableSchemas,
                  schemaExtension: rules?.schemaExtension,
                  urlEncoded,
                },
              ),
            ]);
          } else if (strict && !isZodV4) {
            functions.push(['strict', undefined]);
          }

          const dependentRequiredRefinements = getDependentRequiredRefinements(
            schema,
            isZodV4,
          );
          if (dependentRequiredRefinements.length > 0) {
            functions.push(['refine', dependentRequiredRefinements]);
          }

          const renames = getPropertyRenames(
            Object.keys(properties),
            requiredKeys,
            context,
          );
          if (renames.length > 0) {
            functions.push(['renameKeys', renames]);
          }

          break;
        }

        if (shouldUseLooseObject) {
          const looseObjectType = getLooseObjectFunctionName(isZodV4);

          functions.push([looseObjectType, {}]);

          if (!isZodV4) {
            functions.push(['passthrough', undefined]);
          }

          break;
        }

        if (schema.additionalProperties) {
          const additionalPropertiesDefinition =
            generateZodValidationSchemaDefinition(
              isBoolean(schema.additionalProperties)
                ? {}
                : (schema.additionalProperties as OpenApiSchemaObject),
              additionalContext,
              name,
              strict,
              isZodV4,
              {
                required: true,
                path: joinPath(path, 'additionalProperties'),
                inlinedRefs,
                constNameRegistry,
                useReusableSchemas,
                schemaExtension: rules?.schemaExtension,
                urlEncoded,
              },
            );
          if (hasRenderablePropertyNames(schema)) {
            const propertyNames =
              schema.propertyNames as OpenApiNonBooleanSchemaObject;
            additionalPropertiesDefinition.propertyNames =
              generateZodValidationSchemaDefinition(
                {
                  ...propertyNames,
                  type: propertyNames.type ?? 'string',
                },
                additionalContext,
                camel(`${name}-property-names`),
                strict,
                isZodV4,
                {
                  required: true,
                  path: joinPath(path, 'propertyNames'),
                  inlinedRefs,
                  constNameRegistry,
                  useReusableSchemas,
                  schemaExtension: rules?.schemaExtension,
                  urlEncoded,
                },
              );
          }
          functions.push([
            'additionalProperties',
            additionalPropertiesDefinition,
          ]);

          break;
        }

        functions.push([type === 'integer' ? 'int' : type, undefined]);
        // An object closed with `additionalProperties: false` but no
        // properties (e.g. one whose properties were all readOnly) still
        // rejects unknown keys in strict mode, as the branch with properties
        // does. Zod 4 already renders it as `strictObject`.
        if (
          type === 'object' &&
          strict &&
          !isZodV4 &&
          schema.additionalProperties === false
        ) {
          functions.push(['strict', undefined]);
        }

        break;
      }
    }
  }

  // A `const` renders as `zod.literal(...)`, which has none of the bound or
  // pattern methods below (`.min()`, `.max()`, `.gt()`, `.lt()`,
  // `.multipleOf()`, `.regex()`), so treat it like an enum and skip them. Key
  // on the rendered literal, not on `schema.const`: a `const` that renders
  // otherwise (allOf/oneOf/anyOf, a date with `useDates`, binary) is left as
  // it was.
  const hasFixedValue =
    hasNonArrayEnum ||
    functions.some(([fn]) => fn === 'literal' || fn === 'codec');

  // An integer that also declares `properties` or `additionalProperties`
  // renders as an object or record, which has no numeric bounds.
  const hasNumberBase = functions.some(
    ([fn]) => fn === 'int' || fn === 'number',
  );

  if (
    !hasFixedValue &&
    !isEncodedBlob &&
    isString(type) &&
    minAndMaxTypes.has(type)
  ) {
    // Handle minimum constraints: exclusiveMinimum (>.gt()) and minimum (.min()).
    // In OpenAPI 3.1 both can be set and both apply; `resolveSpec` turns the
    // 3.0 boolean form into `exclusiveMinimum` alone.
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
      // Generate .gt() for exclusive minimum (> instead of >=)
      functions.push(['gt', `${name}ExclusiveMin${constsCounterValue}`]);
    }
    if (min !== undefined) {
      const safeMin = assertSafeNumericConstraint(min, 'minimum');
      // Export every bound, 1 included, so consumers can read any of them.
      consts.push(`export const ${name}Min${constsCounterValue} = ${safeMin};`);
      functions.push(['min', `${name}Min${constsCounterValue}`]);
    }
    if (inlineInt32Min && hasNumberBase) {
      functions.push(['min', `${INT32_MIN}`]);
    }

    // Handle maximum constraints: exclusiveMaximum (<.lt()) and maximum (.max())
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (shouldUseExclusiveMax && exclusiveMax !== undefined) {
      const safeExclusiveMax = assertSafeNumericConstraint(
        exclusiveMax,
        'exclusiveMaximum',
      );
      consts.push(
        `export const ${name}ExclusiveMax${constsCounterValue} = ${safeExclusiveMax};`,
      );
      // Generate .lt() for exclusive maximum (< instead of <=)
      functions.push(['lt', `${name}ExclusiveMax${constsCounterValue}`]);
    }
    if (max !== undefined) {
      const safeMax = assertSafeNumericConstraint(max, 'maximum');
      consts.push(`export const ${name}Max${constsCounterValue} = ${safeMax};`);
      functions.push(['max', `${name}Max${constsCounterValue}`]);
    }
    if (inlineInt32Max && hasNumberBase) {
      functions.push(['max', `${INT32_MAX}`]);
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

  const stringFormatAlreadyEmitted =
    isZodV4 &&
    type === 'string' &&
    !!matches &&
    !!schema.format &&
    !predefinedZodFormats.has(schema.format ?? '');

  if (
    matches &&
    !hasFixedValue &&
    !isEncodedBlob &&
    type === 'string' &&
    !stringFormatAlreadyEmitted
  ) {
    const regexp = buildRegExpLiteral(matches);

    consts.push(
      `export const ${name}RegExp${constsCounterValue} = ${regexp};\n`,
    );
    if (schema.format && !predefinedZodFormats.has(schema.format) && isZodV4) {
      functions.push([
        'stringFormat',
        [
          `'${jsStringLiteralEscape(schema.format)}'`,
          `${name}RegExp${constsCounterValue}`,
        ],
      ]);
    } else {
      functions.push(['regex', `${name}RegExp${constsCounterValue}`]);
    }
  }

  if (hasNonArrayEnum) {
    // A rendered composition is a full schema, so chaining `.enum(...)` onto it
    // would call a property, not a method. Intersect it with the enum instead.
    const composition = skipSwitchStatement ? functions.splice(0) : undefined;

    const isPrimitiveConst =
      'const' in schema &&
      (isString(schema.const) ||
        isNumber(schema.const) ||
        isBoolean(schema.const) ||
        schema.const === null);
    const enumMembers =
      isPrimitiveConst && Array.isArray(schema.enum)
        ? getEnumMembers(schema).filter((member) =>
            (schema.enum as unknown[]).includes(member.value),
          )
        : getEnumMembers(schema);
    const hasMetadata = hasEnumMetadata(enumMembers);
    const enumValueInfo = getEnumValueInfo(enumMembers);

    const enumValues = enumMembers.map((member) => member.value);

    const canUseEnumObject =
      enumValueInfo.isHomogeneous && !enumValueInfo.isBoolean && hasMetadata;

    if (enumMembers.length === 0) {
      functions.push(['never', undefined]);
    } else if (canUseEnumObject) {
      // The enum object is inserted as an object-literal argument to
      // `zod.enum({ ... })` (or `zod.nativeEnum({ ... } as const)`), so only
      // CONST generation is valid here: it emits `key: value` pairs. The other
      // two modes produce output that is not valid in that position — `union`
      // emits a type union (`'A' | 'B'`), and `enum` emits assignment syntax
      // (`A = 'A'`) that only parses inside an `enum` declaration. The user's
      // `enumGenerationType` override is deliberately ignored; wiring it through
      // would make the generated code fail to parse. See docs/guides/enums.mdx
      // (Zod section).
      const enumContent = getEnumImplementation(enumMembers, {
        enumNamingConvention: context.output.override.namingConvention.enum,
        enumGenerationType: EnumGeneration.CONST,
      });
      functions.push([
        isString(enumValues[0]) ? 'enumObject' : 'numberEnumObject',
        `{\n${enumContent}}`,
      ]);
    } else if (enumValues.every((value) => isString(value))) {
      functions.push([
        'enum',
        `[${enumValues.map((value) => `'${jsStringLiteralEscape(value)}'`).join(', ')}]`,
      ]);
    } else {
      // `enum` means "equals one of the values", not an exclusive union: a
      // repeated value (`[1, 'a', 1]`, or `[1, 1.0]`, which parse to the same
      // number) would match two literals and fail `zod.xor`, so use `anyOf`.
      functions.push([
        'anyOf',
        enumMembers.map((member) => ({
          functions: [
            [
              'literal',
              isString(member.value)
                ? `'${jsStringLiteralEscape(member.value)}'`
                : member.value,
            ],
          ],
          consts: [],
        })),
      ]);
    }

    if (composition) {
      functions.splice(0, functions.length, [
        'allOf',
        [
          { functions: composition, consts: [] },
          { functions: functions.slice(), consts: [] },
        ],
      ]);
    }
  }

  // Before the extensions, which expect a `bigint`.
  if (context.jsonInput && hasNumberBase && isBigIntModel(schema, context)) {
    const integer = functions
      .splice(0)
      .map(([fn, args]): [string, unknown] => [
        fn === 'number' ? 'int' : fn,
        args,
      ]);
    functions.push(
      ...getBigIntFunctions(
        integer,
        safeNumericConstraint(multipleOf, 'multipleOf'),
      ),
    );
  }

  // Before the extensions, which expect a `Date`.
  if (decodesDate) {
    functions.push([
      'decode',
      {
        type: 'Date',
        transform: '(value) => new Date(value)',
      } satisfies DecodeArgs,
    ]);
  }

  // Each extension matches an OpenAPI type/format pair. An empty `format`
  // matches properties without an explicit OpenAPI format. Preserve the array
  // order and allow multiple extensions targeting the same pair.
  for (const extension of rules?.schemaExtension ?? []) {
    if (extension.type !== type || extension.format !== (schema.format ?? '')) {
      continue;
    }

    const refinements = extension.validatorsGenerator(
      rules?.extensionSchema ?? schema,
    );
    const refinementsArray = (
      Array.isArray(refinements) ? refinements : [refinements]
    ).filter((refinement) => refinement !== null && refinement !== undefined);

    if (refinementsArray.length > 0) {
      functions.push(['refine', refinementsArray]);
    }
  }

  // After the wire-side checks and refinements, which validate the string.
  if (formatTypeTransform) {
    functions.push(['transform', formatTypeTransform]);
  }

  // The literal accepts the const alone, so a default that differs from it
  // does not compile: drop it, and the property is optional like one without a
  // default.
  const keepsDefault =
    hasDefault &&
    !isEncodedBlob &&
    (!isConstLiteral ||
      schema.default === schema.const ||
      (nullable && schema.default === null));
  if (hasDefault && !keepsDefault) {
    consts.splice(
      consts.findIndex((line) =>
        line.startsWith(`export const ${defaultVarName} = `),
      ),
      1,
    );
  }

  const isNever = functions.length === 1 && functions[0][0] === 'never';
  // `zod.null()` accepts null already.
  const isNull = functions[0]?.[0] === 'null';
  if (!required && nullable && !isNever && !isNull) {
    functions.push(['nullish', undefined]);
  } else if (nullable && !isNever && !isNull) {
    functions.push(['nullable', undefined]);
  } else if (!required && !keepsDefault) {
    functions.push(['optional', undefined]);
  }

  if (keepsDefault) pushDefault();

  pushDescriptionOrMeta();

  const result: ZodValidationSchemaDefinition = {
    functions,
    consts: unique(consts),
  };
  if (schema.additionalProperties === false) {
    explicitlyClosedDefinitions.add(result);
  }
  return result;
};

/**
 * Runtime shape passed to the user-supplied `override.zod.params` function for
 * every emitted validator. Exported so consumers can type their function with
 * `import type { ZodParamsContext } from 'orval'` instead of hand-writing it.
 */
export interface ZodParamsContext {
  /** The OpenAPI `operationId`, or `''` for shared component schemas. */
  operationId: string;
  /** `'schema'` is used for shared component schemas with no owning operation. */
  location: 'param' | 'query' | 'header' | 'body' | 'response' | 'schema';
  /** Generated schema name, e.g. `CreateUserBody`, or the component name. */
  schemaName: string;
  /** Path to the current property within the schema. Only object property names are appended. */
  fieldPath: string[];
  /** The Zod method being emitted, e.g. `'string'`, `'min'`, `'email'`. */
  validator: string;
}

export interface ZodParamsInjection extends Pick<
  ZodParamsContext,
  'operationId' | 'location' | 'schemaName'
> {
  mutator: GeneratorMutator;
}

// Undeclared keys an object lets through: `'any'` for `additionalProperties:
// true` / `{}`, or the `.catchall()` schema for a typed `additionalProperties`.
type AdditionalKeys = 'any' | ZodValidationSchemaDefinition | undefined;

interface MergedDefault {
  fn: 'default' | 'prefault';
  expr: string;
  consts: string[];
  /** Whether Zod 3 has to set it without parsing, see `unparsedDefaults`. */
  isUnparsed?: boolean;
}

interface MergedAllOfObject {
  properties: Record<string, ZodValidationSchemaDefinition>;
  additional: AdditionalKeys;
  /** Whether strict mode rejects undeclared keys, see `toOpenDefinition`. */
  closed: boolean;
  /** Whether a merged member explicitly set `additionalProperties: false`. */
  explicitlyClosed: boolean;
  nullable: boolean;
  /** Key schemas of absorbed records, which every wire key has to match. */
  keySchemas: ZodValidationSchemaDefinition[];
  defaultEntry?: MergedDefault;
}

const isPlainObjectPart = (part: ZodValidationSchemaDefinition): boolean =>
  part.functions.length > 0 &&
  isObjectFunction(part.functions[0][0], part.functions[0][1]);

const isNullablePart = (part: ZodValidationSchemaDefinition): boolean => {
  if (hasFunction(part, ['nullable', 'nullish'])) return true;
  if (part.functions[0]?.[0] === 'allOf') {
    const inner = part.functions[0][1] as ZodValidationSchemaDefinition[];
    return inner.length > 0 && inner.every(isNullablePart);
  }
  return false;
};

const getDefaultEntry = (
  part: ZodValidationSchemaDefinition,
):
  | {
      fn: 'default' | 'prefault';
      expr: string;
      value?: Record<string, unknown>;
      isUnparsed: boolean;
    }
  | undefined => {
  const entry = part.functions.find(
    ([fn]) => fn === 'default' || fn === 'prefault',
  );
  if (!entry || typeof entry[1] !== 'string') return undefined;
  return {
    fn: entry[0] as 'default' | 'prefault',
    expr: entry[1],
    value: objectDefaults.get(entry),
    isUnparsed: unparsedDefaults.has(entry),
  };
};

const readDefaultRhs = (expr: string, consts: string[]): string => {
  const decl = consts.find((line) =>
    line.trimStart().startsWith(`export const ${expr} = `),
  );
  if (!decl) return expr.trim();
  return decl
    .slice(decl.indexOf('=') + 1)
    .trim()
    .replace(/;$/, '');
};

// Whether a property definition may accept a default. False only when its type,
// literal or enum rules the value out.
const mayAccept = (
  definition: ZodValidationSchemaDefinition,
  value: unknown,
): boolean => {
  if (value === null && hasFunction(definition, ['nullable', 'nullish'])) {
    return true;
  }
  const key = isString(value) ? `s:${value}` : `v:${String(value)}`;
  const functions = constraints(definition);
  const literals = literalValuesOf(functions);
  if (literals) return literals.includes(key);
  const type = functions[0]?.[0];
  return !PLAIN_TYPES.has(type) || fitsType(type, key);
};

// Whether the parts can declare each property that the default sets the same
// way and accept its value, with one member picked from each union.
const agreeOnDefault = (
  parts: ZodValidationSchemaDefinition[],
  value: Record<string, unknown>,
  outer: ReadonlyMap<string, string> = new Map(),
): boolean => {
  const flat = flattenAllOf(parts);
  const declared = new Map(outer);
  for (const part of flat.filter(isPlainObjectPart)) {
    const args = part.functions[0][1];
    if (!isObject(args)) continue;
    for (const [key, definition] of Object.entries(
      args as Record<string, ZodValidationSchemaDefinition>,
    )) {
      if (!Object.hasOwn(value, key)) continue;
      const rendered = comparable(withoutOptional(definition));
      if (
        (declared.get(key) ?? rendered) !== rendered ||
        !mayAccept(definition, value[key])
      ) {
        return false;
      }
      declared.set(key, rendered);
    }
  }
  const [union, ...otherUnions] = flat.filter(
    (part) =>
      part.functions.length > 0 &&
      isUnionFunction(part.functions[0][0]) &&
      mayBeObject(part),
  );
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (!union) return true;
  return (union.functions[0][1] as ZodValidationSchemaDefinition[]).some(
    (member) => agreeOnDefault([member, ...otherUnions], value, declared),
  );
};

const mergeAllOfDefaults = (
  parts: ZodValidationSchemaDefinition[],
): MergedDefault | undefined => {
  if (parts.length === 0) return undefined;
  const resolved: {
    fn: 'default' | 'prefault';
    expr: string;
    value?: Record<string, unknown>;
    isUnparsed: boolean;
    rhs: string;
    consts: string[];
  }[] = [];
  for (const part of parts) {
    const entry = getDefaultEntry(part);
    if (!entry) return undefined;
    resolved.push({
      fn: entry.fn,
      expr: entry.expr,
      value: entry.value,
      isUnparsed: entry.isUnparsed,
      rhs: readDefaultRhs(entry.expr, part.consts),
      consts: part.consts,
    });
  }
  const fn = resolved.some((item) => item.fn === 'prefault')
    ? 'prefault'
    : 'default';
  const isUnparsed = resolved.some((item) => item.isUnparsed);
  if (
    resolved.every(
      (item) => item.value !== undefined || item.rhs.startsWith('{'),
    )
  ) {
    // The merge keeps one declaration per property, so a value that one part
    // sets may not fit the declaration of another.
    // Unions past the limit are not merged, so they need no default.
    const value = Object.assign(
      {},
      ...resolved.map((item) => item.value),
    ) as Record<string, unknown>;
    if (exceedsDistributionLimit(parts) || !agreeOnDefault(parts, value)) {
      return undefined;
    }
    return {
      fn,
      expr: `{ ${resolved.map((item) => `...${item.expr}`).join(', ')} }`,
      consts: resolved.flatMap((item) => item.consts),
      isUnparsed,
    };
  }
  const uniqueValues = new Set(resolved.map((item) => item.rhs));
  if (uniqueValues.size === 1) {
    return {
      fn,
      expr: resolved[0].expr,
      consts: resolved[0].consts,
      isUnparsed,
    };
  }
  return undefined;
};

// Split a part's functions at its first `nullable`/`nullish`, so refinements
// declared after nullability stay outside `.nullable()` when parts merge.
const splitFunctionsAtNullable = (
  fns: ZodValidationSchemaDefinition['functions'],
): {
  before: ZodValidationSchemaDefinition['functions'];
  after: ZodValidationSchemaDefinition['functions'];
} => {
  const nullableIndex = fns.findIndex(
    ([fn]) => fn === 'nullable' || fn === 'nullish',
  );
  if (nullableIndex === -1) {
    return { before: fns, after: [] };
  }
  return {
    before: fns.slice(0, nullableIndex),
    after: fns.slice(nullableIndex + 1),
  };
};

const hasRenamedKeys = (parts: ZodValidationSchemaDefinition[]): boolean =>
  parts.some(({ functions }) => functions.some(([fn]) => fn === 'renameKeys'));

const isUnconstrainedAdditionalValue = (
  valueDef: ZodValidationSchemaDefinition,
): boolean => {
  const core = valueDef.functions.filter(
    ([fn]) => !ANNOTATION_FUNCTIONS.has(fn),
  );
  return (
    core.length === 0 ||
    (core.length === 1 && (core[0][0] === 'unknown' || core[0][0] === 'any'))
  );
};

// The key schema of a record part, or undefined when it accepts every key, as a
// bare `string` does.
const getConstrainedKeySchema = ({
  functions,
}: ZodValidationSchemaDefinition):
  | ZodValidationSchemaDefinition
  | undefined => {
  const [fn, args] = functions[0];
  if (fn !== 'additionalProperties') return undefined;
  const { propertyNames } = args as ZodValidationSchemaDefinition;
  return propertyNames?.functions.some(
    ([name]) => name !== 'string' && !ANNOTATION_FUNCTIONS.has(name),
  )
    ? propertyNames
    : undefined;
};

// A record that checks the wire keys of a merged object and outputs `{}`, to
// intersect with that object. It parses the raw input, so a key that a default
// adds is not checked, and its output brings no wire key back. Zod 4 drops the
// unrecognized keys that only one side of an intersection reports, so for a
// closed object the record rejects undeclared keys as well.
const renderKeyCheck = (
  keyExpr: string,
  variant: ZodVariantOption,
  closedKeys: string[] | undefined,
): string => {
  const isDeclared =
    closedKeys && `(key) => ${JSON.stringify(closedKeys)}.includes(key)`;
  if (variant === 'mini') {
    const key = isDeclared
      ? `${keyExpr}.check(${zodMiniCall('refine', isDeclared)})`
      : keyExpr;
    return zodMiniCall(
      'pipe',
      `${zodMiniCall('record', `${key}, ${zodMiniCall('unknown')}`)}, ${zodMiniCall('transform', '() => ({})')}`,
    );
  }
  const key = isDeclared ? `${keyExpr}.refine(${isDeclared})` : keyExpr;
  return `zod.record(${key}, zod.unknown()).transform(() => ({}))`;
};

const isAllowedOpenPartTail = (rest: [string, unknown][]): boolean =>
  rest.every(
    ([fn]) =>
      fn === 'passthrough' ||
      fn === 'nullable' ||
      fn === 'nullish' ||
      fn === 'default' ||
      fn === 'prefault' ||
      fn === 'refine' ||
      ANNOTATION_FUNCTIONS.has(fn),
  );

const isAbsorbedOpenPart = ({
  functions,
}: ZodValidationSchemaDefinition): boolean => {
  if (functions.length === 0) return false;
  const [firstFn, objectArgs] = functions[0];
  if (!isAllowedOpenPartTail(functions.slice(1))) return false;
  if (firstFn === 'additionalProperties') {
    return isUnconstrainedAdditionalValue(
      objectArgs as ZodValidationSchemaDefinition,
    );
  }
  return (
    firstFn === 'looseObject' &&
    (!isObject(objectArgs) || Object.keys(objectArgs).length === 0)
  );
};

// Flatten an `allOf` of object definitions into one property set, or null
// when a part isn't a plain object (the caller then falls back to an
// intersection). Later parts override earlier ones (derived over base). The
// merged object stays open when any part is open, so the parts' declared keys
// and the extra keys `additionalProperties` allows all survive. (#4305)
const mergeAllOfObjectParts = (
  allOfArgs: ZodValidationSchemaDefinition[],
  nullableOverride?: boolean,
  defaultEntry?: MergedDefault,
  allowOpenParts = false,
): MergedAllOfObject | null => {
  if (allOfArgs.length === 0) return null;

  const properties: Record<string, ZodValidationSchemaDefinition> = {};
  let allowsAny = false;
  let hasAbsorbedOpenPart = false;
  const keySchemas: ZodValidationSchemaDefinition[] = [];
  const hasExplicitlyClosed =
    allowOpenParts &&
    allOfArgs.some((part) => explicitlyClosedDefinitions.has(part));
  let catchall: ZodValidationSchemaDefinition | undefined;
  for (const part of allOfArgs) {
    const { functions } = part;
    if (functions.length === 0) return null;
    const [firstFn, objectArgs] = functions[0];
    // Absorb unconstrained open parts without declared properties when merging
    // renamed `allOf` objects so a record intersection cannot keep wire keys.
    // Open-part annotations are intentionally omitted, matching regular merged parts. (#5162)
    if (allowOpenParts && isAbsorbedOpenPart(part)) {
      hasAbsorbedOpenPart = true;
      const keySchema = getConstrainedKeySchema(part);
      if (keySchema) keySchemas.push(keySchema);
      continue;
    }
    // A loose object without properties is a bare `type: object`, which is
    // kept out of the merge as before.
    if (!isObjectFunction(firstFn, objectArgs)) {
      return null;
    }
    const partProperties = isObject(objectArgs)
      ? (objectArgs as Record<string, ZodValidationSchemaDefinition>)
      : {};
    const hasPartProperties = Object.keys(partProperties).length > 0;
    for (const [key, definition] of Object.entries(partProperties)) {
      const earlier = Object.hasOwn(properties, key)
        ? properties[key]
        : undefined;
      properties[key] =
        earlier === undefined
          ? definition
          : mergedDefinition(earlier, definition);
    }

    // Only `additionalProperties` on an object with properties renders open
    // (except Zod 3's empty `object().passthrough()` when absorbing open parts).
    if (!hasPartProperties) {
      if (allowOpenParts && functions.some(([fn]) => fn === 'passthrough')) {
        hasAbsorbedOpenPart = true;
      }
      continue;
    }
    if (
      firstFn === 'looseObject' ||
      functions.some(([fn]) => fn === 'passthrough')
    ) {
      allowsAny = true;
    }
    const catchallFunction = functions.find(([fn]) => fn === 'catchall');
    if (catchallFunction) {
      const next = catchallFunction[1] as ZodValidationSchemaDefinition;
      catchall =
        catchall === undefined ? next : mergedDefinition(catchall, next);
    }
  }

  return {
    properties,
    additional: allowsAny
      ? 'any'
      : (catchall ??
        (hasAbsorbedOpenPart && !hasExplicitlyClosed ? 'any' : undefined)),
    closed: allOfArgs.some(({ functions: [[fn]] }) => fn !== 'openObject'),
    explicitlyClosed: hasExplicitlyClosed,
    nullable: nullableOverride ?? allOfArgs.every(isNullablePart),
    keySchemas,
    defaultEntry,
  };
};

// Whether a definition can render as an object. A named schema is rendered
// elsewhere, so it counts. A bare `type: object` declares no key to share.
const mayBeObject = ({ functions }: ZodValidationSchemaDefinition): boolean => {
  if (functions.length === 0) return false;
  const [fn, args] = functions[0];
  if (fn === 'namedRef') return true;
  if (fn === 'allOf' || isUnionFunction(fn)) {
    return (args as ZodValidationSchemaDefinition[]).some(mayBeObject);
  }
  return isObjectFunction(fn, args);
};

const NON_STRING_FUNCTIONS = new Set([
  'numberEnumObject',
  'object',
  'strictObject',
  'looseObject',
  'additionalProperties',
  'array',
  'tuple',
  'number',
  'int',
  'boolean',
  'null',
  'never',
]);

interface AcceptedValues {
  /** Some string is valid. */
  string: boolean;
  /** Every string is valid. */
  everyString: boolean;
  /** Some value that is not a string is valid. */
  other: boolean;
}

// The kinds of values a schema accepts. An unknown function, such as a string
// format, counts as one that accepts some strings.
const acceptedValues = ({
  functions,
}: ZodValidationSchemaDefinition): AcceptedValues => {
  if (functions.length === 0) {
    return { string: true, everyString: true, other: true };
  }
  const [[fn, args], ...rest] = functions;
  let accepted: AcceptedValues;
  if (fn === 'allOf' || isUnionFunction(fn)) {
    const members = (args as ZodValidationSchemaDefinition[]).map(
      acceptedValues,
    );
    const accepts = (kind: keyof AcceptedValues) =>
      fn === 'allOf'
        ? members.every((member) => member[kind])
        : members.some((member) => member[kind]);
    accepted = {
      string: accepts('string'),
      everyString: accepts('everyString'),
      other: accepts('other'),
    };
  } else {
    const isAny = fn === 'unknown' || fn === 'any';
    const isOther =
      NON_STRING_FUNCTIONS.has(fn) || (fn === 'literal' && !isString(args));
    accepted = {
      string: !isOther,
      everyString: isAny || fn === 'string',
      // A date reaches a coerced schema as plain text or, as most clients send
      // a `Date`, as a JSON string.
      other: isAny || isOther || fn === 'date',
    };
  }
  return {
    string: accepted.string,
    everyString:
      accepted.everyString &&
      rest.every(
        ([name]) =>
          PRESENCE_FUNCTIONS.has(name) ||
          ANNOTATION_FUNCTIONS.has(name) ||
          name === 'default' ||
          name === 'prefault',
      ),
    other:
      accepted.other ||
      rest.some(([name]) => name === 'nullable' || name === 'nullish'),
  };
};

const hasBinaryMember = (
  definitions: ZodValidationSchemaDefinition[],
  blobTypeName: string,
): boolean =>
  definitions.some(({ functions }) => {
    const first = functions.at(0);
    if (!first) return false;
    const [fn, args] = first;
    if (fn === 'instanceof' && args === blobTypeName) return true;
    return (
      isUnionFunction(fn) &&
      hasBinaryMember(args as ZodValidationSchemaDefinition[], blobTypeName)
    );
  });

const acceptsStringDefinition = ({
  functions,
}: ZodValidationSchemaDefinition): boolean => {
  if (functions.length === 0) return true;
  const [fn, args] = functions[0];
  if (fn === 'allOf') {
    return (args as ZodValidationSchemaDefinition[]).every(
      acceptsStringDefinition,
    );
  }
  if (isUnionFunction(fn)) {
    return (args as ZodValidationSchemaDefinition[]).some(
      acceptsStringDefinition,
    );
  }
  return !(
    fn === 'instanceof' ||
    fn === 'date' ||
    NON_STRING_FUNCTIONS.has(fn) ||
    (fn === 'literal' && !isString(args))
  );
};

// How hono reads a query parameter declared with `content` from the raw query
// string. The clients send a string without quotes and any other value as
// JSON, so a text that is a valid string is never decoded.
const getJsonDecoding = (
  definition: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition['decodeJson'] => {
  const { string, everyString, other } = acceptedValues(definition);
  if (!string) return 'always';
  return other && !everyString ? 'fallback' : undefined;
};

const isFlattenableAllOf = (part: ZodValidationSchemaDefinition): boolean =>
  part.functions[0]?.[0] === 'allOf' &&
  part.functions
    .slice(1)
    .every(
      ([fn]) =>
        fn === 'refine' || fn === 'nullable' || ANNOTATION_FUNCTIONS.has(fn),
    );

// The part with `.nullable()`, placed before the functions that follow it in a
// generated definition. A part that is nullable already gets its refinements
// moved before it, as the added `.nullable()` lets `null` skip them.
const withNullable = (
  part: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition => {
  let functions: ZodValidationSchemaDefinition['functions'];
  if (hasFunction(part, ['nullable', 'nullish'])) {
    const { before, after } = splitFunctionsAtNullable(part.functions);
    if (!after.some(isRefinementFunction)) return part;
    functions = [
      ...before,
      ...after.filter(isRefinementFunction),
      part.functions[before.length],
      ...after.filter((entry) => !isRefinementFunction(entry)),
    ];
  } else {
    const index = part.functions.findIndex(
      ([fn]) =>
        fn === 'default' || fn === 'prefault' || ANNOTATION_FUNCTIONS.has(fn),
    );
    functions = [...part.functions];
    functions.splice(index === -1 ? functions.length : index, 0, [
      'nullable',
      undefined,
    ]);
  }
  const copy: ZodValidationSchemaDefinition = {
    functions,
    consts: part.consts,
  };
  if (explicitlyClosedDefinitions.has(part)) {
    explicitlyClosedDefinitions.add(copy);
  }
  return copy;
};

const flattenAllOf = (
  parts: ZodValidationSchemaDefinition[],
): ZodValidationSchemaDefinition[] =>
  parts.flatMap((part) => {
    if (!isFlattenableAllOf(part)) return [part];
    const rawInner = part.functions[0][1] as ZodValidationSchemaDefinition[];
    const innerMayAcceptNull =
      rawInner.length > 0 &&
      rawInner.every((inner) => restrictToNull(inner) !== undefined);
    const tail = part.functions.slice(1);
    const tailNullableIdx = tail.findIndex(([fn]) => fn === 'nullable');
    // `(A & B) | null` accepts the same values as `(A | null) & (B | null)`.
    const flatInner = flattenAllOf(rawInner);
    const inner =
      tailNullableIdx === -1 ? flatInner : flatInner.map(withNullable);
    const preRefines: ZodValidationSchemaDefinition['functions'] = [];
    const postRefines: ZodValidationSchemaDefinition['functions'] = [];
    for (let idx = 0; idx < tail.length; idx++) {
      const entry = tail[idx];
      if (entry[0] !== 'refine') continue;
      // An outer `.nullable()` lets `null` skip the refinements before it. With
      // no outer one, they run on the `null` that the inner parts accept.
      if (tailNullableIdx === -1 ? innerMayAcceptNull : idx > tailNullableIdx) {
        postRefines.push(entry);
      } else {
        preRefines.push(entry);
      }
    }
    const partClosed = explicitlyClosedDefinitions.has(part);
    if (
      preRefines.length === 0 &&
      postRefines.length === 0 &&
      part.consts.length === 0 &&
      !partClosed
    ) {
      return inner;
    }
    // A refinement may expect an object, so it moves to a part that rejects any
    // other value first. Without one, there is nothing to merge either.
    const canHoldRefinement = (item: ZodValidationSchemaDefinition) =>
      mayBeObject(item) && item.functions[0][0] !== 'namedRef';
    const renamedIdx = inner.findLastIndex(
      (item) => canHoldRefinement(item) && hasRenamedKeys([item]),
    );
    const targetIdx =
      renamedIdx === -1 ? inner.findLastIndex(canHoldRefinement) : renamedIdx;
    if (targetIdx === -1) return [part];
    const target = inner[targetIdx];
    const nullableIdx = target.functions.findIndex(
      ([fn]) => fn === 'nullable' || fn === 'nullish',
    );
    const firstAnnotationIdx = target.functions.findIndex(([fn]) =>
      ANNOTATION_FUNCTIONS.has(fn),
    );
    let nextFunctions: ZodValidationSchemaDefinition['functions'];
    if (nullableIdx !== -1) {
      const beforeNullable = target.functions.slice(0, nullableIdx);
      const afterNullable = target.functions.slice(nullableIdx + 1);
      const afterAnnotationIdx = afterNullable.findIndex(([fn]) =>
        ANNOTATION_FUNCTIONS.has(fn),
      );
      nextFunctions = [
        ...beforeNullable,
        ...preRefines,
        target.functions[nullableIdx],
        ...(afterAnnotationIdx === -1
          ? [...afterNullable, ...postRefines]
          : [
              ...afterNullable.slice(0, afterAnnotationIdx),
              ...postRefines,
              ...afterNullable.slice(afterAnnotationIdx),
            ]),
      ];
    } else {
      const allRefines = [...preRefines, ...postRefines];
      nextFunctions =
        firstAnnotationIdx === -1
          ? [...target.functions, ...allRefines]
          : [
              ...target.functions.slice(0, firstAnnotationIdx),
              ...allRefines,
              ...target.functions.slice(firstAnnotationIdx),
            ];
    }
    const updated: ZodValidationSchemaDefinition = {
      functions: nextFunctions,
      consts: [...target.consts, ...part.consts],
    };
    if (partClosed || explicitlyClosedDefinitions.has(target)) {
      explicitlyClosedDefinitions.add(updated);
    }
    return inner.with(targetIdx, updated);
  });

// The object that accepts and returns the same values as an `allOf` without the
// `strict` option. Undefined if there is none, or if the object would lose
// something that a part has, such as a refinement or a description.
const mergeOpenAllOf = (
  allOfArgs: ZodValidationSchemaDefinition[],
): ZodValidationSchemaDefinition | undefined => {
  const parts = flattenAllOf(allOfArgs);
  const isUnknown = ({ functions }: ZodValidationSchemaDefinition) =>
    functions.length === 1 && functions[0][0] === 'unknown';
  const objects = parts.filter((part) => !isUnknown(part));
  // These have no properties to merge, but keep every key.
  const keepsKeys = (part: ZodValidationSchemaDefinition) =>
    isUnknown(part) ||
    (hasFunction(part, ['looseObject', 'passthrough']) &&
      childDefinitions(part.functions[0]).length === 0);
  const shapes = objects.filter((part) => !keepsKeys(part));
  const merges = objects.every(({ functions }) =>
    functions
      .slice(1)
      .every(([fn]) => ['passthrough', 'catchall', 'nullable'].includes(fn)),
  );
  if (!merges || shapes.length === 0 || lossyAllOfMerge(shapes)) return;
  const merged = mergeAllOfObjectParts(shapes, objects.every(isNullablePart));
  if (!merged) return;

  const { properties, additional, nullable } = merged;
  const extraKeys = additional ?? (parts.some(keepsKeys) ? 'any' : undefined);
  const functions: ZodValidationSchemaDefinition['functions'] = [
    [extraKeys === 'any' ? 'looseObject' : 'object', properties],
  ];
  if (extraKeys && extraKeys !== 'any') functions.push(['catchall', extraKeys]);
  if (nullable) functions.push(['nullable', undefined]);
  const dropsNestedKeys = functions
    .flatMap(childDefinitions)
    .some((child) =>
      someEntry(child, ([fn]) =>
        ['object', 'strictObject', 'namedRef'].includes(fn),
      ),
    );
  // A part that keeps every key also keeps the keys of the objects below them.
  if (extraKeys && dropsNestedKeys) return;
  return { functions, consts: parts.flatMap(({ consts }) => consts) };
};

// Cap the Cartesian product when an `allOf` combines multiple unions, so a
// schema with many independent `anyOf`/`oneOf` groups cannot blow up. Single
// unions, even large or nested ones, distribute linearly and are not capped.
const MAX_DISTRIBUTED_ALTERNATIVES = 64;

const countDistributedAlternatives = (
  parts: ZodValidationSchemaDefinition[],
  limit = MAX_DISTRIBUTED_ALTERNATIVES,
): number => {
  let total = 1;
  for (const part of flattenAllOf(parts)) {
    if (
      part.functions.length > 0 &&
      isUnionFunction(part.functions[0][0]) &&
      mayBeObject(part)
    ) {
      const members = part.functions[0][1] as ZodValidationSchemaDefinition[];
      let branchTotal = 0;
      for (const member of members) {
        branchTotal += countDistributedAlternatives([member], limit);
        if (total * branchTotal > limit) return limit + 1;
      }
      total *= Math.max(branchTotal, 1);
      if (total > limit) return limit + 1;
    }
  }
  return total;
};

const exceedsDistributionLimit = (
  allOfArgs: ZodValidationSchemaDefinition[],
): boolean => {
  const parts = flattenAllOf(allOfArgs);
  const objectUnions = parts.filter(
    (part) =>
      part.functions.length > 0 &&
      isUnionFunction(part.functions[0][0]) &&
      mayBeObject(part),
  );
  return (
    objectUnions.length > 1 &&
    countDistributedAlternatives(objectUnions) > MAX_DISTRIBUTED_ALTERNATIVES
  );
};

// Mark a part list as carrying an explicit `additionalProperties: false`
// closure by cloning its last part into `explicitlyClosedDefinitions`.
const withExplicitClosure = (
  parts: ZodValidationSchemaDefinition[],
): ZodValidationSchemaDefinition[] => {
  const last = parts.at(-1);
  if (!last || explicitlyClosedDefinitions.has(last)) return parts;
  const copy: ZodValidationSchemaDefinition = {
    functions: [...last.functions],
    consts: [...last.consts],
  };
  explicitlyClosedDefinitions.add(copy);
  return [...parts.slice(0, -1), copy];
};

const isRefinementFunction = ([fn]: [string, unknown]): boolean =>
  fn === 'refine';

// What a part checks when the value is `null`, or undefined when it rejects it.
// A named schema is kept, as it is not known here whether it accepts `null`.
const restrictToNull = (
  part: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition | undefined => {
  if (part.functions.length === 0) return undefined;
  if (hasFunction(part, ['nullable', 'nullish'])) {
    const { after } = splitFunctionsAtNullable(part.functions);
    return {
      functions: [['null', undefined], ...after.filter(isRefinementFunction)],
      consts: [],
    };
  }
  const [[fn, args], ...rest] = part.functions;
  const refinements = rest.filter(isRefinementFunction);
  if (fn === 'allOf' || isUnionFunction(fn)) {
    const members = (args as ZodValidationSchemaDefinition[]).map(
      restrictToNull,
    );
    const accepting = members.filter((member) => member !== undefined);
    if (
      accepting.length === 0 ||
      (fn === 'allOf' && accepting.length < members.length)
    ) {
      return undefined;
    }
    // An exclusive union still has to reject `null` when several members
    // accept it.
    const separator = fn === 'allOf' || fn === 'oneOf' ? fn : 'anyOf';
    return { functions: [[separator, accepting], ...refinements], consts: [] };
  }
  const acceptsNull =
    fn === 'null' ||
    fn === 'unknown' ||
    fn === 'any' ||
    fn === 'namedRef' ||
    (fn === 'literal' && literalKey(args) === 'v:null');
  return acceptsNull
    ? { functions: [[fn, args], ...refinements], consts: [] }
    : undefined;
};

// Strict union members reject the keys that the other `allOf` parts declare,
// so `union([A, B]).and(C)` accepts nothing. Move the other parts into each
// member instead: `union([A & C, B & C])`. Null when there is no such union.
const distributeOverUnion = (
  allOfArgs: ZodValidationSchemaDefinition[],
  isZodV4: boolean,
): ZodValidationSchemaDefinition | null => {
  const allNullable = allOfArgs.length > 0 && allOfArgs.every(isNullablePart);
  const mergedDefault = mergeAllOfDefaults(allOfArgs);
  const parts = flattenAllOf(allOfArgs);
  const objectUnions = parts.filter(
    (part) =>
      part.functions.length > 0 &&
      isUnionFunction(part.functions[0][0]) &&
      mayBeObject(part),
  );
  const union = objectUnions.at(0);
  if (!union) return null;
  const rawRest = parts.filter((part) => part !== union);
  if (!rawRest.some(mayBeObject)) return null;
  if (
    objectUnions.length > 1 &&
    countDistributedAlternatives(objectUnions) > MAX_DISTRIBUTED_ALTERNATIVES
  ) {
    return null;
  }

  // When the outer union itself becomes `.nullable()`, lift any post-nullable
  // refinements from `rest` onto the outer union so `null` cannot bypass them.
  const liftedPostNullableRefines: ZodValidationSchemaDefinition['functions'] =
    [];
  const rest = allNullable
    ? rawRest.map((part) => {
        // An `allOf` with no `.nullable()` of its own accepts `null` through its
        // members, so all of its refinements run on it.
        const onNull = (
          hasFunction(part, ['nullable', 'nullish'])
            ? splitFunctionsAtNullable(part.functions).after
            : part.functions
        ).filter(isRefinementFunction);
        if (onNull.length === 0) return part;
        liftedPostNullableRefines.push(...onNull);
        const copy: ZodValidationSchemaDefinition = {
          functions: part.functions.filter((entry) => !onNull.includes(entry)),
          consts: part.consts,
        };
        if (explicitlyClosedDefinitions.has(part)) {
          explicitlyClosedDefinitions.add(copy);
        }
        return copy;
      })
    : rawRest;

  const unionClosed = explicitlyClosedDefinitions.has(union);
  const [[separator, members], ...modifiers] = union.functions;
  const { before: modBeforeNull, after: modAfterNull } =
    splitFunctionsAtNullable(modifiers);
  const alternatives = (members as ZodValidationSchemaDefinition[]).map(
    (member) => {
      const altNullable =
        !allNullable && [...rest, member].every(isNullablePart);
      // The last declaration of a property wins the merge. That is the
      // member's, unless only the other order keeps every constraint.
      const memberLast = flattenAllOf([...rest, member]);
      const memberFirst = flattenAllOf([member, ...rest]);
      const baseParts =
        lossyAllOfMerge(memberLast) && !lossyAllOfMerge(memberFirst)
          ? memberFirst
          : memberLast;
      const chosenParts = unionClosed
        ? withExplicitClosure(baseParts)
        : baseParts;
      const merged = mergeAllOfObjectParts(chosenParts, altNullable);
      // Unmerged members such as a `namedRef` or non-object keep their own
      // annotations when rendered inside `.and(...)`. Only carry annotations
      // onto the wrapper when the member is merged or flattened away.
      const memberKeepsOwnAnnotations =
        merged === null && chosenParts.includes(member);
      return {
        parts: chosenParts,
        merged,
        annotations: memberKeepsOwnAnnotations
          ? []
          : member.functions.filter(([fn]) => ANNOTATION_FUNCTIONS.has(fn)),
      };
    },
  );
  const discriminator = decodeDiscriminatorSeparator(separator);
  // Every option of a discriminated union has to stay a plain non-nullable
  // object without a default wrapper.
  const keepsDiscriminator = alternatives.every(
    ({ parts: altParts, merged }) =>
      merged !== null &&
      !merged.nullable &&
      !merged.defaultEntry &&
      (isZodV4 ||
        !altParts.some((part) => hasFunction(part, ['refine', 'renameKeys']))),
  );
  const distributedUnion: [string, unknown] = [
    discriminator && !keepsDiscriminator ? discriminator.base : separator,
    alternatives.map(({ parts: altParts, annotations }) => ({
      functions: [['allOf', altParts], ...annotations],
      consts: [],
    })),
  ];
  const refinesBeforeNull = modBeforeNull.filter(isRefinementFunction);
  const wrapperFunctions: ZodValidationSchemaDefinition['functions'] = [
    ...modAfterNull.filter(isRefinementFunction),
    ...liftedPostNullableRefines,
    ...(mergedDefault
      ? ([[mergedDefault.fn, mergedDefault.expr]] as [string, unknown][])
      : []),
    ...modifiers.filter(([fn]) => ANNOTATION_FUNCTIONS.has(fn)),
  ];
  const wrapperConsts = mergedDefault ? mergedDefault.consts : [];

  // The union's own `.nullable()` is not carried into its members. When the
  // other parts may accept `null` without all being nullable, check them on
  // `null` in an alternative of its own. It comes first, so `null` does not
  // reach the refinements of the other one, which may expect an object.
  if (!allNullable && hasFunction(union, ['nullable', 'nullish'])) {
    const nullParts = rest.map(restrictToNull);
    if (nullParts.every((part) => part !== undefined)) {
      return {
        functions: [
          [
            'anyOf',
            [
              {
                functions: [
                  [
                    'allOf',
                    [
                      { functions: [['null', undefined]], consts: [] },
                      ...nullParts,
                    ],
                  ],
                ],
                consts: [],
              },
              {
                functions: [distributedUnion, ...refinesBeforeNull],
                consts: [],
              },
            ],
          ],
          ...wrapperFunctions,
        ],
        consts: wrapperConsts,
      };
    }
  }
  return {
    functions: [
      distributedUnion,
      ...refinesBeforeNull,
      ...(allNullable
        ? ([['nullable', undefined]] as [string, unknown][])
        : []),
      ...wrapperFunctions,
    ],
    consts: wrapperConsts,
  };
};

// The object merges that strict mode renders for an `allOf`.
const strictAllOfMerges = (
  allOfArgs: ZodValidationSchemaDefinition[],
  isZodV4: boolean,
): ZodValidationSchemaDefinition[][] => {
  const flat = flattenAllOf(allOfArgs);
  if (mergeAllOfObjectParts(flat) !== null) return [flat];
  const distributed = distributeOverUnion(allOfArgs, isZodV4);
  if (distributed) {
    const mergesOf = ({
      functions: [[fn, args]],
    }: ZodValidationSchemaDefinition): ZodValidationSchemaDefinition[][] => {
      const members = args as ZodValidationSchemaDefinition[];
      return fn === 'allOf'
        ? strictAllOfMerges(members, isZodV4)
        : members.flatMap(mergesOf);
    };
    return mergesOf(distributed);
  }
  const objectParts = flat.filter(isPlainObjectPart);
  return objectParts.length >= 2 ? [objectParts] : [flat];
};

const CONST_DECLARATION = /^export const (\w+) = ([\s\S]*);$/;

// A definition without its generated names: each reference to a constant it
// declares is replaced by the constant's value, so equal schemas compare equal.
// A refinement is user data and is kept as it is.
const withoutConstNames = (
  value: unknown,
  names: ReadonlyMap<string, string> = new Map(),
): unknown => {
  if (typeof value === 'string') return names.get(value) ?? value;
  if (Array.isArray(value)) {
    return value.map((item) => withoutConstNames(item, names));
  }
  if (!isObject(value)) return value;
  // Only a definition has a constant list; a property may be named `consts`.
  const isDefinition = Array.isArray(value.functions);
  const scope = new Map(names);
  if (isDefinition && Array.isArray(value.consts)) {
    for (const declaration of value.consts as unknown[]) {
      const match =
        typeof declaration === 'string'
          ? CONST_DECLARATION.exec(declaration.trim())
          : null;
      if (match) scope.set(match[1], `=${match[2]}`);
    }
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isDefinition || key !== 'consts')
      .map(([key, item]) => [
        key,
        key === 'functions' && Array.isArray(item)
          ? (item as unknown[])
              .filter(
                (entry) =>
                  !Array.isArray(entry) ||
                  typeof entry[0] !== 'string' ||
                  !ANNOTATION_FUNCTIONS.has(entry[0]),
              )
              .map((entry: unknown) =>
                isRefinementEntry(entry)
                  ? entry
                  : withoutConstNames(entry, scope),
              )
          : withoutConstNames(item, scope),
      ]),
  );
};

// Functions that describe a value without constraining it.
const ANNOTATION_FUNCTIONS = new Set(['describe', 'meta']);

// Functions that only allow or forbid a missing or null value.
const PRESENCE_FUNCTIONS = new Set(['optional', 'nullable', 'nullish']);

const PLAIN_TYPES = new Set(['string', 'number', 'int', 'boolean']);

const QUOTED = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;

const SINGLE_QUOTED_ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  u2028: '\u2028',
  u2029: '\u2029',
};

// The text of a single-quoted literal written by `jsStringLiteralEscape`.
const unescapeSingleQuoted = (body: string): string =>
  body.replaceAll(
    /\\(u2028|u2029|[\s\S])/g,
    (_, character: string) => SINGLE_QUOTED_ESCAPES[character] ?? character,
  );

// The text of a double-quoted literal written by `JSON.stringify`.
const unescapeDoubleQuoted = (body: string): string => {
  try {
    return JSON.parse(`"${body}"`) as string;
  } catch {
    return body;
  }
};

const literalKey = (value: unknown): string => {
  if (typeof value !== 'string') return `v:${String(value)}`;
  const quoted = /^(['"])([\s\S]*)\1$/.exec(value);
  if (!quoted) return `v:${value}`;
  return quoted[1] === "'"
    ? `s:${unescapeSingleQuoted(quoted[2])}`
    : `s:${unescapeDoubleQuoted(quoted[2])}`;
};

// The values a property definition allows when it is a literal, an enum or a
// union of literals.
const literalValuesOf = (
  functions: readonly (readonly [string, unknown])[],
): string[] | undefined => {
  if (functions.length !== 1) return undefined;
  const [fn, args] = functions[0];
  if (fn === 'literal') return [literalKey(args)];
  if (fn === 'enum' && typeof args === 'string') {
    return [...args.matchAll(QUOTED)].map((match) => literalKey(match[0]));
  }
  if (fn === 'anyOf' && Array.isArray(args)) {
    const values = (args as ZodValidationSchemaDefinition[]).map((member) =>
      literalValuesOf(member.functions),
    );
    return values.every((list) => list !== undefined)
      ? values.flat()
      : undefined;
  }
  return undefined;
};

// Whether a literal key is a value of a bare zod type.
const fitsType = (type: string, key: string): boolean => {
  if (type === 'string') return key.startsWith('s:');
  if (!key.startsWith('v:')) return false;
  const text = key.slice(2);
  if (type === 'boolean') return text === 'true' || text === 'false';
  const value = Number(text);
  return (
    text !== '' &&
    Number.isFinite(value) &&
    (type !== 'int' || Number.isInteger(value))
  );
};

const hasFunction = (
  definition: ZodValidationSchemaDefinition,
  names: readonly string[],
): boolean => definition.functions.some(([fn]) => names.includes(fn));

// Whether the later definition accepts a null or missing value the earlier one
// rejects. The merge keeps the later one, so that would widen the property.
const widensPresence = (
  earlier: ZodValidationSchemaDefinition,
  later: ZodValidationSchemaDefinition,
): boolean =>
  (hasFunction(later, ['nullable', 'nullish']) &&
    !hasFunction(earlier, ['nullable', 'nullish'])) ||
  (hasFunction(later, ['optional', 'nullish']) &&
    !hasFunction(earlier, ['optional', 'nullish']));

const withoutPresence = (
  definition: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition => ({
  ...definition,
  functions: constraints(definition),
});

const constraints = (
  definition: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition['functions'] =>
  definition.functions.filter(
    ([fn]) => !ANNOTATION_FUNCTIONS.has(fn) && !PRESENCE_FUNCTIONS.has(fn),
  );

// The inline `int32` range is the format's own limit, written without a
// constant, so it does not make a definition a different kind of schema.
const isInt32Bound = ([fn, args]: readonly [string, unknown]): boolean =>
  (fn === 'min' && args === `${INT32_MIN}`) ||
  (fn === 'max' && args === `${INT32_MAX}`);

const isBoundEntry = (entry: unknown): boolean =>
  Array.isArray(entry) &&
  typeof entry[0] === 'string' &&
  isInt32Bound(entry as [string, unknown]);

const isAnnotationEntry = (entry: unknown): boolean =>
  Array.isArray(entry) && ANNOTATION_FUNCTIONS.has(String(entry[0]));

// A refinement holds user data (a predicate, its options and the values it
// captures), which is compared as it is, never read as a definition.
const isRefinementEntry = (entry: unknown): boolean =>
  Array.isArray(entry) && entry[0] === 'refine';

// A value without the inline `int32` range at any depth: array items, tuple
// members, object properties, record values and unions included.
const withoutInt32Ranges = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutInt32Ranges);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'functions' && Array.isArray(item)
        ? item
            .filter((entry) => !isBoundEntry(entry))
            .map((entry: unknown) =>
              isRefinementEntry(entry) || isAnnotationEntry(entry)
                ? entry
                : withoutInt32Ranges(entry),
            )
        : withoutInt32Ranges(item),
    ]),
  );
};

// Whether the inline `int32` range appears anywhere in a definition.
const holdsInt32Range = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(holdsInt32Range);
  if (!isObject(value)) return false;
  return Object.entries(value).some(([key, item]) =>
    key === 'functions' && Array.isArray(item)
      ? item.some(
          (entry) =>
            isBoundEntry(entry) ||
            (!isRefinementEntry(entry) &&
              !isAnnotationEntry(entry) &&
              holdsInt32Range(entry)),
        )
      : holdsInt32Range(item),
  );
};

// Whether every inline `int32` bound of `b` also sits at the same position in
// `a`. The two are already equal once the bounds are removed, so they are
// walked side by side: each `functions` list must hold b's bounds, and its
// other entries, descriptions aside, are matched one by one. Generated
// constant names and lists differ between members and are skipped.
const coversInt32Bounds = (a: unknown, b: unknown): boolean => {
  // Refinements hold no range and already compared equal.
  if (isRefinementEntry(a) && isRefinementEntry(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    // An exclusive union rejects a value that matches several branches, so a
    // bound that narrows one branch can let a value through; the branches have
    // to match exactly, bounds included (one pass, whatever the nesting).
    if (
      a.length === 2 &&
      b.length === 2 &&
      a[0] === 'oneOf' &&
      b[0] === 'oneOf'
    ) {
      return renderedForComparison(a[1]) === renderedForComparison(b[1]);
    }
    return (
      a.length === b.length &&
      a.every((item, index) => coversInt32Bounds(item, b[index]))
    );
  }
  if (!isObject(a) || !isObject(b)) return true;
  // `consts` is the constant list of a definition; a property of that name is
  // an ordinary key.
  const isDefinition = Array.isArray(b.functions);
  return Object.keys(b)
    .filter((key) => !isDefinition || key !== 'consts')
    .every((key) => {
      const left = a[key];
      const right = b[key];
      if (
        key !== 'functions' ||
        !Array.isArray(left) ||
        !Array.isArray(right)
      ) {
        return coversInt32Bounds(left, right);
      }
      const rest = (list: unknown[]): unknown[] =>
        list.filter(
          (entry) => !isBoundEntry(entry) && !isAnnotationEntry(entry),
        );
      return (
        right
          .filter(isBoundEntry)
          .every((bound) =>
            left.some(
              (entry) =>
                isBoundEntry(entry) &&
                JSON.stringify(entry) === JSON.stringify(bound),
            ),
          ) && coversInt32Bounds(rest(left), rest(right))
      );
    });
};

// A definition as it compares in an `allOf` merge: the same as on a schema
// without the format's own range, so int32 and plain integers render alike.
const comparable = (value: unknown): string =>
  renderedForComparison(withoutInt32Ranges(value));

// The earlier definition with the descriptions and metadata of the later one at
// every aligned position, as the last description wins in any other merge. The
// two are equal once bounds and annotations are dropped, so those entries line
// up one by one.
const withLaterAnnotations = (earlier: unknown, later: unknown): unknown => {
  if (isRefinementEntry(earlier)) return earlier;
  if (Array.isArray(earlier) && Array.isArray(later)) {
    return earlier.map((item, index) =>
      withLaterAnnotations(item, later[index]),
    );
  }
  if (!isObject(earlier) || !isObject(later)) return earlier;
  const isDefinition = Array.isArray(earlier.functions);
  return Object.fromEntries(
    Object.entries(earlier).map(([key, value]) => {
      const other = later[key];
      if (
        key !== 'functions' ||
        !Array.isArray(value) ||
        !Array.isArray(other)
      ) {
        return [
          key,
          isDefinition && key === 'consts'
            ? value
            : withLaterAnnotations(value, other),
        ];
      }
      const laterRest = other.filter(
        (entry) => !isBoundEntry(entry) && !isAnnotationEntry(entry),
      );
      let position = 0;
      const kept = (value as unknown[])
        .filter((entry) => !isAnnotationEntry(entry))
        .map((entry): unknown =>
          isBoundEntry(entry)
            ? entry
            : withLaterAnnotations(entry, laterRest[position++]),
        );
      return [key, [...kept, ...other.filter(isAnnotationEntry)]];
    }),
  );
};

// The definition a merge keeps for a property or rule two members declare. The
// later one wins, except that an earlier one equal to it that holds all of the
// format's range at the same positions keeps it, with the later description.
// Without the range, which only strict mode adds, the later one always wins.
const mergedDefinition = (
  earlier: ZodValidationSchemaDefinition,
  later: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition =>
  holdsInt32Range(earlier) &&
  comparable(earlier) === comparable(later) &&
  !coversInt32Bounds(later, earlier) &&
  coversInt32Bounds(earlier, later)
    ? (withLaterAnnotations(earlier, later) as ZodValidationSchemaDefinition)
    : later;

// A later literal or enum narrows the property when it allows only values of
// the earlier one and no null or missing value the earlier one rejects, which
// is what keeping the last definition does.
const isNarrowing = (
  earlier: ZodValidationSchemaDefinition,
  later: ZodValidationSchemaDefinition,
): boolean => {
  if (widensPresence(earlier, later)) return false;
  // The same schema made required, or a key that is forbidden altogether.
  if (
    later.functions[0]?.[0] === 'never' ||
    (comparable(withoutPresence(earlier)) ===
      comparable(withoutPresence(later)) &&
      coversInt32Bounds(withoutPresence(later), withoutPresence(earlier)))
  ) {
    return true;
  }
  const before = constraints(earlier).filter((entry) => !isInt32Bound(entry));
  const after = literalValuesOf(constraints(later));
  if (!after) return false;
  const allowed = literalValuesOf(before);
  if (allowed) return after.every((value) => allowed.includes(value));
  return (
    before.length === 1 &&
    PLAIN_TYPES.has(before[0][0]) &&
    after.every((value) => fitsType(before[0][0], value))
  );
};

// An enum or const next to the int32 range has to fit it; a definition with
// no literals or no range always does.
const fitsInt32Range = (
  earlier: ZodValidationSchemaDefinition,
  later: ZodValidationSchemaDefinition,
): boolean => {
  const all = constraints(earlier);
  if (!all.some((entry) => isInt32Bound(entry))) return true;
  const values = literalValuesOf(constraints(later));
  return (
    !values ||
    values.every((value) => {
      const number = Number(value.slice(2));
      return (
        !value.startsWith('v:') || (number >= INT32_MIN && number <= INT32_MAX)
      );
    })
  );
};

// Object keys in a fixed order, so shapes that declare the same properties in
// another order compare equal. Arrays keep their order.
const withSortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withSortedKeys);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, withSortedKeys(value[key])]),
  );
};

// A refinement is a function, which JSON drops; its source takes part so
// definitions that differ only in a predicate do not compare equal. A bigint it
// captures, which JSON cannot write, is compared by its digits. Each of the
// three is tagged with its type, so none can match a value of another type.
const renderedForComparison = (value: unknown): string =>
  JSON.stringify(
    withSortedKeys(withoutConstNames(value)),
    (_key, item: unknown) => {
      if (typeof item === 'string') return `s:${item}`;
      if (typeof item === 'function') return `f:${item.toString()}`;
      if (typeof item === 'bigint') return `b:${item.toString()}`;
      return item;
    },
  );

// The definition without the functions that only describe it or let the key
// be missing, as an extra-key rule never applies to a missing key. `nullish`
// keeps its `null` and drops only the missing key.
const withoutOptional = (
  definition: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition => ({
  ...definition,
  functions: definition.functions
    .filter(([fn]) => fn !== 'optional' && !ANNOTATION_FUNCTIONS.has(fn))
    .map((entry): (typeof definition.functions)[number] =>
      entry[0] === 'nullish' ? ['nullable', undefined] : entry,
    ),
});

// Why merging an `allOf` of objects into one object would loosen it, if it
// would. The merge keeps one definition per property, so a property declared
// differently by two parts loses all but the last definition. `closed` says
// that a member sets `additionalProperties: false`.
const lossyAllOfMerge = (
  allOfArgs: ZodValidationSchemaDefinition[],
  closed = false,
  allowOpenParts = false,
): string | undefined => {
  const parts = flattenAllOf(allOfArgs);
  if (
    mergeAllOfObjectParts(parts, undefined, undefined, allowOpenParts) === null
  )
    return undefined;
  const seen = new Map<
    string,
    { rendered: string; definition: ZodValidationSchemaDefinition }
  >();
  // Every member's definition per property, checked once the merge is known.
  const declared = new Map<string, ZodValidationSchemaDefinition[]>();
  const shapes: {
    keys: Set<string>;
    args: Record<string, ZodValidationSchemaDefinition>;
    catchall?: ZodValidationSchemaDefinition;
  }[] = [];
  for (const part of parts) {
    if (allowOpenParts && isAbsorbedOpenPart(part)) continue;
    const { functions } = part;
    const [, objectArgs] = functions[0];
    const args = isObject(objectArgs)
      ? (objectArgs as Record<string, ZodValidationSchemaDefinition>)
      : {};
    const catchall = functions.find(([fn]) => fn === 'catchall');
    shapes.push({
      keys: new Set(Object.keys(args)),
      args,
      catchall: catchall?.[1] as ZodValidationSchemaDefinition | undefined,
    });
    for (const [key, definition] of Object.entries(args)) {
      const rendered = comparable(definition);
      const previous = seen.get(key);
      if (
        previous !== undefined &&
        previous.rendered !== rendered &&
        !(
          isNarrowing(previous.definition, definition) &&
          fitsInt32Range(previous.definition, definition)
        )
      ) {
        return `Property \`${key}\` is declared differently by several \`allOf\` members, and merging them keeps only the last one.`;
      }
      declared.set(key, [...(declared.get(key) ?? []), definition]);
      // What a later member is compared with is what the merge keeps.
      seen.set(key, {
        rendered,
        definition:
          previous === undefined
            ? definition
            : mergedDefinition(previous.definition, definition),
      });
    }
  }
  // The merge keeps one definition per property, so every member's range has
  // to be in it; strict mode refuses a merge that would lose one.
  for (const [key, definitions] of declared) {
    const final = seen.get(key)?.definition;
    if (
      final !== undefined &&
      definitions.some(
        (definition) =>
          comparable(definition) === comparable(final) &&
          !coversInt32Bounds(final, definition),
      )
    ) {
      return `Property \`${key}\` has the int32 range in different places in several \`allOf\` members, and merging them keeps only one.`;
    }
  }
  // The merge keeps one rule for extra keys: open if any member is open,
  // otherwise the last `additionalProperties` schema. Members that set
  // different rules lose all but that one. A closed member is not counted:
  // with the `strict` option every plain member renders closed too, so the
  // rendered parts cannot tell an explicit `additionalProperties: false` from
  // a member that says nothing.
  const extraKeyRules = new Set(
    parts.flatMap(({ functions }): string[] => {
      const [fn, objectArgs] = functions[0];
      if (!isObject(objectArgs) || Object.keys(objectArgs).length === 0) {
        return [];
      }
      if (
        fn === 'looseObject' ||
        functions.some(([f]) => f === 'passthrough')
      ) {
        return ['any'];
      }
      const catchall = functions.find(([f]) => f === 'catchall');
      return catchall ? [comparable(catchall[1])] : [];
    }),
  );
  // Rules that are the same apart from the range, with the range in different
  // places, would lose one of them.
  let keptRule: ZodValidationSchemaDefinition | undefined;
  const rules: ZodValidationSchemaDefinition[] = [];
  for (const { catchall } of shapes) {
    if (!catchall) continue;
    rules.push(catchall);
    keptRule =
      keptRule === undefined ? catchall : mergedDefinition(keptRule, catchall);
  }
  const finalRule = keptRule;
  if (
    finalRule !== undefined &&
    rules.some(
      (rule) =>
        comparable(rule) === comparable(finalRule) &&
        !coversInt32Bounds(finalRule, rule),
    )
  ) {
    return 'Several `allOf` members declare different `additionalProperties`, and merging them keeps only one.';
  }
  if (extraKeyRules.size > 1) {
    return 'Several `allOf` members declare different `additionalProperties`, and merging them keeps only one.';
  }
  if (closed && extraKeyRules.size > 0) {
    return 'An `allOf` member with `additionalProperties: false` is merged with one that allows extra keys, so the merge allows them.';
  }
  // A member's `additionalProperties` schema also applies to the properties
  // other members declare, which the merged object checks only once.
  for (const shape of shapes) {
    if (!shape.catchall) continue;
    const rule = withoutOptional(shape.catchall);
    for (const other of shapes) {
      for (const [key, definition] of Object.entries(other.args)) {
        if (shape.keys.has(key)) continue;
        const declared = withoutOptional(definition);
        // The merged object checks the property once, so a range the rule has
        // but the kept declaration lacks would be dropped for it.
        const kept = withoutOptional(seen.get(key)?.definition ?? definition);
        if (
          (comparable(declared) !== comparable(rule) &&
            !isNarrowing(rule, declared)) ||
          !fitsInt32Range(rule, kept) ||
          (comparable(kept) === comparable(rule) &&
            !coversInt32Bounds(kept, rule))
        ) {
          return `The \`additionalProperties\` of an \`allOf\` member also applies to \`${key}\`, which another member declares differently, and the merge does not check it.`;
        }
      }
    }
  }
  return undefined;
};

const PARAMS_MODIFIER_VALIDATORS = new Set([
  'optional',
  'nullable',
  'nullish',
  'default',
  'prefault',
  'describe',
  'refine',
  'transform',
  // Nullary / degenerate validators — either no params arg accepted in zod v3
  // (e.g. .unknown(), .any(), .never(), .null(), .undefined(), .void()) or no
  // meaningful error to attach (unknown/any accept everything).
  'unknown',
  'any',
  'never',
  'null',
  'undefined',
  'void',
]);

// Validators whose single argument is already a params-shaped options object
// (e.g. `z.iso.datetime({ offset, precision })`). For these, the injected
// params must merge into the existing object rather than be appended as a
// second argument.
const PARAMS_MERGE_INTO_OPTIONS_VALIDATORS = new Set([
  'datetime',
  'time',
  'iso.datetime',
  'iso.time',
  // Zod v3 `.ip({ version })`
  'ip',
]);

export interface ZodMetaArgs {
  id?: string;
  title?: string;
  description?: string;
  deprecated?: boolean;
  /** The code of the default. */
  default?: string;
}

// The object literal for a `.meta(...)` call, built explicitly rather than via
// `stringify` so the strings are JS-escaped and the key order is stable: id,
// title, description, deprecated. Every key is optional. A schema name (`id`)
// is only available for top-level component schemas, while a `oneOf` const
// branch carries member metadata and no name. Returns undefined when nothing
// is left to emit, so the caller can skip the call entirely.
const buildMetaArgs = (args: ZodMetaArgs): string | undefined => {
  const parts: string[] = [];
  if (args.id !== undefined) {
    parts.push(`id: '${jsStringLiteralEscape(args.id)}'`);
  }
  if (args.title !== undefined) {
    parts.push(`title: '${jsStringLiteralEscape(args.title)}'`);
  }
  if (args.description !== undefined) {
    parts.push(`description: '${jsStringLiteralEscape(args.description)}'`);
  }
  if (args.deprecated) {
    parts.push('deprecated: true');
  }
  if (args.default !== undefined) {
    parts.push(`default: ${args.default}`);
  }
  return parts.length > 0 ? `{ ${parts.join(', ')} }` : undefined;
};

/**
 * Collect imports referenced by refinements anywhere in this schema tree.
 * Keep the result separate from `consts`, since imports belong in the module's
 * import section and must be deduplicated across schemas in the same file.
 */
const collectRefinementImports = (
  definition: ZodValidationSchemaDefinition,
): GeneratorImport[] => {
  const imports: GeneratorImport[] = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      if (
        value.length === 2 &&
        value[0] === 'refine' &&
        Array.isArray(value[1])
      ) {
        for (const refinement of value[1] as BoundRefinement[]) {
          imports.push(...getRefinementImports(refinement));
        }
        return;
      }
      for (const item of value) visit(item);
      return;
    }

    for (const item of Object.values(value)) visit(item);
  };
  visit(definition);
  return imports;
};

/** Merge by local identifier and reject imports that would create invalid JS. */
export const mergeRefinementImports = (
  imports: readonly GeneratorImport[],
): GeneratorImport[] => {
  const byLocal = new Map<string, GeneratorImport>();
  for (const item of imports) {
    const local = item.alias ?? item.name;
    const previous = byLocal.get(local);
    if (previous) {
      if (
        previous.importPath !== item.importPath ||
        previous.name !== item.name ||
        previous.default !== item.default ||
        previous.namespaceImport !== item.namespaceImport
      ) {
        throw new TypeError(`Conflicting callable imports for ${local}`);
      }
      continue;
    }
    byLocal.set(local, item);
  }
  return [...byLocal.values()];
};

export const parseZodValidationSchemaDefinition = (
  input: ZodValidationSchemaDefinition,
  context: ContextSpec,
  coerceTypes: boolean | ZodCoerceType[] = false,
  strict: boolean,
  isZodV4: boolean,
  preprocess?: GeneratorMutator,
  paramsInjection?: ZodParamsInjection,
  variant: ZodVariantOption = 'classic',
  exactOptional = false,
  // Whether the installed Zod has `zod.xor` (`supportsZodXor`). Resolved once
  // by the caller next to `isZodV4` rather than per parse.
  hasZodXor = false,
  componentBrand?: string,
  step?: DecodeStep,
): {
  zod: string;
  consts: string;
  usedRefs: Set<string>;
  imports: GeneratorImport[];
} => {
  if (input.functions.length === 0) {
    return { zod: '', consts: '', usedRefs: new Set(), imports: [] };
  }

  if (componentBrand) {
    const functions = [...input.functions];
    const wrapperIndex = functions.findIndex(([fn]) =>
      ['nullable', 'nullish', 'optional', 'meta', 'describe'].includes(fn),
    );
    functions.splice(wrapperIndex < 0 ? functions.length : wrapperIndex, 0, [
      'componentBrand',
      componentBrand,
    ]);
    input = { ...input, functions };
  }

  let consts = '';
  // Shorter tuple alternatives reuse validators from the same prefix.
  const appendedConsts = new Set<string>();
  const usedRefs = new Set<string>();
  // Whether the current schema is a part that `splitDecodingAllOf` made.
  let isPart = step === 'open' || step === 'part';
  const renderNamedRef = (ref: NamedRefArgs) => {
    const { name, circularRef, required = [], input } = ref;
    const render = context.circularRefs?.render;
    if (render && circularRef) {
      const step = isPart ? toPartStep(ref) : ref.step;
      return render(circularRef, required, input, step);
    }
    usedRefs.add(name);
    return `__REF_${name}__`;
  };
  const imports = mergeRefinementImports(collectRefinementImports(input));

  // Deduplicated per declaration, as merged `allOf` parts and their combined
  // default list the same constants in different groups.
  const appendConsts = (declarations: readonly string[]) => {
    const fresh = declarations.filter((declaration) => {
      if (declaration.trim() === '') return true;
      if (appendedConsts.has(declaration)) return false;
      appendedConsts.add(declaration);
      return true;
    });
    if (fresh.every((declaration) => declaration.trim() === '')) return;
    const chunk = fresh.join('\n');

    if (
      consts.length > 0 &&
      !consts.endsWith('\n') &&
      !chunk.startsWith('\n')
    ) {
      consts += '\n';
    }

    consts += chunk;
  };

  const formatFunctionArgs = (value: unknown): string => {
    if (value === undefined) return '';
    if (value === null) return 'null';
    if (isString(value)) return value;
    if (Array.isArray(value)) {
      return value.map((item) => formatFunctionArgs(item)).join(', ');
    }
    if (isObject(value)) {
      return stringify(value) ?? '';
    }
    if (isNumber(value) || isBoolean(value)) return `${value}`;
    return '';
  };

  const buildParamsArg = (
    fn: string,
    fieldPath: readonly string[],
  ): string | undefined => {
    if (!paramsInjection) return undefined;
    if (PARAMS_MODIFIER_VALIDATORS.has(fn)) return undefined;
    const ctx: ZodParamsContext = {
      operationId: paramsInjection.operationId,
      location: paramsInjection.location,
      schemaName: paramsInjection.schemaName,
      fieldPath: [...fieldPath],
      validator: fn,
    };
    return `${paramsInjection.mutator.name}(${JSON.stringify(ctx)})`;
  };

  const shouldCoerce = (fn: string) =>
    coerceTypes &&
    (Array.isArray(coerceTypes)
      ? coerceTypes.includes(fn as ZodCoerceType)
      : COERCIBLE_TYPES.has(fn));
  // `date` also names Zod 3's `zod.string().date()` check, which follows the
  // string it validates; only a `zod.date()` schema coerces.
  const coercesType = (fn: string, isBase: boolean) =>
    !!shouldCoerce(fn) && (fn !== 'date' || isZodV4 || isBase);

  // `oneOf` is an exclusive union, but `zod.xor` is opt-in: non-strict object
  // branches strip unknown keys, so a subtype payload also matches its
  // supertype (`oneOf: [Pet, Dog]`) and would start failing validation.
  // `zod.xor` only exists from Zod 4.2 (`hasZodXor`).
  const useXor =
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    !!context.output?.override?.zod?.generateXor && isZodV4 && hasZodXor;

  // Coercion can make distinct branches overlap (`"42"` passes both
  // `zod.string()` and `zod.coerce.number()`), so a `oneOf` with a coerced
  // validator anywhere in a branch keeps a plain union. Mirrors the coercion
  // checks of both emitters below. A `namedRef` component is rendered
  // elsewhere, so it counts as coerced whenever coercion is enabled.
  const isCoercedFn = (fn: string): boolean =>
    fn === 'namedRef'
      ? !!coerceTypes && (!Array.isArray(coerceTypes) || coerceTypes.length > 0)
      : fn === 'int'
        ? !!shouldCoerce('number')
        : !!shouldCoerce(fn);
  const containsCoercion = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(containsCoercion);
    if (!isObject(value)) return false;
    if (Array.isArray(value.functions)) {
      return (value.functions as [string, unknown][]).some(
        ([fn, args]) => isCoercedFn(fn) || containsCoercion(args),
      );
    }
    return Object.values(value).some(containsCoercion);
  };
  const unionFn = (
    fn: string,
    members: ZodValidationSchemaDefinition[],
    fieldPath: readonly string[],
  ) => {
    if (fn !== 'oneOf' || !useXor) return 'union';
    const isCoerced = containsCoercion(members);
    if (
      !isCoerced &&
      !members.some((member) => decodesInput(member, getDefinition, true))
    ) {
      return 'xor';
    }
    reportUnsupported(
      context,
      `\`oneOf\` with a ${isCoerced ? 'coerced' : 'decoded string'} alternative is validated like \`anyOf\`, so a value that matches several alternatives is accepted.`,
      fieldPath.length > 0 ? fieldPath.join(' > ') : 'the schema root',
    );
    return 'union';
  };

  const getDefinition = context.circularRefs?.getDefinition;
  const toWire = (definition: ZodValidationSchemaDefinition) =>
    toWireDefinition(definition, {
      strict,
      mergesDefaults: (parts) => !!mergeAllOfDefaults(parts),
      closedDefinitions: explicitlyClosedDefinitions,
    });
  // Merges an intersection that decodes a value into one object, or splits it
  // into its checks and the function that decodes the result, see `jsonInput`.
  const splitDecodingAllOf = (
    allOfArgs: ZodValidationSchemaDefinition[],
    fieldPath: readonly string[],
  ) => {
    const allOf: ZodValidationSchemaDefinition = {
      functions: [['allOf', allOfArgs]],
      consts: [],
    };
    if (allOfArgs.length < 2 || !decodesInput(allOf, getDefinition)) return;
    const merged = strict ? undefined : mergeOpenAllOf(allOfArgs);
    if (merged) {
      appendConsts(merged.consts);
      return { definition: merged };
    }
    let parts = allOfArgs;
    if (strict) {
      // Strict mode merges the objects of an `allOf`, see below.
      const flat = flattenAllOf(allOfArgs);
      const objectParts = flat.filter(isPlainObjectPart);
      if (objectParts.length > 1) {
        parts = [
          { functions: [['allOf', objectParts]], consts: [] },
          ...flat.filter((part) => !isPlainObjectPart(part)),
        ];
      }
      parts = parts.map(toOpenDefinition);
    }
    const isNested = isPart;
    isPart = true;
    const rendered = parts.map((part) => {
      appendConsts(part.consts);
      if (variant === 'mini') return renderMiniDefinition(part, fieldPath).expr;
      const value = parsePropertyChain(part.functions, fieldPath);
      return `${value.startsWith('.') ? 'zod' : ''}${value}`;
    });
    isPart = isNested;
    return {
      definition: toWire(allOf),
      transform: renderDecodeAllOf(rendered),
    };
  };

  const buildCombinedArgs = (
    fn: string,
    args: unknown,
    fieldPath: readonly string[],
  ) => {
    const formattedArgs = formatFunctionArgs(args);
    const paramsArg = buildParamsArg(fn, fieldPath);
    if (
      paramsArg &&
      formattedArgs &&
      PARAMS_MERGE_INTO_OPTIONS_VALIDATORS.has(fn)
    ) {
      return `{ ...${formattedArgs}, ...${paramsArg} }`;
    }
    if (paramsArg) {
      return formattedArgs ? `${formattedArgs}, ${paramsArg}` : paramsArg;
    }
    return formattedArgs;
  };

  type MiniRendered = { expr: string; kind?: string };

  const renameMiniKeys = (
    value: MiniRendered,
    renames: PropertyRename[],
  ): MiniRendered =>
    renames.length === 0
      ? value
      : {
          expr: zodMiniCall(
            'pipe',
            `${value.expr}, ${zodMiniCall('transform', renderRenameTransform(renames))}`,
          ),
          kind: 'pipe',
        };

  const renderMiniDefinition = (
    definition: ZodValidationSchemaDefinition,
    fieldPath: readonly string[] = [],
  ): MiniRendered => {
    let current: MiniRendered | undefined;

    const requireCurrent = (fn: string) => {
      if (!current) {
        throw new Error(`Cannot render zod mini ${fn} without a base schema`);
      }
      return current;
    };

    const renderObject = (
      objectArgs: Record<string, ZodValidationSchemaDefinition>,
      objectType: string,
    ): MiniRendered => ({
      kind: 'object',
      expr: `${zodMiniCall(
        objectType,
        `{
${Object.entries(objectArgs)
  .map(([key, schema]) => {
    const rendered = renderMiniDefinition(schema, [...fieldPath, key]);
    appendConsts(schema.consts);
    const coerceArrays =
      Array.isArray(coerceTypes) &&
      coerceTypes.includes('array' as ZodCoerceType);
    let expr = rendered.expr;
    if (coerceArrays && schema.functions.some(([fn]) => fn === 'array')) {
      expr = zodMiniCall(
        'pipe',
        `${zodMiniCall('transform', '(value) => value === undefined || Array.isArray(value) ? value : [value]')}, ${expr}`,
      );
    }
    if (schema.decodeJson) {
      // A bare transform makes the key required.
      const decoded = zodMiniCall(
        'pipe',
        `${zodMiniCall('optional', zodMiniCall('transform', DECODE_JSON))}, ${expr}`,
      );
      expr =
        schema.decodeJson === 'fallback'
          ? zodMiniCall('union', `[${expr}, ${decoded}]`)
          : decoded;
    }
    return `  ${JSON.stringify(key)}: ${expr}`;
  })
  .join(',\n')}
}`,
      )}`,
    });

    // Merge an `allOf` of object schemas into one set of properties, or null
    // when a part isn't a plain object. Mirrors `mergeAllOfObjectsClassic`.
    const mergeAllOfObjectsMini = (
      allOfArgs: ZodValidationSchemaDefinition[],
      nullableOverride?: boolean,
      allowOpenParts = false,
    ): MiniRendered | null => {
      const allNullable =
        nullableOverride ??
        (allOfArgs.length > 0 && allOfArgs.every(isNullablePart));
      const defaultEntry = mergeAllOfDefaults(allOfArgs);
      const parts = flattenAllOf(allOfArgs);
      const merged = mergeAllOfObjectParts(
        parts,
        allNullable,
        defaultEntry,
        allowOpenParts,
      );
      if (!merged) return null;

      for (const partSchema of parts) {
        if (partSchema.consts.length > 0) {
          appendConsts(partSchema.consts);
        }
      }
      if (defaultEntry) {
        appendConsts(defaultEntry.consts);
      }
      const {
        properties: mergedProperties,
        additional,
        closed,
        explicitlyClosed,
        nullable: mergedNullable,
        keySchemas,
      } = merged;
      let rendered: MiniRendered;
      if (additional === 'any') {
        rendered = renderObject(mergedProperties, 'looseObject');
      } else if (additional) {
        const catchallValue = renderMiniDefinition(additional, fieldPath);
        appendConsts(additional.consts);
        rendered = {
          kind: 'object',
          expr: zodMiniCall(
            'catchall',
            `${renderObject(mergedProperties, 'object').expr}, ${catchallValue.expr}`,
          ),
        };
      } else {
        rendered = renderObject(
          mergedProperties,
          getObjectFunctionName(true, (strict || explicitlyClosed) && closed),
        );
      }
      const splitParts = parts.map((part) => {
        const { before, after } = splitFunctionsAtNullable(part.functions);
        const renameIdx = before.findIndex(([fn]) => fn === 'renameKeys');
        return {
          beforeRename: renameIdx === -1 ? before : before.slice(0, renameIdx),
          afterRename: renameIdx === -1 ? [] : before.slice(renameIdx + 1),
          after,
        };
      });
      for (const { beforeRename } of splitParts) {
        rendered = {
          ...rendered,
          expr: appendZodRefinements(
            rendered.expr,
            beforeRename,
            variant,
            isZodV4 ? 4 : 3,
          ),
        };
      }
      for (const keySchema of keySchemas) {
        appendConsts(keySchema.consts);
        const key = renderMiniDefinition(keySchema, fieldPath).expr;
        rendered = {
          kind: 'intersection',
          expr: zodMiniCall(
            'intersection',
            `${rendered.expr}, ${renderKeyCheck(key, variant, additional ? undefined : Object.keys(mergedProperties))}`,
          ),
        };
      }
      rendered = renameMiniKeys(
        rendered,
        mergePropertyRenames(parts, Object.keys(mergedProperties)),
      );
      for (const { afterRename } of splitParts) {
        rendered = {
          ...rendered,
          expr: appendZodRefinements(
            rendered.expr,
            afterRename,
            variant,
            isZodV4 ? 4 : 3,
          ),
        };
      }
      if (mergedNullable) {
        rendered = {
          ...rendered,
          expr: zodMiniCall('nullable', rendered.expr),
        };
      }
      for (const { after } of splitParts) {
        rendered = {
          ...rendered,
          expr: appendZodRefinements(
            rendered.expr,
            after,
            variant,
            isZodV4 ? 4 : 3,
          ),
        };
      }
      if (defaultEntry) {
        rendered = {
          ...rendered,
          expr: zodMiniCall(
            defaultEntry.fn === 'default' ? '_default' : defaultEntry.fn,
            `${rendered.expr}, ${defaultEntry.expr}`,
          ),
        };
      }
      return rendered;
    };

    // Render a single discriminated-union branch as a `ZodObject` (see
    // `renderDiscriminatedUnionMember` for the classic-variant counterpart).
    const renderDiscriminatedUnionMemberMini = (
      member: ZodValidationSchemaDefinition,
    ): string => {
      if (member.functions[0]?.[0] === 'allOf') {
        const merged = mergeAllOfObjectsMini(
          member.functions[0][1] as ZodValidationSchemaDefinition[],
        );
        if (merged !== null) {
          let result = appendZodRefinements(
            merged.expr,
            member.functions,
            variant,
            isZodV4 ? 4 : 3,
          );
          for (const [fn, fnArgs] of member.functions) {
            if (fn === 'describe') {
              const combinedArgs = buildCombinedArgs(fn, fnArgs, fieldPath);
              result = `${result}.check(${zodMiniCall(fn, combinedArgs)})`;
            } else if (fn === 'meta') {
              const metaArgs = buildMetaArgs(fnArgs as ZodMetaArgs);
              if (metaArgs) {
                result = `${result}.check(${zodMiniCall(fn, metaArgs)})`;
              }
            }
          }
          return result;
        }
      }
      appendConsts(member.consts);
      return renderMiniDefinition(member, fieldPath).expr;
    };

    for (let index = 0; index < definition.functions.length; index++) {
      const [fn, args = ''] = definition.functions[index];

      if (fn === 'componentBrand') {
        current = {
          expr: (current?.expr ?? '') + renderZodBrand(args as string, isZodV4),
        };
        continue;
      }

      if (fn === 'namedRef') {
        current = { expr: renderNamedRef(args as NamedRefArgs), kind: 'ref' };
        continue;
      }

      if (fn === 'fileOrString') {
        current = {
          expr: zodMiniCall(
            'union',
            `[${zodMiniCall('instanceof', args as string)}, ${zodMiniCall('string')}]`,
          ),
          kind: 'union',
        };
        continue;
      }

      if (fn === 'enumObject' || fn === 'numberEnumObject') {
        // Mini's `_enum` has no `const` type parameter, so an object literal
        // would widen to `Record<string, string | number>` and the generated
        // schema would lose its member literal types. Classic v3 already
        // appends `as const` for the same reason; mirror it here.
        current = {
          expr: zodMiniCall('enum', `${String(args)} as const`),
          kind: 'enum',
        };
        continue;
      }

      if (fn === 'allOf') {
        const allOfArgs = args as ZodValidationSchemaDefinition[];
        const flatParts = flattenAllOf(allOfArgs);
        const hasOpenPart = flatParts.some(
          (part) =>
            isAbsorbedOpenPart(part) ||
            part.functions[0]?.[0] === 'looseObject' ||
            part.functions.some(([name]) => name === 'passthrough'),
        );
        const renameMerge =
          hasRenamedKeys(flatParts) &&
          (strict || (hasOpenPart && !lossyAllOfMerge(flatParts, false, true)));
        const merged =
          strict || renameMerge
            ? mergeAllOfObjectsMini(allOfArgs, undefined, renameMerge)
            : null;

        if (merged !== null) {
          current = merged;
          continue;
        }

        const distributed = strict
          ? distributeOverUnion(allOfArgs, isZodV4)
          : null;
        if (distributed) {
          appendConsts(distributed.consts);
          current = renderMiniDefinition(distributed, fieldPath);
          continue;
        }

        const split = splitDecodingAllOf(allOfArgs, fieldPath);
        if (split) {
          current = renderMiniDefinition(split.definition, fieldPath);
          if (split.transform) {
            current = {
              expr: zodMiniCall(
                'pipe',
                `${current.expr}, ${zodMiniCall('transform', split.transform)}`,
              ),
              kind: 'pipe',
            };
          }
          continue;
        }

        if (strict) {
          const allNullable =
            allOfArgs.length > 0 && allOfArgs.every(isNullablePart);
          const flat = flattenAllOf(allOfArgs);
          const objectParts = flat.filter(isPlainObjectPart);
          if (objectParts.length >= 2) {
            const mergedObjects = mergeAllOfObjectsMini(
              objectParts,
              allNullable || objectParts.every(isNullablePart),
            );
            if (mergedObjects !== null) {
              let emittedMerged = false;
              const renderedParts: string[] = [];
              for (const part of flat) {
                if (isPlainObjectPart(part)) {
                  if (!emittedMerged) {
                    renderedParts.push(mergedObjects.expr);
                    emittedMerged = true;
                  }
                  continue;
                }
                appendConsts(part.consts);
                renderedParts.push(renderMiniDefinition(part, fieldPath).expr);
              }
              current = {
                expr: renderedParts.reduce((acc, value) =>
                  acc ? zodMiniCall('intersection', `${acc}, ${value}`) : value,
                ),
                kind: 'intersection',
              };
              continue;
            }
          }
        }

        const rendered = allOfArgs.map((partSchema) => {
          appendConsts(partSchema.consts);
          return renderMiniDefinition(partSchema, fieldPath).expr;
        });
        if (rendered.length === 0) {
          current = { expr: '' };
          continue;
        }
        current = {
          expr: rendered.reduce((acc, value) =>
            acc ? zodMiniCall('intersection', `${acc}, ${value}`) : value,
          ),
          kind: 'intersection',
        };
        continue;
      }

      const discriminator = decodeDiscriminatorSeparator(fn);
      if (discriminator || fn === 'oneOf' || fn === 'anyOf') {
        const unionArgs = args as ZodValidationSchemaDefinition[];
        if (unionArgs.length === 1) {
          appendConsts(unionArgs[0].consts);
          current = renderMiniDefinition(unionArgs[0], fieldPath);
          continue;
        }
        if (discriminator) {
          current = {
            expr: zodMiniCall(
              'discriminatedUnion',
              `'${jsStringEscape(discriminator.property)}', [${unionArgs
                .map((arg) => renderDiscriminatedUnionMemberMini(arg))
                .join(',')}]`,
            ),
            kind: 'union',
          };
          continue;
        }
        current = {
          expr: zodMiniCall(
            unionFn(fn, unionArgs, fieldPath),
            `[${unionArgs
              .map((arg) => {
                appendConsts(arg.consts);
                return renderMiniDefinition(arg, fieldPath).expr;
              })
              .join(',')}]`,
          ),
          kind: 'union',
        };
        continue;
      }

      if (fn === 'additionalProperties') {
        const additionalPropertiesArgs = args as ZodValidationSchemaDefinition;
        let keyExpr = zodMiniCall('string');
        if (additionalPropertiesArgs.propertyNames) {
          const key = renderMiniDefinition(
            additionalPropertiesArgs.propertyNames,
            fieldPath,
          );
          appendConsts(additionalPropertiesArgs.propertyNames.consts);
          keyExpr = key.expr;
        }
        const rendered = renderMiniDefinition(
          additionalPropertiesArgs,
          fieldPath,
        );
        if (Array.isArray(additionalPropertiesArgs.consts)) {
          appendConsts(additionalPropertiesArgs.consts);
        }
        current = {
          expr: zodMiniCall('record', `${keyExpr}, ${rendered.expr}`),
          kind: 'object',
        };
        continue;
      }

      if (isObjectFunction(fn, args) || fn === 'looseObject') {
        const objectType =
          fn === 'looseObject'
            ? 'looseObject'
            : getObjectFunctionName(true, strict && fn !== 'openObject');
        current = renderObject(
          args as Record<string, ZodValidationSchemaDefinition>,
          objectType,
        );
        continue;
      }

      if (fn === 'passthrough' || fn === 'strict') {
        continue;
      }

      if (fn === 'catchall') {
        const catchallArgs = args as ZodValidationSchemaDefinition;
        const rendered = renderMiniDefinition(catchallArgs, fieldPath);
        if (Array.isArray(catchallArgs.consts)) {
          appendConsts(catchallArgs.consts);
        }
        current = {
          expr: zodMiniCall(
            'catchall',
            `${requireCurrent(fn).expr}, ${rendered.expr}`,
          ),
          kind: 'object',
        };
        continue;
      }

      if (fn === 'renameKeys') {
        current = renameMiniKeys(requireCurrent(fn), args as PropertyRename[]);
        continue;
      }

      if (fn === 'refine') {
        const value = requireCurrent(fn);
        current = {
          ...value,
          expr: renderZodRefine(args, variant, isZodV4 ? 4 : 3, value.expr),
        };
        continue;
      }

      if (fn === 'array') {
        const arrayArgs = args as ZodValidationSchemaDefinition;
        const rendered = renderMiniDefinition(arrayArgs, fieldPath);
        if (isString(arrayArgs.consts)) {
          appendConsts([arrayArgs.consts]);
        } else if (Array.isArray(arrayArgs.consts)) {
          appendConsts(arrayArgs.consts);
        }
        current = { expr: zodMiniCall('array', rendered.expr), kind: 'array' };
        continue;
      }

      if (fn === 'tuple') {
        const tupleItems = (args as ZodValidationSchemaDefinition[])
          .map((x) => {
            const rendered = renderMiniDefinition(x, fieldPath);
            appendConsts(x.consts);
            return rendered.expr;
          })
          .join(',\n');
        const next = definition.functions[index + 1];
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        if (next?.[0] === 'rest') {
          const restDefinition = next[1] as ZodValidationSchemaDefinition;
          const rest = renderMiniDefinition(restDefinition, fieldPath).expr;
          appendConsts(restDefinition.consts);
          current = {
            expr: zodMiniCall('tuple', `[${tupleItems}], ${rest}`),
            kind: 'tuple',
          };
          index++;
        } else {
          current = {
            expr: zodMiniCall('tuple', `[${tupleItems}]`),
            kind: 'tuple',
          };
        }
        continue;
      }

      if (fn === 'codec') {
        current = { expr: args as string, kind: fn };
        continue;
      }

      if (fn === 'decode') {
        const transform = renderDecode(args as DecodeArgs, isPart);
        const { check } = args as DecodeArgs;
        const pipe = zodMiniCall(
          'pipe',
          `${requireCurrent(fn).expr}, ${zodMiniCall('transform', transform)}`,
        );
        current = {
          expr: check ? `${pipe}.check(${zodMiniCall('refine', check)})` : pipe,
          kind: 'pipe',
        };
        continue;
      }

      const combinedArgs = buildCombinedArgs(fn, args, fieldPath);

      if (fn === 'transform') {
        const value = requireCurrent(fn);
        current = {
          expr: zodMiniCall(
            'pipe',
            `${value.expr}, ${zodMiniCall(fn, combinedArgs)}`,
          ),
          kind: 'pipe',
        };
        continue;
      }

      if (fn === 'int' && shouldCoerce('number')) {
        const numberArgs = buildCombinedArgs('number', undefined, fieldPath);
        current = {
          expr: zodMiniCall(
            'pipe',
            `${zodMiniCoerceCall('number', numberArgs)}, ${zodMiniCall('int', combinedArgs)}`,
          ),
          kind: 'number',
        };
        continue;
      }

      if (fn === 'optional' || fn === 'nullable' || fn === 'nullish') {
        const value = requireCurrent(fn);
        const exact = exactOptional && isZodV4;
        if (exact && fn === 'nullish') {
          current = {
            expr: zodMiniCall(
              'exactOptional',
              zodMiniCall('nullable', value.expr),
            ),
            kind: value.kind,
          };
          continue;
        }
        const miniFn = exact && fn === 'optional' ? 'exactOptional' : fn;
        current = { expr: zodMiniCall(miniFn, value.expr), kind: value.kind };
        continue;
      }

      if (fn === 'default' || fn === 'prefault') {
        const value = requireCurrent(fn);
        current = {
          expr: zodMiniCall(
            fn === 'default' ? '_default' : fn,
            `${value.expr}, ${combinedArgs}`,
          ),
          kind: value.kind,
        };
        continue;
      }

      // Mini has no `.meta()` method, so registry metadata rides in as a
      // check. The argument goes through the same builder as the classic path,
      // so both variants emit the same keys in the same order.
      if (fn === 'meta') {
        const value = requireCurrent(fn);
        const metaArgs = buildMetaArgs(args as ZodMetaArgs);
        if (metaArgs) {
          current = {
            expr: `${value.expr}.check(${zodMiniCall(fn, metaArgs)})`,
            kind: value.kind,
          };
        }
        continue;
      }

      if (fn === 'describe') {
        const value = requireCurrent(fn);
        current = {
          expr: `${value.expr}.check(${zodMiniCall(fn, combinedArgs)})`,
          kind: value.kind,
        };
        continue;
      }

      if (
        fn === 'min' ||
        fn === 'max' ||
        fn === 'gt' ||
        fn === 'lt' ||
        fn === 'multipleOf' ||
        fn === 'regex' ||
        fn === 'length'
      ) {
        const value = requireCurrent(fn);
        const checkName =
          fn === 'min'
            ? value.kind === 'number'
              ? 'gte'
              : 'minLength'
            : fn === 'max'
              ? value.kind === 'number'
                ? 'lte'
                : 'maxLength'
              : fn;
        current = {
          expr: `${value.expr}.check(${zodMiniCall(checkName, combinedArgs)})`,
          kind: value.kind,
        };
        continue;
      }

      if (coercesType(fn, current === undefined)) {
        current = {
          expr: zodMiniCoerceCall(fn, combinedArgs),
          kind: fn,
        };
        continue;
      }

      current = {
        expr: zodMiniCall(fn, combinedArgs),
        kind:
          fn === 'int'
            ? 'number'
            : fn === 'enum' || fn === 'literal' || fn === 'stringFormat'
              ? 'string'
              : fn.split('.')[0],
      };
    }

    return current ?? { expr: '' };
  };

  // Merge an `allOf` of object schemas into a single `zod.object({...})`.
  // Returns null when a part isn't a plain object (so the caller can fall back
  // to `.and()`). Used both for strict-mode object merging and to turn an
  // inheritance branch of a discriminated union into a valid object option.
  function mergeAllOfObjectsClassic(
    allOfArgs: ZodValidationSchemaDefinition[],
    fieldPath: readonly string[],
    nullableOverride?: boolean,
    allowOpenParts = false,
  ): string | null {
    // Zod v3 renders a strict object as `object(...).strict()`, so the object
    // constructor is still the first function of each part.
    const allNullable =
      nullableOverride ??
      (allOfArgs.length > 0 && allOfArgs.every(isNullablePart));
    const defaultEntry = mergeAllOfDefaults(allOfArgs);
    const parts = flattenAllOf(allOfArgs);
    const merged = mergeAllOfObjectParts(
      parts,
      allNullable,
      defaultEntry,
      allowOpenParts,
    );
    if (!merged) return null;

    for (const partSchema of parts) {
      appendConsts(partSchema.consts);
    }
    if (defaultEntry) {
      appendConsts(defaultEntry.consts);
    }

    const {
      properties: mergedProperties,
      additional,
      closed,
      explicitlyClosed,
      nullable: mergedNullable,
      keySchemas,
    } = merged;
    const objectType =
      additional === 'any' && isZodV4
        ? 'looseObject'
        : additional
          ? 'object'
          : getObjectFunctionName(
              isZodV4,
              (strict || explicitlyClosed) && closed,
            );
    const coerceArrays =
      Array.isArray(coerceTypes) &&
      coerceTypes.includes('array' as ZodCoerceType);
    const mergedObjectString = `zod.${objectType}({
${Object.entries(mergedProperties)
  .map(([key, schema]) => {
    const value = parsePropertyChain(schema.functions, [...fieldPath, key]);
    appendConsts(schema.consts);
    let fieldZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
    if (coerceArrays && schema.functions.some(([fn]) => fn === 'array')) {
      fieldZod = `zod.preprocess((value) => value === undefined || Array.isArray(value) ? value : [value], ${fieldZod})`;
    }
    if (schema.decodeJson) {
      const decoded = `zod.preprocess(${DECODE_JSON}, ${fieldZod})`;
      fieldZod =
        schema.decodeJson === 'fallback'
          ? `zod.union([${fieldZod}, ${decoded}])`
          : decoded;
    }
    return `  ${JSON.stringify(key)}: ${fieldZod}`;
  })
  .join(',\n')}
})`;

    // Open objects keep undeclared keys; otherwise apply strict only once for
    // Zod v3 (v4 uses strictObject above).
    let objectString = mergedObjectString;
    if (additional === 'any') {
      if (!isZodV4) objectString += '.passthrough()';
    } else if (additional) {
      objectString += parseProperty(['catchall', additional], fieldPath);
    } else if ((strict || explicitlyClosed) && !isZodV4) {
      objectString += '.strict()';
    }
    const splitParts = parts.map((part) => {
      const { before, after } = splitFunctionsAtNullable(part.functions);
      const renameIdx = before.findIndex(([fn]) => fn === 'renameKeys');
      return {
        beforeRename: renameIdx === -1 ? before : before.slice(0, renameIdx),
        afterRename: renameIdx === -1 ? [] : before.slice(renameIdx + 1),
        after,
      };
    });
    for (const { beforeRename } of splitParts) {
      objectString = appendZodRefinements(
        objectString,
        beforeRename,
        variant,
        isZodV4 ? 4 : 3,
      );
    }
    for (const keySchema of keySchemas) {
      appendConsts(keySchema.consts);
      const key = parsePropertyChain(keySchema.functions, fieldPath);
      objectString += `.and(${renderKeyCheck(
        `${key.startsWith('.') ? 'zod' : ''}${key}`,
        variant,
        additional ? undefined : Object.keys(mergedProperties),
      )})`;
    }
    const renames = mergePropertyRenames(parts, Object.keys(mergedProperties));
    if (renames.length > 0) {
      objectString += `.transform(${renderRenameTransform(renames)})`;
    }
    for (const { afterRename } of splitParts) {
      objectString = appendZodRefinements(
        objectString,
        afterRename,
        variant,
        isZodV4 ? 4 : 3,
      );
    }
    if (mergedNullable) {
      objectString += '.nullable()';
    }
    for (const { after } of splitParts) {
      objectString = appendZodRefinements(
        objectString,
        after,
        variant,
        isZodV4 ? 4 : 3,
      );
    }
    if (defaultEntry) {
      objectString += defaultEntry.isUnparsed
        ? renderZod3UnparsedDefault(defaultEntry.expr)
        : `.${defaultEntry.fn}(${defaultEntry.expr})`;
    }
    return objectString;
  }

  // Render a single discriminated-union branch as a `ZodObject`. `allOf`
  // (inheritance) branches are merged into one object; every other branch is a
  // plain object or a `$ref` identifier and renders as-is. Generation only
  // marks the union as discriminated when all branches satisfy this, so the
  // fallback here should not trigger in practice.
  const renderDiscriminatedUnionMember = (
    member: ZodValidationSchemaDefinition,
    fieldPath: readonly string[],
  ): string => {
    if (member.functions[0]?.[0] === 'allOf') {
      const merged = mergeAllOfObjectsClassic(
        member.functions[0][1] as ZodValidationSchemaDefinition[],
        fieldPath,
      );
      if (merged !== null) {
        let result = appendZodRefinements(
          merged,
          member.functions,
          variant,
          isZodV4 ? 4 : 3,
        );
        for (const entry of member.functions) {
          if (ANNOTATION_FUNCTIONS.has(entry[0])) {
            result += parseProperty(entry, fieldPath);
          }
        }
        return result;
      }
    }
    appendConsts(member.consts);
    const value = parsePropertyChain(member.functions, fieldPath);
    return `${value.startsWith('.') ? 'zod' : ''}${value}`;
  };

  const parseProperty = (
    property: readonly [string, unknown],
    fieldPath: readonly string[] = [],
    isBase = false,
  ): string => {
    const [fn, args = ''] = property;

    if (unparsedDefaults.has(property)) {
      return renderZod3UnparsedDefault(args as string);
    }

    if (fn === 'componentBrand') {
      return renderZodBrand(args as string, isZodV4);
    }

    if (fn === 'namedRef') {
      return renderNamedRef(args as NamedRefArgs);
    }

    if (fn === 'enumObject' || fn === 'numberEnumObject') {
      const enumObjectImplementation = args as string;
      return isZodV4
        ? `.enum(${enumObjectImplementation})`
        : `.nativeEnum(${enumObjectImplementation} as const)`;
    }

    // `.meta({ id?, title?, description?, deprecated? })`, registry metadata
    // for zod v4. `id` names a top-level component schema; a `oneOf` const
    // branch has no name and carries only member metadata.
    if (fn === 'meta') {
      const metaArgs = buildMetaArgs(args as ZodMetaArgs);
      return metaArgs ? `.meta(${metaArgs})` : '';
    }

    if (fn === 'refine') {
      // Refinements need the complete schema expression for contextual typing.
      // They are handled by parsePropertyChain, never as detached suffixes.
      throw new TypeError('Cannot render refinement without its schema');
    }

    // formatType codec: emit bare reference instead of zod.xxx() chain
    if (fn === 'codec') {
      return args as string;
    }

    // File | string for text contentMediaType/encoding (user can pass string, runtime wraps in Blob)
    if (fn === 'fileOrString') {
      return `zod.instanceof(${args as string}).or(zod.string())`;
    }

    if (fn === 'allOf') {
      const allOfArgs = args as ZodValidationSchemaDefinition[];
      const flatParts = flattenAllOf(allOfArgs);
      const hasOpenPart = flatParts.some(
        (part) =>
          isAbsorbedOpenPart(part) ||
          part.functions[0]?.[0] === 'looseObject' ||
          part.functions.some(([name]) => name === 'passthrough'),
      );
      const renameMerge =
        hasRenamedKeys(flatParts) &&
        (strict || (hasOpenPart && !lossyAllOfMerge(flatParts, false, true)));
      // In strict mode (or when renaming keys across a non-lossy `allOf`), merge
      // object parts into one object so strict checks and key renames apply once.
      if (strict || renameMerge) {
        const merged = mergeAllOfObjectsClassic(
          allOfArgs,
          fieldPath,
          undefined,
          renameMerge,
        );
        if (merged !== null) {
          return merged;
        }
      }
      if (strict) {
        const distributed = distributeOverUnion(allOfArgs, isZodV4);
        if (distributed) {
          appendConsts(distributed.consts);
          return parsePropertyChain(distributed.functions, fieldPath);
        }
      }

      const split = splitDecodingAllOf(allOfArgs, fieldPath);
      if (split) {
        const value = parsePropertyChain(split.definition.functions, fieldPath);
        return split.transform
          ? `${value}.transform(${split.transform})`
          : value;
      }

      if (strict) {
        const allNullable =
          allOfArgs.length > 0 && allOfArgs.every(isNullablePart);
        const flat = flattenAllOf(allOfArgs);
        const objectParts = flat.filter(isPlainObjectPart);
        if (objectParts.length >= 2) {
          const mergedObjects = mergeAllOfObjectsClassic(
            objectParts,
            fieldPath,
            allNullable || objectParts.every(isNullablePart),
          );
          if (mergedObjects !== null) {
            let emittedMerged = false;
            const renderedParts: string[] = [];
            for (const part of flat) {
              if (isPlainObjectPart(part)) {
                if (!emittedMerged) {
                  renderedParts.push(mergedObjects);
                  emittedMerged = true;
                }
                continue;
              }
              appendConsts(part.consts);
              const value = parsePropertyChain(part.functions, fieldPath);
              renderedParts.push(
                `${value.startsWith('.') ? 'zod' : ''}${value}`,
              );
            }
            return renderedParts.reduce((acc, value) => `${acc}.and(${value})`);
          }
        }
      }

      // Fallback to original .and() approach for non-object or non-strict cases
      let acc = '';
      for (const partSchema of allOfArgs) {
        const value = parsePropertyChain(partSchema.functions, fieldPath);
        const valueWithZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;

        if (partSchema.consts.length > 0) {
          appendConsts(partSchema.consts);
        }

        if (acc.length === 0) {
          acc = valueWithZod;
        } else {
          acc += `.and(${valueWithZod})`;
        }
      }

      return acc;
    }
    const discriminator = decodeDiscriminatorSeparator(fn);
    if (discriminator || fn === 'oneOf' || fn === 'anyOf') {
      const unionArgs = args as ZodValidationSchemaDefinition[];
      // Can't use zod.union() with a single item
      if (unionArgs.length === 1) {
        appendConsts(unionArgs[0].consts);
        return parsePropertyChain(unionArgs[0].functions, fieldPath);
      }

      if (discriminator) {
        const members = unionArgs.map((member) =>
          renderDiscriminatedUnionMember(member, fieldPath),
        );
        return `.discriminatedUnion('${jsStringEscape(discriminator.property)}', [${members.join(',')}])`;
      }

      const union = unionArgs.map(
        ({
          functions,
          consts: argConsts,
        }: {
          functions: [string, unknown][];
          consts: string[];
        }) => {
          const value = parsePropertyChain(functions, fieldPath);
          const valueWithZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
          // consts are missing here
          appendConsts(argConsts);
          return valueWithZod;
        },
      );

      return `.${unionFn(fn, unionArgs, fieldPath)}([${union.join(',')}])`;
    }

    if (fn === 'additionalProperties') {
      const additionalPropertiesArgs = args as ZodValidationSchemaDefinition;
      let keyWithZod = 'zod.string()';
      if (additionalPropertiesArgs.propertyNames) {
        const key = parsePropertyChain(
          additionalPropertiesArgs.propertyNames.functions,
          fieldPath,
        );
        keyWithZod = `${key.startsWith('.') ? 'zod' : ''}${key}`;
        if (Array.isArray(additionalPropertiesArgs.propertyNames.consts)) {
          appendConsts(additionalPropertiesArgs.propertyNames.consts);
        }
      }
      const value = parsePropertyChain(
        additionalPropertiesArgs.functions,
        fieldPath,
      );
      const valueWithZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
      if (Array.isArray(additionalPropertiesArgs.consts)) {
        appendConsts(additionalPropertiesArgs.consts);
      }
      return `zod.record(${keyWithZod}, ${valueWithZod})`;
    }

    if (fn === 'catchall') {
      const catchallArgs = args as ZodValidationSchemaDefinition;
      const value = parsePropertyChain(catchallArgs.functions, fieldPath);
      if (Array.isArray(catchallArgs.consts)) {
        appendConsts(catchallArgs.consts);
      }
      return `.catchall(${value.startsWith('.') ? 'zod' : ''}${value})`;
    }

    if (isObjectFunction(fn, args) || fn === 'looseObject') {
      const objectArgs = args as Record<string, ZodValidationSchemaDefinition>;
      const objectType =
        fn === 'looseObject'
          ? isZodV4
            ? 'looseObject'
            : 'object'
          : getObjectFunctionName(isZodV4, strict && fn !== 'openObject');

      const parsedObject = `zod.${objectType}({
${Object.entries(objectArgs)
  .map(([key, schema]) => {
    const value = parsePropertyChain(schema.functions, [...fieldPath, key]);
    appendConsts(schema.consts);
    let fieldZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
    // Opt-in via `coerce.<location>: ['array', ...]`: a server framework (e.g.
    // Hono) delivers a single repeated-key value as a scalar, not a 1-element
    // array, so `?t=a` would fail z.array(...). Wrap so both `?t=a` and
    // `?t=a&t=b` parse. Undefined passes through so an outer `.optional()`/
    // `.default()` still applies. Already-arrays are left untouched (no-op for
    // JSON-body arrays).
    const coerceArrays =
      Array.isArray(coerceTypes) &&
      coerceTypes.includes('array' as ZodCoerceType);
    if (coerceArrays && schema.functions.some(([fn]) => fn === 'array')) {
      fieldZod = `zod.preprocess((value) => value === undefined || Array.isArray(value) ? value : [value], ${fieldZod})`;
    }
    if (schema.decodeJson) {
      const decoded = `zod.preprocess(${DECODE_JSON}, ${fieldZod})`;
      fieldZod =
        schema.decodeJson === 'fallback'
          ? `zod.union([${fieldZod}, ${decoded}])`
          : decoded;
    }
    return `  ${JSON.stringify(key)}: ${fieldZod}`;
  })
  .join(',\n')}
})`;

      if (fn === 'looseObject' && !isZodV4) {
        return `${parsedObject}.passthrough()`;
      }

      return parsedObject;
    }

    if (fn === 'decode') {
      const { check } = args as DecodeArgs;
      return `.transform(${renderDecode(args as DecodeArgs, isPart)})${check ? `.refine(${check})` : ''}`;
    }

    if (fn === 'passthrough') {
      return '.passthrough()';
    }

    if (fn === 'renameKeys') {
      return `.transform(${renderRenameTransform(args as PropertyRename[])})`;
    }

    if (fn === 'array') {
      const arrayArgs = args as ZodValidationSchemaDefinition;
      const value = parsePropertyChain(arrayArgs.functions, fieldPath);
      if (isString(arrayArgs.consts)) {
        appendConsts([arrayArgs.consts]);
      } else if (Array.isArray(arrayArgs.consts)) {
        appendConsts(arrayArgs.consts);
      }
      return `.array(${value.startsWith('.') ? 'zod' : ''}${value})`;
    }

    if (fn === 'strict' && !isZodV4) {
      return '.strict()';
    }

    if (fn === 'tuple') {
      return `zod.tuple([${(args as ZodValidationSchemaDefinition[])
        .map((x) => {
          const value = parsePropertyChain(x.functions, fieldPath);
          // Tuple-item consts (e.g. min/max on prefixItems, #3983) must be
          // emitted just like `array` does above, or the generated code
          // references undeclared constants.
          if (Array.isArray(x.consts)) {
            appendConsts(x.consts);
          }
          return `${value.startsWith('.') ? 'zod' : ''}${value}`;
        })
        .join(',\n')}])`;
    }
    if (fn === 'rest') {
      const restArgs = args as ZodValidationSchemaDefinition;
      const restValue = parsePropertyChain(restArgs.functions, fieldPath);
      if (Array.isArray(restArgs.consts)) {
        appendConsts(restArgs.consts);
      }
      return `.rest(${restValue.startsWith('.') ? 'zod' : ''}${restValue})`;
    }
    const formattedArgs = formatFunctionArgs(args);
    const paramsArg = buildParamsArg(fn, fieldPath);
    let combinedArgs: string;
    if (
      paramsArg &&
      formattedArgs &&
      PARAMS_MERGE_INTO_OPTIONS_VALIDATORS.has(fn)
    ) {
      combinedArgs = `{ ...${formattedArgs}, ...${paramsArg} }`;
    } else if (paramsArg) {
      combinedArgs = formattedArgs
        ? `${formattedArgs}, ${paramsArg}`
        : paramsArg;
    } else {
      combinedArgs = formattedArgs;
    }

    if (fn === 'int') {
      const numberArgs = buildCombinedArgs('number', undefined, fieldPath);
      if (shouldCoerce('number')) {
        return `.coerce.number(${numberArgs}).int(${combinedArgs})`;
      }
      if (!isZodV4) {
        return `.number(${numberArgs}).int(${combinedArgs})`;
      }
    }

    if (coercesType(fn, isBase)) {
      assertZodMethodName(fn);
      return `.coerce.${fn}(${combinedArgs})`;
    }

    // `.exactOptional()` (zod v4 only) narrows an optional property to `{ x?: T }`
    // for `exactOptionalPropertyTypes` consumers. Zod v3 has no such method, so
    // the flag no-ops there and a plain `.optional()` is emitted. A nullish
    // property becomes `{ x?: T | null }`.
    if (exactOptional && isZodV4 && fn === 'optional') {
      return '.exactOptional()';
    }
    if (exactOptional && isZodV4 && fn === 'nullish') {
      return '.nullable().exactOptional()';
    }

    assertZodMethodName(fn);

    return `.${fn}(${combinedArgs})`;
  };

  // Render refinements with the schema they extend. Passing an expression to
  // renderZodRefine scopes captured bindings outside the Zod call, so the
  // predicate and options callbacks retain TypeScript contextual typing.
  // Rendering each function separately and joining with `.join('')` instead
  // would route refinements through the legacy, untyped tuple serializer.
  const parsePropertyChain = (
    functions: ReadonlyArray<readonly [string, unknown]>,
    fieldPath: readonly string[] = [],
  ): string => {
    let expression = '';
    for (const property of functions) {
      if (property[0] === 'refine') {
        expression = renderZodRefine(
          property[1],
          variant,
          isZodV4 ? 4 : 3,
          `${expression.startsWith('.') ? 'zod' : ''}${expression}`,
        );
      } else {
        expression += parseProperty(property, fieldPath, expression === '');
      }
    }
    return expression;
  };

  if (step === 'open' || step === 'openWire') input = toOpenDefinition(input);
  if (isWireStep(step)) input = toWire(input);
  appendConsts(input.consts);

  if (variant === 'mini') {
    const rendered = renderMiniDefinition(input);
    const value = preprocess
      ? zodMiniCall(
          'pipe',
          `${zodMiniCall('transform', preprocess.name)}, ${rendered.expr}`,
        )
      : rendered.expr;
    if (consts.includes(',export')) {
      consts = consts.replaceAll(',export', '\nexport');
    }
    return { zod: value, consts, usedRefs, imports };
  }

  const schema = parsePropertyChain(input.functions);
  const value = preprocess
    ? `.preprocess(${preprocess.name}, ${schema.startsWith('.') ? 'zod' : ''}${schema})`
    : schema;

  const zod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
  // Some export consts includes `,` as prefix, adding replace to remove those
  if (consts.includes(',export')) {
    consts = consts.replaceAll(',export', '\nexport');
  }
  return { zod, consts, usedRefs, imports };
};

const logResolveError = (message: string) => logger.verbose(message);

const dereferenceOptions: DereferenceOptions = {
  dynamicRefs: true,
  mergeArrayTargets: true,
  onResolveError: logResolveError,
};

// Names the schema being expanded in the paths that `unsupported: 'error'`
// reports. The expansion is synchronous, so one slot is enough.
let expandingPath = 'schema';

const refPath = (ref: string, parents: readonly string[]): string =>
  [expandingPath, ...parents, ref].join(' > ');

// A cut ref is validated as unknown, which the default mode accepts without
// a word. The expansion cache is keyed by the options object, so error mode
// has its own: expansions cached by a default run would skip the callbacks.
const strictDereferenceOptions: DereferenceOptions = {
  ...dereferenceOptions,
  onCircularRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `Circular $ref "${ref}" is validated as unknown.`,
      refPath(ref, parents),
    );
  },
  onUnresolvedRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `Unresolvable $ref "${ref}" is validated as unknown.`,
      refPath(ref, parents),
    );
  },
  onUnresolvedDynamicRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `$dynamicRef "${ref}" is validated as unknown.`,
      refPath(ref, parents),
    );
  },
};

// The hono and mcp clients write no component constants to refer to, so their
// schemas are always inlined.
const writesComponents = ({ output }: ContextSpec): boolean =>
  output.client !== OutputClient.HONO && output.client !== OutputClient.MCP;

const usesReusableSchemas = (context: ContextSpec): boolean =>
  context.output.override.zod.generateReusableSchemas &&
  writesComponents(context);

// Without reusable schemas a cycle is cut wherever it is inlined, which
// turning them on avoids, so the error says so.
const inlineDereferenceOptions: DereferenceOptions = {
  ...strictDereferenceOptions,
  onCircularRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `Circular $ref "${ref}" is validated as unknown.`,
      refPath(ref, parents),
      'Set `override.zod.generateReusableSchemas` to keep the cycle.',
    );
  },
};

const withCircularRefs = (options: DereferenceOptions): DereferenceOptions => ({
  ...options,
  keepExtendingAnchor: true,
  replaceRef: keepCircularRef,
  isVerbatimKey: (key) =>
    isCircularRefKey(key) || (options.isVerbatimKey?.(key) ?? false),
});
const circularDereferenceOptions = withCircularRefs(dereferenceOptions);
const strictCircularDereferenceOptions = withCircularRefs(
  strictDereferenceOptions,
);

/**
 * Attempts to resolve a `$ref` to its target schema. Returns `undefined`
 * instead of throwing when the ref cannot be found (e.g. external refs
 * not yet bundled). Logs a verbose warning on failure to aid debugging.
 */
const tryResolveRefSchema = ($ref: string, context: ContextSpec) =>
  coreTryResolveRefSchema($ref, context, logResolveError);

const CHAINABLE_SIBLINGS = new Set(['default', 'description']);
const isChainable = (key: string) => CHAINABLE_SIBLINGS.has(key);

/**
 * Resolves the component a named reference points to, as it is generated: an
 * alias is followed while it only refers to another component, and keywords
 * next to its `$ref`, such as a `const`, are kept.
 */
const resolveNamedSchema = (
  sourceRef: string,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject | undefined => {
  const seen = new Set<string>();
  let ref = sourceRef;
  while (!seen.has(ref)) {
    seen.add(ref);
    const schema =
      context.spec.components?.schemas?.[getRefInfo(ref, context).originalName];
    if (!isObject(schema)) return;
    const { $ref, ...siblings } = schema as OpenApiReferenceObject;
    if (
      !isString($ref) ||
      !isComponentSchemaRef($ref) ||
      !Object.keys(siblings).every((key) => isChainable(key))
    ) {
      return dereference(schema, context, undefined, { quiet: true });
    }
    ref = $ref;
  }
};

/**
 * Recursively inlines all `$ref` and `$dynamicRef` references in an OpenAPI
 * schema tree, producing a fully-resolved schema suitable for Zod code generation.
 *
 * Tracks visited `$ref` paths via `context.parents` to break circular
 * references (returning `{}` for cycles). With `context.circularRefs`, a
 * component that is part of a cycle is left in place, see `keepCircularRef`.
 *
 * `$dynamicRef` is resolved using the dynamic scope attached to `context`:
 *  1. Look up the anchor name in `context.dynamicScope`.
 *  2. If not found, fall back to scanning `components.schemas` for a schema
 *     that declares `$dynamicAnchor` with the same name.
 *  3. If resolved to a concrete schema, inline it (same as `$ref`).
 *  4. If unresolved, external, or a generic parameter → return `{}`.
 *
 * The result may share nested objects between calls, so treat it as read-only.
 */
export const dereference = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  path?: string,
  { quiet = false }: { quiet?: boolean } = {},
): OpenApiNonBooleanSchemaObject => {
  if (quiet || !isUnsupportedError(context)) {
    return coreDereference(
      schema,
      context,
      context.circularRefs ? circularDereferenceOptions : dereferenceOptions,
    );
  }
  expandingPath = path ?? 'schema';
  if (context.circularRefs) {
    return coreDereference(schema, context, strictCircularDereferenceOptions);
  }
  return coreDereference(
    schema,
    context,
    writesComponents(context) && !usesReusableSchemas(context)
      ? inlineDereferenceOptions
      : strictDereferenceOptions,
  );
};

/**
 * Rewrites the items of a multipart array that are files, also as members of a
 * `oneOf` or `anyOf`, so that the array is generated like any other one.
 * Returns `undefined` when no item is a file.
 *
 * `original` is `items` before its references were resolved. Members that are
 * not files are taken from there.
 */
const toFileItems = (
  items: OpenApiSchemaObject,
  original: unknown,
  contentType: string | undefined,
  context: ContextSpec,
  path: string,
): OpenApiNonBooleanSchemaObject | undefined => {
  if (typeof items !== 'object') return undefined;
  const { override } = context.output;
  // What the type generator does not type as a file, whatever its media type.
  // The generic path already makes a `format: binary` item a Blob.
  if (
    resolveZodType(items) === 'never' ||
    items.const !== undefined ||
    items.format === 'binary' ||
    isDateFormatType(items.format, override) ||
    getCustomFormatType(items, override)
  ) {
    return undefined;
  }

  const unionKey = items.oneOf ? 'oneOf' : items.anyOf ? 'anyOf' : undefined;
  if (unionKey) {
    const originalMembers = isObject(original) ? original[unionKey] : undefined;
    const members = items[unionKey] as OpenApiSchemaObject[];
    const originals = Array.isArray(originalMembers)
      ? (originalMembers as OpenApiSchemaObject[])
      : members;
    const files = members.map((member, index) =>
      toFileItems(
        member,
        originals[index],
        contentType,
        context,
        joinPath(path, `${unionKey}[${index}]`),
      ),
    );
    if (!files.some(Boolean)) return undefined;
    reportIgnoredKeywords(items, context, path);
    const { [unionKey]: _, ...siblings } = items;
    // A text member becomes a union, which hides that the members of a `oneOf`
    // are exclusive. Where they are, `anyOf` accepts the same values.
    const isExclusive =
      unionKey === 'oneOf' &&
      areExclusive(
        members.map((member) =>
          typeof member === 'object' ? member : undefined,
        ),
      );
    return {
      ...siblings,
      [isExclusive ? 'anyOf' : unionKey]: files.map(
        (file, index) => file ?? originals[index],
      ),
    };
  }

  const fileType = getFormDataFieldFileType(items, contentType);
  if (!fileType) return undefined;
  // The rewrite drops or moves the keywords, so report them where they are.
  reportIgnoredKeywords(items, context, path);
  const file: OpenApiNonBooleanSchemaObject = {
    type: 'string',
    contentMediaType: 'application/octet-stream',
  };
  if (fileType === 'binary') {
    return {
      ...file,
      ...(isSchemaNullable(items) && { type: ['string', 'null'] }),
      ...(items.description && { description: items.description }),
    };
  }
  // The keywords of a text item constrain the string, not the file.
  const { contentMediaType: _, ...text } = items;
  // The client makes a text file of a string.
  return context.jsonInput ? text : { anyOf: [file, text] };
};

// Whether items from `toFileItems` are files only, so that no default fits.
const isFileOnly = (items: OpenApiSchemaObject): boolean => {
  if (typeof items !== 'object') return false;
  const members = (items.oneOf ?? items.anyOf) as
    | OpenApiSchemaObject[]
    | undefined;
  return members
    ? members.every((member) => isFileOnly(member))
    : items.format === 'binary' ||
        isOctetStreamContentType(items.contentMediaType);
};

/**
 * Generate zod schema for form-data request body.
 * Handles file type detection for top-level properties based on encoding.contentType
 * and contentMediaType. Mirrors type gen's resolveFormDataRootObject.
 */
export const generateFormDataZodSchema = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  name: string,
  strict: boolean,
  isZodV4: boolean,
  encoding?: Record<string, { contentType?: string }>,
  useReusableSchemas?: boolean,
  schemaExtension?: SchemaExtension,
  constNameRegistry?: Record<string, number>,
): ZodValidationSchemaDefinition => {
  if (typeof schema !== 'object') {
    return generateZodValidationSchemaDefinition(
      schema,
      context,
      name,
      strict,
      isZodV4,
      {
        required: true,
        useReusableSchemas,
        constNameRegistry,
        schemaExtension,
      },
    );
  }

  const formContext: ContextSpec = context.jsonInput
    ? { ...context, jsonInput: 'form', formEncoding: encoding }
    : context;

  // Precompute file type overrides for top-level properties only
  const propertyOverrides: Record<string, ZodValidationSchemaDefinition> = {};
  // Array properties whose items are files, with the items made explicit.
  const fileArrays: Record<string, OpenApiSchemaObject> = {};

  if (schema.properties) {
    for (const key of Object.keys(schema.properties)) {
      const propSchema = schema.properties[key];
      const resolvedPropSchema = propSchema
        ? dereference(
            propSchema as OpenApiSchemaObject | OpenApiReferenceObject,
            context,
            joinPath(name, key),
            // Only read for its file type; the property reports itself.
            { quiet: true },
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
        const fileFunctions: [string, unknown][] =
          fileType === 'binary'
            ? getBlobFunctions(getPropertyContext(formContext))
            : // The client makes a text file of a string.
              [
                context.jsonInput
                  ? ['string', undefined]
                  : ['fileOrString', getGlobalTypeNames(context).blob],
              ];
        if (!isRequired && isNullable) {
          fileFunctions.push(['nullish', undefined]);
        } else if (isNullable) {
          fileFunctions.push(['nullable', undefined]);
        } else if (!isRequired) {
          fileFunctions.push(['optional', undefined]);
        }
        propertyOverrides[key] = { functions: fileFunctions, consts: [] };
      } else if (
        resolvedPropSchema?.items &&
        resolveZodType(resolvedPropSchema) === 'array'
      ) {
        const itemsPath = joinPath(joinPath(name, key), 'items');
        const resolvedItems = dereference(
          resolvedPropSchema.items as
            | OpenApiSchemaObject
            | OpenApiReferenceObject,
          context,
          itemsPath,
          { quiet: true },
        );
        const fileItems = toFileItems(
          resolvedItems,
          resolvedPropSchema.items,
          encoding?.[key]?.contentType,
          context,
          itemsPath,
        );
        if (fileItems) {
          // Only the items change, so the array keeps its bounds, default,
          // metadata and nullability.
          const fileArray = { ...resolvedPropSchema, items: fileItems };
          // A filled default has strings, which are not files. It is dropped,
          // like the default of a single file.
          if (isFilledDefault(fileArray.default) && isFileOnly(fileItems)) {
            delete fileArray.default;
          }
          fileArrays[key] = fileArray;
        }
      }
    }
  }

  // Delegate to generic handler with file type overrides
  return generateZodValidationSchemaDefinition(
    Object.keys(fileArrays).length > 0
      ? {
          ...schema,
          properties: { ...schema.properties, ...fileArrays },
        }
      : schema,
    formContext,
    name,
    strict,
    isZodV4,
    {
      required: true,
      propertyOverrides:
        Object.keys(propertyOverrides).length > 0
          ? propertyOverrides
          : undefined,
      useReusableSchemas,
      schemaExtension,
      constNameRegistry,
    },
  );
};

/**
 * Parse a request body or response into a zod validation schema definition.
 *
 * Selects the relevant content type — JSON (and `+json` vendor types),
 * `multipart/form-data`, or `application/x-www-form-urlencoded`, plus
 * `text/plain` for responses — and generates the matching schema, handling
 * array roots. The url-encoded string-contract rationale lives where the flag
 * is derived (see `isFormUrlEncoded` below).
 */
/**
 * Resolves one level of `$ref`, keeping keywords declared next to it (e.g.
 * `maxItems`) on top of the target, as `dereference` does, while leaving
 * nested refs untouched.
 */
const resolveShallow = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiSchemaObject => {
  const { $ref: _, ...siblings } = schema as Record<string, unknown>;
  const target = resolveRef<OpenApiSchemaObject>(
    schema as OpenApiReferenceObject,
    context,
  ).schema;
  return typeof target === 'boolean'
    ? target
    : ({ ...target, ...siblings } as OpenApiSchemaObject);
};

const parseBodyAndResponse = ({
  data,
  context,
  name,
  strict,
  generate,
  isZodV4,
  parseType,
  useReusableSchemas,
  schemaExtension,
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
  isZodV4: boolean;
  parseType: 'body' | 'response';
  useReusableSchemas?: boolean;
  schemaExtension?: SchemaExtension;
}): {
  input: ZodValidationSchemaDefinition;
  isArray: boolean;
  rules?: {
    min?: number;
    max?: number;
  };
  urlEncoded?: boolean;
  /** The declared media type that `input` describes, if there are others. */
  mixedMediaType?: string;
} => {
  if (!data || !generate) {
    return {
      input: { functions: [], consts: [] },
      isArray: false,
    };
  }

  const resolvedRef = resolveRef(data, context).schema as
    | OpenApiResponseObject
    | OpenApiRequestBodyObject;

  // Only handle JSON, form-data and form-urlencoded here; other content types
  // (e.g., application/octet-stream) are skipped - unclear if this is correct
  // behavior for root-level binary/text bodies. The one exception is text/plain
  // responses, which are handled separately below (as a plain string schema).
  const contentEntries = Object.entries(resolvedRef.content ?? {});

  const jsonContent = contentEntries.find(
    isMediaType(
      // application/json
      // application/geo+json
      // application/ld+json
      // application/manifest+json
      // application/vnd.api+json (and other valid vendor subtypes)
      String.raw`^application\/([^/;]+\+)?json$`,
    ),
  );
  const formDataContent = contentEntries.find(
    isMediaType(String.raw`^multipart\/form-data$`),
  );
  // form-urlencoded bodies are plain objects serialized via URLSearchParams, so
  // they validate like JSON (no file fields) — emit a regular object schema.
  const formUrlEncodedContent = contentEntries.find(
    isMediaType(String.raw`^application\/x-www-form-urlencoded$`),
  );
  const [contentType, mediaType, declaredType] = jsonContent
    ? (['application/json', jsonContent[1], jsonContent[0]] as const)
    : formDataContent
      ? ([
          'multipart/form-data',
          formDataContent[1],
          formDataContent[0],
        ] as const)
      : formUrlEncodedContent
        ? ([
            'application/x-www-form-urlencoded',
            formUrlEncodedContent[1],
            formUrlEncodedContent[0],
          ] as const)
        : [undefined, undefined, undefined];
  const ifMixed = (declared: string | undefined) =>
    contentEntries.length > 1 ? declared : undefined;

  // url-encoded bodies serialize via URLSearchParams (strings only); the flag is
  // threaded into the generator so binary fields stay `string` at any depth.
  const isFormUrlEncoded = contentType === 'application/x-www-form-urlencoded';

  const schema = mediaType?.schema;

  if (!schema) {
    if (parseType === 'response') {
      const textPlainContent = contentEntries.find(
        isMediaType(String.raw`^text\/plain$`),
      );
      if (textPlainContent) {
        return {
          input: { functions: [['string', undefined]], consts: [] },
          isArray: false,
          mixedMediaType: ifMixed(textPlainContent[0]),
        };
      }
    }

    return {
      input: { functions: [], consts: [] },
      isArray: false,
    };
  }

  const encoding = mediaType.encoding;
  // Reusable schemas emit nested $refs by name, so only the top level
  // (`items` and the bounds below) is read here. Resolve one level instead of
  // inlining the whole tree, which grows exponentially on specs with widely
  // shared refs (e.g. Stripe runs out of memory).
  const resolvedJsonSchema = useReusableSchemas
    ? toObjectSchema(
        typeof schema === 'boolean' ? schema : resolveShallow(schema, context),
      )
    : dereference(schema, context, name);
  const directionalFlag = parseType === 'body' ? 'readOnly' : 'writeOnly';
  const isFormData = contentType === 'multipart/form-data';

  const hasPrefixItems =
    Array.isArray(resolvedJsonSchema.prefixItems) &&
    resolvedJsonSchema.prefixItems.length > 0;
  const type = hasPrefixItems ? resolveZodType(resolvedJsonSchema) : undefined;
  // A type union can generate a tuple for its array member.
  const generatesTuple =
    type === 'tuple' ||
    (typeof type === 'object' && type.multiType.includes('array'));
  // Composition currently renders its members without the sibling tuple.
  const hasComposition =
    resolvedJsonSchema.allOf ||
    resolvedJsonSchema.oneOf ||
    resolvedJsonSchema.anyOf;
  if (resolvedJsonSchema.items && (!generatesTuple || hasComposition)) {
    // Only the items and the bounds are rendered from the array itself.
    reportIgnoredKeywords(resolvedJsonSchema, context, name);
    // The root array renders only its items and bounds.
    const rootDropped = [
      ...(hasPrefixItems ? ['prefixItems'] : []),
      'enum',
      'const',
      'allOf',
      'oneOf',
      'anyOf',
      'format',
    ].filter(
      (key) =>
        (resolvedJsonSchema as Record<string, unknown>)[key] !== undefined,
    );
    if (
      (Array.isArray(resolvedJsonSchema.type) &&
        resolvedJsonSchema.type.includes('null')) ||
      (resolvedJsonSchema as { nullable?: unknown }).nullable === true
    ) {
      rootDropped.push('null');
    }
    if (rootDropped.length > 0) {
      reportUnsupported(
        context,
        `${rootDropped.map((key) => `\`${key}\``).join(', ')} on an array at the root of a body or response is not validated.`,
        name,
      );
    }
    // These reach `renderArrayWithBounds` and are emitted as bare expressions
    // (`.min(${min})`), so they get the same finite-number assertion the scalar
    // constraint block applies — nothing upstream validates them.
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

    // With useReusableSchemas the items keep their $refs for named-ref
    // emission, e.g. Pets = array of {$ref: Pet} emits Pet, not Pet inlined.
    const rawItems: OpenApiSchemaObject | OpenApiReferenceObject =
      resolvedJsonSchema.items;

    return {
      input: generateZodValidationSchemaDefinition(
        removeDirectionalProperties(rawItems, directionalFlag),
        isFormData && context.jsonInput
          ? getItemContext({ ...context, jsonInput: 'form' }, rawItems)
          : context,
        name,
        strict,
        isZodV4,
        {
          required: true,
          path: joinPath(name, 'items'),
          useReusableSchemas,
          schemaExtension,
          urlEncoded: isFormUrlEncoded,
        },
      ),
      isArray: true,
      urlEncoded: isFormUrlEncoded,
      mixedMediaType: ifMixed(declaredType),
      rules: {
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
      },
    };
  }

  // When useReusableSchemas is on, pass the original schema (possibly a $ref)
  // directly to generateZodValidationSchemaDefinition so that component schema
  // references are emitted as named identifiers instead of being inlined.
  const effectiveSchema: OpenApiSchemaObject | OpenApiReferenceObject =
    removeDirectionalProperties(
      useReusableSchemas ? (schema as OpenApiSchemaObject) : resolvedJsonSchema,
      directionalFlag,
    );

  return {
    input: isFormData
      ? generateFormDataZodSchema(
          effectiveSchema,
          context,
          name,
          strict,
          isZodV4,
          encoding,
          useReusableSchemas,
          schemaExtension,
        )
      : generateZodValidationSchemaDefinition(
          effectiveSchema,
          context,
          name,
          strict,
          isZodV4,
          {
            required: true,
            useReusableSchemas,
            schemaExtension,
            urlEncoded: isFormUrlEncoded,
          },
        ),
    isArray: false,
    urlEncoded: isFormUrlEncoded,
    mixedMediaType: ifMixed(declaredType),
  };
};

const isMediaType =
  (pattern: string) =>
  ([contentType]: [string, object]): boolean =>
    new RegExp(pattern).test(contentType.split(';')[0].trim().toLowerCase());

const getSingleResponse = (
  responses:
    | Record<string, OpenApiResponseObject | OpenApiReferenceObject | undefined>
    | undefined,
) => {
  if (!responses) {
    return;
  }

  const otherSuccess = Object.entries(responses).find(
    ([code]) => code.startsWith('2') && code !== '204' && code !== '205',
  )?.[1];

  return (
    responses['200'] ??
    responses['2XX'] ??
    responses['2xx'] ??
    otherSuccess ??
    responses['204'] ??
    responses['205']
  );
};

// Parses the success response exactly as `generateZodRoute` does, so the
// predicates below describe the `<Operation>Response` that is actually emitted.
const parseResponseSchema = (
  {
    verb,
    pathRoute,
    override,
  }: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
) => {
  const isZodV4 = resolveIsZodV4(
    context.output.override.zod.version,
    context.output.packageJson,
  );
  const pathItem: OpenApiPathItemObject | undefined =
    context.spec.paths?.[pathRoute];

  return {
    isZodV4,
    ...parseBodyAndResponse({
      data: getSingleResponse(pathItem?.[verb]?.responses),
      context: { ...context, circularRefs: { isResponse: true } },
      name: 'response',
      strict: override.zod.strict.response,
      generate: override.zod.generate.response,
      isZodV4,
      parseType: 'response',
    }),
  };
};

/**
 * The declared media type that `<Operation>Response` describes, or `undefined`
 * when the success response declares no other one.
 */
export const getMixedResponseMediaType = (
  verbOptions: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
): string | undefined =>
  parseResponseSchema(verbOptions, context).mixedMediaType;

/** The success response is emitted as a plain `zod.object(...)`. */
export const isObjectResponseSchema = (
  verbOptions: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
): boolean => {
  // Per-status mode emits `<Operation><Status>Response` names instead.
  if (context.output.override.zod.generateEachHttpStatus) return false;

  const { input, isArray, isZodV4 } = parseResponseSchema(verbOptions, context);
  const [root, ...modifiers] = input.functions;
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (isArray || root === undefined) return false;
  // `zod.preprocess(...)` and zod v3 `.brand()` wrap the object.
  if (
    verbOptions.override.zod.preprocess?.response ||
    (verbOptions.override.zod.useBrandedTypes && !isZodV4)
  ) {
    return false;
  }

  const objectRoots = new Set(['object', 'looseObject', 'strictObject']);
  const objectModifiers = new Set(['strict', 'passthrough', 'describe']);

  return (
    objectRoots.has(root[0]) &&
    modifiers.every(([fn]) => objectModifiers.has(fn))
  );
};

/**
 * A `<Operation>Response` schema that can be converted to JSON Schema is
 * emitted for the success response.
 */
export const hasResponseSchema = (
  verbOptions: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
): boolean => {
  // Per-status mode emits `<Operation><Status>Response` names instead.
  if (context.output.override.zod.generateEachHttpStatus) return false;

  const { input, isArray, isZodV4 } = parseResponseSchema(verbOptions, context);
  // No schema is emitted as `zod.void()` / `zod.unknown()`, and `void` cannot
  // even be converted to JSON Schema.
  if (!isArray && input.functions.length === 0) return false;

  // Wherever they appear in the schema, these root types cannot be exposed as
  // JSON Schema: `allOf` (also `oneOf` with sibling properties) renders as
  // `.and()`, which becomes an `allOf` of closed objects that rejects every
  // value; `zod.date()` (`useDates`) and `zod.instanceof()` (binary bodies)
  // make the conversion throw. Only the first function is the type: a later
  // `date` is the string `.date()` format validator.
  const unsupportedTypes = new Set(['allOf', 'date', 'instanceof']);
  const seenRefs = new Set<string>();
  const containsUnsupported = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(containsUnsupported);
    if (!isObject(value)) return false;
    if (Array.isArray(value.functions)) {
      const functions = value.functions as [string, unknown][];
      if (functions[0]?.[0] === 'namedRef') {
        const { circularRef } = functions[0][1] as NamedRefArgs;
        if (!circularRef || seenRefs.has(circularRef.key)) return false;
        seenRefs.add(circularRef.key);
        const circularContext = {
          ...context,
          circularRefs: { isResponse: true },
        };
        return containsUnsupported(
          generateZodValidationSchemaDefinition(
            dereferenceCircular(circularRef, circularContext),
            circularContext,
            'response',
            verbOptions.override.zod.strict.response,
            isZodV4,
            { required: true },
          ),
        );
      }
      return (
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        (functions[0] !== undefined && unsupportedTypes.has(functions[0][0])) ||
        // A key-renaming `.transform()`, and a `formatType` transform or
        // codec, have no JSON Schema representation.
        functions.some(
          ([fn]) => fn === 'renameKeys' || fn === 'transform' || fn === 'codec',
        ) ||
        functions.some(([, args]) => containsUnsupported(args))
      );
    }
    return Object.values(value).some(containsUnsupported);
  };

  return !containsUnsupported(input);
};

/* oxlint-enable typescript/no-unsafe-assignment */

/**
 * Returns the `schema` a parameter declares when it is a direct
 * `#/components/schemas/*` `$ref`, following only parameter-level `$ref`s.
 * `resolveRef` would resolve that `$ref` too, losing the reusable schema.
 * `undefined` otherwise: any other schema is used as `resolveRef` resolved
 * it. (#4584)
 */
const getDeclaredComponentSchemaRef = (
  parameter: OpenApiParameterObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiReferenceObject | undefined => {
  let current: unknown = parameter;
  const visited = new Set<string>();
  while (isObject(current) && typeof current.$ref === 'string') {
    if (visited.has(current.$ref)) return undefined;
    visited.add(current.$ref);
    const { refPaths } = getRefInfo(current.$ref, context);
    current = refPaths ? getAtPath(context.spec, refPaths) : undefined;
  }
  const schema = isObject(current) ? current.schema : undefined;
  return isObject(schema) &&
    typeof schema.$ref === 'string' &&
    isComponentSchemaRef(schema.$ref)
    ? (schema as OpenApiReferenceObject)
    : undefined;
};

// The generated clients send every value but a string as JSON.
const DECODE_JSON = `(value) => {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }`;

export const parseParameters = ({
  data,
  context,
  operationName,
  isZodV4,
  strict,
  generate,
  useReusableSchemas,
  schemaExtension,
}: {
  data: (OpenApiParameterObject | OpenApiReferenceObject)[] | undefined;
  context: ContextSpec;
  operationName: string;
  isZodV4: boolean;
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
  useReusableSchemas?: boolean;
  schemaExtension?: SchemaExtension;
}): {
  headers: ZodValidationSchemaDefinition;
  queryParams: ZodValidationSchemaDefinition;
  params: ZodValidationSchemaDefinition;
} => {
  if (!data) {
    return {
      headers: {
        functions: [],
        consts: [],
      },
      queryParams: {
        functions: [],
        consts: [],
      },
      params: {
        functions: [],
        consts: [],
      },
    };
  }

  const initialDefinitionsByParameters: Record<
    'headers' | 'queryParams' | 'params',
    Record<string, { functions: [string, unknown][]; consts: string[] }>
  > = {
    headers: {},
    queryParams: {},
    params: {},
  };

  const constNameRegistry: Record<string, number> = {};

  const defintionsByParameters = data.reduce((acc, val) => {
    const { schema: parameter }: { schema: OpenApiParameterObject } =
      resolveRef(val, context);

    // A query parameter can declare its schema under `content` instead.
    const ownSchema =
      'schema' in parameter
        ? parameter.schema
        : parameter.in === 'query'
          ? findMediaType(parameter.content, 'application/json')?.schema
          : undefined;

    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (ownSchema === undefined || !parameter.in || !parameter.name) {
      return acc;
    }

    // `resolveRef` also resolves a component `$ref` in the parameter's
    // `schema`, which would inline it. Keep the declared `$ref` so it stays a
    // named reference.
    const declaredSchema =
      (useReusableSchemas
        ? getDeclaredComponentSchemaRef(val, context)
        : undefined) ?? ownSchema;

    const parameterSchema =
      typeof declaredSchema === 'boolean'
        ? toObjectSchema(declaredSchema)
        : declaredSchema;

    if (
      parameter.in !== 'path' &&
      parameter.in !== 'query' &&
      parameter.in !== 'header'
    ) {
      return acc;
    }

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

    // A location that is not generated is still walked, which keeps the
    // generated names stable, but it reports nothing.
    const parameterContext = mapGenerate[parameter.in]
      ? context
      : withoutUnsupportedError(context);

    // When useReusableSchemas is on, preserve `$ref` schemas verbatim so the
    // generator can take the namedRef path. We only shallow-clone to attach
    // the parameter-level `description` without mutating the shared ref object.
    // When off, fall back to dereferencing for backward compatibility.
    const schemaForGen: OpenApiSchemaObject | OpenApiReferenceObject =
      useReusableSchemas
        ? parameter.description
          ? Object.assign({}, parameterSchema, {
              description: parameter.description,
            })
          : parameterSchema
        : (() => {
            const dereferenced = dereference(
              parameterSchema,
              parameterContext,
              camel(`${operationName}-${parameter.in}-${parameter.name}`),
            );
            return { ...dereferenced, description: parameter.description };
          })();

    const definition = generateZodValidationSchemaDefinition(
      schemaForGen,
      parameterContext,
      camel(`${operationName}-${parameter.in}-${parameter.name}`),
      mapStrict[parameter.in],
      isZodV4,
      {
        required: parameter.required,
        useReusableSchemas,
        schemaExtension,
        constNameRegistry,
      },
    );

    if (parameter.in === 'header' && mapGenerate.header) {
      return {
        ...acc,
        headers: { ...acc.headers, [parameter.name]: definition },
      };
    }

    if (parameter.in === 'query' && mapGenerate.query) {
      if (
        !('schema' in parameter) &&
        context.output.client === OutputClient.HONO
      ) {
        definition.decodeJson = getJsonDecoding(definition);
      }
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

  const headers: ZodValidationSchemaDefinition = {
    functions: [],
    consts: [],
  };

  if (Object.keys(defintionsByParameters.headers).length > 0) {
    const parameterFunctions = getParameterFunctions(
      isZodV4,
      strict.header,
      defintionsByParameters.headers,
    );

    headers.functions.push(...parameterFunctions);
  }

  const queryParams: ZodValidationSchemaDefinition = {
    functions: [],
    consts: [],
  };

  if (Object.keys(defintionsByParameters.queryParams).length > 0) {
    const parameterFunctions = getParameterFunctions(
      isZodV4,
      strict.query,
      defintionsByParameters.queryParams,
    );

    queryParams.functions.push(...parameterFunctions);
  }

  const params: ZodValidationSchemaDefinition = {
    functions: [],
    consts: [],
  };

  if (Object.keys(defintionsByParameters.params).length > 0) {
    const parameterFunctions = getParameterFunctions(
      isZodV4,
      strict.param,
      defintionsByParameters.params,
    );

    params.functions.push(...parameterFunctions);
  }

  return {
    headers,
    queryParams,
    params,
  };
};

/**
 * The export names of an operation's request schemas. A part without a schema,
 * such as a binary body, has no name.
 */
export type RequestSchemaNames = Partial<
  Record<'params' | 'queryParams' | 'headers' | 'body', string>
>;

/** Names the model of a component in the generated code of a request. */
type GetModelType = (name: string, isBody: boolean) => string;

// The names each key has in the model of a schema. Every object converts its own
// keys, so the parts of a composition can name the same key differently.
const getModelRenames = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  renames = new Map<string, Set<string>>(),
  seen = new Set<object>(),
): ReadonlyMap<string, ReadonlySet<string>> => {
  const convention = getPropertyNamingConvention(context.output);
  const stack: (OpenApiSchemaObject | OpenApiReferenceObject)[] = [schema];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    const resolved = resolveUnionMemberSchema(current, context);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);

    const keys = Object.keys(resolved.properties ?? {});
    const converted = new Map(
      (convention ? getRenamedPropertyKeys(keys, convention) : []).map(
        ({ from, to }) => [from, to],
      ),
    );
    for (const key of keys) {
      const names = renames.get(key) ?? new Set();
      renames.set(key, names.add(converted.get(key) ?? key));
    }
    const members = [
      ...(resolved.allOf ?? []),
      ...(resolved.oneOf ?? []),
      ...(resolved.anyOf ?? []),
    ];
    for (let index = members.length - 1; index >= 0; index--) {
      stack.push(members[index]);
    }
  }
  return renames;
};

// Keywords next to a ref that can add properties to those of the component.
const PROPERTY_KEYWORDS = ['properties', 'allOf', 'oneOf', 'anyOf'];

const getCircularModelType = (
  { ref, siblings, property }: CircularRefTarget,
  required: readonly string[],
  context: ContextSpec,
  getModelType: GetModelType,
): string => {
  const model = getModelType(
    getRefInfo(ref, context).name,
    !!context.circularRefs?.isBody,
  );
  const renames = getModelRenames({ $ref: ref }, context);
  if (property) {
    const { name } = property;
    if (name === undefined) return `(${model})[string]`;
    // The model lacks a property that is next to the ref.
    const names = renames.get(name);
    if (!names) return 'unknown';
    const [key] = names;
    const literal = JSON.stringify(key);
    // Not every member of a union has to have the property.
    return `Exclude<Extract<${model}, { ${literal}?: unknown }>[${literal}], undefined>`;
  }
  const orNull =
    Array.isArray(siblings.type) && siblings.type.includes('null')
      ? ' | null'
      : '';
  // A default may set only added properties. TypeScript rejects a value that
  // shares no property with a model of optional ones.
  const type = PROPERTY_KEYWORDS.some((keyword) => keyword in siblings)
    ? `(${model} | (${model} & Record<string, unknown>))`
    : model;
  if (required.length === 0) return `${type}${orNull}`;
  const keys = [
    ...new Set(required.flatMap((key) => [...(renames.get(key) ?? [key])])),
  ].map((key) => JSON.stringify(key));
  return `${type} & Required<Pick<${model}, (${keys.join(' | ')}) & keyof (${model})>>${orNull}`;
};

/**
 * Whether the type of the schema has an optional key that its model requires, so
 * the schema does not fit the type of its model without an assertion. That
 * happens where a recursive ref `lacksRequired`. Zod 3 also does it for each
 * value that can be `undefined`, which includes `unknown`.
 */
export const loosensRequiredKeys = (
  definition: ZodValidationSchemaDefinition,
  context: ContextSpec,
  isZodV4: boolean,
): boolean => {
  const unknownRefs = new Map<string, boolean>();
  const isUnknownRef = ({ sourceRef, circularRef }: NamedRefArgs): boolean => {
    if (circularRef) return false;
    const known = unknownRefs.get(sourceRef);
    if (known !== undefined) return known;
    // Ends a cycle of refs.
    unknownRefs.set(sourceRef, false);
    const target = tryResolveRefSchema(sourceRef, context);
    const result =
      target !== undefined &&
      isUnknown(
        generateZodValidationSchemaDefinition(
          target,
          context,
          'schema',
          false,
          false,
          { required: true, useReusableSchemas: true },
        ),
      );
    unknownRefs.set(sourceRef, result);
    return result;
  };
  const isUnknown = ({ functions }: ZodValidationSchemaDefinition): boolean => {
    const [first, ...rest] = functions;
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (!first || rest.some(([fn]) => fn === 'optional' || fn === 'nullish')) {
      return false;
    }
    const [fn, args] = first;
    if (fn === 'unknown' || fn === 'any') return true;
    if (isUnionFunction(fn)) {
      return (args as ZodValidationSchemaDefinition[]).some((member) =>
        isUnknown(member),
      );
    }
    if (fn === 'allOf') {
      return (args as ZodValidationSchemaDefinition[]).every((member) =>
        isUnknown(member),
      );
    }
    return fn === 'namedRef' && isUnknownRef(args as NamedRefArgs);
  };
  const isDefinition = (
    value: unknown,
  ): value is ZodValidationSchemaDefinition =>
    isObject(value) && Array.isArray(value.functions);
  const loosens = ({ functions }: ZodValidationSchemaDefinition): boolean =>
    functions.some(([fn, args]) => {
      if (fn === 'namedRef') return !!(args as NamedRefArgs).lacksRequired;
      if (isDefinition(args)) return loosens(args);
      const children: unknown[] =
        Array.isArray(args) || isObject(args) ? Object.values(args) : [];
      return children
        .filter((child) => isDefinition(child))
        .some(
          (child) =>
            (!isZodV4 && isObjectFunction(fn, args) && isUnknown(child)) ||
            loosens(child),
        );
    });
  return loosens(definition);
};

interface RenderedCircularEntry {
  key: string;
  target: CircularRefTarget;
  required: readonly string[];
  constName: string;
  step?: DecodeStep;
  schema: OpenApiSchemaObject;
  component: ReturnType<typeof parseZodValidationSchemaDefinition>;
  /** See `loosensRequiredKeys`. */
  needsAssertion: boolean;
  outputType: string;
  baseModelType?: string;
}

const findRenderedTarget = (
  circularRef: CircularRef,
  entries: readonly RenderedCircularEntry[],
  required: readonly string[] = [],
  step?: DecodeStep,
): RenderedCircularEntry | undefined =>
  entries.find(
    (entry) =>
      entry.target.key === circularRef.key &&
      entry.step === step &&
      entry.required.length === required.length &&
      entry.required.every((key, index) => key === required[index]),
  ) ?? entries.find((entry) => entry.target.key === circularRef.key);

/**
 * Whether Zod 3 code generation emits a `.default(...)` for this schema node.
 * Mirrors `keepsDefault` in `generateZodValidationSchemaDefinition`: a string
 * `const` discards any default that differs from the `const` (and isn't `null`
 * on a nullable schema).
 */
const hasEmittedZod3Default = (
  node: Record<string, unknown>,
  context: ContextSpec,
): boolean => {
  if (node.default === undefined) return false;
  const schema = node as OpenApiNonBooleanSchemaObject;
  if (!('const' in schema) || schema.enum) return true;
  const isNullable =
    schema.nullable === true ||
    (Array.isArray(schema.type) && schema.type.includes('null'));
  const nonNullTypes = [schema.type]
    .flat()
    .filter((t) => typeof t === 'string' && t !== 'null');
  const isStringType =
    nonNullTypes.length === 1
      ? nonNullTypes[0] === 'string'
      : nonNullTypes.length === 0 && typeof schema.const === 'string';
  const isStringConst =
    isStringType &&
    !isDateFormatType(schema.format, context.output.override) &&
    schema.format !== 'binary' &&
    !(
      isOctetStreamContentType(schema.contentMediaType) &&
      !schema.contentEncoding
    );
  if (!isStringConst) return true;
  return (
    schema.default === schema.const || (isNullable && schema.default === null)
  );
};

const zod3SchemaAcceptsUndefined = (
  node: unknown,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  seen = new Set<object>(),
): boolean => {
  if (!isObject(node) || seen.has(node)) return false;
  if (hasEmittedZod3Default(node, context)) return true;
  const circularRef = getCircularRef(node);
  if (circularRef) {
    const entry = findRenderedTarget(circularRef, entries);
    return (
      !!entry &&
      affected.has(entry.key) &&
      isObject(entry.schema) &&
      hasEmittedZod3Default(entry.schema, context)
    );
  }
  seen.add(node);
  for (const key of ['oneOf', 'anyOf'] as const) {
    const members = node[key];
    if (
      Array.isArray(members) &&
      members.some((member) =>
        zod3SchemaAcceptsUndefined(member, context, entries, affected, seen),
      )
    ) {
      return true;
    }
  }
  return false;
};

const getObjectAdditionalProperties = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): OpenApiSchemaObject | undefined => {
  if (seen.has(schema)) return undefined;
  seen.add(schema);
  if (
    isObject(schema.additionalProperties) &&
    (getCircularRef(schema.additionalProperties) !== undefined ||
      Object.keys(schema.additionalProperties).length > 0)
  ) {
    return schema.additionalProperties as OpenApiSchemaObject;
  }
  if (Array.isArray(schema.allOf)) {
    for (const member of schema.allOf) {
      const resolved = resolveUnionMemberSchema(member, context);
      if (!resolved) continue;
      const found = getObjectAdditionalProperties(resolved, context, seen);
      if (found) return found;
    }
  }
  return undefined;
};

// Whether the object or a member of its `allOf` allows any extra key.
const allowsAnyExtraKey = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): boolean => {
  if (seen.has(schema)) return false;
  seen.add(schema);
  const { additionalProperties } = schema;
  if (
    additionalProperties === true ||
    (isObject(additionalProperties) &&
      getCircularRef(additionalProperties) === undefined &&
      Object.keys(additionalProperties).length === 0)
  ) {
    return true;
  }
  return (Array.isArray(schema.allOf) ? schema.allOf : []).some((member) => {
    if (!isObject(member) || getCircularRef(member) !== undefined) return false;
    const resolved = resolveUnionMemberSchema(
      member as OpenApiSchemaObject,
      context,
    );
    return !!resolved && allowsAnyExtraKey(resolved, context, seen);
  });
};

/** Inlines the recursive members of a union where the validator does so. */
const inlineUnionMembers = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): { schema: OpenApiNonBooleanSchemaObject; context: ContextSpec } => {
  const inlined = schema.allOf
    ? schema
    : inlineCircularMembers(schema, context, '', false);
  return inlined === schema
    ? { schema, context }
    : {
        schema: inlined,
        context: {
          ...context,
          circularRefs: { ...context.circularRefs, isInlined: true },
        },
      };
};

/** The keys that a union, or an `allOf` around it, requires in each member. */
const getUnionRequired = (
  schema: OpenApiNonBooleanSchemaObject,
  extraRequired: readonly string[],
): string[] => [
  ...new Set([
    ...(Array.isArray(schema.required) ? schema.required : []),
    ...extraRequired,
  ]),
];

/**
 * Whether a Zod 3 recursive schema node's input type differs from its output
 * type due to a default (a default on a required position or component root, or
 * a reference to another affected recursive component).
 */
const schemaNeedsZod3Input = (
  node: unknown,
  extraRequired: readonly string[],
  isRequiredPosition: boolean,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  // A node can be reached again with other keys required, or as required itself.
  seen = new Map<string, Set<object>>(),
): boolean => {
  const seenKey = JSON.stringify([isRequiredPosition, ...extraRequired]);
  const visited = seen.get(seenKey) ?? new Set();
  seen.set(seenKey, visited);
  if (!isObject(node) || visited.has(node)) return false;
  if (isRequiredPosition && hasEmittedZod3Default(node, context)) return true;
  const circularRef = getCircularRef(node);
  if (circularRef) {
    const entry = findRenderedTarget(
      circularRef,
      entries,
      getRequiredByMember(circularRef, [...extraRequired], context),
    );
    return !!entry && affected.has(entry.key);
  }
  visited.add(node);

  let schema = node as OpenApiNonBooleanSchemaObject;
  ({ schema, context } = inlineUnionMembers(schema, context));
  if (
    schema.items !== undefined &&
    schemaNeedsZod3Input(
      schema.items,
      [],
      true,
      context,
      entries,
      affected,
      seen,
    )
  ) {
    return true;
  }
  if (
    Array.isArray(schema.prefixItems) &&
    schema.prefixItems.some((item) =>
      schemaNeedsZod3Input(item, [], true, context, entries, affected, seen),
    )
  ) {
    return true;
  }
  const additionalPropertiesSchema = getObjectAdditionalProperties(
    schema,
    context,
  );
  if (
    additionalPropertiesSchema !== undefined &&
    schemaNeedsZod3Input(
      additionalPropertiesSchema,
      [],
      true,
      context,
      entries,
      affected,
      seen,
    )
  ) {
    return true;
  }
  for (const key of ['oneOf', 'anyOf'] as const) {
    const members = schema[key];
    if (
      Array.isArray(members) &&
      members.some((member) =>
        schemaNeedsZod3Input(
          member,
          getUnionRequired(schema, extraRequired),
          isRequiredPosition,
          context,
          entries,
          affected,
          seen,
        ),
      )
    ) {
      return true;
    }
  }
  if (
    schema.type === 'object' ||
    isObject(schema.properties) ||
    Array.isArray(schema.allOf)
  ) {
    const { properties, required } = getObjectLevel(schema, '', context);
    const reqSet = new Set([...required, ...extraRequired]);
    for (const [propKey, propSchema] of Object.entries(properties)) {
      if (
        schemaNeedsZod3Input(
          propSchema,
          [],
          reqSet.has(propKey),
          context,
          entries,
          affected,
          seen,
        )
      ) {
        return true;
      }
    }
    if (
      Array.isArray(schema.allOf) &&
      schema.allOf.some(
        (member) =>
          isObject(member) &&
          getCircularRef(member) !== undefined &&
          schemaNeedsZod3Input(
            member,
            [],
            isRequiredPosition,
            context,
            entries,
            affected,
            seen,
          ),
      )
    ) {
      return true;
    }
    // `getObjectLevel` does not read the properties of a union in an `allOf`.
    if (
      getAllOfUnionMembers(schema, context).some((member) =>
        schemaNeedsZod3Input(
          member,
          [...reqSet],
          false,
          context,
          entries,
          affected,
          seen,
        ),
      )
    ) {
      return true;
    }
  }
  return false;
};

/** The `allOf` members that are a `oneOf` or `anyOf`, which is not a ref to a recursive schema. */
const getAllOfUnionMembers = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject[] =>
  (Array.isArray(schema.allOf) ? schema.allOf : []).flatMap((member) => {
    if (!isObject(member) || getCircularRef(member) !== undefined) return [];
    const resolved = resolveUnionMemberSchema(
      member as OpenApiSchemaObject,
      context,
    );
    return resolved &&
      (Array.isArray(resolved.oneOf) || Array.isArray(resolved.anyOf))
      ? [resolved]
      : [];
  });

const renderZod3StringInputType = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  urlEncoded: boolean,
): string => {
  if (isDateSchema(schema, context)) return 'Date';
  if (
    !urlEncoded &&
    !findCustomFormatType(schema, context) &&
    (schema.format === 'binary' ||
      (isOctetStreamContentType(schema.contentMediaType) &&
        !schema.contentEncoding))
  ) {
    return getGlobalTypeNames(context).blob;
  }
  return 'string';
};

/**
 * Renders the TypeScript input type for an affected Zod 3 recursive component,
 * making only defaulted fields optional and adding top-level `undefined` only
 * when the schema itself has a default.
 */
const renderZod3InputType = (
  node: unknown,
  baseModelType: string | undefined,
  extraRequired: readonly string[],
  renames: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  inputTypeNames: ReadonlyMap<string, string>,
  useDistributiveOmit: () => string,
  urlEncoded: boolean,
  seen = new Set<unknown>(),
): string => {
  const withDefaultUndefined = (typeExpr: string, hasDefault: boolean) =>
    hasDefault ? `(${typeExpr}) | undefined` : typeExpr;

  // `false` and an empty `not` admit no value, as in `resolveZodType`.
  if (node === false) return 'never';
  if (!isObject(node)) return baseModelType ?? 'unknown';
  if (isObject(node.not) && Object.keys(node.not).length === 0) return 'never';
  let schema = node as OpenApiNonBooleanSchemaObject;
  const hasDefault = hasEmittedZod3Default(node, context);
  const isNullable =
    schema.nullable === true ||
    (Array.isArray(schema.type) && schema.type.includes('null'));
  const withWrappers = (typeExpr: string) =>
    withDefaultUndefined(
      isNullable ? `(${typeExpr}) | null` : typeExpr,
      hasDefault,
    );
  const nonNullBase = baseModelType
    ? isNullable
      ? `NonNullable<${baseModelType}>`
      : baseModelType
    : undefined;

  const circularRef = getCircularRef(node);
  if (circularRef) {
    const targetEntry = findRenderedTarget(
      circularRef,
      entries,
      getRequiredByMember(circularRef, [...extraRequired], context),
    );
    const refType = targetEntry
      ? (inputTypeNames.get(targetEntry.key) ?? targetEntry.outputType)
      : (baseModelType ?? 'unknown');
    return withWrappers(refType);
  }

  if (typeof node.$ref === 'string' || isDynamicReference(node)) {
    const key = getSchemaNodeKey(node);
    if (!seen.has(key)) {
      const resolved = resolveDefaultSchema(node, context);
      if (resolved) {
        seen.add(key);
        try {
          return renderZod3InputType(
            resolved,
            baseModelType,
            extraRequired,
            renames,
            context,
            entries,
            affected,
            inputTypeNames,
            useDistributiveOmit,
            urlEncoded,
            seen,
          );
        } finally {
          seen.delete(key);
        }
      }
    }
  }

  // A recursive member of an `allOf` is its own input type. Reading its
  // properties here would not end.
  if (
    Array.isArray(schema.allOf) &&
    schema.allOf.some((member) => getCircularRef(member) !== undefined)
  ) {
    const others = schema.allOf.filter(
      (member) => getCircularRef(member) === undefined,
    );
    const required = [
      ...new Set([
        ...(Array.isArray(schema.required) ? schema.required : []),
        ...extraRequired,
        ...others.flatMap(
          (member) => resolveDefaultSchema(member, context)?.required ?? [],
        ),
      ]),
    ];
    const renderOther = (part: unknown) =>
      renderZod3InputType(
        part,
        undefined,
        required,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
    const parts = [
      ...schema.allOf.flatMap((member) => {
        const ref = getCircularRef(member);
        if (!ref) return [];
        const target = findRenderedTarget(
          ref,
          entries,
          getRequiredByMember(ref, required, context),
        );
        return [
          target
            ? (inputTypeNames.get(target.key) ?? target.outputType)
            : (nonNullBase ?? 'unknown'),
        ];
      }),
      ...others.map((member) => renderOther(member)),
      ...(isObject(schema.properties)
        ? [
            renderOther({
              type: 'object',
              properties: schema.properties,
              required: schema.required,
              additionalProperties: schema.additionalProperties,
            }),
          ]
        : []),
      // A member that only requires keys adds no type of its own.
    ].filter((part) => part !== '{ [key: string]: unknown }');
    return withWrappers(parts.map((part) => `(${part})`).join(' & '));
  }

  const nonNullTypes = [schema.type]
    .flat()
    .filter((t) => typeof t === 'string' && t !== 'null');
  if (nonNullTypes.length > 1) {
    if (schema.const !== undefined) {
      return withWrappers(JSON.stringify(schema.const));
    }
    if (Array.isArray(schema.enum) && schema.enum.length > 0) {
      const enumType = schema.enum
        .map((value) => JSON.stringify(value))
        .join(' | ');
      return withWrappers(enumType);
    }
    if (
      baseModelType &&
      !nonNullTypes.includes('array') &&
      !nonNullTypes.includes('object')
    ) {
      return withDefaultUndefined(baseModelType, hasDefault);
    }
    const memberTypes = nonNullTypes.map((memberType) => {
      if (memberType === 'array') {
        return renderZod3InputType(
          {
            type: 'array',
            items: schema.items,
            prefixItems: schema.prefixItems,
            minItems: schema.minItems,
            maxItems: schema.maxItems,
          },
          nonNullBase
            ? `Extract<${nonNullBase}, readonly unknown[]>`
            : undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
      }
      if (memberType === 'object') {
        return renderZod3InputType(
          {
            type: 'object',
            properties: schema.properties,
            required: schema.required,
            additionalProperties: schema.additionalProperties,
            allOf: schema.allOf,
            oneOf: schema.oneOf,
            anyOf: schema.anyOf,
          },
          nonNullBase
            ? `Exclude<${nonNullBase}, string | number | boolean | readonly unknown[] | null | undefined>`
            : undefined,
          extraRequired,
          renames,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
      }
      if (memberType === 'string') {
        return renderZod3StringInputType(schema, context, urlEncoded);
      }
      if (memberType === 'number' || memberType === 'integer') return 'number';
      return 'boolean';
    });
    return withWrappers(memberTypes.join(' | '));
  }

  if (Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0) {
    const minItems = safeNumericConstraint(schema.minItems, 'minItems') ?? null;
    const maxItems = safeNumericConstraint(schema.maxItems, 'maxItems') ?? null;
    const slicedPrefix = schema.prefixItems.slice(
      0,
      Math.max(0, maxItems ?? schema.prefixItems.length),
    );
    const hasRest =
      !!schema.items &&
      (maxItems === null || maxItems > schema.prefixItems.length);
    const itemTypes = slicedPrefix.map((item, idx) =>
      renderZod3InputType(
        item,
        nonNullBase
          ? `Exclude<(${nonNullBase})[${idx}], undefined>`
          : undefined,
        [],
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      ),
    );
    const restType = hasRest
      ? renderZod3InputType(
          schema.items,
          undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        )
      : undefined;
    const fullTuple = `[${[
      ...itemTypes,
      ...(restType !== undefined ? [`...(${restType})[]`] : []),
    ].join(', ')}]`;
    const shortest = Math.max(
      0,
      Math.ceil(
        minItems ??
          (slicedPrefix.length < schema.prefixItems.length
            ? 0
            : slicedPrefix.length),
      ),
    );
    const tupleType =
      shortest < itemTypes.length
        ? [
            ...Array.from(
              { length: itemTypes.length - shortest },
              (_, index) =>
                `[${itemTypes.slice(0, shortest + index).join(', ')}]`,
            ),
            fullTuple,
          ].join(' | ')
        : fullTuple;
    return withWrappers(tupleType);
  }

  if (
    schema.type === 'array' ||
    nonNullTypes.includes('array') ||
    schema.items !== undefined
  ) {
    const itemBase = nonNullBase ? `(${nonNullBase})[number]` : undefined;
    const arrType = `(${renderZod3InputType(
      schema.items,
      itemBase,
      [],
      undefined,
      context,
      entries,
      affected,
      inputTypeNames,
      useDistributiveOmit,
      urlEncoded,
      seen,
    )})[]`;
    return withWrappers(arrType);
  }

  ({ schema, context } = inlineUnionMembers(schema, context));
  const additionalSchema = getObjectAdditionalProperties(schema, context);
  const unionMembers = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(unionMembers)) {
    const memberRequired = getUnionRequired(schema, extraRequired);
    const parts = unionMembers.map((member) =>
      renderZod3InputType(
        member,
        undefined,
        memberRequired,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      ),
    );
    const unionExpr = parts.join(' | ');
    if (isObject(schema.properties)) {
      const siblingSchema = {
        ...schema,
        oneOf: undefined,
        anyOf: undefined,
        default: undefined,
        nullable: undefined,
      };
      const siblingType = renderZod3InputType(
        siblingSchema,
        undefined,
        extraRequired,
        renames,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
      return withWrappers(`(${unionExpr}) & (${siblingType})`);
    }
    return withWrappers(unionExpr);
  }

  if (
    schema.type === 'object' ||
    nonNullTypes.includes('object') ||
    isObject(schema.properties) ||
    Array.isArray(schema.allOf) ||
    additionalSchema !== undefined
  ) {
    const { properties, required } = getObjectLevel(schema, '', context);
    const propEntries = Object.entries(properties);
    const renderPart = (part: unknown, partRequired: readonly string[] = []) =>
      renderZod3InputType(
        part,
        undefined,
        partRequired,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
    // An `allOf` without properties can hold scalars, so each member is
    // rendered as it is.
    if (
      Array.isArray(schema.allOf) &&
      schema.allOf.length > 0 &&
      propEntries.length === 0 &&
      additionalSchema === undefined &&
      !nonNullBase &&
      !isObject(schema.properties)
    ) {
      return withWrappers(
        schema.allOf.map((member) => `(${renderPart(member)})`).join(' & '),
      );
    }
    // The input type of a union in the `allOf` differs from the model, so the
    // object is rebuilt beside it.
    const allOfUnions = getAllOfUnionMembers(schema, context);
    const reqSet = new Set([...required, ...extraRequired]);
    const hasChangedUnion = allOfUnions.some((member) =>
      schemaNeedsZod3Input(
        member,
        [...reqSet],
        false,
        context,
        entries,
        affected,
      ),
    );
    const additionalNeedsCustom =
      additionalSchema !== undefined &&
      schemaNeedsZod3Input(
        additionalSchema,
        [],
        true,
        context,
        entries,
        affected,
      );

    if (propEntries.length === 0 && !hasChangedUnion) {
      if (additionalSchema !== undefined) {
        const valueBase = nonNullBase ? `(${nonNullBase})[string]` : undefined;
        const valueType = renderZod3InputType(
          additionalSchema,
          valueBase,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
        // Use an index signature rather than `Record<string, ...>` so a
        // self-referencing root record alias does not trigger TS2456.
        return withWrappers(`{ [key: string]: ${valueType} }`);
      }
      return withWrappers(nonNullBase ?? '{ [key: string]: unknown }');
    }

    const ownRenames = renames ?? getModelRenames(schema, context);
    const rebuildAll = !nonNullBase || additionalNeedsCustom || hasChangedUnion;
    const changedKeys: string[] = [];
    const renderedEntries: string[] = [];
    for (const [propKey, propSchema] of propEntries) {
      const propIsRequired = reqSet.has(propKey);
      const propAcceptsUndefined = zod3SchemaAcceptsUndefined(
        propSchema,
        context,
        entries,
        affected,
      );
      const propNeedsCustom = schemaNeedsZod3Input(
        propSchema,
        [],
        propIsRequired,
        context,
        entries,
        affected,
      );
      // The model type keeps a key optional that only this variant requires.
      const isMadeRequired =
        !!nonNullBase &&
        extraRequired.includes(propKey) &&
        !propAcceptsUndefined;
      const isChanged =
        (propIsRequired && propAcceptsUndefined) ||
        propNeedsCustom ||
        isMadeRequired;
      if (!rebuildAll && !isChanged) {
        continue;
      }
      const [modelKey = propKey] = ownRenames.get(propKey) ?? [];
      const keyLiteral = JSON.stringify(modelKey);
      const propBaseType = nonNullBase
        ? `Exclude<(${nonNullBase})[${keyLiteral}], undefined>`
        : undefined;
      if (!isChanged && nonNullBase) {
        const optionalMark = propIsRequired ? '' : '?';
        renderedEntries.push(
          `${keyLiteral}${optionalMark}: (${nonNullBase})[${keyLiteral}]`,
        );
        continue;
      }
      changedKeys.push(keyLiteral);
      const propType =
        !propNeedsCustom && nonNullBase
          ? isMadeRequired
            ? `Exclude<(${nonNullBase})[${keyLiteral}], undefined>`
            : `(${nonNullBase})[${keyLiteral}] | undefined`
          : renderZod3InputType(
              propSchema,
              propBaseType,
              [],
              undefined,
              context,
              entries,
              affected,
              inputTypeNames,
              useDistributiveOmit,
              urlEncoded,
              seen,
            );
      const optionalMark = !propIsRequired || propAcceptsUndefined ? '?' : '';
      renderedEntries.push(`${keyLiteral}${optionalMark}: ${propType}`);
    }

    let objType: string;
    if (rebuildAll) {
      const baseObj = `{ ${renderedEntries.join('; ')} }`;
      if (additionalSchema !== undefined) {
        const valueType = renderZod3InputType(
          additionalSchema,
          undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
        objType = `${baseObj} & { [key: string]: ${valueType} }`;
      } else if (nonNullBase && allowsAnyExtraKey(schema, context)) {
        // The model type has this index signature, which the rebuild loses.
        objType = `${baseObj} & { [key: string]: unknown }`;
      } else {
        objType = baseObj;
      }
    } else {
      objType =
        changedKeys.length === 0
          ? nonNullBase
          : `${useDistributiveOmit()}<${nonNullBase}, ${changedKeys.join(' | ')}> & { ${renderedEntries.join('; ')} }`;
    }
    // A rebuilt object has lost the unions that the model type held.
    if (rebuildAll) {
      for (const member of allOfUnions) {
        objType = `(${objType}) & (${renderPart(member, [...reqSet])})`;
      }
    }
    return withWrappers(objType);
  }

  if (baseModelType) {
    return withDefaultUndefined(baseModelType, hasDefault);
  }
  if (schema.const !== undefined) {
    return withWrappers(JSON.stringify(schema.const));
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const enumType = schema.enum
      .map((value) => JSON.stringify(value))
      .join(' | ');
    return withWrappers(enumType);
  }
  if (schema.type === 'null' || (nonNullTypes.length === 0 && isNullable)) {
    return withDefaultUndefined('null', hasDefault);
  }
  const primitiveTypes = nonNullTypes.map((t) =>
    t === 'string'
      ? renderZod3StringInputType(schema, context, urlEncoded)
      : t === 'number' || t === 'integer'
        ? 'number'
        : t === 'boolean'
          ? 'boolean'
          : 'unknown',
  );
  const leafType =
    primitiveTypes.length > 0 ? primitiveTypes.join(' | ') : 'unknown';
  return withWrappers(leafType);
};

const generateZodRoute = async (
  {
    operationId,
    operationName,
    typeName,
    verb,
    override,
  }: GeneratorVerbOptions,
  { pathRoute, context: baseContext, output }: GeneratorOptions,
  getModelType?: GetModelType,
) => {
  const context: ContextSpec = getModelType
    ? { ...baseContext, circularRefs: {} }
    : baseContext;
  const responseContext: ContextSpec = getModelType
    ? { ...baseContext, circularRefs: { isResponse: true } }
    : baseContext;
  const zodVariant = context.output.override.zod.variant;
  const isZodV4 = resolveIsZodV4(
    context.output.override.zod.version,
    context.output.packageJson,
  );
  // The MCP SDK takes the schemas of Zod 4.2 and later only.
  const jsonInput =
    isZodV4 && baseContext.output.client === OutputClient.MCP
      ? 'json'
      : undefined;
  const parameterContext: ContextSpec = { ...context, jsonInput };
  const bodyContext: ContextSpec = {
    ...baseContext,
    ...(getModelType && { circularRefs: { isBody: true } }),
    jsonInput,
  };
  const hasZodXor = supportsZodXor(context.output.packageJson);
  assertZodTarget({ variant: zodVariant, isZodV4 });
  const useReusableSchemas = usesReusableSchemas(context);
  const schemaExtension =
    override.zod.schemaExtension ?? context.output.override.zod.schemaExtension;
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

  const parsedParameters = parseParameters({
    data: parameters,
    context: parameterContext,
    operationName,
    isZodV4,
    strict: override.zod.strict,
    generate: override.zod.generate,
    useReusableSchemas,
    schemaExtension,
  });

  const requestBody = operation?.requestBody;
  const parsedBody = parseBodyAndResponse({
    data: requestBody,
    context: bodyContext,
    name: camel(`${operationName}-body`),
    strict: override.zod.strict.body,
    generate: override.zod.generate.body,
    isZodV4,
    parseType: 'body',
    useReusableSchemas,
    schemaExtension,
  });

  const responses = (
    context.output.override.zod.generateEachHttpStatus
      ? Object.entries(operation?.responses ?? {})
      : [['', getSingleResponse(operation?.responses)]]
  ) as [string, OpenApiResponseObject | OpenApiReferenceObject][];
  const parsedResponses = responses.map(([code, response]) =>
    parseBodyAndResponse({
      data: response,
      context: responseContext,
      name: camel(`${operationName}-${code}-response`),
      strict: override.zod.strict.response,
      generate: override.zod.generate.response,
      isZodV4,
      parseType: 'response',
      useReusableSchemas,
      schemaExtension,
    }),
  );

  const preprocessParams = override.zod.preprocess?.param
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.param,
        name: `${operationName}PreprocessParams`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  const paramsMutator = override.zod.params
    ? await generateMutator({
        output,
        mutator: override.zod.params,
        name: `${operationName}ZodParams`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  const pascalTypeName = pascal(typeName);
  const makeParamsInjection = (
    location: ZodParamsInjection['location'],
    schemaSuffix: string,
  ): ZodParamsInjection | undefined =>
    paramsMutator
      ? {
          mutator: paramsMutator,
          operationId,
          location,
          schemaName: `${pascalTypeName}${schemaSuffix}`,
        }
      : undefined;

  const recursiveModels = new Set<string>();
  // The circular components that a part refers to are local to that part, as
  // its settings apply to them. The scope also keeps their names from clashing
  // with those of other operations.
  const parsePart = (
    input: ZodValidationSchemaDefinition,
    partContext: ContextSpec,
    coerce: boolean | ZodCoerceType[],
    strict: boolean,
    preprocess: GeneratorMutator | undefined,
    injection: ZodParamsInjection | undefined,
    circular: { getModelType?: GetModelType; urlEncoded?: boolean },
  ): ReturnType<typeof parseZodValidationSchemaDefinition> => {
    const parse = (
      definition: ZodValidationSchemaDefinition,
      parseContext: ContextSpec,
      mutator?: GeneratorMutator,
      step?: DecodeStep,
    ) =>
      parseZodValidationSchemaDefinition(
        definition,
        parseContext,
        coerce,
        strict,
        isZodV4,
        mutator,
        injection,
        zodVariant,
        override.zod.exactOptional,
        hasZodXor,
        undefined,
        step,
      );
    if (!partContext.circularRefs) return parse(input, partContext, preprocess);

    const generateComponent = (
      target: CircularRefTarget,
      required: readonly string[],
      constName: string,
      constNameRegistry: Record<string, number>,
      jsonInput: JsonInputContext | undefined,
    ) => {
      const componentContext = { ...partContext, ...jsonInput };
      return generateZodValidationSchemaDefinition(
        dereferenceCircular(target, componentContext, constName),
        componentContext,
        camel(constName),
        strict,
        isZodV4,
        {
          required: true,
          additionalRequired: [...required],
          constNameRegistry,
          schemaExtension,
          urlEncoded: circular.urlEncoded,
        },
      );
    };
    const definitions = new Map<string, ZodValidationSchemaDefinition>();
    const getDefinition: GetCircularDefinition = (target, jsonInput, step) => {
      if (!jsonInput || isWireStep(step)) return undefined;
      const key = JSON.stringify([target.key, jsonInput]);
      let definition = definitions.get(key);
      if (!definition) {
        const { name } = getRefInfo(target.ref, context);
        definition = generateComponent(target, [], name, {}, jsonInput);
        definitions.set(key, definition);
      }
      return definition;
    };

    const render = (suffix: string) => {
      const components = new Map<
        string,
        {
          target: CircularRefTarget;
          required: readonly string[];
          constName: string;
          jsonInput?: JsonInputContext;
          step?: DecodeStep;
        }
      >();
      const taken = new Set<string>();
      const renderContext: ContextSpec = {
        ...partContext,
        circularRefs: {
          ...partContext.circularRefs,
          getDefinition,
          render: (target, required, jsonInput, step) => {
            const key = JSON.stringify([target.key, required, jsonInput, step]);
            let component = components.get(key);
            if (!component) {
              const name = [
                getRefInfo(target.ref, context).name,
                ...(target.hasSiblings ? ['variant'] : []),
                ...(target.property
                  ? [target.property.name ?? 'additionalProperties']
                  : []),
                ...required,
                ...(step ? [step] : []),
              ]
                .map((part) => pascal(part))
                .join('');
              component = {
                target,
                required,
                jsonInput,
                step,
                constName: allocateConstName(`${name}Schema${suffix}`, taken),
              };
              components.set(key, component);
            }
            const getter = `() => ${component.constName}`;
            return zodVariant === 'mini'
              ? zodMiniCall('lazy', getter)
              : `zod.lazy(${getter})`;
          },
        },
      };

      const main = parse(input, renderContext, preprocess);
      if (components.size === 0) return { parsed: main, clashes: false };

      const constNameRegistry: Record<string, number> = {};
      const imports = [...main.imports];
      const rendered: RenderedCircularEntry[] = [];
      // Grows while it is read, as a component can refer to others.
      for (const [
        key,
        { target, required, constName, jsonInput, step },
      ] of components.entries()) {
        const componentContext = { ...partContext, ...jsonInput };
        const componentSchema = dereferenceCircular(
          target,
          componentContext,
          constName,
        );
        const definition = generateZodValidationSchemaDefinition(
          componentSchema,
          componentContext,
          camel(constName),
          strict,
          isZodV4,
          {
            required: true,
            additionalRequired: [...required],
            constNameRegistry,
            schemaExtension,
            urlEncoded: circular.urlEncoded,
          },
        );
        const component = parse(definition, renderContext, undefined, step);
        imports.push(...component.imports);
        if (circular.getModelType) {
          recursiveModels.add(getRefInfo(target.ref, context).name);
        }
        rendered.push({
          key,
          target,
          required,
          constName,
          step,
          schema: componentSchema,
          component,
          needsAssertion:
            !!circular.getModelType &&
            loosensRequiredKeys(definition, componentContext, isZodV4),
          outputType:
            circular.getModelType && !isWireStep(step)
              ? getCircularModelType(
                  target,
                  required,
                  partContext,
                  circular.getModelType,
                )
              : 'unknown',
          baseModelType:
            circular.getModelType && !isWireStep(step) && !target.property
              ? circular.getModelType(
                  getRefInfo(target.ref, context).name,
                  !!partContext.circularRefs?.isBody,
                )
              : undefined,
        });
      }

      const affectedZod3 = new Set<string>();
      const zod3InputTypeNames = new Map<string, string>();
      if (!isZodV4 && circular.getModelType) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const entry of rendered) {
            if (affectedZod3.has(entry.key) || isWireStep(entry.step)) continue;
            if (
              schemaNeedsZod3Input(
                entry.schema,
                entry.required,
                true,
                partContext,
                rendered,
                affectedZod3,
              )
            ) {
              affectedZod3.add(entry.key);
              changed = true;
            }
          }
        }
        for (const entry of rendered) {
          if (!affectedZod3.has(entry.key)) continue;
          zod3InputTypeNames.set(
            entry.key,
            allocateConstName(`${pascal(entry.constName)}Input`, taken),
          );
        }
      }

      const lines: string[] = [];
      let distributiveOmitName: string | undefined;
      const useDistributiveOmit = () => {
        if (!distributiveOmitName) {
          distributiveOmitName = allocateConstName(
            `DistributiveOmit${suffix}`,
            taken,
          );
        }
        return distributiveOmitName;
      };
      const inputAliasLines: string[] = [];
      for (const entry of rendered) {
        const inputTypeName = zod3InputTypeNames.get(entry.key);
        if (!inputTypeName) continue;
        const inputType = renderZod3InputType(
          entry.schema,
          entry.baseModelType,
          entry.required,
          getModelRenames({ $ref: entry.target.ref }, partContext),
          partContext,
          rendered,
          affectedZod3,
          zod3InputTypeNames,
          useDistributiveOmit,
          !!circular.urlEncoded,
        );
        inputAliasLines.push(`type ${inputTypeName} = ${inputType};`);
      }
      if (distributiveOmitName) {
        lines.push(
          `type ${distributiveOmitName}<T, K extends globalThis.PropertyKey> = T extends unknown ? globalThis.Omit<T, K> : never;`,
        );
      }
      lines.push(...inputAliasLines);

      for (const entry of rendered) {
        const { constName, component, outputType } = entry;
        if (component.consts) {
          // An exported `[]` is a `never[]`. A local one has no type of its own,
          // which `noImplicitAny` rejects.
          lines.push(
            component.consts
              .replaceAll(
                /^export const (\S+) = \[\];$/gm,
                'const $1: never[] = [];',
              )
              .replaceAll(/^export /gm, ''),
          );
        }
        const inputTypeName = zod3InputTypeNames.get(entry.key);
        const typeArguments = inputTypeName
          ? `${outputType}, zod.ZodTypeDef, ${inputTypeName}`
          : outputType;
        const type = `zod.${getZodTypeName(zodVariant)}<${typeArguments}>`;
        const assertion = entry.needsAssertion ? ` as ${type}` : '';
        lines.push(
          `const ${constName}: ${type} = ${component.zod}${assertion};`,
        );
      }
      const body = [...lines, `return ${main.zod};`].join('\n');
      const local = getModuleIdentifiers(lines.join('\n'));
      const outer = [
        ...getModuleIdentifiers(main.consts),
        ...recursiveModels,
        ...[
          ...imports,
          ...getFormatTypeZodImports(body, context.output.override),
        ].map(({ name, alias }) => alias ?? name),
        ...[preprocess, injection?.mutator].map((mutator) => mutator?.name),
      ];
      return {
        parsed: { ...main, imports, zod: `(() => {\n${body}\n})()` },
        clashes: outer.some((name) => name !== undefined && local.has(name)),
      };
    };

    let { parsed, clashes } = render('');
    for (let attempt = 2; clashes; attempt++) {
      ({ parsed, clashes } = render(String(attempt)));
    }
    return parsed;
  };

  let inputParams = parsePart(
    parsedParameters.params,
    parameterContext,
    override.zod.coerce.param,
    override.zod.strict.param,
    preprocessParams,
    makeParamsInjection('param', 'Params'),
    { getModelType },
  );

  const preprocessQueryParams = override.zod.preprocess?.query
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.query,
        name: `${operationName}PreprocessQueryParams`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  let inputQueryParams = parsePart(
    parsedParameters.queryParams,
    parameterContext,
    override.zod.coerce.query,
    override.zod.strict.query,
    preprocessQueryParams,
    makeParamsInjection('query', 'QueryParams'),
    { getModelType },
  );

  const preprocessHeader = override.zod.preprocess?.header
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.header,
        name: `${operationName}PreprocessHeader`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  let inputHeaders = parsePart(
    parsedParameters.headers,
    parameterContext,
    override.zod.coerce.header,
    override.zod.strict.header,
    preprocessHeader,
    makeParamsInjection('header', 'Header'),
    { getModelType },
  );

  const preprocessBody = override.zod.preprocess?.body
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.body,
        name: `${operationName}PreprocessBody`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  let inputBody = parsePart(
    parsedBody.input,
    bodyContext,
    override.zod.coerce.body,
    override.zod.strict.body,
    preprocessBody,
    makeParamsInjection('body', 'Body'),
    { getModelType, urlEncoded: parsedBody.urlEncoded },
  );

  const preprocessResponse = override.zod.preprocess?.response
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.response,
        name: `${operationName}PreprocessResponse`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  const inputResponses = parsedResponses.map((parsedResponse, index) =>
    parsePart(
      parsedResponse.input,
      responseContext,
      override.zod.coerce.response,
      override.zod.strict.response,
      preprocessResponse,
      makeParamsInjection(
        'response',
        responses[index][0] ? `${responses[index][0]}Response` : 'Response',
      ),
      { urlEncoded: parsedResponse.urlEncoded },
    ),
  );

  const SENTINEL_PATTERN = /__REF_([A-Za-z_$][A-Za-z0-9_$]*)__/g;
  const rewriteSentinels = (s: string): string =>
    s.replaceAll(SENTINEL_PATTERN, (_m, name: string) => name);

  const allUsedRefs = new Set<string>([
    ...inputParams.usedRefs,
    ...inputQueryParams.usedRefs,
    ...inputHeaders.usedRefs,
    ...inputBody.usedRefs,
    ...inputResponses.flatMap((r) => [...r.usedRefs]),
  ]);

  const refinementImports = mergeRefinementImports([
    ...inputParams.imports,
    ...inputQueryParams.imports,
    ...inputHeaders.imports,
    ...inputBody.imports,
    ...inputResponses.flatMap((r) => r.imports),
  ]);

  if (useReusableSchemas && allUsedRefs.size > 0) {
    inputParams = { ...inputParams, zod: rewriteSentinels(inputParams.zod) };
    inputQueryParams = {
      ...inputQueryParams,
      zod: rewriteSentinels(inputQueryParams.zod),
    };
    inputHeaders = {
      ...inputHeaders,
      zod: rewriteSentinels(inputHeaders.zod),
    };
    inputBody = { ...inputBody, zod: rewriteSentinels(inputBody.zod) };
    for (let i = 0; i < inputResponses.length; i++) {
      inputResponses[i] = {
        ...inputResponses[i],
        zod: rewriteSentinels(inputResponses[i].zod),
      };
    }
  }

  if (
    !inputParams.zod &&
    !inputQueryParams.zod &&
    !inputHeaders.zod &&
    !inputBody.zod &&
    responses.length === 0
  ) {
    return {
      implementation: '',
      requestSchemas: {} as RequestSchemaNames,
      recursiveModels: [],
      decodedQueryParams: [],
      mutators: [],
      usedRefs: new Set<string>(),
    };
  }

  const useBrandedTypes = override.zod.useBrandedTypes;
  const generateCompanionTypes = override.zod.generateCompanionTypes;
  const renderExport = (
    name: string,
    expression: string,
    arrayItem?: { rules?: { min?: number; max?: number } },
  ) =>
    renderZodExport({
      name,
      expression,
      variant: zodVariant,
      brand: useBrandedTypes ? { isZodV4 } : undefined,
      companionTypes: generateCompanionTypes,
      arrayItem,
    });

  // With `generateReusableSchemas`, operations import component schemas by
  // their PascalCase name from a sibling schemas module. When an operation's
  // own pascalized wrapper name (e.g. `ListPetsResponse` from operationId
  // `listPets`) matches an imported ref, the generated `export const` shadows
  // the import and produces a self-referential initializer that TS rejects
  // with TS7022. Detect the collision and append `Schema` (with a counter for
  // further collisions) so the import keeps its meaning. For the array case
  // both the wrapper and its `Item` companion are checked together so they
  // stay in sync. The original name is preserved when there is no collision,
  // so non-colliding operations are unaffected.
  //
  // `localTaken` seeds from the imported refs and accumulates the names this
  // call hands out, so wrappers within the same operation (`Params`, `Body`,
  // per-status `Response`, …) can't pick a name another wrapper just claimed.
  // The fixed suffixes already keep these distinct in practice, but tracking
  // allocations removes the implicit invariant — future suffix additions stay
  // safe by construction.
  const localTaken = new Set(allUsedRefs);
  const allocateExportName = (baseName: string, hasItem: boolean): string => {
    const collides = (name: string) =>
      localTaken.has(name) || (hasItem && localTaken.has(`${name}Item`));
    const reserve = (name: string) => {
      localTaken.add(name);
      if (hasItem) localTaken.add(`${name}Item`);
    };
    if (!collides(baseName)) {
      reserve(baseName);
      return baseName;
    }
    let counter = 0;
    let candidate = `${baseName}Schema`;
    while (collides(candidate)) {
      counter += 1;
      candidate = `${baseName}Schema${counter}`;
    }
    reserve(candidate);
    return candidate;
  };

  const paramsName = allocateExportName(`${pascalTypeName}Params`, false);
  const queryParamsName = allocateExportName(
    `${pascalTypeName}QueryParams`,
    false,
  );
  const headerName = allocateExportName(`${pascalTypeName}Header`, false);
  const bodyName = allocateExportName(
    `${pascalTypeName}Body`,
    parsedBody.isArray,
  );

  const requestSchemas: RequestSchemaNames = {
    ...(inputParams.zod && { params: paramsName }),
    ...(inputQueryParams.zod && { queryParams: queryParamsName }),
    ...(inputHeaders.zod && { headers: headerName }),
    ...(inputBody.zod && { body: bodyName }),
  };

  const queryDefinitions = (parsedParameters.queryParams.functions[0]?.[1] ??
    {}) as Record<string, ZodValidationSchemaDefinition>;

  return {
    requestSchemas,
    /** The query parameters that arrive as JSON text. */
    decodedQueryParams: Object.keys(queryDefinitions).filter(
      (name) => queryDefinitions[name].decodeJson,
    ),
    request: [
      ...(inputParams.consts ? [inputParams.consts] : []),
      ...(inputParams.zod ? [renderExport(paramsName, inputParams.zod)] : []),
      ...(inputQueryParams.consts ? [inputQueryParams.consts] : []),
      ...(inputQueryParams.zod
        ? [renderExport(queryParamsName, inputQueryParams.zod)]
        : []),
      ...(inputHeaders.consts ? [inputHeaders.consts] : []),
      ...(inputHeaders.zod ? [renderExport(headerName, inputHeaders.zod)] : []),
      ...(inputBody.consts ? [inputBody.consts] : []),
      ...(inputBody.zod
        ? [
            renderExport(
              bodyName,
              inputBody.zod,
              parsedBody.isArray ? { rules: parsedBody.rules } : undefined,
            ),
          ]
        : []),
    ].join('\n\n'),
    response: inputResponses
      .flatMap((inputResponse, index) => {
        const operationResponse = allocateExportName(
          pascal(`${typeName}-${responses[index][0]}-response`),
          parsedResponses[index].isArray,
        );

        if (!inputResponse.zod) {
          if (!override.zod.generate.response) {
            return [];
          }

          const noContentStatusCodes = new Set(['204', '205']);
          const statusCode = responses[index][0];
          const isEachHttpStatusMode = !!statusCode;

          let isNoContent: boolean;
          if (isEachHttpStatusMode) {
            isNoContent = noContentStatusCodes.has(statusCode);
          } else {
            const specResponseKeys = new Set(
              Object.keys(operation?.responses ?? {}),
            );
            const hasStandardSuccess =
              specResponseKeys.has('200') ||
              specResponseKeys.has('2XX') ||
              specResponseKeys.has('2xx');
            isNoContent = !hasStandardSuccess;
          }
          const noContentSchema = isNoContent
            ? zodVariant === 'mini'
              ? zodMiniCall('void')
              : 'zod.void()'
            : zodVariant === 'mini'
              ? zodMiniCall('unknown')
              : 'zod.unknown()';

          return [renderExport(operationResponse, noContentSchema)];
        }

        return [
          ...(inputResponse.consts ? [inputResponse.consts] : []),
          renderExport(
            operationResponse,
            inputResponse.zod,
            parsedResponses[index].isArray
              ? { rules: parsedResponses[index].rules }
              : undefined,
          ),
        ];
      })
      .join('\n\n'),
    mutators: [
      // Gate each request-side preprocess mutator on its parsed `.zod`: it is
      // computed for every operation once the target is configured, so without
      // this an operation lacking the schema would emit an unused import.
      ...(preprocessParams && inputParams.zod ? [preprocessParams] : []),
      ...(preprocessQueryParams && inputQueryParams.zod
        ? [preprocessQueryParams]
        : []),
      ...(preprocessHeader && inputHeaders.zod ? [preprocessHeader] : []),
      ...(preprocessBody && inputBody.zod ? [preprocessBody] : []),
      ...(preprocessResponse ? [preprocessResponse] : []),
      // Unconditional even when this operation's parsed schemas don't
      // reference `paramsMutator.name`: in `single` mode, inline component
      // schemas (which DO reference it) rely on this entry to emit the
      // import. The cost is one harmless `import { zodParams }` line on
      // operations whose request/response have no leaf validators to inject.
      ...(paramsMutator ? [paramsMutator] : []),
    ],
    usedRefs: useReusableSchemas ? allUsedRefs : new Set<string>(),
    recursiveModels: [...recursiveModels],
    refinementImports,
  };
};

/**
 * The `formatType` imports (Zod transforms and codecs, `decode`) that the
 * generated Zod `code` references.
 */
export const getFormatTypeZodImports = (
  code: string,
  override: Pick<NormalizedOverrideOutput, 'formatType'>,
): GeneratorImport[] =>
  getReferencedFormatTypeImports(code, override, (config) => [
    config.zod?.transformImport,
    config.zod?.codecImport,
    config.decodeImport,
  ]);

// Request-side (params, query, header, body) and response-side schemas as
// separate blocks, for clients that interleave their own schemas between them.
export const generateZodSections = async (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
  /** Generates circular schemas, typed as these models. Without it each cycle is cut to an unknown value. */
  getModelType?: GetModelType,
) => {
  const {
    request,
    response,
    requestSchemas,
    recursiveModels,
    decodedQueryParams,
    mutators,
    refinementImports = [],
  } = await generateZodRoute(verbOptions, options, getModelType);
  const imports = getFormatTypeZodImports(
    [request, response].join('\n'),
    options.context.output.override,
  );

  return {
    request,
    response,
    requestSchemas,
    decodedQueryParams,
    /** The models that circular request schemas are typed as. */
    recursiveModels,
    mutators,
    imports: [...imports, ...refinementImports],
  };
};

export const generateZod: ClientBuilder = async (verbOptions, options) => {
  const {
    request,
    response,
    mutators,
    usedRefs,
    refinementImports = [],
  } = await generateZodRoute(verbOptions, options);
  const implementation = [request, response].filter(Boolean).join('\n\n');

  return {
    implementation: implementation ? `${implementation}\n\n` : '',
    // Zod schemas are runtime values (not type-only), so mark with values: true
    // to prevent the import writer from emitting `import type { ... }`. Sort
    // by name so import order is stable across runs.
    imports: [
      ...[...usedRefs].toSorted().map((name) => ({
        name,
        schemaName: name,
        values: true,
      })),
      ...getFormatTypeZodImports(
        implementation,
        options.context.output.override,
      ),
      ...refinementImports,
    ],
    mutators,
  };
};

const zodClientBuilder: ClientGeneratorsBuilder = {
  client: generateZod,
  dependencies: getZodDependencies,
};

export const builder = () => () => zodClientBuilder;

export {
  assertZodTarget,
  getZodImportSource,
  getZodTypeName,
  isZodVersionV4,
  lacksZodExactOptional,
  resolveIsZodV4,
  supportsZodXor,
} from './compatible-v4';
export { getRefCycle } from './circular-refs';
export { getDecodeAllOfHelper } from './zod-intersection-workaround';
export {
  renderZodBrand,
  renderZodExport,
  type ZodExportBlock,
} from './export-emitter';

export default builder;
