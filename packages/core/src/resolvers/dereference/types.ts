import type { ContextSpec, OpenApiNonBooleanSchemaObject } from '../../types';

/**
 * Per-consumer behavior of `dereference`. Pass one module-level constant per
 * consumer: the object identity keys the shared expansion cache. The callbacks
 * run when an expansion is computed, not again when it is reused.
 */
export interface DereferenceOptions {
  /** Resolve `$dynamicRef` through the dynamic scope. */
  dynamicRefs?: boolean;
  /**
   * Keep the `$dynamicAnchor` of a component inside the components that it
   * extends through `allOf`, as the generated models do. Otherwise the anchor
   * of the closest component wins.
   */
  keepExtendingAnchor?: boolean;
  /** Keep boolean values under `properties` instead of turning them into object schemas. */
  keepBooleanProperties?: boolean;
  /** Keep siblings of a `$ref` whose target is a boolean schema. */
  keepSiblingsOfBooleanTarget?: boolean;
  /** Define a `__proto__` key as an own property instead of dropping it. */
  keepProtoKey?: boolean;
  /** Pass a node with an empty `$ref` through as an inline schema. */
  ignoreEmptyRef?: boolean;
  /** Spread an array target into the node instead of treating it as unresolved. */
  mergeArrayTargets?: boolean;
  /** Treat a `$ref` to the boolean schema `false` as unresolved. */
  falseTargetIsUnresolved?: boolean;
  /** Keys whose values are copied without being dereferenced. */
  isVerbatimKey?: (key: string) => boolean;
  /**
   * A schema that takes the place of a `$ref`, or of a `$dynamicRef` to a
   * component. Without one the ref is inlined, or cut to `{}` when it closes a
   * cycle. `node` holds the keywords next to the ref.
   */
  replaceRef?: (
    ref: string,
    context: ContextSpec,
    node: Record<string, unknown>,
  ) => OpenApiNonBooleanSchemaObject | undefined;
  /** Called when a `$ref` is cut because it is already being expanded. `parents` are the refs being expanded around it. */
  onCircularRef?: (ref: string, parents: readonly string[]) => void;
  /** Called when a `$ref` target cannot be merged: missing, or not an object, boolean or (with `mergeArrayTargets`) array. A `false` target under `falseTargetIsUnresolved` is emptied without this call. */
  onUnresolvedRef?: (ref: string, parents: readonly string[]) => void;
  /** Called when a `$dynamicRef` is emptied: it resolves to nothing in its dynamic scope, or closes a cycle. */
  onUnresolvedDynamicRef?: (ref: string, parents: readonly string[]) => void;
  /** Called with a diagnostic message when resolving a `$ref` throws. */
  onResolveError?: (message: string) => void;
}

/**
 * Called for each schema reached, with the enclosing `$ref`s. A cache hit
 * reports its own node but not the nodes inside it. May throw to stop.
 */
export type VisitListener = (parents: readonly string[] | undefined) => void;

/**
 * A set of refs as a bitset over the ids the expansion cache hands out,
 * starting at word `lo`, so a union costs a few words and a set of nearby ids
 * stays small however many refs the document has.
 */
export interface RefSet {
  readonly lo: number;
  readonly words: Uint32Array;
}

/**
 * An expanded value plus every `$ref` met while expanding it; `reusable` is
 * false when a dynamic scope took part or `refs` is incomplete, so the value
 * must not be reused. `refs` is only filled in for schemas an enclosing
 * cacheable `$ref` can store.
 */
export interface Expansion<TValue = OpenApiNonBooleanSchemaObject> {
  value: TValue;
  refs: RefSet;
  reusable: boolean;
}
