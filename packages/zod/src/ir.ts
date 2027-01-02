import type {
  BoundRefinement,
  DecodeStep,
  GeneratorMutator,
  JsonInputContext,
  OpenApiNonBooleanSchemaObject,
} from '@orval/core';

import type { CircularRef } from './circular-refs';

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
const siblingPropertyOverrides = new WeakMap<
  OpenApiNonBooleanSchemaObject,
  Record<string, ZodValidationSchemaDefinition>
>();

export const getSiblingPropertyOverrides = (
  schema: OpenApiNonBooleanSchemaObject,
): Record<string, ZodValidationSchemaDefinition> | undefined =>
  siblingPropertyOverrides.get(schema);

export const setSiblingPropertyOverrides = (
  schema: OpenApiNonBooleanSchemaObject,
  overrides: Record<string, ZodValidationSchemaDefinition>,
): void => {
  siblingPropertyOverrides.set(schema, overrides);
};

// Object definitions whose source schema explicitly set
// `additionalProperties: false`, so `lossyAllOfMerge` can tell them apart from
// plain strict objects even inside nested unions.
const explicitlyClosedDefinitions =
  new WeakSet<ZodValidationSchemaDefinition>();

export const markExplicitlyClosed = (
  definition: ZodValidationSchemaDefinition,
): void => {
  explicitlyClosedDefinitions.add(definition);
};

export const isExplicitlyClosed = (
  definition: ZodValidationSchemaDefinition,
): boolean => explicitlyClosedDefinitions.has(definition);

// The value of an object default, keyed by its `default` or
// `prefault` entry, as the entry itself only holds rendered code.
const objectDefaults = new WeakMap<
  readonly [string, unknown],
  Record<string, unknown>
>();

// The `default` entries that Zod 3, which parses each default, has to set
// without `.default()`, see `isEndlessDefault`.
const unparsedDefaults = new WeakSet<readonly [string, unknown]>();

/** Records the object value of a default entry, which only holds code. */
export const setObjectDefault = (
  entry: readonly [string, unknown],
  value: Record<string, unknown>,
): void => {
  objectDefaults.set(entry, value);
};

export const getObjectDefault = (
  entry: readonly [string, unknown],
): Record<string, unknown> | undefined => objectDefaults.get(entry);

export const markUnparsedDefault = (
  entry: readonly [string, unknown],
): void => {
  unparsedDefaults.add(entry);
};

export const isUnparsedDefault = (entry: readonly [string, unknown]): boolean =>
  unparsedDefaults.has(entry);

/**
 * Copies an entry and everything recorded about it. Use it wherever an entry
 * is rebuilt, so the copy keeps its default value and its unparsed mark.
 */
export const copyEntry = (
  entry: readonly [string, unknown],
  next: [string, unknown],
): [string, unknown] => {
  const value = getObjectDefault(entry);
  if (value) setObjectDefault(next, value);
  if (isUnparsedDefault(entry)) markUnparsedDefault(next);
  return next;
};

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

/** The arguments of a `decode` function, which gives a string the type `type`. */
export interface DecodeArgs {
  type: string;
  /** Converts the string. Without it the value stays a string. */
  transform?: string;
  /** Checks the converted value. */
  check?: string;
}

/** The arguments of a `namedRef` function. */
export interface NamedRefArgs {
  name: string;
  sourceRef: string;
  circularRef?: CircularRef;
  /** Keys that a circular ref has to have on top of its own. */
  required?: string[];
  /** Whether the schema around the ref requires keys that it leaves optional. */
  lacksRequired?: boolean;
  /** Set for a circular ref in the input of an MCP tool. */
  input?: JsonInputContext;
  step?: DecodeStep;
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

/**
 * The arguments each function of a definition carries. A new function has to be
 * listed here, so that a misspelled name does not compile.
 *
 * `functions` stays `[string, unknown][]` for hand-written definitions, so the
 * accessors check the name and trust the producer for the type of its argument.
 * Behavior is defined for the entries that follow this map, and the spelling
 * guarantee applies to typed reads.
 */
export interface ZodFunctionArgs {
  // Functions that hold definitions. A discriminated union carries its property
  // in its name, see `encodeDiscriminatorSeparator`.
  allOf: ZodValidationSchemaDefinition[];
  anyOf: ZodValidationSchemaDefinition[];
  oneOf: ZodValidationSchemaDefinition[];
  tuple: ZodValidationSchemaDefinition[];
  [
    anyOf: `anyOf${typeof DISCRIMINATOR_MARK}${string}`
  ]: ZodValidationSchemaDefinition[];
  [
    oneOf: `oneOf${typeof DISCRIMINATOR_MARK}${string}`
  ]: ZodValidationSchemaDefinition[];
  additionalProperties: ZodValidationSchemaDefinition;
  array: ZodValidationSchemaDefinition;
  catchall: ZodValidationSchemaDefinition;
  rest: ZodValidationSchemaDefinition;
  // The properties by key. `object` and `strictObject` also name a schema type,
  // which is pushed without any when it declares no properties.
  looseObject: Record<string, ZodValidationSchemaDefinition>;
  object: Record<string, ZodValidationSchemaDefinition> | undefined;
  openObject: Record<string, ZodValidationSchemaDefinition>;
  strictObject: Record<string, ZodValidationSchemaDefinition> | undefined;
  // References, conversions and metadata.
  codec: string;
  componentBrand: string;
  decode: DecodeArgs;
  describe: string;
  meta: ZodMetaArgs;
  namedRef: NamedRefArgs;
  refine: BoundRefinement | BoundRefinement[];
  renameKeys: PropertyRename[];
  transform: string;
  // Rendered code, mostly the name of a constant.
  default: string;
  enum: string;
  enumObject: string;
  fileOrString: string;
  gt: string;
  instanceof: string;
  /** Only hand-written definitions use it. */
  length: string;
  lt: string;
  max: string;
  min: string;
  multipleOf: string;
  numberEnumObject: string;
  prefault: string;
  regex: string;
  stringFormat: [format: string, regexpName: string];
  /** A string is quoted code, any other value is itself. */
  literal: string | number | boolean | null;
  // Rendered options.
  datetime: string;
  ip: string;
  'iso.datetime': string;
  'iso.time': string;
  time: string;
  // Functions without arguments.
  any: undefined;
  base64: undefined;
  boolean: undefined;
  date: undefined;
  email: undefined;
  hostname: undefined;
  int: undefined;
  ipv4: undefined;
  ipv6: undefined;
  'iso.date': undefined;
  never: undefined;
  null: undefined;
  nullable: undefined;
  nullish: undefined;
  number: undefined;
  optional: undefined;
  passthrough: undefined;
  strict: undefined;
  string: undefined;
  undefined: undefined;
  unknown: undefined;
  url: undefined;
  uuid: undefined;
}

export type ZodFunctionName = keyof ZodFunctionArgs;

/** The names of the union functions, with or without a discriminator. */
export type ZodUnionFunctionName = Extract<
  ZodFunctionName,
  `anyOf${string}` | `oneOf${string}`
>;

/** The names of the functions that always have arguments. */
export type ZodFunctionNameWithArgs = {
  [Name in ZodFunctionName]: undefined extends ZodFunctionArgs[Name]
    ? never
    : Name;
}[ZodFunctionName];

/** A function and its arguments, one pair per name in `Name`. */
export type ZodFunctionEntry<Name extends ZodFunctionName = ZodFunctionName> =
  Name extends ZodFunctionName ? readonly [Name, ZodFunctionArgs[Name]] : never;

/**
 * Narrows an entry to the function `name`. `name` must be one literal name.
 * With a union of names, the false branch narrows too far. Use `isNamed` for a
 * name chosen at run time.
 */
export const isFunction = <Name extends ZodFunctionName>(
  entry: readonly [string, unknown],
  name: Name,
): entry is ZodFunctionEntry<Name> => entry[0] === name;

/**
 * Whether the first item of `entry` is `name`. For values that are not known to
 * be entries, so it narrows nothing.
 */
export const isNamed = (
  entry: readonly unknown[],
  name: ZodFunctionName,
): boolean => entry[0] === name;

/** Whether a definition contains any function in `names`. */
export const hasAnyFunction = (
  { functions }: Pick<ZodValidationSchemaDefinition, 'functions'>,
  names: readonly ZodFunctionName[],
): boolean => {
  const wanted: readonly string[] = names;
  return functions.some(([fn]) => wanted.includes(fn));
};

/** Whether the base function (`functions[0]`) is `name`. */
export const hasBaseFunction = (
  { functions }: Pick<ZodValidationSchemaDefinition, 'functions'>,
  name: ZodFunctionName,
): boolean => functions.at(0)?.[0] === name;

// The argument of `entry`, which the caller has matched by name. A generic name
// does not narrow the distributive `ZodFunctionEntry`, so this asserts it.
const argsOf = <Name extends ZodFunctionName>(
  entry: ZodFunctionEntry<Name> | undefined,
): ZodFunctionArgs[Name] | undefined =>
  entry?.[1] as ZodFunctionArgs[Name] | undefined;

/**
 * The arguments of the first `name` function of a definition. Only for functions
 * that always have arguments, so that `undefined` means there is no such
 * function.
 */
export const getFunctionArgs = <Name extends ZodFunctionNameWithArgs>(
  { functions }: Pick<ZodValidationSchemaDefinition, 'functions'>,
  name: Name,
): ZodFunctionArgs[Name] | undefined => {
  const match = functions.find((entry) => isFunction(entry, name));
  return argsOf<Name>(match);
};

/**
 * The arguments of the base function, when it is `name`. Use `hasBaseFunction`
 * for a function without arguments, such as `string` or `never`.
 */
export const getBaseArgs = <Name extends ZodFunctionNameWithArgs>(
  { functions }: Pick<ZodValidationSchemaDefinition, 'functions'>,
  name: Name,
): ZodFunctionArgs[Name] | undefined => {
  const base = functions.at(0);
  return argsOf<Name>(base && isFunction(base, name) ? base : undefined);
};
