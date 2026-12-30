import { getDynamicAnchorName } from '../../getters/ref';
import type { ContextSpec, OpenApiNonBooleanSchemaObject } from '../../types';
import { isObject, isString, omitBy } from '../../utils';
import {
  COMPONENT_SCHEMAS_PREFIX,
  buildDynamicScope,
  buildInlineDynamicScope,
  encodeJsonPointerSegment,
  resolveDynamicRef,
} from '../ref';
import type { DereferenceOptions } from './types';

function extractSchemaNameFromRef($ref: string): string | undefined {
  if (!$ref.startsWith(COMPONENT_SCHEMAS_PREFIX)) return undefined;
  const raw = $ref.slice(COMPONENT_SCHEMAS_PREFIX.length);
  return decodeURIComponent(raw.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function hasDynamicAnchors(schema: Record<string, unknown>): boolean {
  if (typeof schema.$dynamicAnchor === 'string') return true;
  const defs = schema.$defs;
  return (
    isObject(defs) &&
    Object.values(defs).some((def) => isObject(def) && '$dynamicAnchor' in def)
  );
}

// Asked for each ref under a scope, so walking the `allOf`s each time is slow.
const basesBySpec = new WeakMap<object, Map<string, ReadonlySet<string>>>();

/** The components that a component refers to through `allOf`, at any depth. */
function getBases(name: string, context: ContextSpec): ReadonlySet<string> {
  const known =
    basesBySpec.get(context.spec) ?? new Map<string, ReadonlySet<string>>();
  basesBySpec.set(context.spec, known);
  const cached = known.get(name);
  if (cached) return cached;

  const bases = new Set<string>();
  const addBasesOf = (component: string) => {
    const schema = context.spec.components?.schemas?.[component];
    const members: unknown = isObject(schema) ? schema.allOf : undefined;
    if (!Array.isArray(members)) return;
    for (const member of members) {
      const base =
        isObject(member) && isString(member.$ref)
          ? extractSchemaNameFromRef(member.$ref)
          : undefined;
      if (base !== undefined) bases.add(base);
    }
  };
  addBasesOf(name);
  // Grows while it is read.
  for (const base of bases) addBasesOf(base);
  known.set(name, bases);
  return bases;
}

/** Whether a component refers to another one through its `allOf`. */
export function extendsComponent(
  name: string,
  baseName: string,
  context: ContextSpec,
): boolean {
  return getBases(name, context).has(baseName);
}

/**
 * Attaches the dynamic scope a schema declares to the context. Returns the
 * given context itself when the schema declares no anchors.
 */
export function buildScopedContext(
  childContext: ContextSpec,
  refName: string | undefined,
  resolvedSchema: OpenApiNonBooleanSchemaObject,
  { keepExtendingAnchor }: DereferenceOptions = {},
): ContextSpec {
  if (refName) {
    const schemaName = extractSchemaNameFromRef(refName);
    if (!schemaName) return childContext;
    if (!hasDynamicAnchors(resolvedSchema)) return childContext;

    const dynamicScope = buildDynamicScope(
      schemaName,
      resolvedSchema,
      childContext,
    );
    const anchor: unknown = resolvedSchema.$dynamicAnchor;
    const outer = isString(anchor)
      ? childContext.dynamicScope?.[anchor]
      : undefined;
    const outerExtendsTarget =
      keepExtendingAnchor &&
      outer &&
      !outer.isParameter &&
      !outer.inlineSchema &&
      extendsComponent(outer.schemaName, schemaName, childContext);

    for (const [name, entry] of Object.entries(
      childContext.dynamicScope ?? {},
    )) {
      if (!entry || entry.isParameter) continue;
      // A template parameter leaves the enclosing binding in scope.
      if (
        outerExtendsTarget ||
        !Object.hasOwn(dynamicScope, name) ||
        dynamicScope[name].isParameter
      ) {
        dynamicScope[name] = entry;
      }
    }
    return { ...childContext, dynamicScope };
  }

  // Anonymous inline subschema (reached via allOf/items/nested props without a
  // $ref). Detect inline $dynamicAnchor / $defs anchors and merge them over the
  // existing scope so the inline override shadows the parent anchor while
  // non-overridden parent anchors remain reachable. See #3492.
  const inlineScope = buildInlineDynamicScope(resolvedSchema, childContext);
  if (Object.keys(inlineScope).length === 0) return childContext;

  return {
    ...childContext,
    dynamicScope: { ...childContext.dynamicScope, ...inlineScope },
  };
}

/**
 * What a `$dynamicRef` expands to: an empty schema, or a schema still to be
 * walked. `componentRef` is the component it resolves to, if there is one.
 */
export type DynamicRefPlan =
  | { kind: 'empty'; componentRef?: string }
  | {
      kind: 'expand';
      schema: OpenApiNonBooleanSchemaObject;
      context: ContextSpec;
      componentRef?: string;
    };

const EMPTY_PLAN: DynamicRefPlan = { kind: 'empty' };

/**
 * Resolves the target of a `$dynamicRef` through the dynamic scope, falling
 * back to a scan of `components.schemas` for a matching `$dynamicAnchor`.
 * Unresolved, external, generic-parameter and circular refs have an empty
 * plan. That of a circular ref names its component, so that the caller can put
 * another schema in its place.
 */
export function planDynamicRef(
  schema: object & { $dynamicRef: string },
  context: ContextSpec,
  options?: DereferenceOptions,
): DynamicRefPlan {
  const dynamicRef = schema.$dynamicRef;
  const anchorName = getDynamicAnchorName(dynamicRef);
  if (!anchorName) return EMPTY_PLAN;

  const {
    resolvedTypeName,
    schema: resolvedSchema,
    schemaName,
  } = resolveDynamicRef(anchorName, context);

  // Cycle key. Inline overrides resolve with `schemaName: undefined`, so every
  // resolution of the same anchor collapses to `@?`. This is correct for a
  // self-referential inline override. A false positive is possible only in the
  // contrived shape where an inline override A (reached via `$dynamicRef`) itself
  // contains a *distinct* nested inline override B of the same anchor with a
  // `$dynamicRef` descendant — B's resolution inherits A's key from `parents`
  // and returns `{}` instead of B. Siblings don't leak (each `dereference` uses
  // an immutable parent context), only this nested-via-`$dynamicRef` shape.
  // Acceptable given how exotic it is. See #3492.
  const dynamicRefPath = `$dynamicRef:${dynamicRef}@${schemaName ?? '?'}`;
  const componentRef = schemaName
    ? `${COMPONENT_SCHEMAS_PREFIX}${encodeJsonPointerSegment(schemaName)}`
    : undefined;
  if (context.parents?.includes(dynamicRefPath)) {
    return { kind: 'empty', componentRef };
  }

  if (resolvedTypeName === 'unknown' || !isObject(resolvedSchema)) {
    return EMPTY_PLAN;
  }

  const childContext: ContextSpec = {
    ...context,
    parents: [...(context.parents ?? []), dynamicRefPath],
  };

  const scopedContext = buildScopedContext(
    childContext,
    componentRef,
    resolvedSchema,
    options,
  );

  const siblings = omitBy(schema, (_, key) => key === '$dynamicRef');

  return {
    kind: 'expand',
    schema: { ...resolvedSchema, ...siblings },
    context: scopedContext,
    componentRef,
  };
}
