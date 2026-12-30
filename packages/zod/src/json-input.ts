/**
 * The input of an MCP tool is JSON, so its schemas decode a `Date` or `Blob` from
 * a string. See `ContextSpec.jsonInput`.
 */
import {
  type ContextSpec,
  type DecodeStep,
  FormDataArrayHandling,
  getGlobalTypeNames,
  isObject,
  type JsonInputContext,
  unique,
} from '@orval/core';

import type { ZodValidationSchemaDefinition } from '.';
import type { CircularRef } from './circular-refs';

/** The arguments of a `decode` function, which gives a string the type `type`. */
export interface DecodeArgs {
  type: string;
  /** Converts the string. Without it the value stays a string. */
  transform?: string;
}

/** The arguments of a `namedRef` function. */
export interface NamedRefArgs {
  name: string;
  sourceRef: string;
  circularRef?: CircularRef;
  /** Keys that a circular ref has to have on top of its own. */
  required?: string[];
  /** Set for a circular ref in the input of an MCP tool. */
  input?: JsonInputContext;
  step?: DecodeStep;
}

export const renderDecodeTransform = ({
  type,
  transform = `(value) => value as unknown as ${type}`,
}: DecodeArgs): string => transform;

/** Checks for a `Blob`, which a JSON input holds as base64. */
export const getBlobFunctions = (
  context: ContextSpec,
): ZodValidationSchemaDefinition['functions'] => {
  const { blob } = getGlobalTypeNames(context);
  if (!context.jsonInput) return [['instanceof', blob]];
  return [
    ['base64', undefined],
    [
      'decode',
      {
        type: blob,
        // The model of every client types a binary property of a JSON body as a
        // `Blob`, which is wrong: `JSON.stringify` writes a `Blob` as `{}`. So
        // the value stays the base64 string, cast to the type of the model.
        transform:
          context.jsonInput === 'part'
            ? `(value) => new ${blob}([zod.util.base64ToUint8Array(value)])`
            : undefined,
      } satisfies DecodeArgs,
    ],
  ];
};

const explodesParts = (context: ContextSpec): boolean =>
  context.output.override.formData.arrayHandling ===
  FormDataArrayHandling.EXPLODE;

/** The context for the values of an object. */
export const getPropertyContext = (context: ContextSpec): ContextSpec => {
  switch (context.jsonInput) {
    case 'form': {
      return { ...context, jsonInput: 'part' };
    }
    case 'part': {
      // An object is one part, sent as JSON, unless `explode` gives each of its
      // properties a part.
      return explodesParts(context)
        ? context
        : { ...context, jsonInput: 'json' };
    }
    default: {
      return context;
    }
  }
};

/**
 * The input of the component that a circular ref points to. With `explode` the
 * client gives the properties of a component a part each, until the component
 * repeats below itself: that one it sends as JSON.
 */
export const getComponentInput = (
  { ref, parents, property }: CircularRef,
  context: ContextSpec,
): JsonInputContext => {
  const { jsonInput, explodedRefs = [] } = context;
  if (jsonInput === 'json' || !explodesParts(context)) return { jsonInput };
  const above = [...explodedRefs, ...parents];
  if (property) return { jsonInput, explodedRefs: unique(above) };
  return above.includes(ref)
    ? { jsonInput: 'json' }
    : { jsonInput, explodedRefs: unique([...above, ref]) };
};

// A discriminated union has the property after the name of its keyword.
export const isUnionFunction = (fn: string): boolean =>
  fn.startsWith('oneOf') || fn.startsWith('anyOf');

export const isObjectFunction = (fn: string, args: unknown): boolean =>
  fn === 'object' ||
  fn === 'strictObject' ||
  fn === 'openObject' ||
  (fn === 'looseObject' && isObject(args) && Object.keys(args).length > 0);

const SINGLE_CHILD_FUNCTIONS = new Set([
  'array',
  'rest',
  'catchall',
  'additionalProperties',
]);

/** Applies `map` to each definition that a function holds. */
export const mapDefinitions = (
  [fn, args]: [string, unknown],
  map: (definition: ZodValidationSchemaDefinition) => unknown,
): [string, unknown] => {
  if (fn === 'allOf' || fn === 'tuple' || isUnionFunction(fn)) {
    const items = args as ZodValidationSchemaDefinition[];
    return [fn, items.map((item) => map(item))];
  }
  if (isObjectFunction(fn, args) || fn === 'looseObject') {
    const properties = Object.entries(
      (args ?? {}) as Record<string, ZodValidationSchemaDefinition>,
    );
    return [
      fn,
      Object.fromEntries(properties.map(([key, value]) => [key, map(value)])),
    ];
  }
  if (SINGLE_CHILD_FUNCTIONS.has(fn)) {
    return [fn, map(args as ZodValidationSchemaDefinition)];
  }
  return [fn, args];
};

/** The definitions that a function holds. */
export const childDefinitions = ([fn, args]: [
  string,
  unknown,
]): ZodValidationSchemaDefinition[] => {
  if (fn === 'allOf' || fn === 'tuple' || isUnionFunction(fn)) {
    return args as ZodValidationSchemaDefinition[];
  }
  if (isObjectFunction(fn, args)) {
    return Object.values(
      (args ?? {}) as Record<string, ZodValidationSchemaDefinition>,
    );
  }
  return SINGLE_CHILD_FUNCTIONS.has(fn)
    ? [args as ZodValidationSchemaDefinition]
    : [];
};

export const someEntry = (
  { functions }: ZodValidationSchemaDefinition,
  test: (entry: [string, unknown]) => boolean,
): boolean =>
  functions.some(
    (entry) =>
      test(entry) ||
      childDefinitions(entry).some((child) => someEntry(child, test)),
  );

export type GetCircularDefinition = NonNullable<
  ContextSpec['circularRefs']
>['getDefinition'];

const getDecodingComponent = (
  [fn, args]: [string, unknown],
  getDefinition: GetCircularDefinition,
): ZodValidationSchemaDefinition | undefined => {
  if (fn !== 'namedRef') return undefined;
  const { circularRef, input, step } = args as NamedRefArgs;
  return circularRef && getDefinition?.(circularRef, input, step);
};

/** Whether a definition holds a string that it converts. */
export const decodesInput = (
  definition: ZodValidationSchemaDefinition,
  getDefinition: GetCircularDefinition,
  // Also count a string that only gets another type.
  includeCasts = false,
  seen = new Set<ZodValidationSchemaDefinition>(),
): boolean =>
  someEntry(definition, (entry) => {
    if (entry[0] === 'decode') {
      return includeCasts || !!(entry[1] as DecodeArgs).transform;
    }
    const component = getDecodingComponent(entry, getDefinition);
    if (!component || seen.has(component)) return false;
    seen.add(component);
    return decodesInput(component, getDefinition, includeCasts, seen);
  });
