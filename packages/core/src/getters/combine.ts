import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { resolveExampleRefs, resolveObject } from '../resolvers';
import {
  atRequestEnumPath,
  getSourceAllOfIndex,
} from '../schema-graph/read-only';
import type { SchemaType } from '../types';
import {
  type ContextSpec,
  EnumGeneration,
  type GeneratorImport,
  type GeneratorSchema,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  type ScalarValue,
} from '../types';
import {
  getAtPath,
  getUndeclaredRequiredKeys,
  isNullish,
  unique,
  withRequiredKeys,
} from '../utils';
import {
  dedupeUnionType,
  getNumberWord,
  isInlineSchema,
  isNullOnlyEnum,
  isObject,
  pascal,
  toObjectSchema,
} from '../utils';
import { getCombinedEnumValue, hasEnumMetadata, getEnumMembers } from './enum';
import { getAliasedImports, getImportAliasForRefOrValue } from './imports';
import { getKey, getStringLiteralTypeUnion } from './keys';
import {
  type FormDataContext,
  getNullableObjectMember,
  isClosedEmptyObjectSchema,
} from './object';
import {
  getPropertyNamingConvention,
  getRenamedPropertyKeys,
} from './property-renames';
import { getRefInfo, isComponentRef } from './ref';
import { getScalar } from './scalar';

interface CombinedData {
  imports: GeneratorImport[];
  schemas: GeneratorSchema[];
  originalSchema: (OpenApiSchemaObject | undefined)[];
  values: string[];
  isRef: boolean[];
  isEnum: boolean[];
  types: string[];
  hasReadonlyProps: boolean;
  dependencies: string[];
  /**
   * List of all properties in all subschemas
   * - used to add missing properties in subschemas to avoid TS error described in @see https://github.com/orval-labs/orval/issues/935
   */
  allProperties: string[];
  requiredProperties: string[];
  example?: unknown;
  examples?: Record<string, unknown> | unknown[];
}

type Separator = 'allOf' | 'anyOf' | 'oneOf';
const mergeableAllOfKeys = new Set(['type', 'properties', 'required']);

/** A `const` value a runtime enum object can hold as a member. */
function isScalarConst(value: unknown): boolean {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

/**
 * A schema part that is intersected with composition siblings — an `allOf`
 * member (inline or `$ref`), or the parent's own `properties` resolved next to its
 * `allOf`/`oneOf`/`anyOf` — and that has no declared properties plus
 * `additionalProperties: false` (or `unevaluatedProperties: false`) would
 * otherwise render as `{ [key: string]: never }`. Intersecting that with the
 * siblings turns every sibling property into `never`, although the siblings
 * are where the real keys come from (and `unevaluatedProperties` counts them
 * as evaluated). Drop the closed flag for that part and keep the permissive
 * `{ [key: string]: unknown }` intersection. See #4429.
 */
function openClosedEmptyCompositionPart(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiSchemaObject | OpenApiReferenceObject {
  // A `$ref` member pointing at a standalone closed empty component would
  // otherwise intersect with that component's `never` type. Open it locally
  // by inlining the referenced schema without its closed flag; the component
  // itself keeps its `never` signature wherever it is used on its own.
  const target = isInlineSchema(schema)
    ? schema
    : derefComponentSchema(schema.$ref, context, new Set());
  if (
    target === undefined ||
    isBooleanJsonSchema(target) ||
    !isClosedEmptyObjectSchema(target)
  ) {
    return schema;
  }
  const {
    additionalProperties: _additionalProperties,
    unevaluatedProperties: _unevaluatedProperties,
    ...rest
  } = target;
  return rest as OpenApiSchemaObject;
}

function isMergeableAllOfObject(schema: OpenApiSchemaObject): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  // Must have properties to be worth merging
  if (isNullish(schema.properties)) {
    return false;
  }

  // Cannot merge if it contains nested composition
  if (schema.allOf || schema.anyOf || schema.oneOf) {
    return false;
  }

  // Only object types can be merged
  if (!isNullish(schema.type) && schema.type !== 'object') {
    return false;
  }

  // Only merge schemas with safe keys (type, properties, required)
  return Object.keys(schema).every((key) => mergeableAllOfKeys.has(key));
}

function normalizeAllOfSchema(
  schemaInput: OpenApiSchemaObject,
): OpenApiNonBooleanSchemaObject {
  const schema = toObjectSchema(schemaInput);
  const schemaAllOf = schema.allOf;
  if (!schemaAllOf) {
    return schema;
  }

  let didMerge = false;
  const schemaProperties = schema.properties;
  const schemaRequired = schema.required;
  const mergedProperties: Record<
    string,
    OpenApiSchemaObject | OpenApiReferenceObject
  > = schemaProperties ? { ...schemaProperties } : {};
  const mergedRequired = new Set(schemaRequired);
  const remainingAllOf: (OpenApiSchemaObject | OpenApiReferenceObject)[] = [];

  for (const subSchema of schemaAllOf) {
    if (
      isInlineSchema(subSchema) &&
      !isBooleanJsonSchema(subSchema) &&
      isMergeableAllOfObject(subSchema)
    ) {
      didMerge = true;
      if (subSchema.properties) {
        Object.assign(mergedProperties, subSchema.properties);
      }
      const subRequired = subSchema.required;
      if (subRequired) {
        for (const prop of subRequired) {
          mergedRequired.add(prop);
        }
      }
      continue;
    }

    remainingAllOf.push(subSchema);
  }

  if (!didMerge || remainingAllOf.length === 0) {
    return schema;
  }

  return {
    ...(schema as Record<string, unknown>),
    ...(Object.keys(mergedProperties).length > 0 && {
      properties: mergedProperties,
    }),
    ...(mergedRequired.size > 0 && { required: [...mergedRequired] }),
    ...(remainingAllOf.length > 0 && { allOf: remainingAllOf }),
  } as OpenApiNonBooleanSchemaObject;
}

/** True when the schema node itself is not a single object shape. */
function directlyEmitsNonObjectType(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  // `$ref` objects may still carry sibling keywords (OAS 3.1).
  const objectSchema = schema as OpenApiNonBooleanSchemaObject;
  if (objectSchema.enum) {
    return true;
  }
  const type = objectSchema.type as string | string[] | undefined;
  const isObjectType =
    !type ||
    type === 'object' ||
    (Array.isArray(type) && type.length === 1 && type[0] === 'object');
  if (!isObjectType) {
    return true;
  }
  return false;
}

function isDirectlyNullable(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return schema;
  }
  const objectSchema = schema as OpenApiNonBooleanSchemaObject;
  const type = objectSchema.type as string | string[] | undefined;
  return type === 'null' || (Array.isArray(type) && type.includes('null'));
}

function directlyEmitsOnlyObjectOrNull(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  const objectSchema = schema as OpenApiNonBooleanSchemaObject;
  if (objectSchema.enum) {
    return false;
  }
  const type = objectSchema.type as string | string[] | undefined;
  const hasObjectType =
    !type ||
    type === 'object' ||
    (Array.isArray(type) && type.includes('object'));
  const hasOnlyObjectAndNull =
    !type ||
    type === 'object' ||
    (Array.isArray(type) &&
      type.every((memberType) => ['object', 'null'].includes(memberType)));
  return (
    hasObjectType &&
    hasOnlyObjectAndNull &&
    Array.isArray(type) &&
    type.includes('null')
  );
}

function isEnumMember(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  return resolveObject({ schema, combined: true, context }).isEnum;
}

function hasAllEnumMembers(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  if (!isInlineSchema(schema) || isBooleanJsonSchema(schema)) {
    return false;
  }
  const compositions = [schema.allOf, schema.oneOf, schema.anyOf];
  return compositions.some(
    (members) =>
      !!members?.length &&
      members.every((member) => isEnumMember(member, context)),
  );
}

function usesCanonicalNullableOneOfObject(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean {
  if (!isInlineSchema(schema) || isBooleanJsonSchema(schema)) {
    return false;
  }
  const members = schema.oneOf;
  if (!members) {
    return false;
  }
  const isNullMember = (
    member: OpenApiSchemaObject | OpenApiReferenceObject,
  ): boolean => {
    if (!isInlineSchema(member) || isBooleanJsonSchema(member)) {
      return false;
    }
    const type = member.type as string | string[] | undefined;
    return (
      type === 'null' ||
      (Array.isArray(type) && type.length === 1 && type[0] === 'null')
    );
  };
  const nonNullMembers = members.filter((member) => !isNullMember(member));
  const nonNullMember = nonNullMembers[0];
  if (
    !members.some(isNullMember) ||
    nonNullMembers.length !== 1 ||
    !nonNullMember ||
    !isInlineSchema(nonNullMember) ||
    isBooleanJsonSchema(nonNullMember)
  ) {
    return false;
  }
  const type = nonNullMember.type as string | string[] | undefined;
  const properties = nonNullMember.properties as
    | Record<string, unknown>
    | undefined;
  return (
    (type === 'object' || (!type && !!properties)) &&
    !!properties &&
    Object.keys(properties).length > 0
  );
}

function propagatesNullAcrossRef(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  crossesComponentRefBoundary: boolean,
): boolean {
  if (!crossesComponentRefBoundary) {
    return false;
  }
  if (isDirectlyNullable(schema)) {
    return true;
  }
  if (!isInlineSchema(schema) || isBooleanJsonSchema(schema)) {
    return false;
  }
  const anyOfMembers = schema.anyOf ?? [];
  return anyOfMembers.some(
    (member) => isInlineSchema(member) && isDirectlyNullable(member),
  );
}

/**
 * True when this node can emit a branch that also omits keys contributed by
 * its `allOf` descendants. Direct non-object output escapes the full
 * intersection. Direct or inline-anyOf nullability can also escape when
 * `resolveValue` resolves this node through a component `$ref` and preserves
 * or appends `| null` outside the alias intersection. Canonical nullable oneOf
 * and all-enum sibling compositions only make the node's own properties
 * unsafe: `combineSchemas` still
 * intersects every `allOf` member with their emitted union. A non-null object
 * sibling or guaranteed properties on the parent also eliminate an
 * object-or-null member's null branch from the parent intersection, preserving
 * that member's object keys.
 */
function cannotGuaranteeAllOfPropertyKeys(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  crossesComponentRefBoundary: boolean,
  nullBranchesEliminated = false,
): boolean {
  if (
    directlyEmitsNonObjectType(schema) &&
    !(nullBranchesEliminated && directlyEmitsOnlyObjectOrNull(schema))
  ) {
    return true;
  }
  return (
    !nullBranchesEliminated &&
    propagatesNullAcrossRef(schema, crossesComponentRefBoundary)
  );
}

/**
 * True when this node's own property keys are not guaranteed in `keyof` of the
 * referenced output. Nullable, enum, scalar, array, or mixed-type nodes fail
 * directly; a missing type and OAS 3.1 `type: ['object']` remain object-capable.
 *
 * anyOf/oneOf members otherwise remain safe because `combineSchemas`
 * intersects the node's own properties into every grouped branch. The exception
 * is nullability on a component `$ref` target or one of its direct inline anyOf
 * members: `resolveValue`/`getScalar` can propagate it outside the referenced
 * wrapper's allOf intersection. Inline allOf members, reference members,
 * non-null scalars, oneOf members, and nested unions stay inside the grouped
 * intersection. An all-enum composition is also unsafe because `combineValues`
 * emits the node's properties as a separate union branch instead. Finally, the
 * canonical nullable-oneOf object shortcut emits only its inline object and
 * `null`, dropping the node's own properties.
 */
function cannotGuaranteeOwnPropertyKeys(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  crossesComponentRefBoundary: boolean,
  nullBranchesEliminated = false,
): boolean {
  return (
    cannotGuaranteeAllOfPropertyKeys(
      schema,
      crossesComponentRefBoundary,
      nullBranchesEliminated,
    ) ||
    hasAllEnumMembers(schema, context) ||
    usesCanonicalNullableOneOfObject(schema)
  );
}

/**
 * Dereference a component `$ref`, following `$ref`-to-`$ref` chains. Returns
 * `undefined` (rather than throwing like `resolveRef`) for non-component,
 * cyclic, malformed, or unresolvable refs so callers can fall back to the
 * `Extract` guard. `seenRefs` records every visited hop and doubles as the
 * cycle guard across the whole walk.
 */
function derefComponentSchema(
  $ref: string | undefined,
  context: ContextSpec,
  seenRefs: Set<string>,
): OpenApiSchemaObject | undefined {
  let current = $ref;
  while (current && !seenRefs.has(current) && isComponentRef(current)) {
    seenRefs.add(current);
    let target: unknown;
    try {
      const { refPaths } = getRefInfo(current, context);
      target = Array.isArray(refPaths)
        ? getAtPath(context.spec, refPaths)
        : undefined;
    } catch {
      // getRefInfo decodes URI components and may throw on malformed refs
      return undefined;
    }
    if (!isObject(target)) {
      return undefined;
    }
    if (
      !isInlineSchema(target as OpenApiSchemaObject | OpenApiReferenceObject)
    ) {
      // Intermediate chain hops can carry non-object-producing siblings too
      if (cannotGuaranteeAllOfPropertyKeys(target, true)) {
        return undefined;
      }
      current = (target as OpenApiReferenceObject).$ref;
      continue;
    }
    return target as OpenApiSchemaObject;
  }
  return undefined;
}

/**
 * True when this member is guaranteed to emit a non-null object. Walk the
 * original `allOf` composition so object constraints hidden behind nested
 * component refs are not lost when normalization merges an inline member into
 * its parent. `seenRefs` keeps recursive component compositions cycle-safe.
 */
function guaranteesNonNullableObject(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  seenRefs = new Set<string>(),
  crossesComponentRefBoundary = !isInlineSchema(schema),
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  if (!isInlineSchema(schema)) {
    // A nullable/non-object sibling at the ref site can be lifted outside the
    // referenced intersection, so the target cannot prove this site non-null.
    if (
      cannotGuaranteeOwnPropertyKeys(
        schema,
        context,
        crossesComponentRefBoundary,
      )
    ) {
      return false;
    }
    const resolvedSchema = derefComponentSchema(schema.$ref, context, seenRefs);
    return resolvedSchema
      ? guaranteesNonNullableObject(resolvedSchema, context, seenRefs, true)
      : false;
  }

  // resolveValue/getScalar preserve direct nullability or append nullability
  // found in a directly referenced anyOf outside the alias intersection. That
  // branch cannot be removed by a nested object within the referenced schema.
  if (propagatesNullAcrossRef(schema, crossesComponentRefBoundary)) {
    return false;
  }

  const properties = schema.properties as Record<string, unknown> | undefined;
  const type = schema.type as string | string[] | undefined;
  const isExplicitlyNonNullableObject =
    type === 'object' ||
    (Array.isArray(type) && type.length === 1 && type[0] === 'object');
  const ownSchemaGuaranteesObject =
    !cannotGuaranteeOwnPropertyKeys(
      schema,
      context,
      crossesComponentRefBoundary,
    ) &&
    (isExplicitlyNonNullableObject ||
      (!!properties && Object.keys(properties).length > 0));
  if (ownSchemaGuaranteesObject) {
    return true;
  }

  const members = schema.allOf ?? [];
  return members.some((member) =>
    guaranteesNonNullableObject(member, context, new Set(seenRefs)),
  );
}

/**
 * Collect the property keys reachable through a schema's `allOf` composition,
 * resolving component `$ref` members against the spec. Feeds the
 * pickable/unresolved split for required-override keys: a key found here is
 * provably in `keyof` of the emitted intersection, so a plain
 * `Required<Pick<T, 'k'>>` is safe even when an `additionalProperties` index
 * signature would collapse the `Extract` guard to `never` (#3748). Union
 * members are deliberately not walked, while a node's own top-level properties
 * are collected when the generator intersects them into every anyOf/oneOf
 * branch. A node's own unsafe properties are skipped without discarding keys
 * from sibling `allOf` descendants that remain in the emitted intersection.
 * Nodes that can emit a branch outside that full intersection are skipped
 * entirely, degrading to the compile-safe `Extract` guard. The component-ref
 * boundary flag mirrors the only `resolveValue` path that lifts inline anyOf
 * nullability outside the alias intersection. Parent allOf traversal also uses
 * guaranteed properties on the parent or a sibling as proof that null cannot
 * survive the full intersection.
 */
function collectDeepPropertyKeys(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  crossesComponentRefBoundary = false,
  nullBranchesEliminated = false,
  seenRefs = new Set<string>(),
): string[] {
  if (isBooleanJsonSchema(schema)) {
    return [];
  }
  const resolvesComponentRef =
    crossesComponentRefBoundary || !isInlineSchema(schema);
  // Checked before dereferencing: `$ref`-site siblings (a `type` union
  // admitting null, a scalar or mixed `type`) can change the emission just
  // like inline nodes.
  if (
    cannotGuaranteeAllOfPropertyKeys(
      schema,
      resolvesComponentRef,
      nullBranchesEliminated,
    )
  ) {
    return [];
  }
  if (!isInlineSchema(schema)) {
    const target = derefComponentSchema(schema.$ref, context, seenRefs);
    return target
      ? collectDeepPropertyKeys(
          target,
          context,
          true,
          nullBranchesEliminated,
          seenRefs,
        )
      : [];
  }
  // Bridge assertion: properties is infected by AnyOtherAttribute
  const properties = schema.properties as Record<string, unknown> | undefined;
  const keys =
    properties &&
    !cannotGuaranteeOwnPropertyKeys(
      schema,
      context,
      resolvesComponentRef,
      nullBranchesEliminated,
    )
      ? Object.keys(properties)
      : [];
  const parentPropertiesEliminateNull = keys.length > 0;
  const members = schema.allOf ?? [];
  const guaranteedObjectMembers = members.map((member) =>
    guaranteesNonNullableObject(member, context),
  );
  for (const [index, member] of members.entries()) {
    const hasObjectSibling = guaranteedObjectMembers.some(
      (isGuaranteedObject, siblingIndex) =>
        siblingIndex !== index && isGuaranteedObject,
    );
    keys.push(
      ...collectDeepPropertyKeys(
        member,
        context,
        false,
        nullBranchesEliminated ||
          parentPropertiesEliminateNull ||
          hasObjectSibling,
        seenRefs,
      ),
    );
  }
  return keys;
}

/** Whether inline `allOf` members are merged into the parent's own shape. */
function canMergeInlineAllOf(
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): boolean {
  return (
    !context.output.override.aliasCombinedTypes &&
    !schema.oneOf &&
    !schema.anyOf
  );
}

/** Whether `getScalar` emits a scalar, array or enum, ignoring `properties`. */
function ignoresProperties(schema: OpenApiNonBooleanSchemaObject): boolean {
  const type = schema.type as string | string[] | undefined;
  const types = [type ?? (schema.items ? 'array' : [])]
    .flat()
    .filter((member) => member !== 'null');
  return (
    Boolean(schema.enum) || (types.length > 0 && !types.includes('object'))
  );
}

/**
 * The names that `required` keys have in the emitted types. Each composed
 * schema renames its own properties under `namingConvention.properties`, so
 * take the names from the schemas that declare the key.
 */
function getEmittedPropertyNames(
  keys: string[],
  schemas: (OpenApiSchemaObject | OpenApiReferenceObject | undefined)[],
  context: ContextSpec,
): string[] {
  const convention = getPropertyNamingConvention(context.output);
  if (!convention) {
    return keys;
  }
  const names = new Map(keys.map((key) => [key, new Set<string>()]));
  const seenRefs = new Set<string>();
  const unionMembers: (OpenApiSchemaObject | OpenApiReferenceObject)[] = [];
  // Keys named by a declaration outside every union. A union branch may spell
  // such a key differently, but that name is not in `keyof` of the whole type.
  let settled = new Set<string>();
  const visit = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  ): void => {
    if (schema === undefined || isBooleanJsonSchema(schema)) {
      return;
    }
    if (!isInlineSchema(schema)) {
      visit(derefComponentSchema(schema.$ref, context, seenRefs));
      return;
    }
    if (ignoresProperties(schema)) {
      return;
    }
    // A type array such as `['string', 'object']` is emitted as a union.
    const types = [schema.type].flat().filter((type) => type !== 'null');
    if (types.length > 1) {
      unionMembers.push({ ...schema, type: 'object' } as OpenApiSchemaObject);
      return;
    }
    const nullableObjectMember = getNullableObjectMember(schema);
    if (nullableObjectMember) {
      visit({
        ...(nullableObjectMember as OpenApiNonBooleanSchemaObject),
        enum: undefined,
      });
      return;
    }
    // Read the shape the model is generated from: merged inline members can
    // collide, and then they keep their spec names.
    const shape = canMergeInlineAllOf(schema, context)
      ? normalizeAllOfSchema(schema)
      : schema;
    const declared = Object.keys(shape.properties ?? {});
    const renamed = new Map(
      getRenamedPropertyKeys(declared, convention).map(({ from, to }) => [
        from,
        to,
      ]),
    );
    for (const key of declared) {
      if (!settled.has(key)) {
        names.get(key)?.add(renamed.get(key) ?? key);
      }
    }
    unionMembers.push(...(shape.oneOf ?? []), ...(shape.anyOf ?? []));
    for (const member of shape.allOf ?? []) {
      visit(member);
    }
  };
  for (const schema of schemas) {
    visit(schema);
  }
  settled = new Set(keys.filter((key) => names.get(key)?.size));
  // The queue grows while it is walked when unions are nested.
  for (const member of unionMembers) {
    visit(member);
  }
  return unique(
    [...names].flatMap(([key, found]) => (found.size > 0 ? [...found] : [key])),
  );
}

interface RequiredKeys {
  /** Keys that are in `keyof` of the type. */
  pickable: string[];
  /** Keys that may not be in `keyof` of the type, or of a member of it. */
  unresolved: string[];
  /** Keys that are only in `keyof` of the type without its null branch. */
  nullable: string[];
}

/** Intersects a type with its own `keys`, made required. */
function requireKeys(
  type: string,
  { pickable, unresolved, nullable }: RequiredKeys,
  schemas: (OpenApiSchemaObject | OpenApiReferenceObject | undefined)[],
  context: ContextSpec,
): string {
  const getKeyUnion = (keys: string[]) =>
    getStringLiteralTypeUnion(getEmittedPropertyNames(keys, schemas, context));
  let result = type;
  if (pickable.length > 0) {
    result = `${result} & Required<Pick<${type}, ${getKeyUnion(pickable)}>>`;
  }
  if (unresolved.length > 0) {
    result = requireMemberKeys(result, getKeyUnion(unresolved), 'unknown');
  }
  if (nullable.length > 0) {
    result = `${result} & (Required<Pick<NonNullable<${type}>, ${getKeyUnion(nullable)}>> | null)`;
  }
  return result;
}

/**
 * Requires the keys in each member of a type that has them. `keyof` a union only
 * has the keys that all members share, so the type is distributed, which takes
 * the type parameter that `infer` declares. Members that do not extend
 * `constraint` stay as they are. With `unknown`, null drops out.
 */
function requireMemberKeys(
  type: string,
  keyUnion: string,
  constraint: 'object' | 'unknown',
): string {
  return `(${type} extends infer T ? T extends ${constraint} ? T & Required<Pick<T, Extract<keyof T, ${keyUnion}>>> : T : never)`;
}

/** Requires `keys` in an inline union member that can declare them. */
function requireInlineMemberKeys(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  keys: string[],
): OpenApiSchemaObject | OpenApiReferenceObject {
  return !isBooleanJsonSchema(member) &&
    isInlineSchema(member) &&
    (member.properties || member.allOf || member.oneOf || member.anyOf)
    ? withRequiredKeys(member, keys)
    : member;
}

/** Requires `keys` in the type of a `$ref` union member that declares them. */
function requireRefMemberKeys(
  type: string,
  target: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  keys: string[],
  context: ContextSpec,
): string {
  if (
    keys.length === 0 ||
    target === undefined ||
    isBooleanJsonSchema(target) ||
    !isInlineSchema(target)
  ) {
    return type;
  }
  const missing = keys.filter(
    (key) => !(target.properties?.[key] && target.required?.includes(key)),
  );
  const declared = new Set(collectDeepPropertyKeys(target, context, true));
  const declaredUnlessNull = new Set(
    collectDeepPropertyKeys(target, context, true, true),
  );
  const pickable = missing.filter((key) => declared.has(key));
  const nullable = missing.filter(
    (key) => !declared.has(key) && declaredUnlessNull.has(key),
  );
  // The walk does not go into unions, so only the type knows their keys.
  if (
    (target.oneOf || target.anyOf || target.allOf) &&
    missing.some((key) => !declaredUnlessNull.has(key))
  ) {
    const names = getEmittedPropertyNames(missing, [target], context);
    return requireMemberKeys(type, getStringLiteralTypeUnion(names), 'object');
  }
  if (pickable.length + nullable.length === 0) return type;
  return requireKeys(
    type.includes(' | ') ? `(${type})` : type,
    { pickable, unresolved: [], nullable },
    [target],
    context,
  );
}

interface CombineValuesOptions {
  resolvedData: CombinedData;
  resolvedValue?: ScalarValue;
  separator: Separator;
  context: ContextSpec;
  parentSchema?: OpenApiSchemaObject;
  parentNullBranchesEliminated?: boolean;
}

function combineValues({
  resolvedData,
  resolvedValue,
  separator,
  context,
  parentSchema,
  parentNullBranchesEliminated = false,
}: CombineValuesOptions) {
  const isAllEnums = resolvedData.isEnum.every(Boolean);

  if (isAllEnums) {
    return `${resolvedData.values.join(` | `)}${
      resolvedValue ? ` | ${resolvedValue.value}` : ''
    }`;
  }

  if (separator === 'allOf') {
    // Wrap values containing unions in parens to preserve precedence
    // e.g. allOf: [A, oneOf: [B, C]] should be A & (B | C), not A & B | C
    let resolvedDataValue = resolvedData.values
      .map((v) => (v.includes(' | ') ? `(${v})` : v))
      .join(` & `);
    if (resolvedData.originalSchema.length > 0 && resolvedValue) {
      // Bridge: discriminator is typed but AnyOtherAttribute infects access
      interface Discriminator {
        propertyName?: string;
        mapping?: Record<string, string>;
      }
      const discriminatedPropertySchemas = resolvedData.originalSchema.filter(
        (s): s is OpenApiNonBooleanSchemaObject =>
          s !== undefined &&
          !isBooleanJsonSchema(s) &&
          Boolean(
            (s.discriminator as Discriminator | undefined)?.propertyName &&
            resolvedValue.value.includes(
              ` ${(s.discriminator as Discriminator | undefined)?.propertyName}:`,
            ),
          ),
      );
      if (discriminatedPropertySchemas.length > 0) {
        resolvedDataValue = `Omit<${resolvedDataValue}, ${getStringLiteralTypeUnion(
          discriminatedPropertySchemas.map(
            (s) =>
              (s.discriminator as Discriminator | undefined)?.propertyName ??
              '',
          ),
        )}>`;
      }
    }
    // Also wrap resolvedValue if it contains union (sibling pattern: allOf + oneOf at same level)
    const resolvedValueStr = resolvedValue?.value.includes(' | ')
      ? `(${resolvedValue.value})`
      : resolvedValue?.value;
    const joined = `${resolvedDataValue}${
      resolvedValue ? ` & ${resolvedValueStr}` : ''
    }`;

    // Parent object may have set required properties that only exist in child
    // objects. Make sure the resulting object has these properties as required,
    // but there is no need to override properties that are already required
    const parentObject =
      parentSchema !== undefined && !isBooleanJsonSchema(parentSchema)
        ? parentSchema
        : undefined;
    const parentProperties = parentObject?.properties as
      | Record<string, unknown>
      | undefined;
    const parentRequiredProperties = parentObject?.required;
    const overrideRequiredProperties = resolvedData.requiredProperties.filter(
      (prop) =>
        !resolvedData.originalSchema.some((schema) => {
          if (schema === undefined || isBooleanJsonSchema(schema)) return false;
          const props = schema.properties;
          const req = schema.required;
          return Boolean(props?.[prop] && req?.includes(prop));
        }) &&
        !(parentProperties?.[prop] && parentRequiredProperties?.includes(prop)),
    );
    // `joined` intersects the parent's own object emission with every allOf
    // member, so guaranteed own keys are just as safe to Pick as keys proven
    // reachable through the member composition. A scalar/nullable/union parent
    // may declare properties without emitting them on every branch, so keep
    // those on the Extract-guarded path.
    const pickableParentProperties =
      parentSchema &&
      parentProperties &&
      !cannotGuaranteeOwnPropertyKeys(
        parentSchema,
        context,
        false,
        parentNullBranchesEliminated,
      )
        ? Object.keys(parentProperties)
        : [];
    // A nullable object parent's keys are not in `keyof joined`, but they are
    // guaranteed on `NonNullable<joined>`. Keep the Extract fallback for the
    // full nullable type and separately require these known keys on its object
    // branch. Passing nullBranchesEliminated=true asks the same safety checks
    // whether nullability is the only reason the own keys are unavailable.
    const pickableNonNullParentProperties =
      parentSchema &&
      parentProperties &&
      !cannotGuaranteeOwnPropertyKeys(parentSchema, context, false, true)
        ? Object.keys(parentProperties)
        : [];
    // Keep the parent keys local to required-key handling: `allProperties`
    // also drives unionAddMissingProperties for other separators and
    // intentionally contains member keys only.
    const pickableProperties = new Set([
      ...resolvedData.allProperties,
      ...pickableParentProperties,
    ]);
    const pickableRequiredProperties = overrideRequiredProperties.filter(
      (prop) => pickableProperties.has(prop),
    );
    const unresolvedRequiredProperties = overrideRequiredProperties.filter(
      (prop) => !pickableProperties.has(prop),
    );
    const nullableParentRequiredProperties =
      unresolvedRequiredProperties.filter((prop) =>
        pickableNonNullParentProperties.includes(prop),
      );
    return requireKeys(
      joined,
      {
        pickable: pickableRequiredProperties,
        unresolved: unresolvedRequiredProperties,
        nullable: nullableParentRequiredProperties,
      },
      [parentSchema, ...resolvedData.originalSchema],
      context,
    );
  }

  let values = resolvedData.values;
  const hasObjectSubschemas = resolvedData.allProperties.length;
  if (hasObjectSubschemas && context.output.unionAddMissingProperties) {
    values = []; // the list of values will be rebuilt to add missing properties (if exist) in subschemas
    for (let i = 0; i < resolvedData.values.length; i += 1) {
      const subSchema = resolvedData.originalSchema[i];
      if (
        subSchema === undefined ||
        isBooleanJsonSchema(subSchema) ||
        subSchema.type !== 'object' ||
        subSchema.additionalProperties === true ||
        !subSchema.properties
      ) {
        values.push(resolvedData.values[i]);
        continue;
      }

      const subSchemaProps = subSchema.properties as Record<string, unknown>;
      const missingProperties = unique(
        resolvedData.allProperties.filter(
          (p) => !Object.keys(subSchemaProps).includes(p),
        ),
      );
      values.push(
        `${resolvedData.values[i]}${
          missingProperties.length > 0
            ? ` & {${missingProperties.map((p) => `${getKey(p)}?: never`).join('; ')}}`
            : ''
        }`,
      );
    }
  }

  if (resolvedValue) {
    const resolvedValueStr = resolvedValue.value.includes(' | ')
      ? `(${resolvedValue.value})`
      : resolvedValue.value;
    return values
      .map((value) => {
        const valueStr = value.includes(' | ') ? `(${value})` : value;
        return `(${valueStr} & ${resolvedValueStr})`;
      })
      .join(' | ');
  }

  return values.join(' | ');
}

export function combineSchemas({
  name,
  schema: schemaInput,
  separator,
  context,
  nullable,
  formDataContext,
}: {
  name?: string;
  schema: OpenApiSchemaObject;
  separator: Separator;
  context: ContextSpec;
  nullable: string;
  formDataContext?: FormDataContext;
}): ScalarValue {
  const schema = toObjectSchema(schemaInput);
  const originalAllOfMembers = schema.allOf ?? [];
  const parentNullBranchesEliminated =
    separator === 'allOf' &&
    originalAllOfMembers.some((member) =>
      guaranteesNonNullableObject(member, context),
    );

  // Normalize allOf schemas by merging inline objects into parent (fixes #2458)
  // Only applies when: using allOf, not in v7 compat mode, no sibling oneOf/anyOf
  const normalizedSchema =
    separator === 'allOf' && canMergeInlineAllOf(schema, context)
      ? normalizeAllOfSchema(schema)
      : schema;

  // Bridge assertions: AnyOtherAttribute infects all schema property access
  const items = normalizedSchema[separator] ?? [];

  const resolvedData: CombinedData = {
    values: [],
    imports: [],
    schemas: [],
    isEnum: [], // check if only enums
    isRef: [],
    types: [],
    dependencies: [],
    originalSchema: [],
    allProperties: [],
    hasReadonlyProps: false,
    example: schema.example as unknown,
    examples: resolveExampleRefs(
      schema.examples as
        | Record<string, OpenApiReferenceObject | { value?: unknown }>
        | undefined,
      context,
    ),
    requiredProperties:
      separator === 'allOf' ? [...(normalizedSchema.required ?? [])] : [],
  };
  // The keys a union requires apply to each member. Those of its own
  // `properties` are required there, as they are intersected with each member.
  const unionRequiredKeys =
    separator === 'allOf' ? [] : getUndeclaredRequiredKeys(normalizedSchema);
  for (const [index, subSchema] of items.entries()) {
    // aliasCombinedTypes (v7 compat): create intermediate types like ResponseAnyOf
    // v8 default: propName stays undefined so combined types are inlined directly
    let propName: string | undefined;
    if (context.output.override.aliasCombinedTypes) {
      propName = name ? name + pascal(separator) : undefined;
      if (propName && resolvedData.schemas.length > 0) {
        propName =
          propName + pascal(getNumberWord(resolvedData.schemas.length + 1));
      }
    }

    const resolvedValue = resolveObject({
      schema:
        separator === 'allOf'
          ? openClosedEmptyCompositionPart(subSchema, context)
          : requireInlineMemberKeys(subSchema, unionRequiredKeys),
      propName,
      combined: true,
      context: atRequestEnumPath(
        context,
        separator,
        separator === 'allOf' ? getSourceAllOfIndex(subSchema, index) : index,
      ),
      formDataContext,
    });

    // Collect `required` from each allOf member's resolved schema. A member may
    // carry only `required` (a constraint-only overlay) and contribute those
    // keys to properties defined in a sibling member — including when the
    // overlay is itself a `$ref` whose `required` lives in the referenced
    // schema. Reading `resolvedValue.originalSchema` (the dereferenced target
    // for component refs) covers both inline and `$ref` overlays, unlike the
    // raw member which hides `required` behind an unresolved `$ref` or fails
    // the `isSchema` gate when it has no `type`/`properties`. See #3663.
    if (separator === 'allOf') {
      const memberRequired =
        !isBooleanJsonSchema(resolvedValue.originalSchema) &&
        resolvedValue.originalSchema.required;
      if (Array.isArray(memberRequired)) {
        resolvedData.requiredProperties.push(...memberRequired);
      }
    }

    const aliasedImports = getAliasedImports({
      context,
      name,
      resolvedValue,
    });

    const value = getImportAliasForRefOrValue({
      context,
      resolvedValue,
      imports: aliasedImports,
    });

    resolvedData.values.push(
      isInlineSchema(subSchema)
        ? value
        : requireRefMemberKeys(
            value,
            resolvedValue.originalSchema,
            unionRequiredKeys,
            context,
          ),
    );
    resolvedData.imports.push(...aliasedImports);
    resolvedData.schemas.push(...resolvedValue.schemas);
    resolvedData.dependencies.push(...resolvedValue.dependencies);
    resolvedData.isEnum.push(resolvedValue.isEnum);
    resolvedData.types.push(resolvedValue.type);
    resolvedData.isRef.push(resolvedValue.isRef);
    resolvedData.originalSchema.push(resolvedValue.originalSchema);
    if (resolvedValue.hasReadonlyProps) {
      resolvedData.hasReadonlyProps = true;
    }

    if (resolvedValue.type === 'object') {
      if (
        separator === 'allOf' &&
        typeof resolvedValue.originalSchema !== 'boolean' &&
        isInlineSchema(resolvedValue.originalSchema)
      ) {
        // Walk the member's allOf composition so required keys living behind
        // a nested `$ref` count as resolvable (#3748). Union separators keep
        // the shallow collection: their `allProperties` also feeds
        // unionAddMissingProperties (#935), which must only see each member's
        // own top-level keys.
        resolvedData.allProperties.push(
          ...collectDeepPropertyKeys(
            resolvedValue.originalSchema,
            context,
            !isInlineSchema(subSchema),
          ),
        );
      } else {
        // Bridge: originalSchema.properties is infected by AnyOtherAttribute
        const originalProps = !isBooleanJsonSchema(resolvedValue.originalSchema)
          ? resolvedValue.originalSchema.properties
          : undefined;
        if (originalProps) {
          resolvedData.allProperties.push(...Object.keys(originalProps));
        }
      }
    }
  }

  const isAllEnums = resolvedData.isEnum.every(
    (isEnum, index) =>
      isEnum || isNullOnlyEnum(resolvedData.originalSchema[index]),
  );
  // OAS 3.1 spells a nullable enum as `anyOf: [{enum: [...]}, {type: 'null'}]`.
  // Without this, the {type: 'null'} variant flips `isEnum` to false and the
  // enum gets inlined instead of extracted as a named type — the
  // {type: ['string','null'], enum: [...]} spelling already extracts. Treat
  // null-only variants as transparent so the caller's `isEnum && !isRef`
  // branch (query-params, schema-definition, resolvers/object) extracts via
  // getEnum, whose `stripNullUnion` handling already preserves the trailing
  // ` | null`. See issue #2710.
  //
  // Guards:
  // - `allOf` semantics are intersection, not union — `allOf: [{enum}, {null}]`
  //   does not describe a nullable enum, so restrict to `anyOf`/`oneOf`.
  // - Non-null branches must be inline enums (`!isRef`). For `$ref + null`
  //   the existing referenced enum should be reused; routing through
  //   `getEnum` would emit a parallel const that nests the original ref
  //   (e.g. `{Status: Status}`) instead of spreading or aliasing it.
  const isUnionLikeSeparator = separator === 'anyOf' || separator === 'oneOf';
  const isNullableEnumComposition =
    isUnionLikeSeparator &&
    !isAllEnums &&
    resolvedData.isEnum.some(Boolean) &&
    resolvedData.isEnum.every(
      (isEnum, index) =>
        (isEnum && !resolvedData.isRef[index]) ||
        resolvedData.types[index] === 'null',
    );

  const enumMembers = getEnumMembers(schema);
  const hasAnnotatedEnum = hasEnumMetadata(enumMembers);
  // An annotated `const` branch is not flagged `isEnum`, so the metadata path
  // cannot require `isAllEnums`. It still needs every branch to be a value the
  // runtime enum object can hold (`enum`, scalar `const` or `null`): any other
  // branch, such as an array, would be dropped from the merged enum (#4239),
  // and an object or array `const` would be stringified into invalid code.
  const isEveryBranchEnumLike = resolvedData.isEnum.every((isEnum, index) => {
    const branch = resolvedData.originalSchema[index];
    return (
      isEnum ||
      isNullOnlyEnum(branch) ||
      resolvedData.types[index] === 'null' ||
      (isObject(branch) && 'const' in branch && isScalarConst(branch.const))
    );
  });
  // Annotated enum compositions need a runtime enum object to preserve member
  // metadata. Unannotated compositions keep their existing union behavior.
  const isAvailableToGenerateCombinedEnum =
    (isAllEnums || (hasAnnotatedEnum && isEveryBranchEnumLike)) &&
    name &&
    items.length > 1 &&
    context.output.override.enumGenerationType !== EnumGeneration.UNION;

  // Only generate a combined const when enum values exist at runtime.
  if (isAvailableToGenerateCombinedEnum) {
    const {
      value: combinedEnumValue,
      valueImports,
      hasNull,
    } = getCombinedEnumValue(
      resolvedData.values.map((value, index) => ({
        value,
        isRef: resolvedData.isRef[index],
        schema: resolvedData.originalSchema[index],
      })),
    );

    const newEnum = `export const ${pascal(name)} = ${combinedEnumValue}`;
    const valueImportSet = new Set(valueImports);
    const enumNullSuffix =
      hasNull && !nullable.includes('null') ? ' | null' : '';
    const typeSuffix = `${nullable}${enumNullSuffix}`;

    return {
      value: `typeof ${pascal(name)}[keyof typeof ${pascal(name)}]${typeSuffix}`,
      imports: [
        {
          name: pascal(name),
        },
      ],
      schemas: [
        ...resolvedData.schemas,
        {
          imports: resolvedData.imports
            .filter((toImport) =>
              valueImportSet.has(toImport.alias ?? toImport.name),
            )
            .map<GeneratorImport>((toImport) => ({
              ...toImport,
              values: true,
            })),
          model: newEnum,
          name: name,
          kind: 'enum',
        },
      ],
      isEnum: false,
      type: 'object' as SchemaType,
      isRef: false,
      hasReadonlyProps: resolvedData.hasReadonlyProps,
      dependencies: resolvedData.dependencies,
      example: schema.example as unknown,
      examples: resolveExampleRefs(
        schema.examples as
          | Record<string, OpenApiReferenceObject | { value?: unknown }>
          | undefined,
        context,
      ),
    };
  }

  let resolvedValue: ScalarValue | undefined;

  const normalizedProperties = normalizedSchema.properties;
  const schemaOneOf = schema.oneOf;
  const schemaAnyOf = schema.anyOf;

  // A discriminator parent whose oneOf/anyOf members inherit the parent via
  // allOf already carries the parent's own properties in every variant
  // (resolveDiscriminators pushes them down). Intersecting the parent's
  // property type onto each variant again just repeats those fields in every
  // union branch. Detect the cycle by checking whether any resolved allOf
  // entry in a variant overlaps with the parent's own property keys — the
  // $ref is already dereferenced at this point so we match on property names.
  // Plain discriminator unions where variants do NOT inherit the parent still
  // need the parent fields intersected. See #3826.
  const unionMembers =
    (separator === 'oneOf'
      ? schemaOneOf
      : separator === 'anyOf'
        ? schemaAnyOf
        : undefined) ?? [];
  const parentPropKeys = new Set(Object.keys(normalizedProperties ?? {}));
  const isDiscriminatedRefCycle =
    !!schema.discriminator &&
    unionMembers.length > 0 &&
    unionMembers.every(
      (member) =>
        /* oxlint-disable typescript/no-unnecessary-condition */
        typeof member === 'object' && member !== null && '$ref' in member,
      /* oxlint-enable typescript/no-unnecessary-condition */
    ) &&
    unionMembers.some((member) => {
      if (
        /* oxlint-disable typescript/no-unnecessary-condition */
        typeof member !== 'object' ||
        member === null ||
        !('$ref' in member)
        /* oxlint-enable typescript/no-unnecessary-condition */
      ) {
        return false;
      }
      const ref = (member as OpenApiReferenceObject).$ref;
      if (!ref) return false;
      const refName = ref.split('/').pop();
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      const refSchema = context.spec?.components?.schemas?.[refName ?? ''];
      const allOf =
        refSchema !== undefined && !isBooleanJsonSchema(refSchema)
          ? refSchema.allOf
          : undefined;
      return (allOf ?? []).some((entry) => {
        if (isBooleanJsonSchema(entry)) {
          return false;
        }
        if ('$ref' in entry) {
          return !!entry.$ref && entry.$ref.endsWith('/' + name);
        }
        const entryProps = Object.keys(
          (entry as OpenApiNonBooleanSchemaObject).properties ?? {},
        );
        return entryProps.some((key) => parentPropKeys.has(key));
      });
    });

  if (normalizedProperties && !isDiscriminatedRefCycle) {
    resolvedValue = getScalar({
      // The parent's own (possibly empty) properties are intersected with the
      // composition members, which contribute the real keys, so a closed flag
      // on an empty parent must not render as `{ [key: string]: never }`.
      item: openClosedEmptyCompositionPart(
        Object.fromEntries(
          Object.entries(normalizedSchema).filter(([key]) => key !== separator),
        ) as OpenApiSchemaObject,
        context,
      ) as OpenApiSchemaObject,
      name,
      context,
      formDataContext,
    });
  } else if (separator === 'allOf' && (schemaOneOf || schemaAnyOf)) {
    // Handle sibling pattern: allOf + oneOf/anyOf at same level
    // e.g. { allOf: [A], oneOf: [B, C] } should produce A & (B | C)
    const siblingCombiner = schemaOneOf ? 'oneOf' : 'anyOf';
    const siblingSchemas = schemaOneOf ?? schemaAnyOf;
    resolvedValue = combineSchemas({
      schema: {
        [siblingCombiner]: siblingSchemas,
        required: normalizedSchema.required,
      },
      name,
      separator: siblingCombiner,
      context,
      nullable: '',
    });
  }

  const value = combineValues({
    resolvedData,
    separator,
    resolvedValue,
    context,
    parentSchema: normalizedSchema,
    parentNullBranchesEliminated,
  });

  return {
    value: dedupeUnionType(value + nullable),
    imports: resolvedValue
      ? [...resolvedData.imports, ...resolvedValue.imports]
      : resolvedData.imports,
    schemas: resolvedValue
      ? [...resolvedData.schemas, ...resolvedValue.schemas]
      : resolvedData.schemas,
    dependencies: resolvedValue
      ? [...resolvedData.dependencies, ...resolvedValue.dependencies]
      : resolvedData.dependencies,
    isEnum: isNullableEnumComposition,
    type: 'object' as SchemaType,
    isRef: false,
    hasReadonlyProps:
      resolvedData.hasReadonlyProps ||
      (resolvedValue?.hasReadonlyProps ?? false),
    example: schema.example as unknown,
    examples: resolveExampleRefs(
      schema.examples as
        | Record<string, OpenApiReferenceObject | { value?: unknown }>
        | undefined,
      context,
    ),
  };
}
