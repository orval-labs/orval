import {
  type ContextSpec,
  type GeneratorImport,
  type ZodCoerceType,
  type GeneratorMutator,
  type OpenApiSchemaObject,
  type SchemaExtension,
  type ZodVariantOption,
  encodeJsonPointerSegment,
  getRefInfo,
  isBrandablePrimitiveSchema,
  buildDynamicScope,
} from '@orval/core';
import {
  generateZodValidationSchemaDefinition,
  getRefCycle,
  loosensRequiredKeys,
  parseZodValidationSchemaDefinition,
} from '@orval/zod';

/**
 * Resolve the export identifier for a named component ref. We reuse
 * `@orval/core`'s `getRefInfo(...).name` (`pascal` + sanitize + component
 * suffix) so reusable zod schema exports match the operation wrappers and the
 * TS model types exactly. `namingConvention` deliberately does NOT influence
 * the identifier — it governs file names only, consistent with the rest of
 * orval. The same call powers the generator's `namedRef` emission, so the
 * definition name and every reference stay in sync.
 */
export const resolveSchemaName = (ref: string, context: ContextSpec): string =>
  getRefInfo(ref, context).name;

/**
 * Resolve names for a set of refs, throwing on conflicts (two distinct refs
 * collapsing to the same identifier). The mapping is the single source of
 * truth for cross-schema references — the generator, the orchestrator's graph,
 * and the sentinel rewriter all consult it.
 */
export const resolveSchemaNames = (
  refs: readonly string[],
  context: ContextSpec,
): Map<string, string> => {
  const resolved = new Map<string, string>();
  const reverse = new Map<string, string>();

  for (const ref of refs) {
    const name = resolveSchemaName(ref, context);
    const previous = reverse.get(name);
    if (previous !== undefined && previous !== ref) {
      throw new Error(
        `[orval/zod] generateReusableSchemas: refs ${previous} and ${ref} ` +
          `both resolve to the export name "${name}". ` +
          `Rename one in the OpenAPI source.`,
      );
    }
    resolved.set(ref, name);
    reverse.set(name, ref);
  }

  return resolved;
};

export interface ReusableSchemaEntry {
  ref: string;
  name: string;
  zod: string;
  consts: string;
  usedRefs: Set<string>;
  /**
   * Runtime imports needed by custom refinements in this component schema.
   * Carried alongside the rendered expression so the module writer can emit
   * and deduplicate them at file scope. Optional for legacy/synthetic entries.
   */
  imports?: GeneratorImport[];
  variant?: ZodVariantOption;
  /**
   * True when this schema references itself directly or transitively (its node
   * sits in a cycle: an SCC of size > 1, or a self-loop). Such a schema is
   * emitted as a recursive `const` that reads its own binding inside its
   * initializer, so the writer must give it an explicit type annotation
   * (`const X: zod.ZodType<X>`) to avoid TS7022. Set by
   * {@link rewriteReusableSchemas}; `undefined`/`false` for acyclic schemas.
   */
  isRecursive?: boolean;
  /** The cycle of the spec that the schema is on, see `getRefCycle`. */
  refCycle?: readonly string[];
  /** Whether the type needs an assertion, see `loosensRequiredKeys`. */
  needsAssertion?: boolean;
}

export interface GenerateReusableSchemaSetOptions {
  strict: boolean;
  isZodV4: boolean;
  /** Schemas derived from response and request body components, keyed by ref. */
  contentSchemas?: ReadonlyMap<string, OpenApiSchemaObject>;
  variant?: ZodVariantOption;
  coerce?: boolean | ZodCoerceType[];
  /** Emit `.meta({ id, ... })` on each schema (zod v4). See `ZodOptions.generateMeta`. */
  generateMeta?: boolean;
  /** Emit `.exactOptional()` for optional properties (zod v4). See `ZodOptions.exactOptional`. */
  exactOptional?: boolean;
  /** Whether the installed Zod has `zod.xor` (see `supportsZodXor`), for `generateXor`. */
  hasZodXor?: boolean;
  /** Custom validators matched by OpenAPI schema type and format. */
  schemaExtension?: SchemaExtension;
  /**
   * When set, the user's `override.zod.params` mutator is invoked for every
   * leaf validator inside each emitted component schema with a `'schema'`
   * location and an empty `operationId` (component schemas are shared across
   * operations). Consumers can branch on `ctx.location === 'schema'` to vary
   * the injected params for shared definitions.
   */
  paramsMutator?: GeneratorMutator;
  /**
   * Const-name registry to share with other generators writing into the same
   * module (e.g. operation schemas in single-file mode). Defaults to a fresh one.
   */
  constNameRegistry?: Record<string, number>;
}

/**
 * For each component-schema ref, run the Zod generator + parser with
 * `useReusableSchemas: true`. The resulting `zod` strings contain
 * `__REF_<name>__` sentinels at every site that references another schema;
 * the SCC step (Task 10) decides whether each sentinel becomes a direct
 * identifier or a `z.lazy(() => Name)` wrapper.
 */
export const generateReusableSchemaSet = (
  refs: readonly string[],
  context: ContextSpec,
  options: GenerateReusableSchemaSetOptions,
): ReusableSchemaEntry[] => {
  const componentSchemas: Partial<Record<string, OpenApiSchemaObject>> =
    context.spec.components?.schemas ?? {};

  // Map convention-applied export name → source ref, so when a generated
  // schema references another component schema via its `usedRefs` name we
  // can find which `$ref` to add to the work queue.
  const nameToRef = new Map<string, string>();
  for (const schemaName of Object.keys(componentSchemas)) {
    const ref = `#/components/schemas/${encodeJsonPointerSegment(schemaName)}`;
    nameToRef.set(resolveSchemaName(ref, context), ref);
  }

  // Expand to the transitive closure of component-schema refs reachable from
  // the initial roots. Without this, a generated schema could emit a sentinel
  // for a ref that's not in our entries → the rewriter would render a bare
  // identifier with no corresponding `export const`. Iterate until stable.
  const queue = [...refs];
  const seen = new Set<string>(refs);
  const entries: ReusableSchemaEntry[] = [];
  // Shared across schemas so derived const names (e.g. `Net.ifaceCfgMtu` vs
  // `NetIfaceCfg.mtu`) stay unique in the shared file or barrel.
  const constNameRegistry = options.constNameRegistry ?? {};

  for (const ref of queue) {
    const { originalName: schemaName, name } = getRefInfo(ref, context);
    const schema =
      options.contentSchemas?.get(ref) ?? componentSchemas[schemaName];
    if (schema === undefined) continue;
    const scopedContext: ContextSpec = {
      ...context,
      dynamicScope: buildDynamicScope(schemaName, schema, context),
    };

    const definition = generateZodValidationSchemaDefinition(
      schema,
      scopedContext,
      name,
      options.strict,
      options.isZodV4,
      {
        required: true,
        path: ref,
        useReusableSchemas: true,
        emitMeta: options.generateMeta,
        schemaExtension: options.schemaExtension,
        constNameRegistry,
      },
    );

    const parsed = parseZodValidationSchemaDefinition(
      definition,
      scopedContext,
      options.coerce ?? false,
      options.strict,
      options.isZodV4,
      undefined,
      options.paramsMutator
        ? {
            mutator: options.paramsMutator,
            operationId: '',
            location: 'schema',
            schemaName: name,
          }
        : undefined,
      options.variant,
      options.exactOptional,
      options.hasZodXor,
      context.output.override.useBrandedTypes &&
        isBrandablePrimitiveSchema(schema)
        ? name
        : undefined,
    );

    entries.push({
      ref,
      name,
      zod: parsed.zod,
      consts: parsed.consts,
      usedRefs: parsed.usedRefs,
      imports: parsed.imports,
      variant: options.variant,
      refCycle: getRefCycle(ref, context),
      ...(loosensRequiredKeys(definition, scopedContext, options.isZodV4) && {
        needsAssertion: true,
      }),
    });

    for (const usedName of parsed.usedRefs) {
      const usedRef = nameToRef.get(usedName);
      if (usedRef !== undefined && !seen.has(usedRef)) {
        seen.add(usedRef);
        queue.push(usedRef);
      }
    }
  }

  return entries;
};

type Graph = ReadonlyMap<string, ReadonlySet<string>>;

const edgeKey = (from: string, to: string): string => `${from}->${to}`;

/**
 * Tarjan's SCC. Returns SCCs as arrays of node ids, in reverse topological
 * order (deepest SCC first). Self-loops form their own size-1 SCC; non-cyclic
 * nodes are size-1 SCCs without a self-loop.
 */
interface TarjanResult {
  /**
   * SCCs in reverse topological order (deepest first). Within an SCC the
   * nodes are in REVERSE DFS finish order — emit in this order and every
   * non-lazy edge points to an already-emitted node, avoiding TDZ.
   */
  sccs: string[][];
  /** Back-edges discovered during DFS, keyed as "from->to". Plus self-loops. */
  lazyEdges: Set<string>;
}

const tarjan = (graph: Graph): TarjanResult => {
  let index = 0;
  const stack: string[] = [];
  const onStack = new Set<string>();
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const sccs: string[][] = [];
  const lazyEdges = new Set<string>();

  const strongconnect = (v: string): void => {
    indices.set(v, index);
    lowlinks.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = graph.get(v) ?? new Set<string>();
    for (const w of neighbors) {
      if (v === w) {
        // Self-loop: always lazy.
        lazyEdges.add(edgeKey(v, w));
        continue;
      }
      if (!indices.has(w)) {
        strongconnect(w);
        lowlinks.set(v, Math.min(lowlinks.get(v) ?? -1, lowlinks.get(w) ?? -1));
      } else if (onStack.has(w)) {
        // Back-edge: w is an ancestor in the DFS tree. v and w belong to
        // the same SCC and the edge v→w closes a cycle — emit it lazy so
        // the runtime initializer doesn't read w in its TDZ.
        lazyEdges.add(edgeKey(v, w));
        lowlinks.set(v, Math.min(lowlinks.get(v) ?? -1, indices.get(w) ?? -1));
      }
    }

    if (lowlinks.get(v) === indices.get(v)) {
      const scc: string[] = [];
      let w: string | undefined;
      do {
        w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      sccs.push(scc);
    }
  };

  for (const node of graph.keys()) {
    if (!indices.has(node)) {
      strongconnect(node);
    }
  }

  return { sccs, lazyEdges };
};

const SENTINEL_PATTERN = /__REF_([A-Za-z_$][A-Za-z0-9_$]*)__/g;

/**
 * Replace every `__REF_<name>__` sentinel with the bare identifier. Use this
 * for schemas that sit at the top of the dependency graph (operation params,
 * bodies, responses) — they can never participate in a cycle with the
 * component schemas they reference, so every ref is a direct (non-lazy) one.
 */
export const rewriteSentinelsToDirect = (zod: string): string =>
  zod.replaceAll(SENTINEL_PATTERN, (_match, refName: string) => refName);

/**
 * Replace every `__REF_<name>__` sentinel with either the bare identifier or
 * `zod.lazy(() => <name>)` based on whether the edge closes a cycle, then
 * reorder entries so that every non-lazy reference is emitted AFTER its
 * target. This avoids TDZ errors at module load.
 *
 * Entries that sit in a cycle (SCC of size > 1, or a self-loop) are flagged
 * `isRecursive`. Their generated `const` reads its own binding inside the
 * initializer (through the `zod.lazy` wrapper), which TypeScript rejects with
 * TS7022 ("'X' implicitly has type 'any' ... referenced directly or indirectly
 * in its own initializer") unless the `const` carries an explicit type
 * annotation. The writer (`write-zod-specs`) supplies that annotation —
 * `const X: zod.ZodType<X>` — backed by a generated TS type, which both
 * silences TS7022 and preserves full `z.infer` typing through the recursion.
 *
 * Both the lazy classification and the emit order come from a single Tarjan
 * run, guaranteeing they agree: a non-lazy edge u→v means v is visited (and
 * popped) before u in DFS, so v appears earlier in the SCC array → emitted
 * before u → safe.
 */
export const rewriteReusableSchemas = (
  entries: readonly ReusableSchemaEntry[],
  canonicalNameByAlias?: ReadonlyMap<string, string>,
): ReusableSchemaEntry[] => {
  // Equivalent schemas share one canonical definition, so references through
  // an alias must join the canonical node's edges before cycle analysis.
  // Otherwise a canonical schema referencing its own alias looks acyclic and
  // emits an eager self-import instead of a lazy self reference.
  const canonicalName = (name: string) =>
    canonicalNameByAlias?.get(name) ?? name;
  const graph = new Map<string, Set<string>>();
  for (const e of entries) {
    const node = canonicalName(e.name);
    const edges = graph.get(node) ?? new Set<string>();
    for (const ref of e.usedRefs) edges.add(canonicalName(ref));
    graph.set(node, edges);
  }
  // Ensure all referenced names exist as nodes (even if no entry — guards against
  // forgotten roots; the renderer will still emit valid code, just with a dangling
  // ref the user can debug).
  for (const edges of graph.values()) {
    for (const ref of edges) {
      if (!graph.has(ref)) graph.set(ref, new Set());
    }
  }

  const { sccs, lazyEdges } = tarjan(graph);

  // A node is recursive iff it sits in a cycle: either an SCC with more than
  // one member (mutual recursion), or a single-node SCC that has a self-loop.
  const recursiveNames = new Set<string>();
  for (const scc of sccs) {
    if (scc.length > 1) {
      for (const name of scc) recursiveNames.add(name);
    } else if (lazyEdges.has(edgeKey(scc[0], scc[0]))) {
      recursiveNames.add(scc[0]);
    }
  }
  // A schema can also refer to a recursive one that has it inlined. The type of
  // the recursive one still names it, so its type is circular as well. `sccs`
  // has the dependencies first, so one pass is enough.
  // An alias is not on the cycle of its canonical schema, so it has no cycle.
  const refCycles = new Map(
    entries.flatMap(({ name, refCycle }) =>
      refCycle ? [[canonicalName(name), refCycle] as const] : [],
    ),
  );
  for (const [name] of sccs) {
    const refCycle = refCycles.get(name);
    const isInlinedInRecursive = [...(graph.get(name) ?? [])].some(
      (ref) => recursiveNames.has(ref) && refCycles.get(ref) === refCycle,
    );
    if (refCycle && isInlinedInRecursive) recursiveNames.add(name);
  }

  const rewritten = entries.map((entry) => {
    const entryCanonical = canonicalName(entry.name);
    // A reference that resolves into this entry's own file uses the
    // canonical binding; references from other files keep the alias name so
    // their import still names the alias export.
    const localRefName = (refName: string) =>
      canonicalName(refName) === entryCanonical ? entryCanonical : refName;
    const newZod = entry.zod.replaceAll(
      SENTINEL_PATTERN,
      (_match, refName: string) => {
        const isLazy = lazyEdges.has(
          edgeKey(entryCanonical, canonicalName(refName)),
        );
        const localName = localRefName(refName);
        return isLazy
          ? `${entry.variant === 'mini' ? '/*#__PURE__*/ ' : ''}zod.lazy(() => ${localName})`
          : localName;
      },
    );
    return {
      ...entry,
      zod: newZod,
      usedRefs: new Set([...entry.usedRefs].map(localRefName)),
      isRecursive: recursiveNames.has(entryCanonical),
    };
  });

  // Tarjan returns SCCs in reverse topological order (deepest first) and
  // within each SCC the nodes are popped in REVERSE DFS-finish order — i.e.
  // descendants first, SCC root last. That's exactly the order we want to
  // emit: every non-lazy edge points to an already-emitted node.
  const entriesByCanonicalName = new Map<string, ReusableSchemaEntry[]>();
  for (const entry of rewritten) {
    const name = canonicalName(entry.name);
    const group = entriesByCanonicalName.get(name);
    if (group) {
      group.push(entry);
    } else {
      entriesByCanonicalName.set(name, [entry]);
    }
  }
  const out: ReusableSchemaEntry[] = [];
  for (const scc of sccs) {
    for (const name of scc) {
      out.push(...(entriesByCanonicalName.get(name) ?? []));
    }
  }
  return out;
};
