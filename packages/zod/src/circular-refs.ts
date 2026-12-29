import {
  buildDynamicScope,
  buildScopedContext,
  type ContextSpec,
  type DependencyGraph,
  dereference,
  type DereferenceOptions,
  extendsComponent,
  getComponentKey,
  getDynamicAnchorName,
  getLocalRefTarget,
  isCompositionKey,
  isDataKey,
  isObject,
  nodesOnCycles,
  resolveDynamicRef,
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

interface RefNode {
  $ref?: string;
  $dynamicRef?: string;
}

/** Each node in a schema that has a `$ref` or a `$dynamicRef`. */
function* findRefs(value: unknown): Generator<RefNode> {
  if (Array.isArray(value)) {
    for (const item of value) yield* findRefs(item);
  } else if (isObject(value)) {
    const { $ref, $dynamicRef } = value;
    const node: RefNode = {
      ...(typeof $ref === 'string' && { $ref }),
      ...(typeof $dynamicRef === 'string' && { $dynamicRef }),
    };
    if (Object.keys(node).length > 0) yield node;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'properties' && isObject(child)) {
        // A property can have the name of a keyword.
        for (const property of Object.values(child)) yield* findRefs(property);
      } else if (!isDataKey(key)) {
        yield* findRefs(child);
      }
    }
  }
}

const collectRefs = (schema: unknown): Set<string> => {
  const refs = new Set<string>();
  for (const { $ref } of findRefs(schema)) {
    const target = $ref === undefined ? undefined : getComponentKey($ref);
    if (target !== undefined) refs.add(target);
  }
  return refs;
};

type CycleCache = WeakMap<object, ReadonlySet<string>>;

const findCycleKeys = (
  context: ContextSpec,
  cache: CycleCache,
  getTargets: (schema: unknown, key: string) => Iterable<string>,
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
  findCycleKeys(context, cycles, collectRefs);

/**
 * The component a ref points at. A ref to a part of a component can lead to
 * another component, if that part is a ref itself.
 */
const getTarget = (
  ref: string,
  context: ContextSpec,
  seen = new Set<string>(),
): string | undefined => {
  const key = getComponentKey(ref);
  if (key !== undefined || seen.has(ref)) return key;
  seen.add(ref);
  const part = getLocalRefTarget(ref, context);
  return isObject(part) && typeof part.$ref === 'string'
    ? getTarget(part.$ref, context, seen)
    : undefined;
};

const usedAnchors = new WeakMap<object, ReadonlySet<string>>();

/**
 * The anchors that can change what a `$dynamicRef` points at: those that one
 * names, and those of the components, which decide what a scope passes on.
 */
const getUsedAnchors = (context: ContextSpec): ReadonlySet<string> => {
  const known = usedAnchors.get(context.spec);
  if (known) return known;
  const schemas = Object.values(context.spec.components?.schemas ?? {});
  // A ref can point at any part of the spec, so this reads all of it.
  const dynamicRefs = JSON.stringify(context.spec).matchAll(
    /"\$dynamicRef":"#([^"]+)"/g,
  );
  const anchors = new Set([...dynamicRefs].map(([, name]) => name));
  if (anchors.size > 0) {
    for (const schema of schemas) {
      const anchor: unknown = isObject(schema) && schema.$dynamicAnchor;
      if (typeof anchor === 'string') anchors.add(anchor);
    }
  }
  usedAnchors.set(context.spec, anchors);
  return anchors;
};

const pickUsedAnchors = (
  scope: ContextSpec['dynamicScope'],
  context: ContextSpec,
) => {
  const anchors = getUsedAnchors(context);
  return Object.fromEntries(
    Object.entries(scope ?? {}).filter(([name]) => anchors.has(name)),
  );
};

/**
 * How many refs `getReads` follows under a dynamic scope. It follows a ref once
 * for each scope, and each layer of components with anchors of their own can
 * double the number of scopes. The specs of the tests and samples need 1, and 25
 * layers whose scopes do not add up need 94. A ref without a scope is followed
 * once, so it does not count.
 */
const MAX_SCOPED_READS = 250;

/**
 * The components a schema reads without a property or item in between, also
 * through a `$dynamicRef`. `dereference` knows what that points at. A ref to a
 * part of a component counts as a read under its own name as well. Gives up
 * with `undefined` after `MAX_SCOPED_READS`, and at a node with both keywords:
 * `dereference` reports both as the same node, which hides the second one.
 */
const getReads = (
  start: OpenApiSchemaObject,
  startScope: ContextSpec['dynamicScope'],
  context: ContextSpec,
): Set<string> | undefined => {
  const reads = new Set<string>();
  const seen = new Map<object, Set<string>>();
  const todo = [{ node: start, scope: startScope }];
  let scopedReads = 0;
  // Grows while it is read. Each call reads one ref and puts the refs behind
  // it on the list, so what is around a ref cannot cut the search.
  for (const { node, scope } of todo) {
    if (scopedReads > MAX_SCOPED_READS) return undefined;
    dereference(
      node,
      { ...context, parents: [], dynamicScope: scope },
      {
        dynamicRefs: true,
        keepExtendingAnchor: true,
        isVerbatimKey: (name) => !isCompositionKey(name),
        replaceRef: (ref, { parents = [], dynamicScope = {} }, next) => {
          if ('$ref' in next && '$dynamicRef' in next) scopedReads = Infinity;
          if (next === node && parents.length === 0) return undefined;
          const target = getTarget(ref, context);
          if (target !== undefined) reads.add(target);
          const isComponent = getComponentKey(ref) !== undefined;
          if (!isComponent) reads.add(ref);
          const isLone = '$ref' in next && Object.keys(next).length === 1;
          const scopes = seen.get(next) ?? new Set();
          seen.set(next, scopes);
          const usedScope = pickUsedAnchors(dynamicScope, context);
          // A ref that stays is rendered on its own, so without this scope.
          for (const nextScope of [usedScope, {}]) {
            const scopeKey = JSON.stringify(nextScope);
            // The search of the target itself starts at a lone ref.
            const isStart = isComponent && isLone && scopeKey === '{}';
            if (isStart || scopes.has(scopeKey)) continue;
            scopes.add(scopeKey);
            if (scopeKey !== '{}') scopedReads++;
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

/**
 * The components that read themselves without a property or item in between.
 * One that `getReads` gives up on counts as reading every component, itself
 * included.
 */
const getUnguardedKeys = (context: ContextSpec) =>
  findCycleKeys(
    context,
    unguardedCycles,
    (_, key) =>
      getReads({ $ref: toComponentRef(key) }, undefined, context) ??
      Object.keys(context.spec.components?.schemas ?? {}),
  );

/**
 * Whether a ref would read itself without end. The compositions next to it can
 * do that too, in the scope of the component that they are merged with. Through
 * a part of a component they can lead back to this ref, which is no component,
 * so any read that is none counts.
 */
const readsItself = (
  key: string,
  schema: Record<string, unknown>,
  node: Record<string, unknown>,
  context: ContextSpec,
): boolean => {
  const unguarded = getUnguardedKeys(context);
  if (unguarded.has(key)) return true;
  const members = Object.fromEntries(
    Object.entries(node).filter(([name]) => isCompositionKey(name)),
  );
  const scope = buildDynamicScope(key, { ...schema, ...node }, context);
  const reads = getReads(members, scope, context);
  const schemas = context.spec.components?.schemas ?? {};
  return (
    !reads ||
    [...reads].some(
      (read) => unguarded.has(read) || !Object.hasOwn(schemas, read),
    )
  );
};

/**
 * Whether a `$dynamicRef` behind a ref points at another schema here than when
 * the component is rendered on its own. Yes too if there is a ref that this
 * search cannot follow.
 */
const dependsOnScope = (
  key: string,
  schema: Record<string, unknown>,
  node: Record<string, unknown>,
  context: ContextSpec,
): boolean => {
  const aloneScope = buildDynamicScope(key, schema, context);
  const here = buildScopedContext(
    context,
    toComponentRef(key),
    { ...schema, ...node },
    { keepExtendingAnchor: true },
  );
  const [usedHere, usedAlone] = [here.dynamicScope, aloneScope].map((scope) =>
    JSON.stringify(pickUsedAnchors(scope, context)),
  );
  if (usedHere === usedAlone) return false;
  const alone = { ...context, dynamicScope: aloneScope };
  const { $ref: _ref, $dynamicRef: _dynamicRef, ...siblings } = node;
  const todo = new Set<unknown>([schema, siblings]);
  // Grows while it is read.
  for (const part of todo) {
    for (const { $ref, $dynamicRef } of findRefs(part)) {
      if ($ref !== undefined) {
        const target = getComponentKey($ref);
        if (target === undefined || $dynamicRef !== undefined) return true;
        todo.add(context.spec.components?.schemas?.[target]);
        continue;
      }
      const name = $dynamicRef && getDynamicAnchorName($dynamicRef);
      if (!name) continue;
      const own = resolveDynamicRef(name, alone);
      const actual = resolveDynamicRef(name, here);
      // An unknown value accepts everything, and a base accepts the values of
      // the components that extend it.
      const acceptsActual =
        own.resolvedTypeName === 'unknown' ||
        own.schema === actual.schema ||
        (own.schemaName !== undefined &&
          actual.schemaName !== undefined &&
          extendsComponent(actual.schemaName, own.schemaName, context));
      if (!acceptsActual) return true;
      todo.add(actual.schema);
    }
  }
  return false;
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
    dependsOnScope(key, schema, node, context) ||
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
