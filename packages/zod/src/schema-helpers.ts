import {
  type BoundRefinement,
  buildDynamicScope,
  type CircularRefTarget,
  type ContextSpec,
  conventionName,
  getDynamicAnchorName,
  getEnumMembers,
  getKey,
  getOptionalKeys,
  getPatternSource,
  getPropertyNamingConvention,
  getRefInfo,
  getRenamedPropertyKeys,
  getRequiredKeys,
  isBindingIdentifier,
  isBoolean,
  isDynamicReference,
  isNumber,
  isObject,
  isString,
  jsStringLiteralEscape,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  resolveDynamicRef,
  toObjectSchema,
} from '@orval/core';

import {
  type CircularRef,
  getCircularRef,
  resolveCircularRef,
  toPropertyRef,
} from './circular-refs';
import { dereference, tryResolveRefSchema } from './dereference';
import { assertZodMethodName, PURE_COMMENT } from './export-emitter';
import {
  decodeDiscriminatorSeparator,
  isComponentSchemaRef,
  type PropertyRename,
  type ZodValidationSchemaDefinition,
} from './ir';
import { hasRenderablePropertyNames } from './unsupported';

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

export const resolveZodType = (
  schema: OpenApiSchemaObject,
): ResolvedZodType => {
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
export const ZOD_V4_HOSTNAME_REGEXP =
  '/^(?=.{1,253}\\.?$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\\.[a-zA-Z0-9](?:[-0-9a-zA-Z]{0,61}[0-9a-zA-Z])?)*\\.?$/';

// https://github.com/colinhacks/zod#coercion-for-primitives
export const COERCIBLE_TYPES = new Set([
  'string',
  'number',
  'boolean',
  'bigint',
  'date',
]);

export const zodMiniCoerceCall = (fn: string, args = '') => {
  assertZodMethodName(fn);
  return `${PURE_COMMENT}zod.coerce.${fn}(${args})`;
};

// Unicode property escapes (`\p{...}`) require the `u` flag; without it they
// match the literal characters `p{...}`, so the generated validator silently
// rejects valid input (#3841). Only patterns that use them get the flag,
// leaving existing outputs unchanged.
const hasUnicodePropertyEscape = (pattern: string) =>
  /(^|[^\\])(?:\\\\)*\\[pP]\{/.test(pattern);

export const buildRegExpLiteral = (pattern: string) => {
  const innerPattern = getPatternSource(pattern);
  const unicodeFlag = hasUnicodePropertyEscape(innerPattern) ? ", 'u'" : '';
  return `new RegExp('${jsStringLiteralEscape(innerPattern)}'${unicodeFlag})`;
};

export const minAndMaxTypes = new Set(['number', 'integer', 'string', 'array']);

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
export const withOwnBounds = (schema: OpenApiSchemaObject, type: string) =>
  Object.fromEntries(
    Object.entries(schema).filter(
      ([key]) => !ALL_BOUNDS.has(key) || BOUNDS_BY_TYPE[type]?.includes(key),
    ),
  );

type DirectionalFlag = 'readOnly' | 'writeOnly';

export const hasDirectionalFlag = (value: unknown, flag: DirectionalFlag) =>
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
export const removeDirectionalProperties = (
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
export const isRequiredBySibling = (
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
export const getCircularDirectionalFlag = (
  context: ContextSpec,
): DirectionalFlag | undefined =>
  context.circularRefs?.isBody
    ? 'readOnly'
    : context.circularRefs?.isResponse
      ? 'writeOnly'
      : undefined;

/** One level of a component that is part of a cycle. */
export const dereferenceCircular = (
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
export const getRequiredByMember = (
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
export const inlineCircularMembers = (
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

export const isOpenObjectSchema = (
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
export const shouldInlineForStrictSiblings = (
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
export const resolveUnionMemberSchema = (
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
export const enumNarrowsComposition = (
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

export const acceptsEnumValues = (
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
export const getObjectLevel = (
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
export const isConstraintOnlyMember = (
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
export const getDependentRequiredRefinements = (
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

// Extracts the property names a member forbids via `not`. JSON Schema forbids a
// key when `not` lists any subschema that `required`s it — i.e.
// `not: { anyOf: [{ required: [X] }, { required: [Y] }] }` means X and Y must
// be absent. Returns `undefined` when the member has no such constraint. (#3780)
export const getForbiddenKeys = (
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
export const isForbiddenKeysForm = (not: unknown): boolean => {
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
export const isPermissiveDefinition = (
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
export const leavesOutObjectEnum = (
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
export const isFaithfullyRendered = (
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
export const collectDiscriminatorValues = (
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
export const isDiscriminatableMember = (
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

/**
 * The keys of one object that `namingConvention.properties` renames. The Zod
 * schema still validates the original (wire) keys, then a transform hands out
 * the converted ones, so `zod.input` stays wire-shaped and `zod.output` matches
 * the TypeScript models.
 */
export const getPropertyRenames = (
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
export const mergePropertyRenames = (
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
export const memberRenamesKeys = (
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
export const renderRenameTransform = (renames: PropertyRename[]): string => {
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

/**
 * The export names of an operation's request schemas. A part without a schema,
 * such as a binary body, has no name.
 */
export type RequestSchemaNames = Partial<
  Record<'params' | 'queryParams' | 'headers' | 'body', string>
>;

/** Names the model of a component in the generated code of a request. */
export type GetModelType = (name: string, isBody: boolean) => string;

// The names each key has in the model of a schema. Every object converts its own
// keys, so the parts of a composition can name the same key differently.
export const getModelRenames = (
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

export const getCircularModelType = (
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
