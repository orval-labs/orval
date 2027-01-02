import {
  type ContextSpec,
  dereference as coreDereference,
  type DereferenceOptions,
  getRefInfo,
  isObject,
  isString,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  OutputClient,
  tryResolveRefSchema as coreTryResolveRefSchema,
  unsupportedError,
} from '@orval/core';

import { isCircularRefKey, keepCircularRef } from './circular-refs';
import { isComponentSchemaRef } from './ir';
import { logger } from './logger';
import { isUnsupportedError } from './unsupported';

const logResolveError = (message: string) => logger.verbose(message);

const dereferenceOptions: DereferenceOptions = {
  dynamicRefs: true,
  mergeArrayTargets: true,
  onResolveError: logResolveError,
};

// Names the schema being expanded in the paths that `unsupported: 'error'`
// reports. The expansion is synchronous, so one slot is enough.
let expandingPath = 'schema';

const refPath = (ref: string, parents: readonly string[]): string =>
  [expandingPath, ...parents, ref].join(' > ');

// A cut ref is validated as unknown, which the default mode accepts without
// a word. The expansion cache is keyed by the options object, so error mode
// has its own: expansions cached by a default run would skip the callbacks.
const strictDereferenceOptions: DereferenceOptions = {
  ...dereferenceOptions,
  onCircularRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `Circular $ref "${ref}" is validated as unknown.`,
      refPath(ref, parents),
    );
  },
  onUnresolvedRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `Unresolvable $ref "${ref}" is validated as unknown.`,
      refPath(ref, parents),
    );
  },
  onUnresolvedDynamicRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `$dynamicRef "${ref}" is validated as unknown.`,
      refPath(ref, parents),
    );
  },
};

// The hono and mcp clients write no component constants to refer to, so their
// schemas are always inlined.
const writesComponents = ({ output }: ContextSpec): boolean =>
  output.client !== OutputClient.HONO && output.client !== OutputClient.MCP;

export const usesReusableSchemas = (context: ContextSpec): boolean =>
  context.output.override.zod.generateReusableSchemas &&
  writesComponents(context);

// Without reusable schemas a cycle is cut wherever it is inlined, which
// turning them on avoids, so the error says so.
const inlineDereferenceOptions: DereferenceOptions = {
  ...strictDereferenceOptions,
  onCircularRef: (ref, parents) => {
    throw unsupportedError(
      'zod',
      `Circular $ref "${ref}" is validated as unknown.`,
      refPath(ref, parents),
      'Set `override.zod.generateReusableSchemas` to keep the cycle.',
    );
  },
};

const withCircularRefs = (options: DereferenceOptions): DereferenceOptions => ({
  ...options,
  keepExtendingAnchor: true,
  replaceRef: keepCircularRef,
  isVerbatimKey: (key) =>
    isCircularRefKey(key) || (options.isVerbatimKey?.(key) ?? false),
});

const circularDereferenceOptions = withCircularRefs(dereferenceOptions);

const strictCircularDereferenceOptions = withCircularRefs(
  strictDereferenceOptions,
);

/**
 * Attempts to resolve a `$ref` to its target schema. Returns `undefined`
 * instead of throwing when the ref cannot be found (e.g. external refs
 * not yet bundled). Logs a verbose warning on failure to aid debugging.
 */
export const tryResolveRefSchema = (
  $ref: string,
  context: ContextSpec,
): OpenApiSchemaObject | undefined =>
  coreTryResolveRefSchema($ref, context, logResolveError);

const CHAINABLE_SIBLINGS = new Set(['default', 'description']);

export const isChainable = (key: string) => CHAINABLE_SIBLINGS.has(key);

/**
 * Resolves the component a named reference points to, as it is generated: an
 * alias is followed while it only refers to another component, and keywords
 * next to its `$ref`, such as a `const`, are kept.
 */
export const resolveNamedSchema = (
  sourceRef: string,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject | undefined => {
  const seen = new Set<string>();
  let ref = sourceRef;
  while (!seen.has(ref)) {
    seen.add(ref);
    const schema =
      context.spec.components?.schemas?.[getRefInfo(ref, context).originalName];
    if (!isObject(schema)) return;
    const { $ref, ...siblings } = schema as OpenApiReferenceObject;
    if (
      !isString($ref) ||
      !isComponentSchemaRef($ref) ||
      !Object.keys(siblings).every((key) => isChainable(key))
    ) {
      return dereference(schema, context, undefined, { quiet: true });
    }
    ref = $ref;
  }
};

/**
 * Recursively inlines all `$ref` and `$dynamicRef` references in an OpenAPI
 * schema tree, producing a fully-resolved schema suitable for Zod code generation.
 *
 * Tracks visited `$ref` paths via `context.parents` to break circular
 * references (returning `{}` for cycles). With `context.circularRefs`, a
 * component that is part of a cycle is left in place, see `keepCircularRef`.
 *
 * `$dynamicRef` is resolved using the dynamic scope attached to `context`:
 *  1. Look up the anchor name in `context.dynamicScope`.
 *  2. If not found, fall back to scanning `components.schemas` for a schema
 *     that declares `$dynamicAnchor` with the same name.
 *  3. If resolved to a concrete schema, inline it (same as `$ref`).
 *  4. If unresolved, external, or a generic parameter → return `{}`.
 *
 * The result may share nested objects between calls, so treat it as read-only.
 */
export const dereference = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  path?: string,
  { quiet = false }: { quiet?: boolean } = {},
): OpenApiNonBooleanSchemaObject => {
  if (quiet || !isUnsupportedError(context)) {
    return coreDereference(
      schema,
      context,
      context.circularRefs ? circularDereferenceOptions : dereferenceOptions,
    );
  }
  expandingPath = path ?? 'schema';
  if (context.circularRefs) {
    return coreDereference(schema, context, strictCircularDereferenceOptions);
  }
  return coreDereference(
    schema,
    context,
    writesComponents(context) && !usesReusableSchemas(context)
      ? inlineDereferenceOptions
      : strictDereferenceOptions,
  );
};
