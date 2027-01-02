import type {
  GeneratorMutator,
  OpenApiNonBooleanSchemaObject,
} from '@orval/core';

export interface ZodValidationSchemaDefinition {
  functions: [string, unknown][];
  consts: string[];
  /**
   * Decodes the JSON text of a query parameter before validating it, or only
   * when the text itself is not valid.
   */
  decodeJson?: 'always' | 'fallback';
  /**
   * Key schema of an `additionalProperties` record, rendered from a string
   * `propertyNames`.
   */
  propertyNames?: ZodValidationSchemaDefinition;
}

export const INT32_MIN = -2_147_483_648;

export const INT32_MAX = 2_147_483_647;

export interface DateTimeOptions {
  offset?: boolean;
  local?: boolean;
  precision?: number;
}

export interface TimeOptions {
  precision?: -1 | 0 | 1 | 2 | 3;
}

const COMPONENT_SCHEMAS_REF_PATTERN = /^#\/components\/schemas\/[^/]+$/;

export const isComponentSchemaRef = (ref: string): boolean =>
  COMPONENT_SCHEMAS_REF_PATTERN.test(ref);

// --- Discriminated unions -------------------------------------------------
//
// A `oneOf`/`anyOf` carrying an OpenAPI `discriminator` maps naturally onto
// `zod.discriminatedUnion(key, [...])`, which gives per-branch validation
// errors instead of the useless "no union member matched" that a plain
// `zod.union` produces. Orval shipped this once (PR #1907) but reverted it
// (PR #2118, issue #2085) because `zod.discriminatedUnion` only accepts
// *object* options: an inheritance branch (`allOf`) renders as a
// `zod.object().and(...)` intersection, which zod rejects at construction and
// crashes the generated module.
//
// The fix is to only emit a discriminated union when every branch can be
// rendered as a single `ZodObject`, and fall back to a plain union otherwise.
// The go/no-go decision is made here (against the resolved spec, where we have
// full type information); the render side just trusts the marker and forces
// `allOf` branches to merge into one object.
//
// The property name is smuggled through the definition's function name because
// the definition tuple only carries `[name, args]` (see PR #1907, which used
// the same approach).
const DISCRIMINATOR_MARK = '::discriminator::';

export const encodeDiscriminatorSeparator = (
  base: string,
  property: string,
): string => `${base}${DISCRIMINATOR_MARK}${property}`;

export const decodeDiscriminatorSeparator = (
  fn: string,
): { base: string; property: string } | null => {
  const index = fn.indexOf(DISCRIMINATOR_MARK);
  if (index === -1) return null;
  return {
    base: fn.slice(0, index),
    property: fn.slice(index + DISCRIMINATOR_MARK.length),
  };
};

// The `zod.never()` overrides for a member rewritten against its parent's
// sibling properties, keyed by the rewritten member. Kept out of the schema
// object itself: anything carried on the schema can also be written by the
// spec, and an override is spliced into the output as code. (#3780)
export const siblingPropertyOverrides = new WeakMap<
  OpenApiNonBooleanSchemaObject,
  Record<string, ZodValidationSchemaDefinition>
>();

// Object definitions whose source schema explicitly set
// `additionalProperties: false`, so `lossyAllOfMerge` can tell them apart from
// plain strict objects even inside nested unions.
export const explicitlyClosedDefinitions =
  new WeakSet<ZodValidationSchemaDefinition>();

// The value of an object default, keyed by its `default` or
// `prefault` entry, as the entry itself only holds rendered code.
export const objectDefaults = new WeakMap<
  [string, unknown],
  Record<string, unknown>
>();

// The `default` entries that Zod 3, which parses each default, has to set
// without `.default()`, see `isEndlessDefault`.
export const unparsedDefaults = new WeakSet<readonly [string, unknown]>();

/** An object key renamed by `override.namingConvention.properties`. */
export interface PropertyRename {
  /** The key as the spec (and the wire) spells it. */
  from: string;
  /** The key after applying the naming convention. */
  to: string;
  required: boolean;
}

/**
 * Runtime shape passed to the user-supplied `override.zod.params` function for
 * every emitted validator. Exported so consumers can type their function with
 * `import type { ZodParamsContext } from 'orval'` instead of hand-writing it.
 */
export interface ZodParamsContext {
  /** The OpenAPI `operationId`, or `''` for shared component schemas. */
  operationId: string;
  /** `'schema'` is used for shared component schemas with no owning operation. */
  location: 'param' | 'query' | 'header' | 'body' | 'response' | 'schema';
  /** Generated schema name, e.g. `CreateUserBody`, or the component name. */
  schemaName: string;
  /** Path to the current property within the schema. Only object property names are appended. */
  fieldPath: string[];
  /** The Zod method being emitted, e.g. `'string'`, `'min'`, `'email'`. */
  validator: string;
}

export interface ZodParamsInjection extends Pick<
  ZodParamsContext,
  'operationId' | 'location' | 'schemaName'
> {
  mutator: GeneratorMutator;
}

export interface ZodMetaArgs {
  id?: string;
  title?: string;
  description?: string;
  deprecated?: boolean;
  /** The code of the default. */
  default?: string;
}

// The generated clients send every value but a string as JSON.
export const DECODE_JSON = `(value) => {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }`;
