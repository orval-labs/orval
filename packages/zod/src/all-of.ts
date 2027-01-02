/* oxlint-disable typescript/no-unsafe-assignment */

import { isObject, isString, type ZodVariantOption } from '@orval/core';

import { zodMiniCall } from './export-emitter';
import {
  copyEntry,
  decodeDiscriminatorSeparator,
  getBaseArgs,
  getFunctionArgs,
  getObjectDefault,
  hasAnyFunction,
  hasBaseFunction,
  INT32_MAX,
  INT32_MIN,
  isExplicitlyClosed,
  isFunction,
  isNamed,
  isUnparsedDefault,
  markExplicitlyClosed,
  type ZodFunctionName,
  type ZodValidationSchemaDefinition,
} from './ir';
import {
  childDefinitions,
  getObjectProperties,
  getUnionMembers,
  isObjectFunction,
  isUnionEntry,
  someEntry,
} from './json-input';

// Undeclared keys an object lets through: `'any'` for `additionalProperties:
// true` / `{}`, or the `.catchall()` schema for a typed `additionalProperties`.
type AdditionalKeys = 'any' | ZodValidationSchemaDefinition | undefined;

interface MergedDefault {
  fn: 'default' | 'prefault';
  expr: string;
  consts: string[];
  /** Whether Zod 3 has to set it without parsing, see `isUnparsedDefault`. */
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

export const isPlainObjectPart = (
  part: ZodValidationSchemaDefinition,
): boolean =>
  part.functions.length > 0 &&
  isObjectFunction(part.functions[0][0], part.functions[0][1]);

export const isNullablePart = (
  part: ZodValidationSchemaDefinition,
): boolean => {
  if (hasAnyFunction(part, ['nullable', 'nullish'])) return true;
  const inner = getBaseArgs(part, 'allOf');
  if (inner) {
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
    (item) => isFunction(item, 'default') || isFunction(item, 'prefault'),
  );
  if (!entry || typeof entry[1] !== 'string') return undefined;
  return {
    fn: entry[0] as 'default' | 'prefault',
    expr: entry[1],
    value: getObjectDefault(entry),
    isUnparsed: isUnparsedDefault(entry),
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
  if (value === null && hasAnyFunction(definition, ['nullable', 'nullish'])) {
    return true;
  }
  const functions = constraints(definition);
  const literals = literalValuesOf(functions);
  if (typeof value === 'object' && value !== null) {
    if (literals) return false;
    return !isPlainType(functions[0]?.[0]);
  }
  const key = isString(value) ? `s:${value}` : `v:${String(value)}`;
  if (literals) return literals.includes(key);
  const type = functions[0]?.[0];
  return !isPlainType(type) || fitsType(type, key);
};

const isObjectUnionPart = (part: ZodValidationSchemaDefinition): boolean =>
  part.functions.length > 0 &&
  isUnionEntry(part.functions[0]) &&
  mayBeObject(part);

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
    const args = getObjectProperties(part.functions[0]);
    if (args === undefined) continue;
    for (const [key, definition] of Object.entries(args)) {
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
  const [union, ...otherUnions] = flat.filter(isObjectUnionPart);
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (!union) return true;
  return getUnionMembers(union).some((member) =>
    agreeOnDefault([member, ...otherUnions], value, declared),
  );
};

export const mergeAllOfDefaults = (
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
export const splitFunctionsAtNullable = (
  fns: ZodValidationSchemaDefinition['functions'],
): {
  before: ZodValidationSchemaDefinition['functions'];
  after: ZodValidationSchemaDefinition['functions'];
} => {
  const nullableIndex = fns.findIndex(
    (entry) => isFunction(entry, 'nullable') || isFunction(entry, 'nullish'),
  );
  if (nullableIndex === -1) {
    return { before: fns, after: [] };
  }
  return {
    before: fns.slice(0, nullableIndex),
    after: fns.slice(nullableIndex + 1),
  };
};

export const hasRenamedKeys = (
  parts: ZodValidationSchemaDefinition[],
): boolean => parts.some((part) => hasAnyFunction(part, ['renameKeys']));

const isUnconstrainedAdditionalValue = (
  valueDef: ZodValidationSchemaDefinition,
): boolean => {
  const core = valueDef.functions.filter(
    ([fn]) => !ANNOTATION_FUNCTIONS.has(fn),
  );
  return (
    core.length === 0 ||
    (core.length === 1 &&
      (isFunction(core[0], 'unknown') || isFunction(core[0], 'any')))
  );
};

// The key schema of a record part, or undefined when it accepts every key, as a
// bare `string` does.
const getConstrainedKeySchema = ({
  functions,
}: ZodValidationSchemaDefinition):
  | ZodValidationSchemaDefinition
  | undefined => {
  const base = functions[0];
  if (!isFunction(base, 'additionalProperties')) return undefined;
  const { propertyNames } = base[1];
  return propertyNames?.functions.some(
    (entry) =>
      !isFunction(entry, 'string') && !ANNOTATION_FUNCTIONS.has(entry[0]),
  )
    ? propertyNames
    : undefined;
};

// A record that checks the wire keys of a merged object and outputs `{}`, to
// intersect with that object. It parses the raw input, so a key that a default
// adds is not checked, and its output brings no wire key back. Zod 4 drops the
// unrecognized keys that only one side of an intersection reports, so for a
// closed object the record rejects undeclared keys as well.
export const renderKeyCheck = (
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
    (entry) =>
      isFunction(entry, 'passthrough') ||
      isFunction(entry, 'nullable') ||
      isFunction(entry, 'nullish') ||
      isFunction(entry, 'default') ||
      isFunction(entry, 'prefault') ||
      isFunction(entry, 'refine') ||
      ANNOTATION_FUNCTIONS.has(entry[0]),
  );

export const isAbsorbedOpenPart = (
  part: ZodValidationSchemaDefinition,
): boolean => {
  const { functions } = part;
  if (functions.length === 0) return false;
  const [, objectArgs] = functions[0];
  if (!isAllowedOpenPartTail(functions.slice(1))) return false;
  const recordValue = getBaseArgs(part, 'additionalProperties');
  if (recordValue) return isUnconstrainedAdditionalValue(recordValue);
  return (
    hasBaseFunction(part, 'looseObject') &&
    (!isObject(objectArgs) || Object.keys(objectArgs).length === 0)
  );
};

// Flatten an `allOf` of object definitions into one property set, or null
// when a part isn't a plain object (the caller then falls back to an
// intersection). Later parts override earlier ones (derived over base). The
// merged object stays open when any part is open, so the parts' declared keys
// and the extra keys `additionalProperties` allows all survive. (#4305)
export const mergeAllOfObjectParts = (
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
    allowOpenParts && allOfArgs.some((part) => isExplicitlyClosed(part));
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
    const partProperties = getObjectProperties(functions[0]) ?? {};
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
      if (allowOpenParts && hasAnyFunction(part, ['passthrough'])) {
        hasAbsorbedOpenPart = true;
      }
      continue;
    }
    if (
      hasBaseFunction(part, 'looseObject') ||
      hasAnyFunction(part, ['passthrough'])
    ) {
      allowsAny = true;
    }
    const next = getFunctionArgs(part, 'catchall');
    if (next) {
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
    closed: allOfArgs.some((part) => !hasBaseFunction(part, 'openObject')),
    explicitlyClosed: hasExplicitlyClosed,
    nullable: nullableOverride ?? allOfArgs.every(isNullablePart),
    keySchemas,
    defaultEntry,
  };
};

/** Whether a non-empty list of `allOf` parts all accept `null`. */
export const isAllNullable = (
  parts: ZodValidationSchemaDefinition[],
): boolean => parts.length > 0 && parts.every(isNullablePart);

// The merge that both emitters start from: the flattened parts, and the one
// object they make, or null when a part isn't a plain object. The object is
// nullable when every `allOf` member is, unless the caller decided that.
export const mergeAllOfObjects = (
  allOfArgs: ZodValidationSchemaDefinition[],
  nullableOverride?: boolean,
  allowOpenParts = false,
): {
  parts: ZodValidationSchemaDefinition[];
  merged: MergedAllOfObject | null;
} => {
  const allNullable = nullableOverride ?? isAllNullable(allOfArgs);
  const defaultEntry = mergeAllOfDefaults(allOfArgs);
  const parts = flattenAllOf(allOfArgs);
  const merged = mergeAllOfObjectParts(
    parts,
    allNullable,
    defaultEntry,
    allowOpenParts,
  );
  return { parts, merged };
};

// Whether a definition can render as an object. A named schema is rendered
// elsewhere, so it counts. A bare `type: object` declares no key to share.
const mayBeObject = ({ functions }: ZodValidationSchemaDefinition): boolean => {
  if (functions.length === 0) return false;
  const base = functions[0];
  if (isFunction(base, 'namedRef')) return true;
  if (isFunction(base, 'allOf') || isUnionEntry(base)) {
    return base[1].some(mayBeObject);
  }
  return isObjectFunction(base[0], base[1]);
};

const NON_STRING_FUNCTIONS = new Set<string>([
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
] satisfies ZodFunctionName[]);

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
  const [base, ...rest] = functions;
  const [fn, args] = base;
  let accepted: AcceptedValues;
  if (isFunction(base, 'allOf') || isUnionEntry(base)) {
    const members = base[1].map(acceptedValues);
    const accepts = (kind: keyof AcceptedValues) =>
      isFunction(base, 'allOf')
        ? members.every((member) => member[kind])
        : members.some((member) => member[kind]);
    accepted = {
      string: accepts('string'),
      everyString: accepts('everyString'),
      other: accepts('other'),
    };
  } else {
    const isAny = isFunction(base, 'unknown') || isFunction(base, 'any');
    const isOther =
      NON_STRING_FUNCTIONS.has(fn) ||
      (isFunction(base, 'literal') && !isString(args));
    accepted = {
      string: !isOther,
      everyString: isAny || isFunction(base, 'string'),
      // A date reaches a coerced schema as plain text or, as most clients send
      // a `Date`, as a JSON string.
      other: isAny || isOther || isFunction(base, 'date'),
    };
  }
  return {
    string: accepted.string,
    everyString:
      accepted.everyString &&
      rest.every(
        (entry) =>
          PRESENCE_FUNCTIONS.has(entry[0]) ||
          ANNOTATION_FUNCTIONS.has(entry[0]) ||
          isFunction(entry, 'default') ||
          isFunction(entry, 'prefault'),
      ),
    other:
      accepted.other ||
      rest.some(
        (entry) =>
          isFunction(entry, 'nullable') || isFunction(entry, 'nullish'),
      ),
  };
};

export const hasBinaryMember = (
  definitions: ZodValidationSchemaDefinition[],
  blobTypeName: string,
): boolean =>
  definitions.some(({ functions }) => {
    const first = functions.at(0);
    if (!first) return false;
    if (isFunction(first, 'instanceof') && first[1] === blobTypeName) {
      return true;
    }
    return isUnionEntry(first) && hasBinaryMember(first[1], blobTypeName);
  });

export const acceptsStringDefinition = ({
  functions,
}: ZodValidationSchemaDefinition): boolean => {
  if (functions.length === 0) return true;
  const base = functions[0];
  if (isFunction(base, 'allOf')) {
    return base[1].every(acceptsStringDefinition);
  }
  if (isUnionEntry(base)) {
    return base[1].some(acceptsStringDefinition);
  }
  return !(
    isFunction(base, 'instanceof') ||
    isFunction(base, 'date') ||
    NON_STRING_FUNCTIONS.has(base[0]) ||
    (isFunction(base, 'literal') && !isString(base[1]))
  );
};

// How hono reads a query parameter declared with `content` from the raw query
// string. The clients send a string without quotes and any other value as
// JSON, so a text that is a valid string is never decoded.
export const getJsonDecoding = (
  definition: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition['decodeJson'] => {
  const { string, everyString, other } = acceptedValues(definition);
  if (!string) return 'always';
  return other && !everyString ? 'fallback' : undefined;
};

const isFlattenableAllOf = (part: ZodValidationSchemaDefinition): boolean =>
  hasBaseFunction(part, 'allOf') &&
  part.functions
    .slice(1)
    .every(
      (entry) =>
        isFunction(entry, 'refine') ||
        isFunction(entry, 'nullable') ||
        ANNOTATION_FUNCTIONS.has(entry[0]),
    );

// The part with `.nullable()`, placed before the functions that follow it in a
// generated definition. A part that is nullable already gets its refinements
// moved before it, as the added `.nullable()` lets `null` skip them.
const withNullable = (
  part: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition => {
  let functions: ZodValidationSchemaDefinition['functions'];
  if (hasAnyFunction(part, ['nullable', 'nullish'])) {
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
      (entry) =>
        isFunction(entry, 'default') ||
        isFunction(entry, 'prefault') ||
        ANNOTATION_FUNCTIONS.has(entry[0]),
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
  if (isExplicitlyClosed(part)) markExplicitlyClosed(copy);
  return copy;
};

export const flattenAllOf = (
  parts: ZodValidationSchemaDefinition[],
): ZodValidationSchemaDefinition[] =>
  parts.flatMap((part) => {
    const rawInner = getBaseArgs(part, 'allOf');
    if (!rawInner || !isFlattenableAllOf(part)) return [part];
    const innerMayAcceptNull =
      rawInner.length > 0 &&
      rawInner.every((inner) => restrictToNull(inner) !== undefined);
    const tail = part.functions.slice(1);
    const tailNullableIdx = tail.findIndex((entry) =>
      isFunction(entry, 'nullable'),
    );
    // `(A & B) | null` accepts the same values as `(A | null) & (B | null)`.
    const flatInner = flattenAllOf(rawInner);
    const inner =
      tailNullableIdx === -1 ? flatInner : flatInner.map(withNullable);
    const preRefines: ZodValidationSchemaDefinition['functions'] = [];
    const postRefines: ZodValidationSchemaDefinition['functions'] = [];
    for (let idx = 0; idx < tail.length; idx++) {
      const entry = tail[idx];
      if (!isFunction(entry, 'refine')) continue;
      // An outer `.nullable()` lets `null` skip the refinements before it. With
      // no outer one, they run on the `null` that the inner parts accept.
      if (tailNullableIdx === -1 ? innerMayAcceptNull : idx > tailNullableIdx) {
        postRefines.push(entry);
      } else {
        preRefines.push(entry);
      }
    }
    const partClosed = isExplicitlyClosed(part);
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
      mayBeObject(item) && !hasBaseFunction(item, 'namedRef');
    const renamedIdx = inner.findLastIndex(
      (item) => canHoldRefinement(item) && hasRenamedKeys([item]),
    );
    const targetIdx =
      renamedIdx === -1 ? inner.findLastIndex(canHoldRefinement) : renamedIdx;
    if (targetIdx === -1) return [part];
    const target = inner[targetIdx];
    const nullableIdx = target.functions.findIndex(
      (entry) => isFunction(entry, 'nullable') || isFunction(entry, 'nullish'),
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
    if (partClosed || isExplicitlyClosed(target)) {
      markExplicitlyClosed(updated);
    }
    return inner.with(targetIdx, updated);
  });

// What may follow the object of a part that `mergeOpenAllOf` merges.
const OPEN_MERGE_TAIL_FUNCTIONS = new Set<string>([
  'passthrough',
  'catchall',
  'nullable',
] satisfies ZodFunctionName[]);

// The object that accepts and returns the same values as an `allOf` without the
// `strict` option. Undefined if there is none, or if the object would lose
// something that a part has, such as a refinement or a description.
export const mergeOpenAllOf = (
  allOfArgs: ZodValidationSchemaDefinition[],
): ZodValidationSchemaDefinition | undefined => {
  const parts = flattenAllOf(allOfArgs);
  const isUnknown = ({ functions }: ZodValidationSchemaDefinition) =>
    functions.length === 1 && isFunction(functions[0], 'unknown');
  const objects = parts.filter((part) => !isUnknown(part));
  // These have no properties to merge, but keep every key.
  const keepsKeys = (part: ZodValidationSchemaDefinition) =>
    isUnknown(part) ||
    (hasAnyFunction(part, ['looseObject', 'passthrough']) &&
      childDefinitions(part.functions[0]).length === 0);
  const shapes = objects.filter((part) => !keepsKeys(part));
  const merges = objects.every(({ functions }) =>
    functions
      .slice(1)
      .every((entry) => OPEN_MERGE_TAIL_FUNCTIONS.has(entry[0])),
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
      someEntry(
        child,
        (entry) =>
          isFunction(entry, 'object') ||
          isFunction(entry, 'strictObject') ||
          isFunction(entry, 'namedRef'),
      ),
    );
  // A part that keeps every key also keeps the keys of the objects below them.
  if (extraKeys && dropsNestedKeys) return;
  return { functions, consts: parts.flatMap(({ consts }) => consts) };
};

// Cap the Cartesian product when an `allOf` combines multiple unions, so a
// schema with many independent `anyOf`/`oneOf` groups cannot blow up. Single
// unions, even large or nested ones, distribute linearly and are not capped.
export const MAX_DISTRIBUTED_ALTERNATIVES = 64;

const countDistributedAlternatives = (
  parts: ZodValidationSchemaDefinition[],
  limit = MAX_DISTRIBUTED_ALTERNATIVES,
): number => {
  let total = 1;
  for (const part of flattenAllOf(parts)) {
    const base = part.functions.at(0);
    if (base && isUnionEntry(base) && mayBeObject(part)) {
      const members = base[1];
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

export const exceedsDistributionLimit = (
  allOfArgs: ZodValidationSchemaDefinition[],
): boolean => {
  const parts = flattenAllOf(allOfArgs);
  const objectUnions = parts.filter(isObjectUnionPart);
  return (
    objectUnions.length > 1 &&
    countDistributedAlternatives(objectUnions) > MAX_DISTRIBUTED_ALTERNATIVES
  );
};

// Mark a part list as carrying an explicit `additionalProperties: false`
// closure by marking a clone of its last part, see `markExplicitlyClosed`.
const withExplicitClosure = (
  parts: ZodValidationSchemaDefinition[],
): ZodValidationSchemaDefinition[] => {
  const last = parts.at(-1);
  if (!last || isExplicitlyClosed(last)) return parts;
  const copy: ZodValidationSchemaDefinition = {
    functions: [...last.functions],
    consts: [...last.consts],
  };
  markExplicitlyClosed(copy);
  return [...parts.slice(0, -1), copy];
};

const isRefinementFunction = (entry: [string, unknown]): boolean =>
  isFunction(entry, 'refine');

// What a part checks when the value is `null`, or undefined when it rejects it.
// A named schema is kept, as it is not known here whether it accepts `null`.
const restrictToNull = (
  part: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition | undefined => {
  if (part.functions.length === 0) return undefined;
  if (hasAnyFunction(part, ['nullable', 'nullish'])) {
    const { after } = splitFunctionsAtNullable(part.functions);
    return {
      functions: [['null', undefined], ...after.filter(isRefinementFunction)],
      consts: [],
    };
  }
  const [base, ...rest] = part.functions;
  const [fn, args] = base;
  const refinements = rest.filter(isRefinementFunction);
  if (isFunction(base, 'allOf') || isUnionEntry(base)) {
    const members = base[1].map(restrictToNull);
    const accepting = members.filter((member) => member !== undefined);
    if (
      accepting.length === 0 ||
      (isFunction(base, 'allOf') && accepting.length < members.length)
    ) {
      return undefined;
    }
    // An exclusive union still has to reject `null` when several members
    // accept it.
    const separator =
      isFunction(base, 'allOf') || isFunction(base, 'oneOf') ? fn : 'anyOf';
    return { functions: [[separator, accepting], ...refinements], consts: [] };
  }
  const acceptsNull =
    isFunction(base, 'null') ||
    isFunction(base, 'unknown') ||
    isFunction(base, 'any') ||
    isFunction(base, 'namedRef') ||
    (isFunction(base, 'literal') && literalKey(base[1]) === 'v:null');
  return acceptsNull
    ? { functions: [[fn, args], ...refinements], consts: [] }
    : undefined;
};

// Strict union members reject the keys that the other `allOf` parts declare,
// so `union([A, B]).and(C)` accepts nothing. Move the other parts into each
// member instead: `union([A & C, B & C])`. Null when there is no such union.
export const distributeOverUnion = (
  allOfArgs: ZodValidationSchemaDefinition[],
  isZodV4: boolean,
): ZodValidationSchemaDefinition | null => {
  const allNullable = isAllNullable(allOfArgs);
  const mergedDefault = mergeAllOfDefaults(allOfArgs);
  const parts = flattenAllOf(allOfArgs);
  const objectUnions = parts.filter(isObjectUnionPart);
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
          hasAnyFunction(part, ['nullable', 'nullish'])
            ? splitFunctionsAtNullable(part.functions).after
            : part.functions
        ).filter(isRefinementFunction);
        if (onNull.length === 0) return part;
        liftedPostNullableRefines.push(...onNull);
        const copy: ZodValidationSchemaDefinition = {
          functions: part.functions.filter((entry) => !onNull.includes(entry)),
          consts: part.consts,
        };
        if (isExplicitlyClosed(part)) markExplicitlyClosed(copy);
        return copy;
      })
    : rawRest;

  const unionClosed = isExplicitlyClosed(union);
  const [[separator], ...modifiers] = union.functions;
  const { before: modBeforeNull, after: modAfterNull } =
    splitFunctionsAtNullable(modifiers);
  const alternatives = getUnionMembers(union).map((member) => {
    const altNullable = !allNullable && [...rest, member].every(isNullablePart);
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
  });
  const discriminator = decodeDiscriminatorSeparator(separator);
  // Every option of a discriminated union has to stay a plain non-nullable
  // object without a default wrapper.
  const keepsDiscriminator = alternatives.every(
    ({ parts: altParts, merged }) =>
      merged !== null &&
      !merged.nullable &&
      !merged.defaultEntry &&
      (isZodV4 ||
        !altParts.some((part) =>
          hasAnyFunction(part, ['refine', 'renameKeys']),
        )),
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
  if (!allNullable && hasAnyFunction(union, ['nullable', 'nullish'])) {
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
export const strictAllOfMerges = (
  allOfArgs: ZodValidationSchemaDefinition[],
  isZodV4: boolean,
): ZodValidationSchemaDefinition[][] => {
  const flat = flattenAllOf(allOfArgs);
  if (mergeAllOfObjectParts(flat) !== null) return [flat];
  const distributed = distributeOverUnion(allOfArgs, isZodV4);
  if (distributed) {
    const mergesOf = (
      definition: ZodValidationSchemaDefinition,
    ): ZodValidationSchemaDefinition[][] => {
      const members = getBaseArgs(definition, 'allOf');
      return members
        ? strictAllOfMerges(members, isZodV4)
        : getUnionMembers(definition).flatMap(mergesOf);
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
export const ANNOTATION_FUNCTIONS = new Set<string>([
  'describe',
  'meta',
] satisfies ZodFunctionName[]);

// Functions that only allow or forbid a missing or null value.
const PRESENCE_FUNCTIONS = new Set<string>([
  'optional',
  'nullable',
  'nullish',
] satisfies ZodFunctionName[]);

type PlainType = Extract<
  ZodFunctionName,
  'boolean' | 'int' | 'number' | 'string'
>;

const PLAIN_TYPES: ReadonlySet<string> = new Set<PlainType>([
  'string',
  'number',
  'int',
  'boolean',
]);

const isPlainType = (name: string | undefined): name is PlainType =>
  name !== undefined && PLAIN_TYPES.has(name);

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
  const base = functions[0];
  if (isFunction(base, 'literal')) return [literalKey(base[1])];
  if (isFunction(base, 'enum') && typeof base[1] === 'string') {
    return [...base[1].matchAll(QUOTED)].map((match) => literalKey(match[0]));
  }
  if (isFunction(base, 'anyOf') && Array.isArray(base[1])) {
    const values = base[1].map((member) => literalValuesOf(member.functions));
    return values.every((list) => list !== undefined)
      ? values.flat()
      : undefined;
  }
  return undefined;
};

// Whether a literal key is a value of a bare zod type.
const fitsType = (type: PlainType, key: string): boolean => {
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

// Whether the later definition accepts a null or missing value the earlier one
// rejects. The merge keeps the later one, so that would widen the property.
const widensPresence = (
  earlier: ZodValidationSchemaDefinition,
  later: ZodValidationSchemaDefinition,
): boolean =>
  (hasAnyFunction(later, ['nullable', 'nullish']) &&
    !hasAnyFunction(earlier, ['nullable', 'nullish'])) ||
  (hasAnyFunction(later, ['optional', 'nullish']) &&
    !hasAnyFunction(earlier, ['optional', 'nullish']));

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
const isInt32Bound = (entry: readonly [string, unknown]): boolean =>
  (isFunction(entry, 'min') && entry[1] === `${INT32_MIN}`) ||
  (isFunction(entry, 'max') && entry[1] === `${INT32_MAX}`);

const isBoundEntry = (entry: unknown): boolean =>
  Array.isArray(entry) &&
  typeof entry[0] === 'string' &&
  isInt32Bound(entry as [string, unknown]);

const isAnnotationEntry = (entry: unknown): boolean =>
  Array.isArray(entry) && ANNOTATION_FUNCTIONS.has(String(entry[0]));

// A refinement holds user data (a predicate, its options and the values it
// captures), which is compared as it is, never read as a definition.
const isRefinementEntry = (entry: unknown): boolean =>
  Array.isArray(entry) && isNamed(entry, 'refine');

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
      isNamed(a, 'oneOf') &&
      isNamed(b, 'oneOf')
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
  const rebuilt = Object.fromEntries(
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
      const kept = (value as [string, unknown][])
        .filter((entry) => !isAnnotationEntry(entry))
        .map((entry): [string, unknown] => {
          if (isBoundEntry(entry)) return entry;
          const next = withLaterAnnotations(entry, laterRest[position++]);
          return Array.isArray(next) && next !== entry
            ? copyEntry(entry, next as [string, unknown])
            : entry;
        });
      return [key, [...kept, ...other.filter(isAnnotationEntry)]];
    }),
  );
  if (
    isDefinition &&
    isExplicitlyClosed(earlier as unknown as ZodValidationSchemaDefinition)
  ) {
    markExplicitlyClosed(rebuilt as unknown as ZodValidationSchemaDefinition);
  }
  return rebuilt;
};

// The definition a merge keeps for a property or rule two members declare. The
// later one wins, except that an earlier one equal to it that holds all of the
// format's range at the same positions keeps it, with the later description.
// Without the range, which only strict mode adds, the later one always wins.
const mergedDefinition = (
  earlier: ZodValidationSchemaDefinition,
  later: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition => {
  const keepsEarlier =
    holdsInt32Range(earlier) &&
    comparable(earlier) === comparable(later) &&
    !coversInt32Bounds(later, earlier) &&
    coversInt32Bounds(earlier, later);
  if (!keepsEarlier) return later;
  const annotated = withLaterAnnotations(earlier, later);
  return annotated as ZodValidationSchemaDefinition;
};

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
    hasBaseFunction(later, 'never') ||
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
  const baseType = before[0]?.[0];
  return (
    before.length === 1 &&
    isPlainType(baseType) &&
    after.every((value) => fitsType(baseType, value))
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
    .filter(
      (entry) =>
        !isFunction(entry, 'optional') && !ANNOTATION_FUNCTIONS.has(entry[0]),
    )
    .map((entry): (typeof definition.functions)[number] =>
      isFunction(entry, 'nullish') ? ['nullable', undefined] : entry,
    ),
});

// Why merging an `allOf` of objects into one object would loosen it, if it
// would. The merge keeps one definition per property, so a property declared
// differently by two parts loses all but the last definition. `closed` says
// that a member sets `additionalProperties: false`.
export const lossyAllOfMerge = (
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
    const args = getObjectProperties(functions[0]) ?? {};
    shapes.push({
      keys: new Set(Object.keys(args)),
      args,
      catchall: getFunctionArgs(part, 'catchall'),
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
    parts.flatMap((part): string[] => {
      const [, objectArgs] = part.functions[0];
      if (!isObject(objectArgs) || Object.keys(objectArgs).length === 0) {
        return [];
      }
      if (
        hasBaseFunction(part, 'looseObject') ||
        hasAnyFunction(part, ['passthrough'])
      ) {
        return ['any'];
      }
      const catchall = getFunctionArgs(part, 'catchall');
      return catchall ? [comparable(catchall)] : [];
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

export interface AllOfPlan {
  /** The parts of the `allOf`, with nested `allOf`s flattened. */
  flatParts: ZodValidationSchemaDefinition[];
  /** Whether the object parts have to merge into one object so renames apply once. */
  renameMerge: boolean;
  /** Whether to try the object merge before anything else. */
  mergesObjects: boolean;
}

// How an `allOf` renders, decided once so that both emitters agree.
export const planAllOf = (
  allOfArgs: ZodValidationSchemaDefinition[],
  strict: boolean,
): AllOfPlan => {
  const flatParts = flattenAllOf(allOfArgs);
  const hasOpenPart = flatParts.some(
    (part) =>
      isAbsorbedOpenPart(part) ||
      hasBaseFunction(part, 'looseObject') ||
      hasAnyFunction(part, ['passthrough']),
  );
  const renameMerge =
    hasRenamedKeys(flatParts) &&
    (strict || (hasOpenPart && !lossyAllOfMerge(flatParts, false, true)));
  return { flatParts, renameMerge, mergesObjects: strict || renameMerge };
};
