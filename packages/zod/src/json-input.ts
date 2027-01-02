/**
 * The input of an MCP tool is JSON, so its schemas decode a `Date` or `Blob` from
 * a string, and a `bigint` from a string or a number. See
 * `ContextSpec.jsonInput`.
 */
import {
  type ContextSpec,
  type DecodeStep,
  FormDataArrayHandling,
  getGlobalTypeNames,
  isEffectivelyArraySchema,
  isEffectivelyObjectSchema,
  isJsonContainerSchema,
  isJsonMediaType,
  isObject,
  type JsonInputContext,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  resolveRef,
  unique,
  unwrapNullableSchema,
} from '@orval/core';

import {
  type CircularRef,
  getCircularRef,
  resolveCircularRef,
} from './circular-refs';
import {
  decodeDiscriminatorSeparator,
  isFunction,
  type ZodFunctionEntry,
  type ZodFunctionName,
  type ZodUnionFunctionName,
  type ZodValidationSchemaDefinition,
} from './ir';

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

const LIMIT_OPERATORS = new Map([
  ['min', '>='],
  ['gt', '>'],
  ['max', '<='],
  ['lt', '<'],
]);

/** A decimal such as 1.5 as 15 / 10, since a `bigint` has no fractions. */
const toFraction = (value: number) => {
  const [digits, exponent = '0'] = String(value).split('e');
  const [integer, fraction = ''] = digits.split('.');
  return {
    numerator: BigInt(integer + fraction),
    denominator: BigInt(10) ** BigInt(fraction.length - Number(exponent)),
  };
};

/**
 * Takes a `bigint` as a string of digits, which can hold any value, or as a
 * JSON number that `integer` checks. The string comes first, so that `coerce`
 * does not round it to a number.
 */
export const getBigIntFunctions = (
  integer: ZodValidationSchemaDefinition['functions'],
  multipleOf: number | undefined,
): ZodValidationSchemaDefinition['functions'] => {
  // `integer` only checks the limits of a number, so check the result too.
  const checks = integer.flatMap((entry) => {
    const [fn, limit] = entry;
    const operator = LIMIT_OPERATORS.get(fn);
    if (operator) return [`value ${operator} ${String(limit)}`];
    if (!isFunction(entry, 'multipleOf')) return [];
    if (multipleOf === undefined || Number.isInteger(multipleOf)) {
      return [`value % BigInt(${String(limit)}) === BigInt(0)`];
    }
    const { numerator, denominator } = toFraction(multipleOf);
    return [
      `(value * BigInt('${denominator}')) % BigInt('${numerator}') === BigInt(0)`,
    ];
  });
  return [
    [
      'anyOf',
      [
        {
          functions: [
            ['string', undefined],
            ['regex', String.raw`/^-?\d+$/`],
          ],
          consts: [],
        },
        { functions: integer, consts: [] },
      ],
    ],
    [
      'decode',
      {
        type: 'bigint',
        transform: '(value) => BigInt(value)',
        check:
          checks.length > 0 ? `(value) => ${checks.join(' && ')}` : undefined,
      } satisfies DecodeArgs,
    ],
  ];
};

const explodesParts = (context: ContextSpec): boolean =>
  context.output.override.formData.arrayHandling ===
  FormDataArrayHandling.EXPLODE;

type Schema = OpenApiSchemaObject | OpenApiReferenceObject;

/**
 * Puts the component in place of a circular ref, also in a composition. The
 * code of the client only knows a `$ref`.
 */
const inlineCircularRefs = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: readonly string[] = [],
): OpenApiSchemaObject => {
  if (!isObject(schema)) return schema;
  const circularRef = getCircularRef(schema);
  if (circularRef) {
    const { key } = circularRef;
    const target = seen.includes(key)
      ? undefined
      : resolveCircularRef(circularRef, context);
    return target
      ? inlineCircularRefs(target, context, [...seen, key])
      : schema;
  }
  const inlined = { ...schema };
  for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
    if (schema[key]) {
      inlined[key] = schema[key].map((member: OpenApiSchemaObject) =>
        inlineCircularRefs(member, context, seen),
      );
    }
  }
  return inlined;
};

/** The schema as the form-data code of the client sees it. */
const resolvePart = (schema: Schema, context: ContextSpec) => {
  const { schema: resolved } = resolveRef<OpenApiSchemaObject>(
    schema as OpenApiReferenceObject,
    context,
  );
  return unwrapNullableSchema(inlineCircularRefs(resolved, context), context);
};

/**
 * The context for a property of an object, or for the additional properties if
 * `property` is left out.
 */
export const getPropertyContext = (
  context: ContextSpec,
  property?: { key: string; schema: Schema },
): ContextSpec => {
  switch (context.jsonInput) {
    case 'form': {
      const contentType =
        property && context.formEncoding?.[property.key]?.contentType;
      const isJson =
        !!contentType &&
        isJsonMediaType(contentType) &&
        isJsonContainerSchema(resolvePart(property.schema, context), context);
      return { ...context, jsonInput: isJson ? 'json' : 'part' };
    }
    case 'part': {
      // An object is one part, sent as JSON, unless `explode` gives each of its
      // declared properties a part.
      return property && explodesParts(context)
        ? context
        : { ...context, jsonInput: 'json' };
    }
    default: {
      return context;
    }
  }
};

/**
 * The context for a value of an array. The client gives each value a part, which
 * is JSON for a nested array. It decides that for all values by the type of
 * `items`, so also for those of `prefixItems`. An array can also be the form
 * itself. Then an object is JSON too, as `explode` only splits properties.
 */
export const getItemContext = (
  context: ContextSpec,
  items: Schema | undefined,
  item = items,
): ContextSpec => {
  const isForm = context.jsonInput === 'form';
  if (!isForm && context.jsonInput !== 'part') return context;
  const isArray = (schema: Schema | undefined) =>
    isObject(schema) &&
    isEffectivelyArraySchema(resolvePart(schema, context), context);
  const isJsonObject =
    isObject(items) &&
    (isForm || !explodesParts(context)) &&
    isEffectivelyObjectSchema(resolvePart(items, context), context);
  const isJson = isJsonObject || isArray(items) || isArray(item);
  return { ...context, jsonInput: isJson ? 'json' : 'part' };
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
  const { jsonInput, explodedRefs = [], formEncoding } = context;
  const input: JsonInputContext = {
    jsonInput,
    ...(jsonInput === 'form' && formEncoding && { formEncoding }),
  };
  if (jsonInput === 'json' || !explodesParts(context)) return input;
  const above = [...explodedRefs, ...parents];
  if (property) return { ...input, explodedRefs: unique(above) };
  return above.includes(ref)
    ? { jsonInput: 'json' }
    : { ...input, explodedRefs: unique([...above, ref]) };
};

// A discriminated union has the property after the name of its keyword.
export const isUnionFunction = (fn: string): boolean =>
  fn.startsWith('oneOf') || fn.startsWith('anyOf');

/** Narrows an entry to a union: `anyOf` or `oneOf`, discriminated or not. */
export const isUnionEntry = (
  entry: readonly [string, unknown],
): entry is ZodFunctionEntry<ZodUnionFunctionName> => {
  const keyword = decodeDiscriminatorSeparator(entry[0])?.base ?? entry[0];
  return keyword === 'anyOf' || keyword === 'oneOf';
};

/**
 * Narrows an entry to an object. Unlike `isObjectFunction`, it counts a loose
 * object without properties.
 */
export const isAnyObjectEntry = (
  entry: readonly [string, unknown],
): entry is ZodFunctionEntry<
  'looseObject' | 'object' | 'openObject' | 'strictObject'
> =>
  isFunction(entry, 'object') ||
  isFunction(entry, 'strictObject') ||
  isFunction(entry, 'openObject') ||
  isFunction(entry, 'looseObject');

/** The members of a definition whose base function is a union, else none. */
export const getUnionMembers = ({
  functions,
}: Pick<
  ZodValidationSchemaDefinition,
  'functions'
>): ZodValidationSchemaDefinition[] => {
  const base = functions.at(0);
  return base && isUnionEntry(base) ? base[1] : [];
};

/**
 * The properties of an object entry. Undefined for any other entry, and for an
 * object that is pushed without properties.
 */
export const getObjectProperties = (
  entry: readonly [string, unknown],
): Record<string, ZodValidationSchemaDefinition> | undefined =>
  isAnyObjectEntry(entry) ? entry[1] : undefined;

export const isObjectFunction = (fn: string, args: unknown): boolean =>
  fn === ('object' satisfies ZodFunctionName) ||
  fn === ('strictObject' satisfies ZodFunctionName) ||
  fn === ('openObject' satisfies ZodFunctionName) ||
  (fn === ('looseObject' satisfies ZodFunctionName) &&
    isObject(args) &&
    Object.keys(args).length > 0);

/** Narrows an entry to a function that holds one definition. */
const isSingleChildEntry = (
  entry: readonly [string, unknown],
): entry is ZodFunctionEntry<
  'additionalProperties' | 'array' | 'catchall' | 'rest'
> =>
  isFunction(entry, 'array') ||
  isFunction(entry, 'rest') ||
  isFunction(entry, 'catchall') ||
  isFunction(entry, 'additionalProperties');

/** Applies `map` to each definition that a function holds. */
export const mapDefinitions = (
  entry: [string, unknown],
  map: (definition: ZodValidationSchemaDefinition) => unknown,
): [string, unknown] => {
  const [fn, args] = entry;
  if (
    isFunction(entry, 'allOf') ||
    isFunction(entry, 'tuple') ||
    isUnionEntry(entry)
  ) {
    return [fn, entry[1].map((item) => map(item))];
  }
  if (isAnyObjectEntry(entry)) {
    const properties = Object.entries(entry[1] ?? {});
    return [
      fn,
      Object.fromEntries(properties.map(([key, value]) => [key, map(value)])),
    ];
  }
  if (isSingleChildEntry(entry)) {
    const child = map(entry[1]);
    if (isFunction(entry, 'additionalProperties') && entry[1].propertyNames) {
      return [
        fn,
        {
          ...(child as ZodValidationSchemaDefinition),
          propertyNames: map(entry[1].propertyNames),
        },
      ];
    }
    return [fn, child];
  }
  return [fn, args];
};

/** The definitions that a function holds. */
export const childDefinitions = (
  entry: [string, unknown],
): ZodValidationSchemaDefinition[] => {
  if (
    isFunction(entry, 'allOf') ||
    isFunction(entry, 'tuple') ||
    isUnionEntry(entry)
  ) {
    return entry[1];
  }
  if (isAnyObjectEntry(entry)) {
    return Object.values(entry[1] ?? {});
  }
  if (isSingleChildEntry(entry)) {
    const child = entry[1];
    return isFunction(entry, 'additionalProperties') && child.propertyNames
      ? [child, child.propertyNames]
      : [child];
  }
  return [];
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
  entry: [string, unknown],
  getDefinition: GetCircularDefinition,
): ZodValidationSchemaDefinition | undefined => {
  if (!isFunction(entry, 'namedRef')) return undefined;
  const { circularRef, input, step } = entry[1];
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
    if (isFunction(entry, 'decode')) {
      return includeCasts || !!entry[1].transform;
    }
    const component = getDecodingComponent(entry, getDefinition);
    if (!component || seen.has(component)) return false;
    seen.add(component);
    return decodesInput(component, getDefinition, includeCasts, seen);
  });
