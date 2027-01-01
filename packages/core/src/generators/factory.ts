import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import {
  callFormatTypeFunction,
  getGlobalTypeNames,
  getModelFormatType,
  getFormatTypeError,
  isDateModelSchema,
} from '../getters/scalar';
import type {
  ContextSpec,
  GeneratorImport,
  NormalizedFormatTypeConfig,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '../types';
import { PropertySortOrder } from '../types';
import {
  conventionName,
  getFileInfo,
  isInlineSchema,
  isObject,
  getSchemasImportPath,
  isString,
  jsStringLiteralEscape,
  logger,
  pascal,
  toObjectSchema,
  upath,
} from '../utils';
import {
  allowedDefault,
  combinerCarriesPrimitive,
  commonKinds,
  detectUnsatisfiable,
  getExtendedProps,
  getResolvedRef,
  getOptions,
  getSchemas,
  hasCombiner,
  isBigIntModel,
  isBlobModel,
  isUnknownModel,
  isSameSchema,
  isSameType,
  budget,
  spendWork,
  lastDefinition,
  memberKinds,
  membersCarryPrimitive,
  narrowToCommonKind,
  pickConstrainedMember,
  resolveLiteral,
} from './factory-analysis';
import type { FactoryState, SchemaArray, SchemaNode } from './factory-analysis';

const EMPTY_OBJECT_PAYLOAD = '{}';
const UNKNOWN_PAYLOAD = 'undefined as unknown';
let nodeOverrides = new WeakMap<SchemaNode, NodeOverride>();
const optionChoiceCache = new WeakMap<
  ContextSpec,
  WeakMap<SchemaNode, { option: SchemaArray[number] }>
>();
const mergeMembers = new WeakMap<object, SchemaArray>();
const activeMerges: SchemaArray[] = [];

class RefPayload {
  readonly code: string;
  readonly schema: OpenApiSchemaObject;

  constructor(code: string, schema: OpenApiSchemaObject) {
    this.code = code;
    this.schema = schema;
  }

  toString(): string {
    return this.code;
  }
}

type Payload = string | RefPayload;

interface Expansion {
  payload: Payload;
  imports: GeneratorImport[];
  state: FactoryState;
}

let expansions = new Map<OpenApiSchemaObject, Map<string, Expansion>>();

const augmentedMembers = new WeakMap<SchemaNode, SchemaArray>();

function allOfMembers(schema: SchemaNode): SchemaArray {
  const members = getSchemas(schema.allOf) ?? [];
  if (!schema.allOf || (!schema.oneOf && !schema.anyOf)) return members;
  const cached = augmentedMembers.get(schema);
  if (cached) return cached;
  const augmented: SchemaArray = [...members];
  if (schema.oneOf) augmented.push({ oneOf: schema.oneOf });
  if (schema.anyOf) augmented.push({ anyOf: schema.anyOf });
  augmentedMembers.set(schema, augmented);
  return augmented;
}

function synthesizeAllOf(members: SchemaArray): SchemaNode {
  const merged: SchemaNode = { allOf: members };
  mergeMembers.set(merged, members);
  return merged;
}

function sameMembers(a: SchemaArray, b: SchemaArray): boolean {
  return (
    a.length === b.length && a.every((member, index) => member === b[index])
  );
}

function getSchemasPath(context: ContextSpec): string {
  const { schemas, target } = context.output;
  if (schemas) {
    const schemasPath = isString(schemas) ? schemas : schemas.path;
    return upath.normalizeSafe(schemasPath);
  }
  const { dirname, filename } = getFileInfo(target);
  return upath.joinSafe(dirname, filename + '.schemas');
}

function getSchemaImportPath(
  refName: string,
  context: ContextSpec,
): string | undefined {
  if (context.output.factoryMethods?.mode === 'single') {
    return undefined;
  }

  const importPathBase = getSchemasImportPath(context.output.schemas);
  if (importPathBase) {
    const baseName = conventionName(refName, context.output.namingConvention);
    return upath.joinSafe(importPathBase, baseName);
  }

  let outputDir = context.output.factoryMethods?.outputDirectory;
  let schemasPath = getSchemasPath(context);

  if (context.output.workspace) {
    if (outputDir && !upath.isAbsolute(outputDir)) {
      outputDir = upath.resolve(context.output.workspace, outputDir);
    }
    if (schemasPath && !upath.isAbsolute(schemasPath)) {
      schemasPath = upath.resolve(context.output.workspace, schemasPath);
    }
  }

  const relativePath = outputDir
    ? upath.relativeSafe(outputDir, schemasPath)
    : './';
  const baseName = conventionName(refName, context.output.namingConvention);
  return upath.joinSafe(relativePath, baseName);
}

interface NodeOverride {
  required: Set<string>;
  replace: Map<string, OpenApiSchemaObject | OpenApiReferenceObject | null>;
}

function hasSchemaFlag(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  key: 'readOnly' | 'writeOnly',
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  return Boolean((schema as Record<string, unknown>)[key]);
}

function getProperties(
  schema: OpenApiSchemaObject,
): Record<string, OpenApiSchemaObject | OpenApiReferenceObject> {
  if (isBooleanJsonSchema(schema)) return {};
  return schema.properties ?? {};
}

function getItems(
  schema: OpenApiSchemaObject,
): OpenApiSchemaObject | OpenApiReferenceObject | undefined {
  if (isBooleanJsonSchema(schema)) return undefined;
  return schema.items;
}

function getAdditionalProperties(
  schema: OpenApiSchemaObject,
): OpenApiSchemaObject | OpenApiReferenceObject | undefined {
  if (isBooleanJsonSchema(schema)) return undefined;
  // `unevaluatedProperties` (OAS 3.1) has the same shape and circularity
  // implications as `additionalProperties`. See issue #2156.
  return schema.additionalProperties ?? schema.unevaluatedProperties;
}

const DEFAULT_WORK_LIMIT = 20_000_000;
const MAX_BUILD_DEPTH = 500;
const REF_WALK_WORK = 10_000;
// Longer arrays are written as `Array.from`; the length itself is not limited.
const MAX_INLINE_ITEMS = 50;
const MAX_ARRAY_LENGTH = 2 ** 32 - 1;

let depth = 0;
let basic = false;

function measureWork<T>(run: () => T, isShared: (result: T) => boolean): T {
  const outerWork = budget.work;
  const outerDepth = depth;
  // A shared result is cached, so its cost must not be charged to whoever asked
  // first: the output would then depend on the order of the schemas.
  budget.work = 0;
  depth = 0;
  let shared = true;
  try {
    const result = run();
    shared = isShared(result);
    return result;
  } finally {
    budget.work = shared ? outerWork : outerWork + budget.work;
    depth = outerDepth;
  }
}

function buildRoot(
  schema: OpenApiSchemaObject,
  name: string,
  context: ContextSpec,
  limit: number,
  isBasic: boolean,
): { payload: Payload; imports: GeneratorImport[]; state: FactoryState } {
  const imports: GeneratorImport[] = [];
  const state: FactoryState = { unsatisfiable: false, needsCast: isBasic };
  basic = isBasic;
  budget.work = 0;
  budget.limit = isBasic ? Number.POSITIVE_INFINITY : limit;
  try {
    const payload = withIsolatedBuild(() =>
      buildPayload(schema, context, [name], imports, state),
    );
    return { payload, imports, state };
  } finally {
    basic = false;
    budget.limit = Number.POSITIVE_INFINITY;
  }
}

const simplified = new WeakMap<ContextSpec, Set<string>>();

function warnSimplified(
  name: string,
  error: unknown,
  context: ContextSpec,
): void {
  const warned = simplified.get(context) ?? new Set<string>();
  simplified.set(context, warned);
  if (warned.has(name)) return;
  warned.add(name);
  const message = error instanceof Error ? error.message : String(error);
  logger.warn(`Factory for ${name}: ${message}; using a simplified factory.`);
}

const MAX_UNSHARED_COPIES = 100_000;

interface Unsharing {
  seen: Set<object>;
  path: Set<object>;
  copies: number;
}

// Nodes identify positions here, but YAML anchors put one object in several.
function unshare<T>(value: T, unsharing: Unsharing): T {
  if (!Array.isArray(value) && !isObject(value)) return value;
  const { seen, path } = unsharing;
  const repeated = seen.has(value);
  if (path.has(value)) return value;
  // Nested anchors multiply, so copying stops somewhere.
  if (repeated && unsharing.copies >= MAX_UNSHARED_COPIES) return value;
  if (repeated) unsharing.copies++;
  seen.add(value);
  path.add(value);
  const copy = Array.isArray(value) ? Object.assign([], value) : { ...value };
  let changed = repeated;
  for (const [key, child] of Object.entries(value)) {
    const own = unshare<unknown>(child, unsharing);
    if (own === child) continue;
    Reflect.set(copy, key, own);
    changed = true;
  }
  path.delete(value);
  return changed ? copy : value;
}

interface Unshared {
  context: ContextSpec;
  copies: Map<unknown, OpenApiSchemaObject>;
}

const unsharedSpecs = new WeakMap<ContextSpec, Unshared>();

function unshareSpec(context: ContextSpec): Unshared {
  const known = unsharedSpecs.get(context);
  if (known) return known;
  const unsharing = {
    seen: new Set<object>(),
    path: new Set<object>(),
    copies: 0,
  };
  const schemas = context.spec.components?.schemas ?? {};
  const copies = new Map<unknown, OpenApiSchemaObject>();
  const entries = Object.entries(schemas).map(([name, schema]) => {
    const own = unshare(schema, unsharing);
    copies.set(schema, own);
    return [name, own] as const;
  });
  const unshared = {
    context: entries.every(([name, own]) => own === schemas[name])
      ? context
      : {
          ...context,
          spec: {
            ...context.spec,
            components: {
              ...context.spec.components,
              schemas: Object.fromEntries(entries),
            },
          },
        },
    copies,
  };
  unsharedSpecs.set(context, unshared);
  return unshared;
}

export function generateFactory(
  target: OpenApiSchemaObject,
  name: string,
  spec: ContextSpec,
  limit = DEFAULT_WORK_LIMIT,
): { model: string; imports: GeneratorImport[] } | undefined {
  if (!spec.output.factoryMethods) return undefined;
  const { context, copies } = unshareSpec(spec);
  const schema =
    copies.get(target) ??
    unshare(target, { seen: new Set(), path: new Set(), copies: 0 });
  if (
    isBooleanJsonSchema(schema) ||
    !canGenerateSchema(schema) ||
    !context.output.factoryMethods
  )
    return undefined;

  const { functionNamePrefix, mode } = context.output.factoryMethods;
  const factoryName = `${functionNamePrefix}${pascal(name)}`;
  let built: ReturnType<typeof buildRoot>;
  try {
    // Catches everything on purpose: any schema must still get a factory.
    built = buildRoot(schema, name, context, limit, false);
  } catch (error) {
    built = buildRoot(schema, name, context, limit, true);
    warnSimplified(name, error, context);
  }
  const { payload, imports, state } = built;
  if (payload.toString() === 'null' && losesNullInEnum(schema, context)) {
    state.needsCast = true;
  }

  if (mode !== 'single') {
    const schemaImportPath = getSchemaImportPath(name, context);
    imports.push({ name, importPath: schemaImportPath });
  }

  if (state.unsatisfiable) {
    logger.warn(
      `Factory for ${name}: schema has no value satisfying all of its constraints; emitting a cast.`,
    );
  }

  const returned =
    state.unsatisfiable || state.needsCast
      ? `${payload.toString()} as unknown as ${name}`
      : payload.toString();

  return {
    model: `export function ${factoryName}(): ${name} {\n  return ${returned};\n}\n`,
    imports,
  };
}

/**
 * Set to `true` by the import on a `$ref` component whose empty combiners it
 * removed. Such a component gets a factory, which a bare `$ref` does not.
 */
export const FACTORY_MARKER = 'x-orval-factory';

function canGenerateSchema(schema: OpenApiSchemaObject): boolean {
  if (isBooleanJsonSchema(schema)) return false;
  return (
    (schema as Record<string, unknown>)[FACTORY_MARKER] === true ||
    schema.type === 'object' ||
    schema.type === 'array' ||
    !!schema.properties ||
    !!schema.allOf ||
    !!schema.oneOf ||
    !!schema.anyOf ||
    !!schema.items ||
    !!schema.enum
  );
}

function directRefs(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  found: Map<string, OpenApiSchemaObject>,
): void {
  if (!isInlineSchema(target)) {
    const { imports, schema } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (refName) found.set(refName, schema);
    else directRefs(schema, context, found);
    return;
  }
  if (isBooleanJsonSchema(target)) return;
  const items = getItems(target);
  const additionalProperties = getAdditionalProperties(target);
  for (const child of [
    ...(getSchemas(target.allOf) ?? []),
    ...(getSchemas(target.oneOf) ?? []),
    ...(getSchemas(target.anyOf) ?? []),
    ...Object.values(getProperties(target)),
    ...(items ? [items] : []),
    ...(typeof additionalProperties === 'object' ? [additionalProperties] : []),
  ]) {
    directRefs(child, context, found);
  }
}

const reachableRefs = new WeakMap<ContextSpec, WeakMap<object, Set<string>>>();

function hasCircularReference(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  sourceName: string,
  context: ContextSpec,
): boolean {
  if (typeof target !== 'object') return false;
  const known = getCache(reachableRefs, context, () => new WeakMap());
  let reachable = known.get(target);
  if (!reachable) {
    const pending = new Map<string, OpenApiSchemaObject>();
    directRefs(target, context, pending);
    reachable = new Set(pending.keys());
    for (const schema of pending.values()) {
      const next = new Map<string, OpenApiSchemaObject>();
      directRefs(schema, context, next);
      for (const [name, child] of next) {
        if (reachable.has(name)) continue;
        reachable.add(name);
        pending.set(`${name}\n`, child);
      }
    }
    known.set(target, reachable);
  }
  return reachable.has(sourceName);
}

let mergeCuts = 0;

function guardMerge(
  members: SchemaArray | undefined,
  state: FactoryState,
  build: () => Payload,
): Payload {
  if (!members) return build();
  if (activeMerges.some((active) => sameMembers(active, members))) {
    mergeCuts++;
    state.needsCast = true;
    return EMPTY_OBJECT_PAYLOAD;
  }
  activeMerges.push(members);
  try {
    return build();
  } finally {
    activeMerges.pop();
  }
}

function buildPayload(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
  narrowToObject = false,
): Payload {
  spendWork();
  if (depth >= MAX_BUILD_DEPTH && !basic)
    throw new Error('Factory nesting is too deep');
  depth++;
  try {
    const payload = guardMerge(
      typeof target === 'object' ? mergeMembers.get(target) : undefined,
      state,
      () =>
        buildPayloadNode(
          target,
          context,
          parents,
          imports,
          state,
          narrowToObject,
        ),
    );
    if (
      !basic &&
      isInlineSchema(target) &&
      !isBooleanJsonSchema(target) &&
      !isKnownGoodShape(target, payload, context)
    ) {
      state.needsCast = true;
    }
    return payload;
  } finally {
    depth--;
  }
}

function withoutConstraintCombiners(
  schema: SchemaNode,
  context: ContextSpec,
): SchemaNode {
  if (!hasCombiner(schema) || Object.keys(getProperties(schema)).length > 0) {
    return schema;
  }
  const hasOwnValue =
    schema.type !== undefined ||
    schema.default !== undefined ||
    schema.enum !== undefined ||
    getExtendedProps(schema).constValue !== undefined ||
    schema.items !== undefined;
  if (!hasOwnValue) return schema;
  const members = [
    ...(getSchemas(schema.allOf) ?? []),
    ...(getSchemas(schema.oneOf) ?? []),
    ...(getSchemas(schema.anyOf) ?? []),
  ].map((member) => resolveMember(member, context));
  const objectOwner = declaredTypes(schema).has('object');
  if (
    !members.every(
      (member) =>
        isConstraintOnly(member, context) &&
        (!objectOwner ||
          isBooleanJsonSchema(member) ||
          (member.required ?? []).length === 0),
    )
  ) {
    return schema;
  }
  const minItems = Math.max(
    0,
    getExtendedProps(schema).minItems ?? 0,
    ...members.map((member) => getExtendedProps(member).minItems ?? 0),
  );
  const own: SchemaNode = { ...schema, ...(minItems > 0 ? { minItems } : {}) };
  delete own.allOf;
  delete own.oneOf;
  delete own.anyOf;
  return own;
}

function buildWrappedDefault(
  schema: SchemaNode,
  context: ContextSpec,
  imports: GeneratorImport[],
): string | undefined {
  const value: unknown = schema.default;
  if (value === undefined || Object.keys(getProperties(schema)).length > 0) {
    return undefined;
  }
  const union = getOptions(schema);
  const members =
    getSchemas(schema.allOf) ?? (union?.length === 1 ? union : undefined);
  if (
    !members ||
    members.some((member) =>
      isObjectLike(member, context, new Set<string>()),
    ) ||
    allowedDefault([...members, { default: value }], context)?.value !== value
  ) {
    return undefined;
  }
  const base = members
    .map((member) => resolveMember(member, context))
    .findLast(
      (member) =>
        !isBooleanJsonSchema(member) &&
        !hasCombiner(member) &&
        (member.type !== undefined || member.enum !== undefined),
    );
  if (base === undefined || isBooleanJsonSchema(base)) return undefined;
  // The owner's own literals type the value, whatever the member's format.
  const { constValue } = getExtendedProps(schema);
  return buildDefaultPayload(
    {
      ...base,
      ...(schema.enum && { enum: schema.enum }),
      ...(constValue !== undefined && { const: constValue }),
      default: value,
    },
    context,
    imports,
  );
}

function markImpossible(owner: SchemaNode, state: FactoryState): void {
  if (declaredTypes(owner).has('object')) {
    state.unsatisfiable = true;
  } else {
    state.needsCast = true;
  }
}

function buildPayloadNode(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
  narrowToObject: boolean,
): Payload {
  if (!isInlineSchema(target)) {
    return buildRefPayload(
      target,
      context,
      parents,
      imports,
      state,
      narrowToObject,
    );
  }

  if (isBooleanJsonSchema(target)) {
    return EMPTY_OBJECT_PAYLOAD;
  }

  if (basic) {
    return buildBasicPayload(target, context, parents, imports, state);
  }

  const schema = withoutConstraintCombiners(target, context);
  const hasProperties = Object.keys(getProperties(schema)).length > 0;
  const ownerIsObject =
    !hasProperties && hasCombiner(schema) && isObjectOwner(schema);
  // A mapped string keeps its mapped type whatever it composes.
  if (getModelFormatType(schema, context)) {
    return schema.default === undefined
      ? buildPrimitivePayload(schema, 'string', context, imports)
      : buildDefaultPayload(schema, context, imports);
  }
  const wrapped = buildWrappedDefault(schema, context, imports);
  if (wrapped !== undefined) return wrapped;
  let combinerPayload: Payload | undefined;
  let ownPayload: Payload | undefined;

  const objectLikeCombiner =
    hasCombiner(schema) &&
    isCombinerObjectLike(schema, context, new Set<string>());
  const combinerObjectLike =
    hasCombiner(schema) && (!hasProperties || objectLikeCombiner);
  if (
    (hasProperties || ownerIsObject) &&
    hasCombiner(schema) &&
    !objectLikeCombiner &&
    combinerCarriesPrimitive(schema, context)
  ) {
    markImpossible(schema, state);
  }

  if (hasProperties && hasCombiner(schema) && !objectLikeCombiner) {
    const required = new Set<string>();
    const sources =
      getSchemas(schema.allOf) ?? (getOptions(schema) ?? []).slice(0, 1);
    for (const source of sources) {
      collectOptionShape(
        source,
        context,
        new Set<string>(),
        new Map(),
        required,
      );
    }
    for (const name of required) setOverride(schema, name, true, undefined);
  }

  try {
    if (combinerObjectLike) {
      combinerPayload = buildCombinerPayload(
        schema,
        context,
        parents,
        imports,
        state,
        narrowToObject || hasProperties || ownerIsObject,
      );
    }

    if (combinerPayload === UNKNOWN_PAYLOAD) {
      combinerPayload = EMPTY_OBJECT_PAYLOAD;
    }

    if (hasProperties) {
      ownPayload = buildObjectPayload(schema, context, parents, imports, state);
    }
  } finally {
    nodeOverrides.delete(schema);
  }

  if (combinerPayload !== undefined || ownPayload !== undefined) {
    return mergePayloads(
      combinerPayload,
      ownPayload,
      narrowToObject,
      ownerIsObject && objectLikeCombiner,
      context,
      state,
    );
  }

  return buildLeafPayload(schema, context, parents, imports, state);
}

function buildLeafPayload(
  schema: SchemaNode,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
): Payload {
  if (isBlobModel(schema)) {
    return schema.default === null ? 'null' : buildBlobPayload(context);
  }
  const { constValue } = getExtendedProps(schema);
  if (constValue !== undefined) return formatValue(constValue);
  if (schema.default !== undefined) {
    return buildDefaultPayload(schema, context, imports);
  }

  const schemaType = inferSchemaType(schema);

  if (schemaType === 'object' || isObjectOwner(schema)) {
    return EMPTY_OBJECT_PAYLOAD;
  }
  if (schemaType === 'array')
    return buildArrayPayload(schema, context, parents, imports, state);

  return buildPrimitivePayload(schema, schemaType, context, imports);
}

function ownsObject(schema: SchemaNode): boolean {
  if (inferSchemaType(schema) === 'object') return true;
  return (
    schema.type === undefined &&
    (schema.additionalProperties !== undefined ||
      schema.unevaluatedProperties !== undefined)
  );
}

function isObjectOwner(schema: SchemaNode): boolean {
  return (
    ownsObject(schema) ||
    (schema.type === undefined && schema.properties !== undefined)
  );
}

function isConstraintOnly(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  if (!isInlineSchema(member)) return false;
  if (isBooleanJsonSchema(member)) return true;
  return (
    !hasCombiner(member) &&
    Object.keys(getProperties(member)).length === 0 &&
    member.enum === undefined &&
    member.default === undefined &&
    getExtendedProps(member).constValue === undefined &&
    memberKinds(member, context) === undefined &&
    inferSchemaType(member) === undefined
  );
}

function addsOnlyType(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  if (isConstraintOnly(member, context)) return true;
  if (!isInlineSchema(member) || isBooleanJsonSchema(member)) return false;
  return (
    !hasCombiner(member) &&
    member.enum === undefined &&
    member.format === undefined &&
    getExtendedProps(member).constValue === undefined &&
    getExtendedProps(member).prefixItems === undefined &&
    getItems(member) === undefined &&
    Object.keys(getProperties(member)).length === 0
  );
}

function resolveMember(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiSchemaObject {
  return isInlineSchema(member)
    ? member
    : getResolvedRef(member, context).schema;
}

function buildBlobPayload(context: ContextSpec): string {
  return `new ${getGlobalTypeNames(context).blob}([])`;
}

// A component merging inline enums becomes a TS `enum`, which drops `null`.
function losesNullInEnum(schema: SchemaNode, context: ContextSpec): boolean {
  const options = getOptions(schema) ?? [];
  return (
    context.output.override.enumGenerationType === 'enum' &&
    options.length > 1 &&
    options.every(
      (option) =>
        isInlineSchema(option) &&
        !isBooleanJsonSchema(option) &&
        (option.enum !== undefined || isNullTyped(option)),
    )
  );
}

function isTsEnum(schema: SchemaNode, context: ContextSpec): boolean {
  return (
    context.output.override.enumGenerationType === 'enum' &&
    schema.enum !== undefined &&
    getExtendedProps(schema).constValue === undefined
  );
}

function declaredTypes(schema: SchemaNode): Set<string> {
  const rawType = schema.type as string | string[] | undefined;
  return new Set(rawType === undefined ? [] : ([] as string[]).concat(rawType));
}

function fitsValue(
  target: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  value: unknown,
  context: ContextSpec,
): boolean {
  spendWork();
  if (value !== null && typeof value === 'object') return false;
  if (target === undefined) return true;
  const schema = resolveMember(target, context);
  if (isBooleanJsonSchema(schema)) return true;
  if (
    hasCombiner(schema) ||
    isTsEnum(schema, context) ||
    isBigIntModel(schema, context) ||
    isBlobModel(schema) ||
    getModelFormatType(schema, context) ||
    isDateModelSchema(schema, context.output.override)
  ) {
    return false;
  }
  if (schema.enum) return (schema.enum as unknown[]).includes(value);
  if (value === null) return isNullable(schema);
  const declared = declaredTypes(schema);
  return (
    declared.size === 0 ||
    declared.has(typeof value) ||
    (typeof value === 'number' && declared.has('integer'))
  );
}

function fitsStructure(
  schema: SchemaNode,
  literal: object,
  context: ContextSpec,
): boolean {
  spendWork();
  const declared = declaredTypes(schema);
  if (Array.isArray(literal)) {
    return (
      (declared.size === 0 || declared.has('array')) &&
      literal.every((item) => fitsValue(getItems(schema), item, context))
    );
  }
  if (declared.size > 0 && !declared.has('object')) return false;
  if ((schema.required ?? []).length > 0) return false;
  const additional = getAdditionalProperties(schema);
  if (additional === undefined || additional === true) return true;
  return Object.values(literal).every(
    (value) => additional !== false && fitsValue(additional, value, context),
  );
}

function sampleEnumValue(schema: SchemaNode, values: unknown[]): unknown {
  return isNullable(schema)
    ? values[0]
    : (values.find((value) => value !== null) ?? values[0]);
}

function isKnownGoodLeaf(schema: SchemaNode, context: ContextSpec): boolean {
  if (isBlobModel(schema)) {
    // The type generator reads `null` off the type alone.
    return schema.default !== null || declaredTypes(schema).has('null');
  }
  const { constValue } = getExtendedProps(schema);
  const declared = declaredTypes(schema);
  if (Object.keys(getProperties(schema)).length > 0) {
    return declared.size === 0 || declared.has('object');
  }
  let literal: unknown = constValue ?? schema.default;
  if (literal === undefined && schema.enum && schema.enum.length > 0) {
    literal = sampleEnumValue(schema, schema.enum);
  }
  if (literal === undefined) return true;
  if (literal === null) {
    return (
      isNullable(schema) ||
      constValue === null ||
      !!(schema.enum as unknown[] | undefined)?.every((value) => value === null)
    );
  }
  if (typeof literal === 'object') {
    return fitsStructure(schema, literal, context);
  }
  if (declared.size === 0) return schema.items === undefined;
  if (typeof literal === 'number') {
    return declared.has('number') || declared.has('integer');
  }
  return declared.has(typeof literal);
}

function collectAllOfNodes(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): Set<SchemaNode> {
  const nodes = new Set<SchemaNode>();
  const pending = [target];
  for (const next of pending) {
    spendWork();
    const schema = resolveMember(next, context);
    if (isBooleanJsonSchema(schema)) continue;
    if (nodes.has(schema)) continue;
    nodes.add(schema);
    for (const member of getSchemas(schema.allOf) ?? []) pending.push(member);
  }
  return nodes;
}

function isClosedEmpty(schema: OpenApiSchemaObject): boolean {
  return (
    !isBooleanJsonSchema(schema) &&
    getAdditionalProperties(schema) === false &&
    !hasCombiner(schema) &&
    Object.keys(getProperties(schema)).length === 0
  );
}

function losesDiscriminant(
  definers: PropertyDefiner[],
  owner: SchemaNode,
  context: ContextSpec,
): boolean {
  const others = definers.filter((definer) => !definer.discriminated);
  return (
    !fitsKey(
      others.map((definer) => definer.prop),
      context,
    ) ||
    others.some(
      (other) =>
        other.node !== owner &&
        definers.some(
          (definer) =>
            definer.discriminated &&
            commonKinds([definer.prop, other.prop], context)?.size === 0,
        ),
    )
  );
}

// The type generator emits `Blob` for a binary enum combined with other schemas.
function isBinary(node: SchemaNode): boolean {
  return isBlobModel({ ...node, enum: undefined, const: undefined });
}

function isBinaryLiteral(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  const node = resolveMember(target, context);
  return !isBooleanJsonSchema(node) && isBinary(node) && !isBlobModel(node);
}

// The spreads built for these surely type-check. When unsure, the factory casts.
function isPlainModel(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  const keys = new Map<string, SchemaArray>();
  const required = new Set<string>();
  const pending = [target];
  const seen = new Set<OpenApiSchemaObject>();
  const unknownRefs = new Map<string, boolean>();
  for (const next of pending) {
    spendWork();
    const node = resolveMember(next, context);
    if (seen.has(node)) continue;
    seen.add(node);
    if (isBooleanJsonSchema(node)) return false;
    // Nothing can be spread out of an `unknown` model.
    if (
      (next === target || !isInlineSchema(next)) &&
      isUnknownModel(next, context, unknownRefs)
    ) {
      return false;
    }
    for (const [name, property] of Object.entries(getProperties(node))) {
      keys.set(name, [...(keys.get(name) ?? []), property]);
    }
    for (const name of node.required ?? []) required.add(name);
    const options = getOptions(node);
    if (
      (options && (node.allOf || (node.oneOf && node.anyOf))) ||
      (isNullable(node) && node !== target) ||
      !isObjectTyped(node) ||
      isNullTyped(node) ||
      node.enum !== undefined ||
      node.default !== undefined ||
      getExtendedProps(node).constValue !== undefined ||
      getModelFormatType(node, context) ||
      'patternProperties' in node ||
      'propertyNames' in node ||
      typeof node.additionalProperties === 'object' ||
      typeof node.unevaluatedProperties === 'object' ||
      isClosedEmpty(node) ||
      (!isObjectOwner(node) &&
        !hasCombiner(node) &&
        !isConstraintOnly(node, context))
    ) {
      return false;
    }
    pending.push(...(getSchemas(node.allOf) ?? []));
    if (options?.every((option) => isConstraintOnly(option, context))) continue;
    if (options) {
      const chosen = pickUnionOption(node, context);
      if (!chosen || !options.every((option) => !isInlineSchema(option))) {
        return false;
      }
      pending.push(chosen);
    }
  }
  const noEnums = context.output.override.enumGenerationType !== 'enum';
  return (
    [...required].every((name) => keys.has(name)) &&
    [...keys.values()].every(
      (definers) =>
        definers.every((definer) => definer === definers[0]) ||
        (noEnums &&
          fitsKey(definers, context) &&
          (definers.every((definer) => isSameSchema(definer, definers[0])) ||
            !definers.some((definer) =>
              isObjectLike(definer, context, new Set()),
            ))),
    )
  );
}

// The same for lists and scalars: every member has the same type.
function isPlainValue(
  schema: SchemaNode,
  payload: string,
  context: ContextSpec,
): boolean {
  const nodes = [...collectAllOfNodes(schema, context)];
  const typed = nodes.filter((node) => node.type !== undefined);
  const items = nodes.map((node) => getItems(node)).filter(Boolean);
  return (
    typed.length > 0 &&
    payload !== 'null' &&
    typed.every(
      (node) =>
        typeof node.type === 'string' &&
        node.type !== 'object' &&
        node.type === typed[0].type &&
        node.format === typed[0].format,
    ) &&
    nodes.every(
      (node) =>
        !node.oneOf &&
        !node.anyOf &&
        !isNullable(node) &&
        !isTsEnum(node, context) &&
        !node.properties &&
        node.default !== null &&
        (!isBinary(node) || payload === buildBlobPayload(context)) &&
        !getExtendedProps(node).prefixItems,
    ) &&
    items.every((item) => item && items[0] && isSameSchema(item, items[0])) &&
    fitsKey(nodes, context)
  );
}

function collectRequired(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): Set<string> {
  const required = new Set<string>();
  collectOptionShape(member, context, new Set(), new Map(), required);
  return required;
}

function isKnownGoodShape(
  schema: SchemaNode,
  payload: Payload,
  context: ContextSpec,
): boolean {
  if (isTsEnum(schema, context)) return false;
  if (!hasCombiner(schema)) return isKnownGoodLeaf(schema, context);
  const options = getOptions(schema);
  const members = (getSchemas(schema.allOf) ?? []).filter(
    (member) =>
      !isInlineSchema(member) ||
      !isConstraintOnly(member, context) ||
      isBooleanJsonSchema(member) ||
      !!member.required?.length ||
      ownsObject(member),
  );
  // The built value need not be one the schema's own `enum` or `const` allows.
  if (
    (schema.enum !== undefined ||
      getExtendedProps(schema).constValue !== undefined) &&
    [...(options ?? []), ...members].some(
      (member) => !isConstraintOnly(member, context),
    )
  ) {
    return false;
  }
  const combined = [...(options ?? []), ...(getSchemas(schema.allOf) ?? [])];
  if (combined.some((member) => isBinaryLiteral(member, context))) return false;
  // The model drops a null that is not typed as one.
  if (options) {
    const first = resolveMember(options[0], context);
    const kinds = memberKinds(options[0], context);
    if (
      kinds?.size === 1 &&
      kinds.has('null') &&
      (isBooleanJsonSchema(first) || first.type !== 'null')
    ) {
      return false;
    }
  }
  if (
    !(schema.oneOf && schema.anyOf) &&
    !(schema.allOf && (options || members.length !== 1)) &&
    Object.keys(getProperties(schema)).length === 0 &&
    !schema.required?.length
  ) {
    const sole = options ? firstOption(options, context, false) : members[0];
    const node = sole && resolveMember(sole, context);
    if (
      node &&
      !isBooleanJsonSchema(node) &&
      !isTsEnum(node, context) &&
      (schema.type === undefined ||
        (typeof payload === 'string' &&
          schema.type === node.type &&
          !isBinary(node) &&
          !isNullable(node))) &&
      (typeof payload === 'string'
        ? !hasCombiner(node)
        : options ||
          (!isNullable(node) && isPlainModel(node, context)) ||
          [...collectRequired(node, context)].every((name) =>
            Object.hasOwn(getProperties(node), name),
          ))
    ) {
      return true;
    }
  }
  // A lone factory call returns no more than what its own schema says.
  return (
    typeof payload === 'string' &&
    (isPlainModel(schema, context) || isPlainValue(schema, payload, context))
  );
}

function withIsolatedBuild<T>(run: () => T): T {
  const savedOverrides = nodeOverrides;
  const savedMerges = activeMerges.splice(0);
  const savedExpansions = expansions;
  nodeOverrides = new WeakMap<SchemaNode, NodeOverride>();
  expansions = new Map();
  try {
    return run();
  } finally {
    nodeOverrides = savedOverrides;
    activeMerges.push(...savedMerges);
    expansions = savedExpansions;
  }
}

function getCache<K extends object, V>(
  cache: WeakMap<K, V>,
  key: K,
  create: () => V,
): V {
  let value = cache.get(key);
  if (value === undefined) {
    value = measureWork(create, () => true);
    cache.set(key, value);
  }
  return value;
}

function buildBasicPayload(
  schema: SchemaNode,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
): Payload {
  if (getModelFormatType(schema, context)) {
    return schema.default === undefined
      ? buildPrimitivePayload(schema, 'string', context, imports)
      : buildDefaultPayload(schema, context, imports);
  }
  const build = (member: SchemaArray[number]): Payload =>
    buildPayload(member, context, parents, imports, state);
  const payloads: Payload[] = [];
  const [first] = getOptions(schema) ?? [];
  if (schema.allOf) {
    const operands = (getSchemas(schema.allOf) ?? []).map(build);
    payloads.push(spreadBasic(operands.filter(isObjectPayload)));
  } else if (schema.oneOf || schema.anyOf) {
    payloads.push(first ? build(first) : EMPTY_OBJECT_PAYLOAD);
  }
  if (Object.keys(getProperties(schema)).length > 0) {
    payloads.push(buildObjectPayload(schema, context, parents, imports, state));
  }
  if (payloads.length === 0) {
    return buildLeafPayload(schema, context, parents, imports, state);
  }
  return spreadBasic(payloads);
}

function spreadBasic(payloads: Payload[]): Payload {
  if (payloads.length === 1) return payloads[0];
  const operands = payloads
    .filter((payload) => isObjectPayload(payload))
    .map((payload) =>
      typeof payload === 'string'
        ? `...${payload}`
        : `...(${payload.toString()} as unknown as object)`,
    );
  return operands.length > 0
    ? `{ ${operands.join(', ')} }`
    : EMPTY_OBJECT_PAYLOAD;
}

function isCircularPlaceholder(
  refName: string,
  resolved: OpenApiSchemaObject,
  parents: string[],
  context: ContextSpec,
): boolean {
  return (
    parents.includes(refName) ||
    hasCircularReference(resolved, parents[0], context)
  );
}

// TypeScript rejects `{} as X` where nothing but `null` is left of `X`.
function buildPlaceholder(
  refName: string,
  component: OpenApiSchemaObject,
  context: ContextSpec,
): string {
  return mayOnlyBeNull(component, context)
    ? `{} as unknown as ${refName}`
    : `{} as ${refName}`;
}

function mayOnlyBeNull(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): boolean {
  if (isBooleanJsonSchema(schema)) return false;
  return (
    isNullable(schema) ||
    !!getOptions(schema)?.some((option) =>
      isNullable(resolveMember(option, context)),
    )
  );
}

function buildRefPayload(
  schema: OpenApiReferenceObject,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
  narrowToObject: boolean,
): Payload {
  const { schema: resolved, imports: refImports } = getResolvedRef(
    schema,
    context,
  );
  const refName = refImports[0]?.name;

  if (!refName) return EMPTY_OBJECT_PAYLOAD;

  const { schema: component } = getResolvedRef({ $ref: schema.$ref }, context);
  // A ref into a part of another schema names no factory either.
  const nested = /^#\/components\/schemas\/[^/]+\//.test(schema.$ref);
  if (nested || !canGenerateSchema(component)) {
    const key = nested ? schema.$ref : refName;
    const untyped =
      !nested &&
      !isBooleanJsonSchema(component) &&
      component.type === undefined &&
      component.default === undefined &&
      getExtendedProps(component).constValue === undefined;
    if (untyped) return EMPTY_OBJECT_PAYLOAD;
    if (parents.includes(key)) {
      state.needsCast = true;
      return EMPTY_OBJECT_PAYLOAD;
    }
    try {
      return buildPayload(
        resolved,
        context,
        [...parents, key],
        imports,
        state,
        narrowToObject,
      );
    } catch (error) {
      if (!basic) throw error;
      return EMPTY_OBJECT_PAYLOAD;
    }
  }

  if (basic) {
    const recursive = isCircularPlaceholder(
      refName,
      resolved,
      parents,
      context,
    );
    if (recursive) {
      imports.push({
        name: refName,
        importPath: getSchemaImportPath(refName, context),
      });
    }
    return new RefPayload(
      recursive
        ? buildPlaceholder(refName, component, context)
        : buildFactoryCall(refName, context, imports),
      component,
    );
  }

  const plain =
    !narrowToObject ||
    isPlainObjectSchema(resolved, context, new Set([refName]));
  const circular = isCircularPlaceholder(refName, resolved, parents, context);
  if (
    circular &&
    inferSchemaType(component) === 'array' &&
    !getExtendedProps(component).prefixItems
  ) {
    if (getExtendedProps(component).minItems) state.needsCast = true;
    return '[]';
  }

  if (!plain) {
    if (circular) {
      state.needsCast = true;
      return EMPTY_OBJECT_PAYLOAD;
    }
    return expandRef(resolved, refName, context, parents, imports, state);
  }

  if (circular) {
    imports.push({
      name: refName,
      importPath: getSchemaImportPath(refName, context),
    });
    return new RefPayload(
      buildPlaceholder(refName, component, context),
      component,
    );
  }

  return new RefPayload(buildFactoryCall(refName, context, imports), component);
}

function expandRef(
  resolved: OpenApiSchemaObject,
  refName: string,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
): Payload {
  const reusable = !parents.some((parent) =>
    hasCircularReference(resolved, parent, context),
  );
  const path = reusable ? '' : JSON.stringify(parents);
  const known = expansions.get(resolved) ?? new Map<string, Expansion>();
  expansions.set(resolved, known);
  let expansion = known.get(path);
  if (!expansion) {
    const local: Expansion = {
      payload: EMPTY_OBJECT_PAYLOAD,
      imports: [],
      state: { unsatisfiable: false, needsCast: false },
    };
    const cuts = mergeCuts;
    local.payload = buildPayload(
      resolved,
      context,
      [...parents, refName],
      local.imports,
      local.state,
      true,
    );
    local.imports = [...new Set(local.imports)];
    if (cuts === mergeCuts) known.set(path, local);
    expansion = local;
  }
  for (const imported of expansion.imports) imports.push(imported);
  state.unsatisfiable ||= expansion.state.unsatisfiable;
  state.needsCast ||= expansion.state.needsCast;
  return expansion.payload;
}

function buildFactoryCall(
  refName: string,
  context: ContextSpec,
  imports: GeneratorImport[],
): string {
  const { functionNamePrefix = 'create', mode = 'single' } =
    context.output.factoryMethods ?? {};
  const refFactoryName = `${functionNamePrefix}${pascal(refName)}`;

  if (mode !== 'single-split') {
    const importPath = resolveImportPath(mode, refName, context);
    imports.push({ name: refFactoryName, importPath, isConstant: true });
  }

  return `${refFactoryName}()`;
}

function resolveImportPath(
  mode: 'single' | 'split',
  refName: string,
  context: ContextSpec,
): string {
  const baseName = conventionName(refName, context.output.namingConvention);
  const pkgBase = getSchemasImportPath(context.output.schemas);
  const fileName = mode === 'split' ? `${baseName}.factory` : baseName;
  return pkgBase ? upath.joinSafe(pkgBase, fileName) : `./${fileName}`;
}

function withoutEmptyPayloads(payloads: Payload[]): Payload[] {
  return payloads.filter((payload) => payload !== EMPTY_OBJECT_PAYLOAD);
}

function isObjectPayload(payload: Payload): boolean {
  return typeof payload !== 'string' || payload.startsWith('{');
}

function spreadPayloads(
  payloads: Payload[],
  context: ContextSpec,
  state: FactoryState,
): string {
  const remaining = withoutEmptyPayloads(payloads).filter(
    (payload, index, all) =>
      typeof payload !== 'string' || all.lastIndexOf(payload) === index,
  );
  const [first] = remaining;
  if (remaining.length === 1 && !isObjectPayload(first)) {
    state.needsCast = true;
    return first.toString();
  }
  const operands = remaining.map((payload) => {
    if (typeof payload === 'string') {
      if (isObjectPayload(payload)) return `...${payload}`;
      state.needsCast = true;
      return `...(${payload} as unknown as object)`;
    }
    const code = payload.code;
    if (!isNullable(payload.schema) && isPlainModel(payload.schema, context)) {
      return `...${code}`;
    }
    state.needsCast = true;
    return `...(${code} as unknown as object)`;
  });
  // A later `unknown` value widens the key the spread call had typed.
  const called = remaining.findIndex((payload) => typeof payload !== 'string');
  if (
    called >= 0 &&
    remaining
      .slice(called + 1)
      .some((payload) => payload.toString().includes(': undefined as unknown'))
  ) {
    state.needsCast = true;
  }
  return operands.length === 0
    ? EMPTY_OBJECT_PAYLOAD
    : `{ ${operands.join(', ')} }`;
}

function mergePayloads(
  combinerPayload: Payload | undefined,
  ownPayload: Payload | undefined,
  narrowToObject: boolean,
  wrapBare: boolean,
  context: ContextSpec,
  state: FactoryState,
): Payload {
  const payloads = [combinerPayload, ownPayload].filter(
    (payload): payload is Payload => payload !== undefined,
  );
  const operands = withoutEmptyPayloads(payloads);
  if (operands.length === 0) return payloads[0] ?? EMPTY_OBJECT_PAYLOAD;
  if (operands.length > 1) return spreadPayloads(operands, context, state);
  const survivesAsCombiner =
    combinerPayload !== undefined && operands[0] === combinerPayload;
  if (
    !narrowToObject &&
    survivesAsCombiner &&
    (operands.length < payloads.length ||
      (wrapBare && !operands[0].toString().startsWith('{')))
  ) {
    return spreadPayloads(operands, context, state);
  }
  return operands[0];
}

function buildCombinerPayload(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
  narrowToObject: boolean,
): Payload {
  if (isBooleanJsonSchema(schema)) return EMPTY_OBJECT_PAYLOAD;
  if (schema.allOf) {
    return buildAllOfPayload(
      allOfMembers(schema),
      context,
      parents,
      imports,
      state,
      narrowToObject,
      schema,
    );
  }
  const options = getOptions(schema) ?? [];
  if (Object.keys(getProperties(schema)).length > 0) {
    const chosen = chooseOptionForOwner(options, schema, context);
    if (chosen) {
      return buildAllOfPayload(
        [chosen],
        context,
        parents,
        imports,
        state,
        narrowToObject,
        schema,
      );
    }
  }
  return buildFirstOfPayload(
    options,
    context,
    parents,
    imports,
    state,
    narrowToObject,
  );
}

function collectOptionShape(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  visited: Set<string>,
  keys: Map<string, SchemaArray>,
  required: Set<string>,
): void {
  spendWork();
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (refName) {
      if (visited.has(refName)) return;
      visited.add(refName);
    }
    collectOptionShape(resolved, context, visited, keys, required);
    return;
  }
  if (isBooleanJsonSchema(target)) return;
  for (const [name, property] of Object.entries(getProperties(target))) {
    const known = keys.get(name);
    if (known) known.push(property);
    else keys.set(name, [property]);
  }
  for (const name of target.required ?? []) required.add(name);
  for (const member of getSchemas(target.allOf) ?? []) {
    collectOptionShape(member, context, visited, keys, required);
  }
}

function fitsKey(members: SchemaArray, context: ContextSpec): boolean {
  if (members.length < 2) return true;
  const state = checkMembers(members, context);
  return !state.unsatisfiable && !state.needsCast;
}

function fitsOwner(
  option: OpenApiSchemaObject | OpenApiReferenceObject,
  owner: SchemaNode,
  context: ContextSpec,
): boolean {
  const keys = new Map<string, SchemaArray>();
  const required = new Set<string>();
  collectOptionShape(option, context, new Set<string>(), keys, required);
  const own = getProperties(owner);
  for (const name of owner.required ?? []) required.add(name);
  const { includeOptionalProperty = false } =
    context.output.factoryMethods ?? {};
  return (
    [...required].every((name) => keys.has(name) || Object.hasOwn(own, name)) &&
    Object.entries(own).every(([name, property]) => {
      const others = keys.get(name);
      if (!others || !(includeOptionalProperty || required.has(name))) {
        return true;
      }
      return fitsKey([property, ...others], context);
    })
  );
}

function chooseOption(
  options: SchemaArray,
  context: ContextSpec,
  fits: (option: SchemaArray[number]) => boolean = () => true,
): SchemaArray[number] | undefined {
  const buildable = options.filter((option) =>
    isBuildable(option, context, new Set<string>()),
  );
  return buildable.find((option) => fits(option)) ?? buildable[0];
}

function chooseOptionForOwner(
  options: SchemaArray,
  owner: SchemaNode,
  context: ContextSpec,
): SchemaArray[number] | undefined {
  const cache = getCache(optionChoiceCache, context, () => new WeakMap());
  return getCache(cache, owner, () => ({
    option: chooseOption(
      options.filter((option) =>
        isObjectLike(option, context, new Set<string>()),
      ),
      context,
      (option) => fitsOwner(option, owner, context),
    ),
  })).option;
}

function pickUnionOption(
  target: SchemaNode,
  context: ContextSpec,
): SchemaArray[number] | undefined {
  const options = getOptions(target) ?? [];
  if (Object.keys(getProperties(target)).length > 0) {
    return chooseOptionForOwner(options, target, context);
  }
  const chosen = chooseOption(options, context, (candidate) =>
    isObjectLike(candidate, context, new Set<string>()),
  );
  return chosen && isObjectLike(chosen, context, new Set<string>())
    ? chosen
    : undefined;
}

function isCombinerObjectLike(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  visited: Set<string>,
): boolean {
  if (isBooleanJsonSchema(schema)) return false;
  if (schema.allOf) {
    return allOfMembers(schema).some((member) =>
      isObjectLike(member, context, visited),
    );
  }
  const options = getOptions(schema) ?? [];
  return (
    options.length === 0 ||
    options.some((option) => isObjectLike(option, context, visited))
  );
}

const objectLikeRefs = new WeakMap<ContextSpec, Map<string, boolean>>();
let objectLikeCycles = 0;

function isObjectLike(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  visited: Set<string>,
): boolean {
  spendWork();
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (!refName) return true;
    if (visited.has(refName)) {
      objectLikeCycles++;
      return true;
    }
    const known = getCache(
      objectLikeRefs,
      context,
      () => new Map<string, boolean>(),
    );
    const key = JSON.stringify(target);
    const cached = known.get(key);
    if (cached !== undefined) return cached;
    // A cycle makes an inner result depend on the path taken to it; the outermost
    // one does not, so it can be shared.
    const outermost = visited.size === 0;
    visited.add(refName);
    const cycles = objectLikeCycles;
    const isShared = () => outermost || cycles === objectLikeCycles;
    try {
      const result = measureWork(
        () => isObjectLike(resolved, context, visited),
        isShared,
      );
      if (isShared()) known.set(key, result);
      return result;
    } finally {
      visited.delete(refName);
    }
  }

  if (isBooleanJsonSchema(target)) return false;
  if (getModelFormatType(target, context)) return false;

  const hasProperties = Object.keys(getProperties(target)).length > 0;
  if (hasCombiner(target)) {
    return hasProperties || isCombinerObjectLike(target, context, visited);
  }
  if (hasProperties) return true;

  const { constValue } = getExtendedProps(target);
  const literal = constValue === undefined ? target.default : constValue;
  if (literal !== undefined) {
    return (
      typeof literal === 'object' && literal !== null && !Array.isArray(literal)
    );
  }

  return ownsObject(target);
}

function isNullable(schema: OpenApiSchemaObject): boolean {
  if (isBooleanJsonSchema(schema)) return false;
  const { type } = schema as { type?: string | string[] };
  return (
    (schema as { nullable?: boolean }).nullable === true ||
    type === 'null' ||
    (Array.isArray(type) && type.includes('null'))
  );
}

function isObjectTyped(schema: SchemaNode): boolean {
  return [...declaredTypes(schema)].every(
    (type) => type === 'object' || type === 'null',
  );
}

function isNullTyped(schema: SchemaNode): boolean {
  const types = [...declaredTypes(schema)];
  return types.length > 0 && types.every((type) => type === 'null');
}

function isPlainObjectSchema(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  visited: Set<string>,
): boolean {
  spendWork();
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (!refName) return true;
    if (visited.has(refName)) return true;
    visited.add(refName);
    return isPlainObjectSchema(resolved, context, visited);
  }

  if (isBooleanJsonSchema(target)) return false;
  if (isNullable(target) || target.oneOf || target.anyOf) return false;
  if (!isObjectTyped(target)) return false;
  if (target.enum !== undefined) return false;
  const { constValue } = getExtendedProps(target);
  if (constValue !== undefined) return false;

  const members = getSchemas(target.allOf) ?? [];
  if (members.some((member) => isNullable(resolveMember(member, context)))) {
    return false;
  }
  const objectMembers = members.filter((member) =>
    isObjectLike(member, context, new Set<string>()),
  );
  if (
    !objectMembers.every((member) =>
      isPlainObjectSchema(member, context, visited),
    )
  ) {
    return false;
  }
  return (
    ownsObject(target) ||
    Object.keys(getProperties(target)).length > 0 ||
    objectMembers.length > 0
  );
}

interface PropertyDefiner {
  node: SchemaNode;
  prop: OpenApiSchemaObject | OpenApiReferenceObject;
  root: { name: string; schema: OpenApiSchemaObject } | undefined;
  via: string[];
  discriminated: boolean;
  required: boolean;
}

type Definers = Map<string, PropertyDefiner[]>;

interface DefinerResult {
  definers: Definers;
  cut: boolean;
  refs: Set<string>;
}

const refDefiners = new WeakMap<
  ContextSpec,
  WeakMap<SchemaNode, DefinerResult>
>();

function addDefiners(
  target: Definers,
  name: string,
  added: PropertyDefiner[],
): void {
  let known = target.get(name);
  if (!known) {
    known = [];
    target.set(name, known);
  }
  for (const definer of added) known.push(definer);
}

function throughRef(
  inner: Definers,
  refName: string,
  schema: OpenApiSchemaObject,
): Definers {
  const discriminator = isBooleanJsonSchema(schema)
    ? undefined
    : schema.discriminator?.propertyName;
  const root = { name: refName, schema };
  return new Map(
    [...inner].map(([name, definers]) => [
      name,
      definers.map((definer) => ({
        ...definer,
        root,
        via: [...definer.via, refName],
        discriminated: definer.discriminated || discriminator === name,
      })),
    ]),
  );
}

function collectDefiners(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  path: Set<string>,
  memo: Map<string, DefinerResult>,
): DefinerResult {
  spendWork();
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (!refName) return collectDefiners(resolved, context, path, memo);
    if (path.has(refName)) {
      return { definers: new Map(), cut: true, refs: new Set([refName]) };
    }
    const key = JSON.stringify([target, ...path]);
    const cache = getCache(refDefiners, context, () => new WeakMap());
    const node = toObjectSchema(resolved);
    const cached = cache.get(node);
    const known =
      cached && [...cached.refs].every((name) => !path.has(name))
        ? cached
        : undefined;
    const partial = memo.get(key);
    const found = known ?? partial;
    if (found) {
      return {
        definers: throughRef(found.definers, refName, resolved),
        cut: !known,
        refs: found.refs,
      };
    }
    path.add(refName);
    const result = measureWork(
      () => collectDefiners(resolved, context, path, memo),
      ({ cut }) => !cut,
    );
    path.delete(refName);
    result.refs.add(refName);
    if (result.cut) {
      spendWork(REF_WALK_WORK);
      memo.set(key, result);
    } else {
      cache.set(node, result);
    }
    return {
      definers: throughRef(result.definers, refName, resolved),
      cut: result.cut,
      refs: result.refs,
    };
  }
  const definers: Definers = new Map();
  const refs = new Set<string>();
  if (isBooleanJsonSchema(target)) return { definers, cut: false, refs };

  let nested: SchemaArray = allOfMembers(target);
  if (!target.allOf) {
    const option = pickUnionOption(target, context);
    nested = option ? [option] : [];
  }
  let cut = false;
  for (const member of nested) {
    const result = collectDefiners(member, context, path, memo);
    cut ||= result.cut;
    for (const name of result.refs) refs.add(name);
    for (const [name, added] of result.definers) {
      addDefiners(definers, name, added);
    }
  }
  for (const [name, prop] of Object.entries(getProperties(target))) {
    addDefiners(definers, name, [
      {
        node: target,
        prop,
        root: undefined,
        via: [],
        discriminated: false,
        required: (target.required ?? []).includes(name),
      },
    ]);
  }
  for (const [name, added] of definers) {
    if (added.length > 1) definers.set(name, lastPerNode(added));
  }
  return { definers, cut, refs };
}

function lastPerNode(definers: PropertyDefiner[]): PropertyDefiner[] {
  const seen = new Set<SchemaNode>();
  const kept: PropertyDefiner[] = [];
  for (let index = definers.length - 1; index >= 0; index--) {
    if (seen.has(definers[index].node)) continue;
    seen.add(definers[index].node);
    kept.push(definers[index]);
  }
  return kept.reverse();
}

function formatKey(key: string): string {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function collectPropertyNames(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  names: Set<string>,
  visited: Set<string>,
): void {
  spendWork();
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (refName) {
      if (visited.has(refName)) return;
      visited.add(refName);
    }
    collectPropertyNames(resolved, context, names, visited);
    return;
  }
  if (isBooleanJsonSchema(target)) return;
  for (const name of Object.keys(getProperties(target))) names.add(name);
  let nested: SchemaArray = allOfMembers(target);
  if (!target.allOf) {
    const option = pickUnionOption(target, context);
    nested = option ? [option] : [];
  }
  for (const member of nested) {
    collectPropertyNames(member, context, names, visited);
  }
}

function definerAlreadyEmits(
  definer: PropertyDefiner,
  context: ContextSpec,
): boolean {
  if (definer.required) return true;
  const resolved = resolveMember(definer.prop, context);
  if (
    hasSchemaFlag(definer.prop, 'writeOnly') ||
    hasSchemaFlag(resolved, 'writeOnly')
  ) {
    return true;
  }
  const { includeOptionalProperty = false } =
    context.output.factoryMethods ?? {};
  return (
    includeOptionalProperty &&
    !hasSchemaFlag(definer.prop, 'readOnly') &&
    !hasSchemaFlag(resolved, 'readOnly')
  );
}

function setOverride(
  node: SchemaNode,
  name: string,
  required: boolean,
  replace: OpenApiSchemaObject | OpenApiReferenceObject | null | undefined,
): void {
  const override = nodeOverrides.get(node) ?? {
    required: new Set<string>(),
    replace: new Map(),
  };
  if (required) override.required.add(name);
  if (replace !== undefined && !override.replace.has(name)) {
    override.replace.set(name, replace);
  }
  nodeOverrides.set(node, override);
}

interface PromotionPlan {
  overrides: {
    node: SchemaNode;
    name: string;
    required: boolean;
    replace: OpenApiSchemaObject | OpenApiReferenceObject | null | undefined;
  }[];
  refDefined: [string, OpenApiSchemaObject | OpenApiReferenceObject][];
  needsCast: boolean;
  unsatisfiable: boolean;
}

function collectKeyDefiners(
  owner: SchemaNode,
  objectMembers: SchemaArray,
  names: Set<string>,
  context: ContextSpec,
): Definers {
  const collected: Definers = new Map();
  const memo = new Map<string, DefinerResult>();
  for (const member of objectMembers) {
    const { definers } = collectDefiners(member, context, new Set(), memo);
    for (const [name, added] of definers) addDefiners(collected, name, added);
  }
  for (const [name, prop] of Object.entries(getProperties(owner))) {
    addDefiners(collected, name, [
      {
        node: owner,
        prop,
        root: undefined,
        via: [],
        discriminated: false,
        required:
          (owner.required ?? []).includes(name) ||
          (nodeOverrides.get(owner)?.required.has(name) ?? false),
      },
    ]);
  }
  const definersByName: Definers = new Map();
  for (const name of names) {
    const definers = collected.get(name);
    if (!definers) continue;
    definersByName.set(
      name,
      lastPerNode(definers).map((definer) =>
        nodeOverrides.get(definer.node)?.required.has(name)
          ? { ...definer, required: true }
          : definer,
      ),
    );
  }
  return definersByName;
}

function isBuildable(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  seen: Set<string>,
): boolean {
  spendWork(seen.size + 1);
  if (Object.keys(context.output.override.formatType ?? {}).length === 0) {
    return true;
  }
  if (!isInlineSchema(target)) {
    const { imports, schema: resolved } = getResolvedRef(target, context);
    const refName = imports[0]?.name;
    if (!refName || seen.has(refName) || canGenerateSchema(resolved)) {
      return true;
    }
    seen.add(refName);
    return isBuildable(resolved, context, seen);
  }
  if (isBooleanJsonSchema(target)) return true;
  const mapped = getModelFormatType(target, context);
  if (mapped) {
    return (
      !!mapped.decode &&
      (target.default !== undefined || mapped.factoryDefault !== undefined)
    );
  }
  if (
    target.default !== undefined &&
    findMappedValue(target, target.default, context)
  ) {
    return false;
  }
  const { includeOptionalProperty = false } =
    context.output.factoryMethods ?? {};
  const { minItems, prefixItems } = getExtendedProps(target);
  const items = getItems(target);
  const children: SchemaArray = [
    ...(getSchemas(target.allOf) ?? []),
    ...Object.entries(getProperties(target))
      .filter(
        ([name]) =>
          includeOptionalProperty || (target.required ?? []).includes(name),
      )
      .map(([, property]) => property),
    ...(prefixItems ?? (minItems && items ? [items] : [])),
  ];
  const options = getOptions(target);
  if (
    options &&
    options.length > 0 &&
    !options.some((option) => isBuildable(option, context, new Set(seen)))
  ) {
    return false;
  }
  return children.every((child) => isBuildable(child, context, seen));
}

function buildableProp(
  plan: PromotionPlan,
  definers: PropertyDefiner[],
  merged: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  parents: string[] = [],
): OpenApiSchemaObject | OpenApiReferenceObject | undefined {
  const builds = (prop: OpenApiSchemaObject | OpenApiReferenceObject) =>
    isBuildable(prop, context, new Set<string>());
  if (builds(merged)) return merged;
  const direct = definers.find(
    (definer) => definer.required && !builds(definer.prop),
  );
  if (direct) return direct.prop;
  plan.needsCast = true;
  return definers.findLast(
    ({ prop }) =>
      builds(prop) &&
      !parents.some((parent) => hasCircularReference(prop, parent, context)),
  )?.prop;
}

function promoteRequiredKey(
  plan: PromotionPlan,
  name: string,
  definers: PropertyDefiner[],
  requiredNames: Set<string>,
  context: ContextSpec,
): void {
  const last = definers.at(-1);
  if (!last || !requiredNames.has(name)) return;
  if (definers.some((definer) => definer.required)) return;
  if (!buildableProp(plan, definers, last.prop, context)) return;
  if (last.root) {
    plan.refDefined.push([name, last.prop]);
  } else {
    plan.overrides.push({
      node: last.node,
      name,
      required: true,
      replace: undefined,
    });
  }
}

function isOmittedFromParent(
  name: string,
  owner: SchemaNode,
  context: ContextSpec,
): boolean {
  return (
    Object.hasOwn(getProperties(owner), name) &&
    !!owner.required?.includes(name) &&
    !!getSchemas(owner.allOf)?.some((member) => {
      const parent = resolveMember(member, context);
      return (
        !isBooleanJsonSchema(parent) &&
        parent.discriminator?.propertyName === name
      );
    })
  );
}

function isDiscriminatorConflict(
  definers: PropertyDefiner[],
  context: ContextSpec,
): boolean {
  return (
    definers.some((definer) => definer.discriminated) &&
    resolveLiteral(
      definers.map((definer) => definer.prop),
      context,
    ).kind === 'empty'
  );
}

function buildCycleStopSchema(
  prop: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  isCircular: (target: OpenApiSchemaObject | OpenApiReferenceObject) => boolean,
): OpenApiSchemaObject | OpenApiReferenceObject {
  const resolved = resolveMember(prop, context);
  if (isBooleanJsonSchema(resolved)) return { type: 'object' };
  if (inferSchemaType(resolved) === 'array') {
    const items = getItems(resolved);
    const { minItems } = getExtendedProps(resolved);
    return minItems && items && !isInlineSchema(items)
      ? { type: 'array', items, minItems }
      : { type: 'array' };
  }
  const option = getOptions(resolved)?.find(
    (candidate) => !isCircular(candidate),
  );
  if (option) return option;
  const properties: Record<
    string,
    OpenApiSchemaObject | OpenApiReferenceObject
  > = {};
  for (const [name, property] of Object.entries(getProperties(resolved))) {
    if (!isCircular(property)) properties[name] = property;
    else if (resolveArraySchema(property, context)) {
      properties[name] = { type: 'array' };
    }
  }
  return { type: 'object', properties, required: Object.keys(properties) };
}

function mergeDefiners(
  plan: PromotionPlan,
  definers: PropertyDefiner[],
  context: ContextSpec,
  parents: string[],
): OpenApiSchemaObject | OpenApiReferenceObject {
  const anchors = new Set<string>(parents);
  for (const definer of definers) {
    for (const name of definer.via) anchors.add(name);
  }
  const isCircular = (
    target: OpenApiSchemaObject | OpenApiReferenceObject,
  ): boolean =>
    [...anchors].some((anchor) =>
      hasCircularReference(target, anchor, context),
    );
  const kept = definers
    .map((definer) => definer.prop)
    .filter((prop) => !isCircular(prop));
  const last = definers[definers.length - 1].prop;
  if (kept.length === definers.length) {
    const state = checkMembers(narrowUnions(kept, context), context);
    if (!state.unsatisfiable && !state.needsCast) return synthesizeAllOf(kept);
    plan.unsatisfiable ||= state.unsatisfiable;
    plan.needsCast = true;
    return last;
  }
  if (
    !definers.every((definer) => {
      const array = resolveArraySchema(definer.prop, context);
      return array && !getExtendedProps(array).minItems;
    })
  ) {
    plan.needsCast = true;
  }
  if (kept.at(-1) === last) {
    return kept.length === 1 ? last : synthesizeAllOf(kept);
  }
  const usable = !parents.some((parent) =>
    hasCircularReference(last, parent, context),
  );
  if (usable || kept.length === definers.length - 1) return last;
  return buildCycleStopSchema(last, context, isCircular);
}

function emitKeyOnce(
  plan: PromotionPlan,
  name: string,
  definers: PropertyDefiner[],
  requiredNames: Set<string>,
  context: ContextSpec,
  parents: string[],
  conflicting: boolean,
  owner: SchemaNode,
): void {
  const last = definers.at(-1);
  if (!last) return;
  const isPlaceholder = ({ root }: PropertyDefiner): boolean =>
    !!root && isCircularPlaceholder(root.name, root.schema, parents, context);
  const emitted = definers.some((definer) =>
    definerAlreadyEmits(definer, context),
  );
  if (!requiredNames.has(name) && !emitted) {
    // Nothing emits the key, but the spread types may not fit the merged one.
    if (
      conflicting &&
      definers.some((definer) => definer.root) &&
      !definers.every((definer) => isSameType(definer.prop, last.prop))
    ) {
      plan.needsCast = true;
    }
    return;
  }

  const inherited =
    emitted &&
    (!requiredNames.has(name) ||
      definers.some((definer) => definer.required)) &&
    !!last.root &&
    !isPlaceholder(last) &&
    definers.every((definer) => definer.root?.name === last.root?.name);
  if (
    inherited ||
    (!conflicting &&
      definers.some(
        (definer) =>
          definer.root && definer.required && !isPlaceholder(definer),
      ))
  ) {
    for (const definer of definers) {
      if (!definer.root) {
        plan.overrides.push({
          node: definer.node,
          name,
          required: false,
          replace: null,
        });
      }
    }
    return;
  }

  let candidate = last.prop;
  if (conflicting) {
    if (isDiscriminatorConflict(definers, context)) {
      if (
        !isOmittedFromParent(name, owner, context) ||
        losesDiscriminant(definers, owner, context)
      ) {
        plan.needsCast = true;
      }
    } else {
      candidate = mergeDefiners(plan, definers, context, parents);
    }
  }
  const merged = buildableProp(plan, definers, candidate, context, parents);
  for (const definer of merged ? definers.slice(0, -1) : definers) {
    if (!definer.root) {
      plan.overrides.push({
        node: definer.node,
        name,
        required: false,
        replace: null,
      });
    }
  }
  if (!merged) return;
  if (last.root) {
    plan.refDefined.push([name, merged]);
  } else {
    plan.overrides.push({
      node: last.node,
      name,
      required: true,
      replace: merged,
    });
  }
}

function planPromotion(
  allOf: SchemaArray,
  owner: SchemaNode,
  objectMembers: SchemaArray,
  context: ContextSpec,
  parents: string[],
): PromotionPlan {
  const requiredNames = new Set<string>(owner.required ?? []);
  const visitedRefs = new Set<string>();
  for (const member of allOf) {
    collectOptionShape(member, context, visitedRefs, new Map(), requiredNames);
  }

  const names = new Set<string>(requiredNames);
  for (const name of Object.keys(getProperties(owner))) names.add(name);
  for (const member of objectMembers) {
    collectPropertyNames(member, context, names, new Set<string>());
  }

  const plan: PromotionPlan = {
    overrides: [],
    refDefined: [],
    needsCast: false,
    unsatisfiable: false,
  };
  const definersByName = collectKeyDefiners(
    owner,
    objectMembers,
    names,
    context,
  );
  for (const [name, definers] of definersByName) {
    if (definers.length === 1) {
      promoteRequiredKey(plan, name, definers, requiredNames, context);
      continue;
    }
    const conflicting = !definers.every((definer) =>
      isSameSchema(definer.prop, definers[0].prop),
    );
    emitKeyOnce(
      plan,
      name,
      definers,
      requiredNames,
      context,
      parents,
      conflicting,
      owner,
    );
  }
  return plan;
}

function buildDefinerPayload(
  prop: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
): Payload {
  return guardMerge(
    typeof prop === 'object' && !mergeMembers.has(prop) ? [prop] : undefined,
    state,
    () => buildPayload(prop, context, parents, imports, state),
  );
}

function applyPromotion(
  plan: PromotionPlan,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
): string | undefined {
  if (plan.needsCast) state.needsCast = true;
  if (plan.unsatisfiable) state.unsatisfiable = true;
  for (const { node, name, required, replace } of plan.overrides) {
    setOverride(node, name, required, replace);
  }

  if (plan.refDefined.length === 0) return undefined;

  const refDefined = [...plan.refDefined];
  if (context.output.propertySortOrder === PropertySortOrder.ALPHABETICAL) {
    refDefined.sort(([a], [b]) => a.localeCompare(b));
  }
  const lines = refDefined.map(
    ([name, prop]) =>
      `${formatKey(name)}: ${buildDefinerPayload(prop, context, parents, imports, state).toString()}`,
  );
  return `{\n    ${lines.join(',\n    ')}\n  }`;
}

function resolveArraySchema(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): SchemaNode | undefined {
  const resolved = resolveMember(member, context);
  if (isBooleanJsonSchema(resolved)) return undefined;
  return inferSchemaType(resolved) === 'array' ? resolved : undefined;
}

// Also sees the array behind a wrapper such as `{ description, allOf: [ref] }`.
function unwrapArraySchema(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): { schema: SchemaNode; minItems: number; wrapped: boolean } | undefined {
  let resolved = resolveMember(member, context);
  let minItems = 0;
  const visited = new Set<SchemaNode>();
  while (!isBooleanJsonSchema(resolved) && !visited.has(resolved)) {
    visited.add(resolved);
    minItems = Math.max(minItems, getExtendedProps(resolved).minItems ?? 0);
    if (inferSchemaType(resolved) === 'array') {
      return { schema: resolved, minItems, wrapped: visited.size > 1 };
    }
    const members = (
      getSchemas(resolved.allOf) ?? getSchemas(resolved.oneOf)
    )?.filter((inner) => !addsOnlyType(inner, context));
    if (members?.length !== 1 || Object.keys(getProperties(resolved)).length) {
      break;
    }
    for (const inner of getSchemas(resolved.allOf) ?? []) {
      const node = resolveMember(inner, context);
      if (isBooleanJsonSchema(node)) continue;
      minItems = Math.max(minItems, getExtendedProps(node).minItems ?? 0);
    }
    resolved = resolveMember(members[0], context);
  }
  return undefined;
}

function buildMergedArraySchema(
  allOf: SchemaArray,
  context: ContextSpec,
  ownMinItems = 0,
): OpenApiSchemaObject | undefined {
  const arrays = allOf
    .map((member) => unwrapArraySchema(member, context))
    .filter((array) => array !== undefined);
  // The set grows while it is read, so it holds each nested member once.
  const nodes = new Set(allOf.map((member) => resolveMember(member, context)));
  for (const node of nodes) {
    if (isBooleanJsonSchema(node)) continue;
    for (const inner of getSchemas(node.allOf) ?? []) {
      nodes.add(resolveMember(inner, context));
    }
  }
  const asked = Math.max(
    ownMinItems,
    ...[...nodes].map((node) => getExtendedProps(node).minItems ?? 0),
  );
  // A single array needs no merge unless the others ask for more of it.
  if (arrays.length < 2 && !(arrays[0] && asked > arrays[0].minItems)) {
    return undefined;
  }
  if (arrays.some(({ schema }) => getExtendedProps(schema).prefixItems)) {
    return undefined;
  }
  const items = arrays.flatMap<OpenApiSchemaObject | OpenApiReferenceObject>(
    ({ schema }) => getItems(schema) ?? [],
  );
  const minItems = Math.max(asked, ...arrays.map((array) => array.minItems));
  const fallback = allowedDefault(allOf, context);
  const distinct = items.some((item) => !isSameSchema(item, items[0]));
  // A wrapper that narrows nothing keeps calling the factory it wraps.
  if (!distinct && minItems === 0 && arrays.some((array) => array.wrapped)) {
    return undefined;
  }
  return {
    type: 'array',
    items: distinct ? synthesizeAllOf(items) : items[0],
    ...(minItems > 0 ? { minItems } : {}),
    ...(fallback ? { default: fallback.value } : {}),
  };
}

function isRecursiveRef(
  target: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  if (isInlineSchema(target)) return false;
  const { imports, schema } = getResolvedRef(target, context);
  const refName = imports[0]?.name;
  return !!refName && hasCircularReference(schema, refName, context);
}

function unionOptions(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  visited: Set<SchemaNode>,
): SchemaArray | undefined {
  spendWork();
  const schema = resolveMember(member, context);
  if (isBooleanJsonSchema(schema) || visited.has(schema)) return undefined;
  if (schema.allOf || Object.keys(getProperties(schema)).length > 0) {
    return undefined;
  }
  visited.add(schema);
  const union = getOptions(schema);
  if (union) {
    if (schema.type !== undefined) return undefined;
    const options = union.flatMap((option) =>
      isRecursiveRef(option, context)
        ? [option]
        : (unionOptions(option, context, visited) ?? [option]),
    );
    return isNullable(schema) ? [...options, { type: 'null' }] : options;
  }
  const types = [...declaredTypes(schema)];
  return types.length > 1
    ? types.map((type) => Object.assign({}, schema, { type }))
    : undefined;
}

function requiredOnPath(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  option: SchemaArray[number],
  context: ContextSpec,
  visited: Set<SchemaNode>,
): string[] | undefined {
  spendWork();
  const schema = resolveMember(member, context);
  if (schema === resolveMember(option, context)) return [];
  if (isBooleanJsonSchema(schema) || visited.has(schema)) return undefined;
  visited.add(schema);
  for (const next of getOptions(schema) ?? []) {
    const nested = requiredOnPath(next, option, context, visited);
    if (nested) return [...(schema.required ?? []), ...nested];
  }
  return undefined;
}

function checkMembers(
  members: SchemaArray,
  context: ContextSpec,
): FactoryState {
  const state: FactoryState = { unsatisfiable: false, needsCast: false };
  const objects = members.filter((member) =>
    isObjectLike(member, context, new Set<string>()),
  );
  detectUnsatisfiable(members, objects, context, state);
  return state;
}

function fitsMembers(members: SchemaArray, context: ContextSpec): boolean {
  if (!fitsKey(members, context)) return false;
  const keys = new Map<string, SchemaArray>();
  for (const member of members) {
    collectOptionShape(member, context, new Set(), keys, new Set());
  }
  return [...keys.values()].every((properties) => fitsKey(properties, context));
}

function collectLineage(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  lineage: Set<OpenApiSchemaObject>,
): void {
  spendWork();
  const schema = resolveMember(member, context);
  if (lineage.has(schema)) return;
  lineage.add(schema);
  if (isBooleanJsonSchema(schema)) return;
  for (const nested of getSchemas(schema.allOf) ?? []) {
    collectLineage(nested, context, lineage);
  }
}

function requiresOnly(
  option: OpenApiSchemaObject | OpenApiReferenceObject,
  defined: Map<string, SchemaArray>,
  besideUnion: string[],
  context: ContextSpec,
): boolean {
  const keys = new Map<string, SchemaArray>();
  const required = new Set<string>();
  collectOptionShape(option, context, new Set(), keys, required);
  if (!besideUnion.every((name) => keys.has(name) || defined.has(name))) {
    return false;
  }
  if (defined.size === 0) return true;
  return required.size > 0 && [...required].every((name) => defined.has(name));
}

function narrowUnions(
  allOf: SchemaArray,
  context: ContextSpec,
  owner?: SchemaNode,
): SchemaArray {
  if (allOf.length < 2) return allOf;
  const unions: { index: number; options: SchemaArray }[] = [];
  const fixed: SchemaArray = [];
  for (const [index, member] of allOf.entries()) {
    const options = unionOptions(member, context, new Set());
    if (options) unions.push({ index, options });
    else fixed.push(member);
  }
  if (unions.length === 0) return allOf;
  const narrowed: (SchemaArray[number] | undefined)[] = [...allOf];
  const required = new Set<string>();
  const keepRequired = (index: number, option: SchemaArray[number]): void => {
    const names = requiredOnPath(allOf[index], option, context, new Set());
    for (const name of names ?? []) required.add(name);
  };
  unions.sort((a, b) => a.options.length - b.options.length);
  for (const { index, options } of unions) {
    const lineage = new Set<OpenApiSchemaObject>();
    for (const member of fixed) collectLineage(member, context, lineage);
    const targets = new Set(
      fixed.map((member) => resolveMember(member, context)),
    );
    const identical = options.filter((option) =>
      targets.has(resolveMember(option, context)),
    );
    const related =
      identical.length > 0
        ? identical
        : options.filter((option) =>
            lineage.has(resolveMember(option, context)),
          );
    const defined = new Map<string, SchemaArray>();
    for (const member of fixed) {
      collectOptionShape(member, context, new Set(), defined, new Set());
    }
    const declared = new Map(defined);
    if (owner) {
      collectOptionShape(owner, context, new Set(), declared, new Set());
    }
    const chosen =
      related.length > 0
        ? chooseOption(related, context)
        : chooseOption(
            options.filter((option) =>
              fitsMembers([...fixed, option], context),
            ),
            context,
            (option) =>
              requiresOnly(
                option,
                option === options[0] ? declared : defined,
                requiredOnPath(allOf[index], option, context, new Set()) ?? [],
                context,
              ),
          );
    if (chosen === undefined) continue;
    if (related.includes(chosen)) {
      keepRequired(index, chosen);
      narrowed[index] = undefined;
      continue;
    }
    fixed.push(chosen);
    if (
      chosen !== options[0] &&
      !(isInlineSchema(chosen) && isRecursiveRef(allOf[index], context))
    ) {
      keepRequired(index, chosen);
      narrowed[index] = chosen;
    }
  }
  const members = narrowed.filter((member) => member !== undefined);
  return required.size > 0
    ? [...members, { required: [...required] }]
    : members;
}

// Overrides are keyed by node, so every position in a composition needs its own.
function toOwnNodes(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  path = new Set<SchemaNode>(),
): OpenApiSchemaObject | OpenApiReferenceObject {
  spendWork();
  if (!isInlineSchema(member) || isBooleanJsonSchema(member)) return member;
  if (path.has(member)) return member;
  path.add(member);
  const copy: SchemaNode = { ...member };
  for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
    const nested = getSchemas(member[key]);
    if (nested) copy[key] = nested.map((inner) => toOwnNodes(inner, path));
  }
  path.delete(member);
  const merged = mergeMembers.get(member);
  if (merged) mergeMembers.set(copy, merged);
  const override = nodeOverrides.get(member);
  if (override) {
    nodeOverrides.set(copy, {
      required: new Set(override.required),
      replace: new Map(override.replace),
    });
  }
  return copy;
}

function buildAllOfPayload(
  members: SchemaArray,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
  narrowToObject: boolean,
  owner: SchemaNode,
): Payload {
  const allOf = narrowUnions(
    members.map((member) => toOwnNodes(member)),
    context,
    owner,
  );
  const objectMembers = allOf.filter((member) =>
    isObjectLike(member, context, new Set<string>()),
  );
  detectUnsatisfiable(allOf, objectMembers, context, state);
  if (
    objectMembers.length === 0 &&
    (owner.required ?? []).length > 0 &&
    membersCarryPrimitive(allOf, context)
  ) {
    markImpossible(owner, state);
  }
  if (isObjectOwner(owner) && objectMembers.length === 0) {
    if (!membersCarryPrimitive(allOf, context)) return EMPTY_OBJECT_PAYLOAD;
    markImpossible(owner, state);
  }
  if (objectMembers.length === 0) {
    const tuple = allOf
      .map((member) => resolveArraySchema(member, context))
      .find((array) => array && getExtendedProps(array).prefixItems);
    if (tuple && allOf.length > 1) {
      state.needsCast = true;
      return buildPayload(tuple, context, parents, imports, state);
    }
    const mergedArray = buildMergedArraySchema(
      allOf,
      context,
      getExtendedProps(owner).minItems,
    );
    if (mergedArray) {
      return buildPayload(mergedArray, context, parents, imports, state);
    }
    const last = lastDefinition(allOf, context);
    if (last) return buildPayload(last, context, parents, imports, state);
    const picked = pickConstrainedMember(allOf, context);
    const chosen = picked && narrowToCommonKind(allOf, picked, context);
    const fallback = allowedDefault(allOf, context);
    if (fallback && chosen) {
      const typed = allOf
        .map((member) => resolveMember(member, context))
        .findLast(
          (member) =>
            !isBooleanJsonSchema(member) &&
            (member.type !== undefined || member.format !== undefined),
        );
      const base = typed ?? resolveMember(chosen, context);
      if (!isBooleanJsonSchema(base)) {
        return buildDefaultPayload(
          { ...base, default: fallback.value },
          context,
          imports,
        );
      }
    }
    const literal = resolveLiteral(allOf, context);
    if (literal.kind === 'value') return literal.value;
    return chosen
      ? buildPayload(chosen, context, parents, imports, state)
      : EMPTY_OBJECT_PAYLOAD;
  }

  const plan = planPromotion(allOf, owner, objectMembers, context, parents);
  const trailing = applyPromotion(plan, context, parents, imports, state);
  if (allOf.length === 1 && trailing === undefined) {
    return buildPayload(
      allOf[0],
      context,
      parents,
      imports,
      state,
      narrowToObject,
    );
  }
  const operands = objectMembers.map((member) => ({
    payload: buildPayload(member, context, parents, imports, state, true),
    literal:
      isInlineSchema(member) &&
      !isBooleanJsonSchema(member) &&
      !hasCombiner(member),
  }));
  if (trailing !== undefined) {
    operands.push({ payload: trailing, literal: true });
  }
  const survivors = operands.filter(
    ({ payload }) => payload !== EMPTY_OBJECT_PAYLOAD,
  );
  return survivors.length === 1 && (narrowToObject || survivors[0].literal)
    ? survivors[0].payload
    : spreadPayloads(
        operands.map(({ payload }) => payload),
        context,
        state,
      );
}

function firstOption(
  schemas: SchemaArray,
  context: ContextSpec,
  narrowToObject: boolean,
): SchemaArray[number] | undefined {
  return (
    chooseOption(
      schemas,
      context,
      (option) =>
        !narrowToObject || isObjectLike(option, context, new Set<string>()),
    ) ?? schemas.at(0)
  );
}

function buildFirstOfPayload(
  schemas: SchemaArray,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
  narrowToObject: boolean,
): Payload {
  const chosen = firstOption(schemas, context, narrowToObject);
  return chosen
    ? buildPayload(chosen, context, parents, imports, state, narrowToObject)
    : EMPTY_OBJECT_PAYLOAD;
}

function buildObjectPayload(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
): string {
  if (isBooleanJsonSchema(schema)) return EMPTY_OBJECT_PAYLOAD;
  const { includeOptionalProperty = false } =
    context.output.factoryMethods ?? {};
  const props = getProperties(schema);
  const override = nodeOverrides.get(schema);
  const requiredProps: string[] = [
    ...(schema.required ?? []),
    ...(override?.required ?? []),
  ];
  const entries = Object.entries(props);

  if (context.output.propertySortOrder === PropertySortOrder.ALPHABETICAL) {
    entries.sort(([a], [b]) => a.localeCompare(b));
  }

  const lines: string[] = [];

  for (const [key, prop] of entries) {
    const replacement = override?.replace.get(key);
    if (replacement === null) continue;
    const isRequired = requiredProps.includes(key);
    const resolved = resolveMember(prop, context);

    const isReadOnly =
      hasSchemaFlag(prop, 'readOnly') || hasSchemaFlag(resolved, 'readOnly');
    const isWriteOnly =
      hasSchemaFlag(prop, 'writeOnly') || hasSchemaFlag(resolved, 'writeOnly');

    if (!isRequired) {
      if (isReadOnly) continue;
      if (!isWriteOnly && !includeOptionalProperty) continue;
    }

    const payload = replacement
      ? buildDefinerPayload(replacement, context, parents, imports, state)
      : buildPayload(prop, context, parents, imports, state);
    lines.push(`${formatKey(key)}: ${payload.toString()}`);
  }

  if (lines.length === 0) return EMPTY_OBJECT_PAYLOAD;

  return `{\n    ${lines.join(',\n    ')}\n  }`;
}

function buildArrayPayload(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  parents: string[],
  imports: GeneratorImport[],
  state: FactoryState,
): string {
  if (isBooleanJsonSchema(schema)) return '[]';
  const { prefixItems, minItems } = getExtendedProps(schema);
  const items = getItems(schema);

  if (prefixItems && prefixItems.length > 0) {
    const payloads = prefixItems.map((item) =>
      buildPayload(item, context, parents, imports, state),
    );
    return `[${payloads.join(', ')}]`;
  }

  if (minItems && items !== false) {
    // Without `items`, as with `true`, an array holds any value.
    const itemPayload =
      items === undefined || items === true
        ? UNKNOWN_PAYLOAD
        : buildPayload(items, context, parents, imports, state).toString();
    return buildRepeatedPayload(itemPayload, minItems, parents[0], context);
  }

  return '[]';
}

function buildRepeatedPayload(
  item: string,
  minItems: number,
  name: string,
  context: ContextSpec,
): string {
  let length = minItems;
  // Only the digits of an array length may reach the code.
  if (!Number.isInteger(length) || length < 0 || length > MAX_ARRAY_LENGTH) {
    logger.warn(
      `Factory for ${name}: no array can hold ${length} items; writing ${MAX_INLINE_ITEMS}.`,
    );
    length = MAX_INLINE_ITEMS;
  }
  if (length <= MAX_INLINE_ITEMS) {
    return `[${Array.from<string>({ length }).fill(item).join(', ')}]`;
  }
  // A bare `{` would open the body of the arrow function.
  const body = item.startsWith('{') ? `(${item})` : item;
  return `${getGlobalTypeNames(context).array}.from({ length: ${length} }, () => ${body})`;
}

function inferSchemaType(schema: OpenApiSchemaObject): string | undefined {
  if (isBooleanJsonSchema(schema)) return undefined;
  let type = schema.type as string | string[] | undefined;

  if (Array.isArray(type)) {
    const nonNull = type.filter((t) => t !== 'null');
    type = nonNull.length > 0 ? nonNull[0] : 'null';
  }

  if (!type && schema.items) return 'array';

  if (!type && schema.enum) {
    const first = schema.enum[0];
    if (typeof first === 'number') return 'number';
    if (typeof first === 'boolean') return 'boolean';
    return 'string';
  }

  return type;
}

/** A factory value of a custom `formatType`, decoded from its wire string. */
function buildFormatTypePayload(
  format: string | undefined,
  formatType: NormalizedFormatTypeConfig,
  wireValue: string | undefined,
  imports: GeneratorImport[],
): string {
  if (!formatType.decode) {
    throw getFormatTypeError(
      format,
      formatType,
      'factory methods need `decode`',
    );
  }
  if (wireValue === undefined) {
    throw getFormatTypeError(
      format,
      formatType,
      'factory methods need `factoryDefault` for a value without a default',
    );
  }
  if (formatType.decodeImport) {
    imports.push({ ...formatType.decodeImport, values: true });
  }
  return callFormatTypeFunction(formatType.decode, wireValue);
}

/** The mapped format of a value that `value` holds where `schema` maps one. */
function findMappedValue(
  schemaOrRef: unknown,
  value: unknown,
  context: ContextSpec,
  seenRefs = new Set<string>(),
):
  | { format: string | undefined; config: NormalizedFormatTypeConfig }
  | undefined {
  if (
    value === null ||
    value === undefined ||
    !schemaOrRef ||
    typeof schemaOrRef !== 'object'
  ) {
    spendWork();
    return undefined;
  }
  const target = schemaOrRef as OpenApiSchemaObject | OpenApiReferenceObject;
  if (!isInlineSchema(target)) {
    if (seenRefs.has(target.$ref)) return undefined;
    seenRefs.add(target.$ref);
    const { schema } = getResolvedRef(target, context);
    return findMappedValue(schema, value, context, seenRefs);
  }
  if (isBooleanJsonSchema(target)) return undefined;
  const schema = target;
  const config = getModelFormatType(schema, context);
  if (config) return { format: schema.format, config };
  const children: [unknown, unknown, Set<string>?][] = [
    ...(getSchemas(schema.allOf) ?? []),
    ...(getSchemas(schema.oneOf) ?? []),
    ...(getSchemas(schema.anyOf) ?? []),
  ].map((branch) => [branch, value, seenRefs]);
  if (Array.isArray(value)) {
    const { prefixItems } = getExtendedProps(schema);
    const items: unknown = getItems(schema);
    for (const [index, item] of value.entries()) {
      children.push([
        prefixItems?.[index] ?? (Array.isArray(items) ? items[index] : items),
        item,
      ]);
    }
  } else if (typeof value === 'object') {
    const properties = getProperties(schema);
    for (const [key, item] of Object.entries(value)) {
      children.push([
        Object.hasOwn(properties, key)
          ? properties[key]
          : getAdditionalProperties(schema),
        item,
      ]);
    }
  }
  for (const [child, item, seen] of children) {
    const found = findMappedValue(child, item, context, seen);
    if (found) return found;
  }
  return undefined;
}

function buildDefaultPayload(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  imports: GeneratorImport[],
): string {
  if (isBooleanJsonSchema(schema)) return formatValue(undefined);
  if (schema.default === null) return 'null';
  if (isBlobModel(schema)) return buildBlobPayload(context);
  const formatType = getModelFormatType(schema, context);
  if (formatType) {
    return buildFormatTypePayload(
      schema.format,
      formatType,
      formatValue(schema.default),
      imports,
    );
  }
  if (isBigIntModel(schema, context) && typeof schema.default === 'number') {
    const integer = Number.isFinite(schema.default)
      ? Math.trunc(schema.default)
      : 0;
    return `BigInt(${formatValue(integer)})`;
  }
  const nested = findMappedValue(schema, schema.default, context);
  if (nested) {
    throw getFormatTypeError(
      nested.format,
      nested.config,
      "factory methods can't decode it inside a default",
    );
  }
  if (
    typeof schema.default === 'string' &&
    isDateModelSchema(schema, context.output.override)
  ) {
    // The default is document text, and this builds a single-quoted literal by
    // hand: an unescaped `'` closed it and appended expressions to the
    // `new Date(...)` argument, which the factory then evaluated on every call.
    return `new Date('${jsStringLiteralEscape(schema.default)}')`;
  }
  return formatValue(schema.default);
}

function buildPrimitivePayload(
  schema: OpenApiSchemaObject,
  schemaType: string | undefined,
  context: ContextSpec,
  imports: GeneratorImport[],
): string {
  if (isBooleanJsonSchema(schema)) return EMPTY_OBJECT_PAYLOAD;
  if (schemaType === 'null') return 'null';

  const enumValues = schema.enum;

  // The enum member is document text, and OpenAPI does not make it agree with
  // the declared `type`: `{ type: number, enum: ["<code>"] }` validates. So the
  // member is serialized from its runtime value rather than trusted as a
  // literal of the declared type — `String()` spliced a string in verbatim.
  if (schemaType === 'boolean') {
    return enumValues && enumValues.length > 0
      ? formatValue(sampleEnumValue(schema, enumValues))
      : 'false';
  }

  if (isBigIntModel(schema, context)) return 'BigInt(0)';

  if (schemaType === 'number' || schemaType === 'integer') {
    return enumValues && enumValues.length > 0
      ? formatValue(sampleEnumValue(schema, enumValues))
      : '0';
  }

  if (schemaType === 'string') {
    if (enumValues && enumValues.length > 0) {
      return formatValue(sampleEnumValue(schema, enumValues));
    }
    const isDateFormat =
      schema.format === 'date' || schema.format === 'date-time';
    const wireValue = isDateFormat ? `'${new Date(0).toISOString()}'` : "''";
    const formatType = getModelFormatType(schema, context);
    if (formatType) {
      return buildFormatTypePayload(
        schema.format,
        formatType,
        formatType.factoryDefault === undefined
          ? undefined
          : formatValue(formatType.factoryDefault),
        imports,
      );
    }
    return isDateModelSchema(schema, context.output.override)
      ? 'new Date(0)'
      : wireValue;
  }

  return UNKNOWN_PAYLOAD;
}

function formatValue(val: unknown): string {
  if (val === null) return 'null';
  if (typeof val === 'string') return JSON.stringify(val);
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val as number | boolean);
}
