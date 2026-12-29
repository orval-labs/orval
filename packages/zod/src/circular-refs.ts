import {
  buildDynamicScope,
  type ContextSpec,
  type DependencyGraph,
  type DereferenceOptions,
  getComponentKey,
  getUnguardedCycleKeys,
  isDataKey,
  isObject,
  nodesOnCycles,
  type OpenApiNonBooleanSchemaObject,
} from '@orval/core';

const CIRCULAR_REF = 'x-orval-circular-ref';

/** An instance, so no document can hold one. */
class CircularRef {
  constructor(readonly ref: string) {}
}

/** The ref that `dereference` left in place, if `schema` is one. */
export const getCircularRef = (schema: unknown): string | undefined => {
  if (!isObject(schema)) return undefined;
  const value = schema[CIRCULAR_REF];
  return value instanceof CircularRef ? value.ref : undefined;
};

const collectRefs = (value: unknown, refs: Set<string>): Set<string> => {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, refs);
  } else if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key === '$ref' && typeof child === 'string') {
        const target = getComponentKey(child);
        if (target !== undefined) refs.add(target);
      } else if (key === 'properties' && isObject(child)) {
        // A property can have the name of a keyword.
        for (const property of Object.values(child)) {
          collectRefs(property, refs);
        }
      } else if (!isDataKey(key)) {
        collectRefs(child, refs);
      }
    }
  }
  return refs;
};

const cycles = new WeakMap<object, ReadonlySet<string>>();

const getCycleKeys = (context: ContextSpec): ReadonlySet<string> => {
  const known = cycles.get(context.spec);
  if (known) return known;
  const schemas = context.spec.components?.schemas ?? {};
  const graph: DependencyGraph = new Map(
    Object.entries(schemas).map(([key, schema]) => [
      key,
      new Set(
        [...collectRefs(schema, new Set())].filter((target) =>
          Object.hasOwn(schemas, target),
        ),
      ),
    ]),
  );
  const keys = nodesOnCycles(graph);
  cycles.set(context.spec, keys);
  return keys;
};

/**
 * Leaves a component that is part of a cycle in place, wherever another
 * component refers to it. Inlining it until the cycle closes would repeat the
 * other components of the cycle on every path.
 */
export const keepCircularRef: DereferenceOptions['replaceRef'] = (
  ref,
  context,
) => {
  const key = getComponentKey(ref);
  const schema =
    key === undefined ? undefined : context.spec.components?.schemas?.[key];
  if (key === undefined || !isObject(schema)) return undefined;

  const { parents = [], dynamicScope = {} } = context;
  const closesCycle = parents.includes(ref);
  // What a `$dynamicRef` points at depends on the schemas around it, so under
  // a dynamic scope only the ref that closes the cycle stays.
  const isNested = parents.length > 0 && Object.keys(dynamicScope).length === 0;
  if (!closesCycle && !(isNested && getCycleKeys(context).has(key))) {
    return undefined;
  }
  // A schema that reads itself without a property or item in between would
  // never end. A model with type parameters has no name without arguments.
  if (
    getUnguardedCycleKeys(context).has(key) ||
    Object.values(buildDynamicScope(key, schema, context)).some(
      ({ isParameter }) => isParameter,
    )
  ) {
    return undefined;
  }
  return {
    [CIRCULAR_REF]: new CircularRef(ref),
  } as OpenApiNonBooleanSchemaObject;
};

export const isCircularRefKey = (key: string): boolean => key === CIRCULAR_REF;
