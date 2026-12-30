import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { getRefInfo, isComponentRef, type RefInfo } from '../getters/ref';
import type {
  ContextSpec,
  DynamicAnchorIndexEntry,
  DynamicScopeEntry,
  GeneratorImport,
  OpenApiComponentsObject,
  OpenApiExampleObject,
  OpenApiNonBooleanSchemaObject,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '../types';
import { getAtPath } from '../utils';
import { isInlineSchema, isObject, sanitize } from '../utils';

export const COMPONENT_SCHEMAS_PREFIX = '#/components/schemas/';

/** Convert a `$dynamicAnchor` name to a valid TypeScript generic parameter identifier. */
export function dynamicAnchorToParamName(anchor: string): string {
  return sanitize(anchor, {
    underscore: '_',
    whitespace: '_',
    dash: '_',
    es5keyword: true,
    es5IdentifierName: true,
  });
}

export function dynamicAnchorsToUniqueParamNames(
  anchors: string[],
): Map<string, string> {
  const result = new Map<string, string>();
  const usedNames = new Map<string, number>();
  for (const anchor of anchors) {
    const base = dynamicAnchorToParamName(anchor);
    const count = usedNames.get(base) ?? 0;
    usedNames.set(base, count + 1);
    const paramName = count === 0 ? base : `${base}${count + 1}`;
    result.set(anchor, paramName);
  }
  return result;
}

type Example = OpenApiExampleObject | OpenApiReferenceObject;
type ResolvedExample = unknown;
type Examples =
  | Example[]
  | Record<string, Example>
  | ResolvedExample[]
  | Record<string, ResolvedExample>
  | undefined;

interface WithOptionalExamples {
  examples?: Examples;
}

const REF_NOT_FOUND_PREFIX = 'Oops... 🍻. Ref not found';

/* oxlint-disable typescript/no-unnecessary-type-parameters -- TSchema constrains return type for callers (e.g. resolveRef<OpenApiExampleObject>) */

/**
 * Recursively resolves a `$ref` in an OpenAPI document, following
 * nested schema refs and collecting imports along the way.
 *
 * Handles type-array hints on direct refs.
 *
 * @see https://spec.openapis.org/oas/v3.1.0#reference-object
 */
export function resolveRef<
  TSchema extends object | boolean = OpenApiComponentsObject,
>(
  schema: OpenApiComponentsObject | OpenApiReferenceObject,
  context: ContextSpec,
  imports: GeneratorImport[] = [],
): {
  schema: TSchema;
  imports: GeneratorImport[];
} {
  // A ref can land on a boolean component (`true` / `false`), which is inline
  // but would make the `in` checks below throw.
  if (isBooleanJsonSchema(schema)) {
    return { schema: schema as TSchema, imports };
  }

  const refPath = '$ref' in schema ? schema.$ref : undefined;
  const nestedSchema = 'schema' in schema ? schema.schema : undefined;

  // the schema is referring to another object
  if (isObject(nestedSchema) && !isInlineSchema(nestedSchema)) {
    const resolvedRef = resolveRef<TSchema>(nestedSchema, context, imports);

    if ('examples' in schema) {
      const schemaWithExamples = schema as WithOptionalExamples;
      schemaWithExamples.examples = resolveExampleRefs(
        schemaWithExamples.examples,
        context,
      );
    }

    if (
      /* oxlint-disable typescript/no-unnecessary-condition */
      typeof resolvedRef.schema === 'object' &&
      resolvedRef.schema !== null &&
      'examples' in resolvedRef.schema
      /* oxlint-enable typescript/no-unnecessary-condition */
    ) {
      const resolvedWithExamples = resolvedRef.schema as WithOptionalExamples;
      resolvedWithExamples.examples = resolveExampleRefs(
        resolvedWithExamples.examples,
        context,
      );
    }

    return {
      schema: {
        ...schema,
        schema: resolvedRef.schema,
      } as TSchema,
      imports: resolvedRef.imports,
    };
  }

  if (isInlineSchema(schema)) {
    if ('examples' in schema) {
      const schemaWithExamples = schema as WithOptionalExamples;
      schemaWithExamples.examples = resolveExampleRefs(
        schemaWithExamples.examples,
        context,
      );
    }
    return { schema: schema as TSchema, imports };
  }

  if (!refPath) {
    throw new Error(`${REF_NOT_FOUND_PREFIX}: missing $ref`);
  }

  const {
    currentSchema,
    refInfo: { name, originalName },
  } = getSchema(schema, context);

  // `false` is a valid target: a schema that admits no value.
  if (currentSchema === undefined) {
    throw new Error(`${REF_NOT_FOUND_PREFIX}: ${refPath}`);
  }

  const resolved = resolveRef<TSchema>(currentSchema, { ...context }, [
    ...imports,
    { name, schemaName: originalName },
  ]);
  if (isBoundAlias(schema) && isObject(resolved.schema)) {
    const target = resolved.schema as OpenApiNonBooleanSchemaObject;
    let byTarget = boundAliasMergeCache.get(schema);
    if (!byTarget) {
      byTarget = new WeakMap();
      boundAliasMergeCache.set(schema, byTarget);
    }
    let merged = byTarget.get(target);
    if (!merged) {
      merged = {
        ...target,
        $defs: mergeDynamicDefs(target.$defs, schema.$defs) as NonNullable<
          OpenApiNonBooleanSchemaObject['$defs']
        >,
      };
      byTarget.set(target, merged);
    }
    resolved.schema = merged as TSchema;
  }
  return resolved;
}

const boundAliasMergeCache = new WeakMap<
  object,
  WeakMap<object, OpenApiNonBooleanSchemaObject>
>();

/**
 * Merge `$defs` from a target schema and a referencing schema so that:
 * 1. An override binding a `$dynamicAnchor` replaces any inherited entry for
 *    the same anchor, even when they use different `$defs` keys.
 * 2. An inherited entry binding a different `$dynamicAnchor` is preserved under
 *    a non-colliding key if its `$defs` key collides with an override key.
 */
export function mergeDynamicDefs(
  targetDefs: Record<string, unknown> | undefined,
  overrideDefs: Record<string, unknown>,
): Record<string, unknown> {
  const setOwnDef = (
    dest: Record<string, unknown>,
    key: string,
    value: unknown,
  ): void => {
    if (key === '__proto__') {
      Object.defineProperty(dest, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } else {
      dest[key] = value;
    }
  };
  const overriddenAnchors = new Set<string>();
  for (const def of Object.values(overrideDefs)) {
    if (isObject(def) && typeof def.$dynamicAnchor === 'string') {
      overriddenAnchors.add(def.$dynamicAnchor);
    }
  }
  const merged: Record<string, unknown> = {};
  const preservedCollisions: [string, unknown][] = [];
  if (targetDefs) {
    for (const [key, def] of Object.entries(targetDefs)) {
      const anchor =
        isObject(def) && typeof def.$dynamicAnchor === 'string'
          ? def.$dynamicAnchor
          : undefined;
      if (anchor !== undefined && overriddenAnchors.has(anchor)) continue;
      if (anchor !== undefined && Object.hasOwn(overrideDefs, key)) {
        preservedCollisions.push([anchor, def]);
        continue;
      }
      setOwnDef(merged, key, def);
    }
  }
  for (const [key, def] of Object.entries(overrideDefs)) {
    setOwnDef(merged, key, def);
  }
  for (const [anchor, def] of preservedCollisions) {
    let key = anchor;
    let suffix = 1;
    while (Object.hasOwn(merged, key)) {
      key = `${anchor}__inherited_${suffix++}`;
    }
    setOwnDef(merged, key, def);
  }
  return merged;
}

/**
 * Describes a resolved generic alias binding — the concrete type arguments
 * that fill the template's `$dynamicAnchor` slots for a given `$ref` with
 * `$defs` overrides.
 *
 * Produced by {@link extractBoundAliasInfo} and consumed by `resolveValue`
 * to emit instantiated generic type expressions (e.g. `Paginated<User>`).
 */
export interface BoundAliasInfo {
  genericName: string;
  genericParams: string[];
  typeArgs: string[];
  imports: { name: string; schemaName: string }[];
  extraSchemas?: (OpenApiSchemaObject | OpenApiReferenceObject)[];
}

/** Check whether a schema reference has at least one `$defs` entry with both `$dynamicAnchor` and `$ref`. */
function isBoundAlias(
  schema: OpenApiReferenceObject | OpenApiNonBooleanSchemaObject,
): schema is OpenApiReferenceObject & {
  $defs: NonNullable<OpenApiNonBooleanSchemaObject['$defs']>;
} {
  // `$defs` is a schema keyword. A `$ref` with `$defs` siblings is a Schema Object in OAS 3.1.
  if (!('$defs' in schema)) return false;
  const defs = schema.$defs;
  if (!defs || typeof defs !== 'object') return false;
  for (const defSchema of Object.values(defs)) {
    if (!defSchema || typeof defSchema !== 'object') continue;
    if (
      typeof defSchema.$dynamicAnchor === 'string' &&
      typeof defSchema.$ref === 'string'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extract bound-alias information from a schema that references a generic template
 * and binds `$dynamicAnchor` entries to concrete types via `$defs`.
 */
export function extractBoundAliasInfo(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): BoundAliasInfo | undefined {
  let bindingElement: OpenApiReferenceObject | undefined;
  let extraSchemas:
    | (OpenApiSchemaObject | OpenApiReferenceObject)[]
    | undefined;

  if (!isInlineSchema(schema) && isBoundAlias(schema)) {
    bindingElement = schema;
  } else {
    const allOf = (schema as { allOf?: unknown[] }).allOf;
    if (Array.isArray(allOf)) {
      for (let i = 0; i < allOf.length; i++) {
        const element = allOf[i] as
          | OpenApiSchemaObject
          | OpenApiReferenceObject;
        if (!isInlineSchema(element) && isBoundAlias(element)) {
          bindingElement = element;
          extraSchemas = allOf.filter((_: unknown, j: number) => j !== i) as (
            | OpenApiSchemaObject
            | OpenApiReferenceObject
          )[];
          break;
        }
      }
    }
  }

  if (!bindingElement) return undefined;

  const bindingRecord = bindingElement as Record<string, unknown>;
  const defs = bindingRecord.$defs as Record<string, unknown> | undefined;
  if (!defs || typeof defs !== 'object') return undefined;

  const bindingByAnchor = new Map<
    string,
    { typeName: string; originalName: string }
  >();

  for (const defSchema of Object.values(defs)) {
    if (!defSchema || typeof defSchema !== 'object') continue;
    const rec = defSchema as Record<string, unknown>;
    if (rec.$dynamicAnchor === undefined) continue;

    const ref = rec.$ref as string | undefined;
    if (!ref || !isComponentRef(ref)) continue;

    const anchor = rec.$dynamicAnchor as string;
    const { name, originalName } = getRefInfo(ref, context);
    bindingByAnchor.set(anchor, { typeName: name, originalName });
  }

  if (bindingByAnchor.size === 0) return undefined;

  const refPath = bindingElement.$ref;
  if (typeof refPath !== 'string') return undefined;

  const { name: genericName, refPaths: templateRefPaths } = getRefInfo(
    refPath,
    context,
  );

  const templateSchema = templateRefPaths
    ? (getAtPath(context.spec, templateRefPaths) as
        | Record<string, unknown>
        | undefined)
    : undefined;

  const templateDefs = templateSchema?.$defs as
    | Record<string, unknown>
    | undefined;

  const typeArgs: string[] = [];
  const genericParams: string[] = [];
  const imports: { name: string; schemaName: string }[] = [];

  if (templateDefs && typeof templateDefs === 'object') {
    const templateAnchors: string[] = [];
    for (const defSchema of Object.values(templateDefs)) {
      if (!defSchema || typeof defSchema !== 'object') continue;
      const rec = defSchema as Record<string, unknown>;
      if (rec.$dynamicAnchor === undefined || rec.$ref !== undefined) continue;
      templateAnchors.push(rec.$dynamicAnchor as string);
    }

    const uniqueNames = dynamicAnchorsToUniqueParamNames(templateAnchors);
    for (const anchor of templateAnchors) {
      const binding = bindingByAnchor.get(anchor);
      if (binding) {
        typeArgs.push(binding.typeName);
        imports.push({
          name: binding.typeName,
          schemaName: binding.originalName,
        });
      } else {
        const paramName =
          uniqueNames.get(anchor) ?? dynamicAnchorToParamName(anchor);
        typeArgs.push(paramName);
        genericParams.push(paramName);
      }
    }
  }

  if (typeArgs.length === 0) {
    for (const { typeName, originalName } of bindingByAnchor.values()) {
      typeArgs.push(typeName);
      imports.push({ name: typeName, schemaName: originalName });
    }
  }

  return { genericName, genericParams, typeArgs, imports, extraSchemas };
}

/**
 * Resolves an alias chain to its target schema and generated type name.
 * When the target is inline, reuse the closest named component so callers
 * reference an emitted model instead of the inline schema's pointer name.
 */
function getSchema<TSchema extends object = OpenApiComponentsObject>(
  schema: OpenApiReferenceObject,
  context: ContextSpec,
  componentRef?: RefInfo,
): {
  refInfo: RefInfo;
  currentSchema: TSchema | undefined;
} {
  if (!schema.$ref) {
    throw new Error(`${REF_NOT_FOUND_PREFIX}: missing $ref`);
  }

  const refInfo = getRefInfo(schema.$ref, context);

  const { refPaths } = refInfo;

  const schemaByRefPaths:
    | OpenApiSchemaObject
    | OpenApiReferenceObject
    | undefined = Array.isArray(refPaths)
    ? (getAtPath(context.spec, refPaths) as
        | OpenApiSchemaObject
        | OpenApiReferenceObject
        | undefined)
    : undefined;

  // Don't tail-recurse through an intermediate that is itself a bound alias:
  // it is emitted as its own named, specialized type (e.g. `ObjectArray`),
  // so callers must reference it by name. Recursing drops that name and emits
  // the unspecialized template instead (#3746).
  if (
    isObject(schemaByRefPaths) &&
    !isInlineSchema(schemaByRefPaths) &&
    !isBoundAlias(schemaByRefPaths)
  ) {
    return getSchema(
      schemaByRefPaths,
      context,
      isComponentRef(schema.$ref) ? refInfo : componentRef,
    );
  }

  let currentSchema: OpenApiSchemaObject | OpenApiReferenceObject | undefined =
    schemaByRefPaths;

  // Handle OpenAPI 3.1 type array (e.g., type: ["object", "null"])
  // This preserves nullable information when using direct $ref with types array
  if (
    isObject(currentSchema) &&
    'type' in schema &&
    Array.isArray(schema.type)
  ) {
    const type = schema.type as string[];
    const currentSchemaObject = currentSchema as Record<string, unknown>;
    currentSchema = {
      ...currentSchemaObject,
      type,
    } as OpenApiSchemaObject | OpenApiReferenceObject;
  }

  return {
    currentSchema: currentSchema as TSchema | undefined,
    // An inline target has no emitted type of its own. Keep the closest
    // named component while still using the target schema for its metadata.
    refInfo:
      componentRef && !isComponentRef(schema.$ref) ? componentRef : refInfo,
  };
}

/* oxlint-enable typescript/no-unnecessary-type-parameters */

export function encodeJsonPointerSegment(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

/**
 * Build the dynamic scope for a schema: maps `$dynamicAnchor` names to concrete
 * type entries for self-referential resolution, `$defs` bindings, and sibling anchors.
 */
export function buildDynamicScope(
  schemaName: string,
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): Record<string, DynamicScopeEntry> {
  const scope: Record<string, DynamicScopeEntry> = {};

  const getSchemaScopeEntry = (name: string): DynamicScopeEntry => {
    const refInfo = getRefInfo(
      `${COMPONENT_SCHEMAS_PREFIX}${encodeJsonPointerSegment(name)}`,
      context,
    );

    return {
      name: refInfo.name,
      schemaName: refInfo.originalName,
    };
  };

  const schemaRecord = schema as Record<string, unknown>;

  if (typeof schemaRecord.$dynamicAnchor === 'string') {
    scope[schemaRecord.$dynamicAnchor] = getSchemaScopeEntry(schemaName);
  }

  const defs = schemaRecord.$defs as
    | Record<string, OpenApiSchemaObject | OpenApiReferenceObject>
    | undefined;
  if (defs && typeof defs === 'object') {
    const unboundAnchors: string[] = [];
    for (const [, defSchema] of Object.entries(defs)) {
      if (!defSchema || typeof defSchema !== 'object') continue;
      const defRecord = defSchema as Record<string, unknown>;
      if (typeof defRecord.$dynamicAnchor === 'string') {
        const anchorName = defRecord.$dynamicAnchor;
        const refInDef = (defSchema as OpenApiReferenceObject).$ref;
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        if (refInDef?.startsWith(COMPONENT_SCHEMAS_PREFIX)) {
          const { name, originalName } = getRefInfo(refInDef, context);
          scope[anchorName] = { name, schemaName: originalName };
        } else if (!refInDef) {
          unboundAnchors.push(anchorName);
        }
      }
    }
    if (unboundAnchors.length > 0) {
      const uniqueNames = dynamicAnchorsToUniqueParamNames(unboundAnchors);
      for (const anchor of unboundAnchors) {
        if (Object.hasOwn(scope, anchor)) continue;
        const paramName = uniqueNames.get(anchor);
        if (paramName === undefined) continue;
        scope[anchor] = {
          name: paramName,
          schemaName: paramName,
          isParameter: true,
        };
      }
    }
  }

  return scope;
}

/**
 * Build dynamic scope entries for an **anonymous inline** subschema that declares
 * `$dynamicAnchor` without a `$ref` (e.g. inside `allOf`, `items`, nested props).
 *
 * Unlike {@link buildDynamicScope}, entries carry the concrete `inlineSchema` so
 * that a descendant `$dynamicRef` resolves to the inline override rather than the
 * outer/global component. Used when `dereference` enters a subschema without a
 * named component `$ref`.
 *
 * Scope of handling (deliberate, see #3492):
 *   - Direct `$dynamicAnchor` on the subschema → inline entry.
 *   - `$defs` `$dynamicAnchor` *without* a `$ref` → inline entry. Note this
 *     differs from `buildDynamicScope`, which treats unbound `$defs` anchors as
 *     generic parameters (`isParameter`); inline subschemas are concrete
 *     instances, so the anchor resolves to the inline schema object itself.
 *   - With a context, a component `$ref` in `$defs` binds the named component.
 */
export function buildInlineDynamicScope(
  schema: OpenApiSchemaObject,
  context?: ContextSpec,
): Record<string, DynamicScopeEntry> {
  const scope: Record<string, DynamicScopeEntry> = {};
  const schemaRecord = schema as Record<string, unknown>;

  if (typeof schemaRecord.$dynamicAnchor === 'string') {
    const anchor = schemaRecord.$dynamicAnchor;
    scope[anchor] = {
      name: anchor,
      schemaName: anchor,
      inlineSchema: schema,
    };
  }

  const defs = schemaRecord.$defs as
    | Record<string, OpenApiSchemaObject | OpenApiReferenceObject>
    | undefined;
  if (defs && typeof defs === 'object') {
    for (const defSchema of Object.values(defs)) {
      if (!defSchema || typeof defSchema !== 'object') continue;
      const defRecord = defSchema as Record<string, unknown>;
      const anchor = defRecord.$dynamicAnchor;
      if (typeof anchor !== 'string') continue;
      const ref = defRecord.$ref;
      if (
        context &&
        typeof ref === 'string' &&
        ref.startsWith(COMPONENT_SCHEMAS_PREFIX)
      ) {
        const { name, originalName } = getRefInfo(ref, context);
        scope[anchor] = { name, schemaName: originalName };
      } else if (!ref) {
        scope[anchor] = {
          name: anchor,
          schemaName: anchor,
          inlineSchema: defSchema as OpenApiSchemaObject,
        };
      }
    }
  }

  return scope;
}

/**
 * Lazily build and memoize the `$dynamicAnchor` index on the context.
 *
 * Scans `components.schemas` once per spec and stores, per anchor name, the
 * compact match info required by the {@link resolveDynamicRef} fallback (see
 * {@link DynamicAnchorIndexEntry}). Subsequent fallback lookups are O(1)
 * instead of re-scanning every schema per `$dynamicRef`.
 *
 * Recording of non-exact matches stops once `count >= 2` — the fallback only
 * distinguishes "exactly one non-exact" from "ambiguous", so further non-exact
 * names are irrelevant. Iteration continues regardless because a later schema
 * whose key equals the anchor name is still the definitive (`exactName`)
 * winner. This is the safe form of "bail early when ambiguous": a literal
 * early-return at `count === 2` would regress the exact-name rule when the
 * exact schema appears later in iteration order.
 */
export function getDynamicAnchorIndex(
  context: ContextSpec,
): Map<string, DynamicAnchorIndexEntry> {
  const cached = context.dynamicAnchorIndex;
  if (cached) return cached;

  const index = new Map<string, DynamicAnchorIndexEntry>();
  const schemas = (
    (context.spec as Record<string, unknown>).components as
      | Record<string, unknown>
      | undefined
  )?.schemas as Record<string, unknown> | undefined;

  if (schemas && typeof schemas === 'object') {
    for (const [schemaName, schemaObj] of Object.entries(schemas)) {
      if (!schemaObj || typeof schemaObj !== 'object') continue;
      const rec = schemaObj as Record<string, unknown>;
      const anchor = rec.$dynamicAnchor;
      if (typeof anchor !== 'string') continue;

      let entry = index.get(anchor);
      if (!entry) {
        entry = { count: 0 };
        index.set(anchor, entry);
      }

      if (schemaName === anchor) {
        entry.exactName = schemaName;
      } else if (entry.count < 2) {
        entry.count += 1;
        if (!entry.firstName) entry.firstName = schemaName;
      }
    }
  }

  context.dynamicAnchorIndex = index;
  return index;
}

/**
 * Resolve a `$dynamicRef` anchor to its concrete type using the current dynamic scope.
 * Returns `{ schema: {}, resolvedTypeName: 'unknown' }` when no scope override exists.
 */
export function resolveDynamicRef(
  anchorName: string,
  context: ContextSpec,
  imports: GeneratorImport[] = [],
): {
  schema: OpenApiSchemaObject;
  imports: GeneratorImport[];
  resolvedTypeName: string;
  schemaName: string | undefined;
} {
  const scope = context.dynamicScope ?? {};
  let scopeEntry = scope[anchorName];

  if (!scopeEntry) {
    const entry = getDynamicAnchorIndex(context).get(anchorName);
    const match =
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      entry?.exactName ?? (entry?.count === 1 ? entry?.firstName : undefined);
    if (match) {
      const refInfo = getRefInfo(
        `${COMPONENT_SCHEMAS_PREFIX}${encodeJsonPointerSegment(match)}`,
        context,
      );
      scopeEntry = {
        name: refInfo.name,
        schemaName: refInfo.originalName,
      };
    }
  }

  if (!scopeEntry) {
    return {
      schema: {},
      imports,
      resolvedTypeName: 'unknown',
      schemaName: undefined,
    };
  }

  if (scopeEntry.isParameter) {
    return {
      schema: {},
      imports,
      resolvedTypeName: scopeEntry.name,
      schemaName: undefined,
    };
  }

  if (scopeEntry.inlineSchema) {
    return {
      schema: scopeEntry.inlineSchema,
      imports,
      resolvedTypeName: scopeEntry.name,
      schemaName: undefined,
    };
  }

  const resolvedTypeName = scopeEntry.name;
  const schemaRef = `${COMPONENT_SCHEMAS_PREFIX}${encodeJsonPointerSegment(scopeEntry.schemaName)}`;

  try {
    const { schema: resolvedSchema, imports: resolvedImports } =
      resolveRef<OpenApiSchemaObject>({ $ref: schemaRef }, context, imports);
    return {
      schema: resolvedSchema,
      imports: resolvedImports,
      resolvedTypeName,
      schemaName: scopeEntry.schemaName,
    };
  } catch {
    return {
      schema: {},
      imports,
      resolvedTypeName: 'unknown',
      schemaName: undefined,
    };
  }
}

/** Recursively resolves `$ref` entries in an examples array or record. */
export function resolveExampleRefs(
  examples: Examples,
  context: ContextSpec,
): ResolvedExample[] | Record<string, ResolvedExample> | undefined {
  if (!examples) {
    return undefined;
  }
  return Array.isArray(examples)
    ? examples.map((example) => {
        if (isObject(example) && !isInlineSchema(example)) {
          const { schema }: { schema: OpenApiExampleObject } = resolveRef(
            example,
            context,
          );
          // Bridge assertion: ExampleObject.value is typed as `any`
          return schema.value;
        }
        return example;
      })
    : (() => {
        const result: Record<string, ResolvedExample> = {};
        for (const [key, example] of Object.entries(examples)) {
          // Bridge assertion: ExampleObject.value is typed as `any`
          result[key] =
            isObject(example) && !isInlineSchema(example)
              ? (
                  resolveRef(example, context) as {
                    schema: OpenApiExampleObject;
                  }
                ).schema.value
              : example;
        }
        return result;
      })();
}
