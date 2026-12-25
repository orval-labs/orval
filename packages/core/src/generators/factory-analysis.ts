import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import {
  getModelFormatType,
  isBinaryScalarSchema,
  isDateFormatType,
} from '../getters/scalar';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GeneratorImport,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '../types';
import { isInlineSchema } from '../utils';

export type SchemaNode = Exclude<OpenApiSchemaObject, boolean>;

export interface FactoryState {
  unsatisfiable: boolean;
  needsCast: boolean;
}

export type SchemaArray = (OpenApiSchemaObject | OpenApiReferenceObject)[];

interface ResolvedRef {
  imports: GeneratorImport[];
  schema: OpenApiSchemaObject;
}

const resolvedRefs = new WeakMap<ContextSpec, Map<string, ResolvedRef>>();
const resolvedRefNodes = new WeakMap<
  ContextSpec,
  WeakMap<OpenApiReferenceObject, ResolvedRef>
>();

export const budget = { work: 0, limit: Number.POSITIVE_INFINITY };

// Counted in steps, not time: the output must be the same on every machine.
export function spendWork(amount = 1): void {
  budget.work += amount;
  if (budget.work > budget.limit) {
    throw new Error('Factory work limit exceeded');
  }
}

export function getResolvedRef(
  schema: OpenApiReferenceObject,
  context: ContextSpec,
): ResolvedRef {
  let nodes = resolvedRefNodes.get(context);
  if (!nodes) {
    nodes = new WeakMap();
    resolvedRefNodes.set(context, nodes);
  }
  const seen = nodes.get(schema);
  if (seen) return seen;
  let known = resolvedRefs.get(context);
  if (!known) {
    known = new Map();
    resolvedRefs.set(context, known);
  }
  const key = JSON.stringify(schema);
  let resolved = known.get(key);
  if (!resolved) {
    resolved = resolveRef(schema, context) as ResolvedRef;
    known.set(key, resolved);
  }
  nodes.set(schema, resolved);
  return resolved;
}

// A combiner that is not a list holds no schemas.
export function getSchemas(schemas: unknown): SchemaArray | undefined {
  return Array.isArray(schemas) ? (schemas as SchemaArray) : undefined;
}

export function getOptions(schema: {
  oneOf?: unknown;
  anyOf?: unknown;
}): SchemaArray | undefined {
  return getSchemas(schema.oneOf) ?? getSchemas(schema.anyOf);
}

// The document is unchecked and `minItems` ends up in generated code, so only a
// count is read from it. A fraction rounds up.
function toItemCount(value: unknown): number | undefined {
  const count =
    typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof count === 'number' && Number.isFinite(count) && count >= 0
    ? Math.ceil(count)
    : undefined;
}

export function getExtendedProps(schema: OpenApiSchemaObject): {
  constValue: unknown;
  prefixItems: SchemaArray | undefined;
  minItems: number | undefined;
} {
  const extended = schema as OpenApiSchemaObject & {
    const?: unknown;
    prefixItems?: SchemaArray;
    minItems?: unknown;
  };
  return {
    constValue: extended.const,
    prefixItems: extended.prefixItems,
    minItems: toItemCount(extended.minItems),
  };
}

export function hasCombiner(schema: OpenApiSchemaObject): boolean {
  if (isBooleanJsonSchema(schema)) return false;
  return !!schema.allOf || !!schema.oneOf || !!schema.anyOf;
}

function constraintRank(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): number | undefined {
  if (!isInlineSchema(target)) {
    return literalValues(target, context, new Set<string>()) ? 1 : 2;
  }
  if (isBooleanJsonSchema(target)) return undefined;
  const { constValue } = getExtendedProps(target);
  if (constValue !== undefined) return 0;
  if (target.enum !== undefined) return 1;
  if (
    hasCombiner(target) &&
    literalValues(target, context, new Set<string>()) !== undefined
  ) {
    return 1;
  }
  if (target.default !== undefined) return 3;
  if (target.type !== undefined || hasCombiner(target)) return 4;
  return undefined;
}

export function pickConstrainedMember(
  allOf: SchemaArray,
  context: ContextSpec,
): OpenApiSchemaObject | OpenApiReferenceObject | undefined {
  const common = commonKinds(allOf, context);
  let chosen: OpenApiSchemaObject | OpenApiReferenceObject | undefined;
  let chosenRank = Infinity;
  let chosenFits = false;
  for (const member of allOf) {
    const rank = constraintRank(member, context);
    if (rank === undefined) continue;
    const kinds = kindSet(member, context, new Set<string>());
    const fits =
      !!common && !!kinds && [...kinds].every((kind) => common.has(kind));
    if (rank < chosenRank || (rank === chosenRank && fits && !chosenFits)) {
      chosen = member;
      chosenRank = rank;
      chosenFits = fits;
    }
  }
  return chosen ?? allOf[0];
}

const IGNORED_SCHEMA_KEYS = new Set([
  'description',
  'title',
  'example',
  'examples',
  'deprecated',
  'externalDocs',
]);

const SCHEMA_MAP_KEYS = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
]);

const SCHEMA_DATA_KEYS = new Set(['default', 'const', 'enum']);

const UNTYPED_SCHEMA_KEYS = new Set([
  'default',
  'readOnly',
  'writeOnly',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'maxItems',
  'uniqueItems',
]);

function normalizeSchemaValue(value: unknown, typeOnly = false): unknown {
  spendWork();
  if (Array.isArray(value)) {
    return value.map((item) => normalizeSchemaValue(item, typeOnly));
  }
  if (typeof value !== 'object' || value === null) return value;
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (IGNORED_SCHEMA_KEYS.has(key) || key.startsWith('x-')) continue;
    if (typeOnly && UNTYPED_SCHEMA_KEYS.has(key)) continue;
    const child = (value as Record<string, unknown>)[key];
    if (SCHEMA_DATA_KEYS.has(key)) {
      normalized[key] = child;
    } else if (
      SCHEMA_MAP_KEYS.has(key) &&
      typeof child === 'object' &&
      child !== null
    ) {
      const entries: Record<string, unknown> = {};
      for (const name of Object.keys(child).sort()) {
        entries[name] = normalizeSchemaValue(
          (child as Record<string, unknown>)[name],
          typeOnly,
        );
      }
      normalized[key] = entries;
    } else {
      normalized[key] = normalizeSchemaValue(child, typeOnly);
    }
  }
  return normalized;
}

export function isSameSchema(
  a: OpenApiSchemaObject | OpenApiReferenceObject,
  b: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean {
  return (
    a === b ||
    JSON.stringify(normalizeSchemaValue(a)) ===
      JSON.stringify(normalizeSchemaValue(b))
  );
}

export function isSameType(
  a: OpenApiSchemaObject | OpenApiReferenceObject,
  b: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean {
  return (
    JSON.stringify(normalizeSchemaValue(a, true)) ===
    JSON.stringify(normalizeSchemaValue(b, true))
  );
}

const TYPE_KINDS: Readonly<Partial<Record<string, string>>> = {
  string: 'string',
  number: 'number',
  integer: 'number',
  boolean: 'boolean',
  array: 'array',
};

function kindSet(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  visited: Set<string>,
): Set<string> | undefined {
  spendWork(visited.size + 1);
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (refName) {
      if (visited.has(refName)) return undefined;
      visited.add(refName);
    }
    return kindSet(resolved, context, visited);
  }
  if (isBooleanJsonSchema(target)) return undefined;
  const mapped = getModelFormatType(target, context);
  if (mapped) return new Set([`mapped:${mapped.type}`]);
  if (isBigIntModel(target, context)) return new Set(['bigint']);
  if (target.allOf) {
    let kinds: Set<string> | undefined;
    for (const member of getSchemas(target.allOf) ?? []) {
      const memberKinds = kindSet(member, context, visited);
      if (!memberKinds) continue;
      kinds = kinds
        ? new Set([...kinds].filter((kind) => memberKinds.has(kind)))
        : memberKinds;
    }
    return kinds;
  }
  if (target.oneOf || target.anyOf) {
    const union = new Set<string>();
    for (const option of getOptions(target) ?? []) {
      const optionKinds = kindSet(option, context, visited);
      if (!optionKinds) return undefined;
      for (const kind of optionKinds) union.add(kind);
    }
    return union.size > 0 ? union : undefined;
  }

  const allTypes = ([] as unknown[]).concat(target.type);
  const types = allTypes.filter(
    (type) => type !== undefined && type !== 'null',
  );
  const nullable =
    allTypes.includes('null') ||
    (target as { nullable?: boolean }).nullable === true;
  if (types.length > 0) {
    const kinds = types
      .map((type) => TYPE_KINDS[String(type)])
      .filter((kind): kind is string => kind !== undefined);
    if (kinds.length === 0) return undefined;
    if (types.includes('string')) {
      kinds.splice(kinds.indexOf('string'), 1, stringKind(target, context));
    }
    if (nullable) kinds.push('null');
    return new Set(kinds);
  }
  if (allTypes.includes('null')) return new Set(['null']);

  if (
    target.items !== undefined ||
    getExtendedProps(target).prefixItems !== undefined
  ) {
    return new Set(['array']);
  }

  const { constValue } = getExtendedProps(target);
  const samples =
    constValue === undefined
      ? ((target.enum as unknown[] | undefined) ?? [])
      : [constValue];
  const kinds = samples
    .map((sample) => (sample === null ? 'null' : typeof sample))
    .filter(
      (kind) =>
        kind === 'string' ||
        kind === 'number' ||
        kind === 'boolean' ||
        kind === 'null',
    );
  return kinds.length > 0 ? new Set(kinds) : undefined;
}

export function isBigIntModel(
  schema: SchemaNode,
  context: ContextSpec,
): boolean {
  const format = schema.format;
  return (
    !!context.output.override.useBigInt &&
    (format === 'int64' || format === 'uint64') &&
    ([] as unknown[])
      .concat(schema.type)
      .some((type) => type === 'integer' || type === 'number') &&
    schema.enum === undefined &&
    getExtendedProps(schema).constValue === undefined
  );
}

export function isBlobModel(schema: SchemaNode): boolean {
  return (
    getExtendedProps(schema).constValue === undefined &&
    schema.enum === undefined &&
    isBinaryScalarSchema(schema)
  );
}

function stringKind(target: SchemaNode, context: ContextSpec): string {
  if (isBlobModel(target)) return 'binary';
  return isDateFormatType(target.format, context.output.override)
    ? 'Date'
    : 'string';
}

function toJsonKind(kind: string): string {
  if (kind === 'bigint') return 'number';
  return kind === 'Date' || kind === 'binary' || kind.startsWith('mapped:')
    ? 'string'
    : kind;
}

export function commonKinds(
  allOf: SchemaArray,
  context: ContextSpec,
  asJson = false,
): Set<string> | undefined {
  let kinds: Set<string> | undefined;
  for (const member of allOf) {
    const own = kindSet(member, context, new Set<string>());
    if (!own) continue;
    const next = asJson ? new Set([...own].map(toJsonKind)) : own;
    const current = kinds;
    kinds = current
      ? new Set([...current].filter((kind) => next.has(kind)))
      : next;
  }
  return kinds;
}

function typeForKind(
  kind: string,
): 'string' | 'number' | 'boolean' | 'array' | 'null' {
  if (kind === 'null') return 'null';
  if (kind === 'number') return 'number';
  if (kind === 'boolean') return 'boolean';
  if (kind === 'array') return 'array';
  return 'string';
}

function valueKind(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

export function narrowToCommonKind(
  allOf: SchemaArray,
  chosen: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiSchemaObject | OpenApiReferenceObject {
  const common = commonKinds(allOf, context);
  const chosenKinds = kindSet(chosen, context, new Set<string>());
  if (
    !common ||
    common.size === 0 ||
    (chosenKinds && [...chosenKinds].every((kind) => common.has(kind)))
  ) {
    return chosen;
  }
  if (
    !chosenKinds &&
    isInlineSchema(chosen) &&
    !isBooleanJsonSchema(chosen) &&
    !hasCombiner(chosen) &&
    (chosen.default === undefined || common.has(valueKind(chosen.default)))
  ) {
    return chosen;
  }
  const fitting = allOf.filter((member) => {
    const kinds = kindSet(member, context, new Set<string>());
    return kinds && [...kinds].every((kind) => common.has(kind));
  });
  const fit = pickConstrainedMember(fitting, context);
  if (fitting.length > 0 && fit) return fit;
  if (chosenKinds && isInlineSchema(chosen) && !isBooleanJsonSchema(chosen)) {
    const preferred = [...common].find((kind) => kind !== 'null') ?? 'null';
    return { ...chosen, type: typeForKind(preferred) };
  }
  return chosen;
}

function isNullOption(
  option: OpenApiSchemaObject | OpenApiReferenceObject,
): boolean {
  return (
    isInlineSchema(option) &&
    !isBooleanJsonSchema(option) &&
    option.type === 'null'
  );
}

function literalValues(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  visited: Set<string>,
): Set<string> | undefined {
  spendWork(visited.size + 1);
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (refName) {
      if (visited.has(refName)) return undefined;
      visited.add(refName);
    }
    return literalValues(resolved, context, visited);
  }
  if (isBooleanJsonSchema(target)) return undefined;

  let values: Set<string> | undefined;
  const intersect = (next: Set<string>): void => {
    values = values
      ? new Set([...values].filter((value) => next.has(value)))
      : next;
  };
  const { constValue } = getExtendedProps(target);
  if (constValue !== undefined)
    intersect(new Set([JSON.stringify(constValue)]));
  if (target.enum !== undefined) {
    intersect(
      new Set((target.enum as unknown[]).map((value) => JSON.stringify(value))),
    );
  }
  for (const member of getSchemas(target.allOf) ?? []) {
    const memberValues = literalValues(member, context, visited);
    if (memberValues) intersect(memberValues);
  }
  const options = getOptions(target);
  if (options && options.length > 0) {
    const union = new Set<string>();
    let complete = true;
    for (const option of options) {
      const optionValues = isNullOption(option)
        ? new Set(['null'])
        : literalValues(option, context, new Set(visited));
      if (!optionValues) {
        complete = false;
        break;
      }
      for (const value of optionValues) union.add(value);
    }
    if (complete) intersect(union);
  }
  return values;
}

export function membersCarryPrimitive(
  members: SchemaArray,
  context: ContextSpec,
): boolean {
  return members.some(
    (member) => kindSet(member, context, new Set<string>()) !== undefined,
  );
}

export function combinerCarriesPrimitive(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): boolean {
  if (isBooleanJsonSchema(schema)) return false;
  if (schema.allOf) {
    return membersCarryPrimitive(getSchemas(schema.allOf) ?? [], context);
  }
  return (getOptions(schema) ?? []).every(
    (option) => kindSet(option, context, new Set<string>()) !== undefined,
  );
}

export function memberKinds(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): Set<string> | undefined {
  spendWork();
  return kindSet(member, context, new Set<string>());
}

function commonLiteral(
  allOf: SchemaArray,
  context: ContextSpec,
): { count: number; values: string[] } {
  const valueSets = allOf
    .map((member) => literalValues(member, context, new Set<string>()))
    .filter((values): values is Set<string> => values !== undefined);
  if (valueSets.length === 0) return { count: 0, values: [] };
  const [first, ...rest] = valueSets;
  return {
    count: valueSets.length,
    values: [...first].filter((value) =>
      rest.every((values) => values.has(value)),
    ),
  };
}

function hasNoJsonValue(allOf: SchemaArray, context: ContextSpec): boolean {
  const kinds = commonKinds(allOf, context, true);
  if (kinds?.size === 0) return true;
  const literals = commonLiteral(allOf, context);
  return (
    literals.count > 0 &&
    !literals.values.some((value) => !kinds || kinds.has(jsonKind(value)))
  );
}

export function detectUnsatisfiable(
  allOf: SchemaArray,
  objectMembers: SchemaArray,
  context: ContextSpec,
  state: FactoryState,
): void {
  const hasPrimitiveMember = allOf.some(
    (member) =>
      !objectMembers.includes(member) &&
      memberKinds(member, context) !== undefined,
  );
  if (
    (objectMembers.length > 0 && hasPrimitiveMember) ||
    hasNoJsonValue(allOf, context)
  ) {
    state.unsatisfiable = true;
  } else if (
    commonKinds(allOf, context)?.size === 0 ||
    resolveLiteral(allOf, context).kind === 'empty'
  ) {
    state.needsCast = true;
  }
}

function effectiveDefault(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  seen: Map<string, { value: unknown } | undefined>,
): { value: unknown } | undefined {
  spendWork();
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (!refName) return undefined;
    if (seen.has(refName)) return seen.get(refName);
    seen.set(refName, undefined);
    const found = effectiveDefault(resolved, context, seen);
    seen.set(refName, found);
    return found;
  }
  if (isBooleanJsonSchema(target)) return undefined;
  if (target.default !== undefined) return { value: target.default };
  for (const member of (getSchemas(target.allOf) ?? []).toReversed()) {
    const found = effectiveDefault(member, context, seen);
    if (found) return found;
  }
  return undefined;
}

export function allowedDefault(
  allOf: SchemaArray,
  context: ContextSpec,
): { value: unknown } | undefined {
  if (hasNoJsonValue(allOf, context)) return undefined;
  const literals = commonLiteral(allOf, context);
  const kinds = commonKinds(allOf, context, true);
  for (const member of allOf.toReversed()) {
    const found = effectiveDefault(member, context, new Map());
    if (
      found &&
      (literals.count === 0 ||
        literals.values.includes(JSON.stringify(found.value))) &&
      (!kinds || kinds.has(valueKind(found.value)))
    ) {
      return found;
    }
  }
  return undefined;
}

export function lastDefinition(
  allOf: SchemaArray,
  context: ContextSpec,
): OpenApiSchemaObject | OpenApiReferenceObject | undefined {
  if (!hasNoJsonValue(allOf, context)) return undefined;
  return allOf.findLast(
    (member) => constraintRank(member, context) !== undefined,
  );
}

export function isUnknownModel(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  seen: Map<string, boolean>,
): boolean {
  spendWork();
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (!refName) return false;
    const known = seen.get(refName);
    if (known !== undefined) return known;
    seen.set(refName, false);
    const result = isUnknownModel(resolved, context, seen);
    seen.set(refName, result);
    return result;
  }
  if (isBooleanJsonSchema(target)) return false;
  if (Object.keys(target.properties ?? {}).length > 0) return false;
  const unknown = (member: OpenApiSchemaObject | OpenApiReferenceObject) =>
    isUnknownModel(member, context, seen);
  const members = getSchemas(target.allOf);
  if (members) {
    return (
      members.some((member) => unknown(member)) &&
      members.every(
        (member) =>
          unknown(member) ||
          (isInlineSchema(member) &&
            !isBooleanJsonSchema(member) &&
            member.properties !== undefined &&
            Object.keys(member.properties).length === 0),
      )
    );
  }
  const options = getOptions(target);
  if (options) return options.some((option) => unknown(option));
  return (
    target.type === undefined &&
    target.properties === undefined &&
    target.items === undefined &&
    target.enum === undefined &&
    target.additionalProperties === undefined &&
    getExtendedProps(target).constValue === undefined &&
    getExtendedProps(target).prefixItems === undefined
  );
}

export function resolveLiteral(
  allOf: SchemaArray,
  context: ContextSpec,
): { kind: 'none' } | { kind: 'empty' } | { kind: 'value'; value: string } {
  const literals = commonLiteral(allOf, context);
  if (literals.count === 0) return { kind: 'none' };
  const common = commonKinds(allOf, context);
  const fitting = literals.values.filter(
    (value) => !common || common.has(jsonKind(value)),
  );
  if (fitting.length === 0) return { kind: 'empty' };
  if (literals.count === 1 && common) {
    const sole = allOf.find(
      (member) =>
        literalValues(member, context, new Set<string>()) !== undefined,
    );
    const soleKinds = sole
      ? kindSet(sole, context, new Set<string>())
      : undefined;
    if (!soleKinds || [...soleKinds].every((kind) => common.has(kind))) {
      return { kind: 'none' };
    }
  }
  return { kind: 'value', value: fitting[0] };
}

function jsonKind(value: string): string {
  const parsed: unknown = JSON.parse(value);
  return valueKind(parsed);
}
