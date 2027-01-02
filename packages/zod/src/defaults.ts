import {
  type ContextSpec,
  findCustomFormatType,
  getDynamicAnchorName,
  isBigIntModel,
  isBoolean,
  isDateFormatType,
  isDynamicReference,
  isNumber,
  isObject,
  isOctetStreamContentType,
  isString,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  resolveDynamicRef,
  stringify,
  toObjectSchema,
} from '@orval/core';
import jsesc from 'jsesc';

import { getCircularRef } from './circular-refs';
import { supportsZodXor } from './compatible-v4';
import {
  acceptsEnumValues,
  getCircularDirectionalFlag,
  getModelRenames,
  getObjectLevel,
  hasDirectionalFlag,
  resolveUnionMemberSchema,
} from './schema-helpers';

/** Escapes string defaults for safe embedding in template literals. */
export function formatDefaultValue(value: unknown): string {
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
export function formatSpreadDefault(value: unknown): string {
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
export function needsInlineDefault(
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
export const holdsCircularRef = (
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
export const isFilledDefault = (value: unknown): boolean =>
  (isObject(value) || Array.isArray(value)) && Object.keys(value).length > 0;

// The schema a default is read with. Keywords beside a ref narrow its target.
export const resolveDefaultSchema = (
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
export const isDateSchema = (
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
export const omitsNestedDefault = (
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

export const getSchemaNodeKey = (node: Record<string, unknown>): unknown =>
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
export const formatModelDefault = (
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
export const hasEncodedValue = (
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
export const getUnparsedDefault = (
  schema: OpenApiSchemaObject & { default?: unknown },
  name: string,
  context: ContextSpec,
  isZodV4: boolean,
): unknown =>
  isEndlessDefault(schema, name, context, isZodV4)
    ? fillNestedDefaults(schema.default, schema, name, context, isZodV4)
    : undefined;

// The parameter gives the default the type of the schema, which keeps its tuples.
export const renderZod3UnparsedDefault = (expr: string): string =>
  `.optional().transform((value = ${expr}) => value)`;

/**
 * Whether Zod 3 code generation emits a `.default(...)` for this schema node.
 * Mirrors `keepsDefault` in `generateZodValidationSchemaDefinition`: a string
 * `const` discards any default that differs from the `const` (and isn't `null`
 * on a nullable schema).
 */
export const hasEmittedZod3Default = (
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
