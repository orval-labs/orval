import {
  buildDynamicScope,
  type ContextSpec,
  type DependencyGraph,
  dereference,
  type DereferenceOptions,
  extendsComponent,
  getComponentKey,
  isCompositionKey,
  isDataKey,
  isObject,
  nodesOnCycles,
  toComponentRef,
  tryResolveRefSchema,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiSchemaObject,
} from '@orval/core';

const CIRCULAR_REF = 'x-orval-circular-ref';

/** An instance, so no document can hold one. */
export class CircularRef {
  constructor(
    readonly ref: string,
    /** The keywords next to the ref that change what it accepts. */
    readonly siblings: Readonly<Record<string, unknown>>,
    /** Points to the value of a property, with its schema, if set. */
    readonly property?: {
      /** Left out for the additional properties. */
      readonly name?: string;
      readonly schema: OpenApiNonBooleanSchemaObject;
    },
  ) {}

  get hasSiblings(): boolean {
    return Object.keys(this.siblings).length > 0;
  }

  /** Two refs with the same key accept the same values. */
  get key(): string {
    const { property } = this;
    return JSON.stringify([
      this.ref,
      this.siblings,
      ...(property ? [property.name ?? null] : []),
    ]);
  }
}

/** The ref that `dereference` left in place, if `schema` is one. */
export const getCircularRef = (schema: unknown): CircularRef | undefined => {
  if (!isObject(schema)) return undefined;
  const value = schema[CIRCULAR_REF];
  return value instanceof CircularRef ? value : undefined;
};

/**
 * The component a circular ref points to, merged with the keywords next to the
 * ref. A sibling replaces the keyword of the component, as `dereference` does,
 * but its properties and requirements add to those of the component: the model
 * is that of the component.
 */
export const resolveCircularRef = (
  { ref, siblings, property }: CircularRef,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject | undefined => {
  if (property) return property.schema;
  const target = tryResolveRefSchema(ref, context);
  if (!isObject(target)) return undefined;
  const merged: Record<string, unknown> = { ...target, ...siblings };
  if (isObject(target.properties) && isObject(siblings.properties)) {
    merged.properties = { ...target.properties, ...siblings.properties };
  }
  for (const key of ['required', 'allOf'] as const) {
    const own: unknown = target[key];
    const added = siblings[key];
    if (Array.isArray(own) && Array.isArray(added)) {
      merged[key] = [...new Set<unknown>(own.concat(added))];
    }
  }
  return merged as OpenApiNonBooleanSchemaObject;
};

// Keywords next to a ref that do not change what the ref itself accepts.
const ANNOTATIONS = new Set([
  'default',
  'deprecated',
  'description',
  'example',
  'examples',
  'externalDocs',
  'readOnly',
  'summary',
  'title',
  'writeOnly',
]);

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

type CycleCache = WeakMap<object, ReadonlySet<string>>;

const findCycleKeys = (
  context: ContextSpec,
  cache: CycleCache,
  getTargets: (schema: unknown, key: string) => Set<string>,
): ReadonlySet<string> => {
  const known = cache.get(context.spec);
  if (known) return known;
  const schemas = context.spec.components?.schemas ?? {};
  const graph: DependencyGraph = new Map(
    Object.entries(schemas).map(([key, schema]) => [
      key,
      new Set(
        [...getTargets(schema, key)].filter((target) =>
          Object.hasOwn(schemas, target),
        ),
      ),
    ]),
  );
  const keys = nodesOnCycles(graph);
  cache.set(context.spec, keys);
  return keys;
};

const cycles: CycleCache = new WeakMap();
const getCycleKeys = (context: ContextSpec) =>
  findCycleKeys(context, cycles, (schema) => collectRefs(schema, new Set()));

/**
 * The components a schema reads without a property or item in between, also
 * through a `$dynamicRef`. `dereference` knows what that points at.
 */
const getReads = (
  start: OpenApiSchemaObject,
  startScope: ContextSpec['dynamicScope'],
  context: ContextSpec,
): Set<string> => {
  const reads = new Set<string>();
  const seen = new Map<object, Set<string>>();
  const todo = [{ node: start, scope: startScope }];
  // Grows while it is read. Each call reads one ref and puts the refs behind
  // it on the list, so what is around a ref cannot cut the search.
  for (const { node, scope } of todo) {
    dereference(
      node,
      { ...context, parents: [], dynamicScope: scope },
      {
        dynamicRefs: true,
        keepExtendingAnchor: true,
        isVerbatimKey: (name) => !isCompositionKey(name),
        replaceRef: (ref, { parents = [], dynamicScope = {} }, next) => {
          if (next === node && parents.length === 0) return undefined;
          const target = getComponentKey(ref);
          if (target !== undefined) reads.add(target);
          const isLone = '$ref' in next && Object.keys(next).length === 1;
          const scopes = seen.get(next) ?? new Set();
          seen.set(next, scopes);
          // A ref that stays is rendered on its own, so without this scope.
          for (const nextScope of [dynamicScope, {}]) {
            const scopeKey = JSON.stringify(nextScope);
            // The search of the target itself starts at a lone ref.
            const isStart = target !== undefined && isLone && scopeKey === '{}';
            if (isStart || scopes.has(scopeKey)) continue;
            scopes.add(scopeKey);
            todo.push({ node: next, scope: nextScope });
          }
          return {};
        },
      },
    );
  }
  return reads;
};

const unguardedCycles: CycleCache = new WeakMap();

/** The components that read themselves without a property or item in between. */
const getUnguardedKeys = (context: ContextSpec) =>
  findCycleKeys(context, unguardedCycles, (_, key) =>
    getReads({ $ref: toComponentRef(key) }, undefined, context),
  );

/**
 * Whether a ref would read itself without end. The compositions next to it can
 * do that too, in the scope of the component that they are merged with.
 */
const readsItself = (
  key: string,
  schema: Record<string, unknown>,
  node: Record<string, unknown>,
  context: ContextSpec,
): boolean => {
  const unguarded = getUnguardedKeys(context);
  if (unguarded.size === 0 || unguarded.has(key)) return unguarded.has(key);
  const members = Object.fromEntries(
    Object.entries(node).filter(([name]) => isCompositionKey(name)),
  );
  const scope = buildDynamicScope(key, { ...schema, ...node }, context);
  return [...getReads(members, scope, context)].some((read) =>
    unguarded.has(read),
  );
};

/**
 * Leaves a component that is part of a cycle in place, wherever another
 * component refers to it. Inlining it until the cycle closes would repeat the
 * other components of the cycle on every path.
 */
export const keepCircularRef: DereferenceOptions['replaceRef'] = (
  ref,
  context,
  node,
) => {
  const key = getComponentKey(ref);
  const schema =
    key === undefined ? undefined : context.spec.components?.schemas?.[key];
  if (key === undefined || !isObject(schema)) return undefined;

  const { parents = [] } = context;
  // The scope only picks the component of a `$dynamicRef`.
  const { dynamicScope = {} } = '$ref' in node ? context : {};
  const closesCycle = parents.includes(ref);
  const anchor: unknown = schema.$dynamicAnchor;
  const outer = typeof anchor === 'string' ? dynamicScope[anchor] : undefined;
  // What a `$dynamicRef` points at depends on the schemas around it, so under
  // a dynamic scope only two refs stay: the one that closes the cycle, and one
  // to a component that extends the one around it and so has its own anchor.
  const isNested =
    parents.length > 0 &&
    (Object.keys(dynamicScope).length === 0 ||
      (outer !== undefined &&
        !outer.isParameter &&
        !outer.inlineSchema &&
        extendsComponent(key, outer.schemaName, context)));
  if (!closesCycle && !(isNested && getCycleKeys(context).has(key))) {
    return undefined;
  }
  // A model with type parameters has no name without arguments.
  if (
    readsItself(key, schema, node, context) ||
    Object.values(buildDynamicScope(key, schema, context)).some(
      ({ isParameter }) => isParameter,
    )
  ) {
    return undefined;
  }

  const siblings = Object.fromEntries(
    Object.entries(node).filter(
      ([name]) =>
        !name.startsWith('$') &&
        !name.startsWith('x-') &&
        !ANNOTATIONS.has(name),
    ),
  );
  const target = tryResolveRefSchema(ref, context);
  const base = isObject(target) ? target : {};
  return createMarker(new CircularRef(ref, siblings), {
    default: base.default,
    readOnly: base.readOnly,
    ...node,
  });
};

// Whoever holds the ref reads the annotations, so they stay next to it.
const createMarker = (
  circularRef: CircularRef,
  { default: defaultValue, readOnly, description }: Record<string, unknown>,
) =>
  ({
    [CIRCULAR_REF]: circularRef,
    ...(defaultValue !== undefined && { default: defaultValue }),
    ...(readOnly === true && { readOnly }),
    ...(typeof description === 'string' && { description }),
  }) as OpenApiNonBooleanSchemaObject;

/** Puts a circular ref in place of the value of a property of `owner`. */
export const toPropertyRef = (
  owner: CircularRef,
  name: string | undefined,
  value: OpenApiNonBooleanSchemaObject,
): OpenApiNonBooleanSchemaObject => {
  // The property applies the default, so its schema leaves it out.
  const { default: _default, ...schema } = value;
  return createMarker(
    new CircularRef(owner.ref, owner.siblings, {
      name,
      schema: schema as OpenApiNonBooleanSchemaObject,
    }),
    value,
  );
};

export const isCircularRefKey = (key: string): boolean => key === CIRCULAR_REF;
