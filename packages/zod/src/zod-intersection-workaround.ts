/**
 * Zod merges the results of the two sides of an intersection with `mergeValues`,
 * which throws when they differ. They do when one side of an `allOf` turns a
 * string into a `Date` or a `Blob` and the other side keeps the string. See
 * https://github.com/colinhacks/zod/issues/1378 and
 * https://github.com/colinhacks/zod/issues/2293.
 *
 * So an `allOf` that decodes a value checks its input with a schema that decodes
 * nothing, the wire definition. Then each part parses the same input, and a
 * generated helper merges the results.
 *
 * Once Zod can merge such results, delete this file with what only it needs:
 * `splitDecodingAllOf`, `mergeOpenAllOf`, the `openObject` function, `DecodeStep`
 * and the `getDecodeAllOfHelper` calls of `@orval/mcp`.
 */
import type { DecodeStep, ZodVariantOption } from '@orval/core';

import { getZodTypeName } from './compatible-v4';
import {
  hasAnyFunction,
  isFunction,
  type ZodValidationSchemaDefinition,
} from './ir';
import {
  childDefinitions,
  type DecodeArgs,
  isUnionEntry,
  mapDefinitions,
  type NamedRefArgs,
  someEntry,
} from './json-input';

// The names of operations and models never start with `__`, and the file can hold
// both.
const DECODE_ALL_OF = '__orvalDecodeAllOf';
const DECODE_BLOB = '__orvalDecodeBlob';

/**
 * The function that decodes a string. In a part of a decoding `allOf`, a `Blob`
 * is decoded with a helper that also records its base64, as two `Blob`s cannot be
 * compared without reading them.
 */
export const renderDecode = (
  { type, transform }: DecodeArgs,
  isPart: boolean,
): string => {
  if (!transform) return `(value) => value as unknown as ${type}`;
  const isBlob = type !== 'Date' && type !== 'bigint';
  return isPart && isBlob ? DECODE_BLOB : transform;
};

/** The step for a circular ref in a part of a decoding `allOf`. */
export const toPartStep = ({ input, step }: NamedRefArgs) =>
  // JSON holds no `Blob`.
  step ?? (input?.jsonInput === 'json' ? undefined : 'part');

/** The function that decodes a checked value with each of the rendered `parts`. */
export const renderDecodeAllOf = (parts: readonly string[]): string =>
  `(value, ctx) => ${DECODE_ALL_OF}([${parts.join(', ')}], value, ctx)`;

/**
 * The code that the `allOf` schemas of an MCP tool input use, for the top of
 * the file that holds them. Empty when `implementation` does not use it.
 */
export const getDecodeAllOfHelper = (
  implementation: string,
  variant: ZodVariantOption,
): string => {
  if (!implementation.includes(`${DECODE_ALL_OF}(`)) return '';
  const isMini = variant === 'mini';
  const zodType = `zod.${getZodTypeName(variant)}`;
  const hasBlobs = implementation.includes(DECODE_BLOB);
  const hasBigInts = implementation.includes('=> BigInt(value)');
  const blobHelper = `// The base64 that each \`Blob\` in a part of an \`allOf\` comes from.
const __orvalBlobSources = new WeakMap<object, string>();

const __orvalGetBase64 = (value: unknown) =>
  typeof value === 'object' && value !== null
    ? __orvalBlobSources.get(value)
    : undefined;

const ${DECODE_BLOB} = (value: string) => {
  const blob = new globalThis.Blob([zod.util.base64ToUint8Array(value)]);
  __orvalBlobSources.set(blob, value);
  return blob;
};

`;

  return `${hasBlobs ? blobHelper : ''}type __OrvalAllOfOutput<Parts> = Parts extends [
  infer Part extends ${zodType},
  ...infer Rest,
]
  ? zod.infer<Part> & __OrvalAllOfOutput<Rest>
  : unknown;

// Lets each part of an \`allOf\` parse the same input and merges the results.
// An intersection throws when only one of its parts decodes a value.
const ${DECODE_ALL_OF} = <Parts extends ${zodType}[]>(
  parts: [...Parts],
  input: unknown,
  ctx: ${isMini ? '{ issues: unknown[] }' : 'zod.RefinementCtx'},
): __OrvalAllOfOutput<Parts> => {
  const addIssue = (message: string, path: PropertyKey[]) =>
    ${isMini ? "ctx.issues.push({ code: 'custom', message, path, input })" : "ctx.addIssue({ code: 'custom', message, path })"};
  const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' &&
    value !== null &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));

  const isDecoded = (value: unknown) =>
    value instanceof Date${
      hasBlobs ? ' || __orvalGetBase64(value) !== undefined' : ''
    }${hasBigInts ? " || typeof value === 'bigint'" : ''};
  const isDecodedFrom = (text: unknown, value: unknown) =>
    ${
      hasBigInts
        ? `(typeof value === 'bigint' &&
      (Number.isInteger(text) ||
        (typeof text === 'string' && /^-?\\d+$/.test(text))) &&
      BigInt(text as string | number) === value) ||
    `
        : ''
    }typeof text === 'string' &&
    ((value instanceof Date && value.getTime() === new Date(text).getTime())${
      hasBlobs ? ' || __orvalGetBase64(value) === text' : ''
    });
  const isSame = (left: unknown, right: unknown) =>
    Object.is(left, right) ||
    (left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime())${
        hasBlobs ? ' || isDecodedFrom(__orvalGetBase64(left), right)' : ''
      };

  // A value that one part decoded wins from the string that another part kept.
  const mergeDecoded = (
    input: any,
    left: unknown,
    right: unknown,
    path: PropertyKey[] = [],
  ): unknown => {
    if (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length
    ) {
      return left.map((item, index) =>
        mergeDecoded(input?.[index], item, right[index], [...path, index]),
      );
    }
    if (isPlainObject(left) && isPlainObject(right)) {
      const merged = new Map(Object.entries(left));
      for (const [key, value] of Object.entries(right)) {
        merged.set(
          key,
          merged.has(key)
            ? mergeDecoded(input?.[key], merged.get(key), value, [...path, key])
            : value,
        );
      }
      return Object.fromEntries(merged);
    }
    if (isSame(left, right)) return left;
    if (isDecodedFrom(left, right)) return right;
    if (isDecodedFrom(right, left)) return left;
    // Another string was decoded, from a key that gets the name of this one.
    if (left === input && !isDecoded(right)) return right;
    if (right === input && !isDecoded(left)) return left;
    addIssue('Intersection results could not be merged', path);
    return left;
  };

  const results = parts.map((part) => part.safeParse(input));
  if (results.some(({ success }) => !success)) {
    for (const { error } of results) {
      for (const { message, path } of error?.issues ?? []) {
        addIssue(message, path);
      }
    }
    return undefined as __OrvalAllOfOutput<Parts>;
  }
  return results
    .map(({ data }) => data as unknown)
    .reduce((left, right) =>
      mergeDecoded(input, left, right),
    ) as __OrvalAllOfOutput<Parts>;
};

`;
};

export const isWireStep = (step: DecodeStep | undefined): boolean =>
  step === 'wire' || step === 'openWire';

// Whether an exclusive union with this member is a plain one on the wire, where
// the member may accept values that it rejects. The decoding step checks it.
const isLooserOnWire = (definition: ZodValidationSchemaDefinition): boolean =>
  someEntry(
    definition,
    (entry) =>
      isFunction(entry, 'decode') ||
      isFunction(entry, 'codec') ||
      (isFunction(entry, 'refine') && Array.isArray(entry[1])) ||
      (isFunction(entry, 'namedRef') && !!entry[1].circularRef),
  );

interface WireOptions {
  strict: boolean;
  /** Whether the strict merge of these parts reads a default from them. */
  mergesDefaults: (parts: ZodValidationSchemaDefinition[]) => boolean;
  /** The definitions with an explicit `additionalProperties: false`. */
  closedDefinitions: WeakSet<ZodValidationSchemaDefinition>;
}

/**
 * The definition that checks a value and gives it back as it is: it decodes no
 * string, renames or drops no key and fills in no default. So each part of an
 * `allOf` can still parse the result itself. It leaves out what only a part can
 * check: refinements, which expect a decoded value, and codecs.
 */
export const toWireDefinition = (
  definition: ZodValidationSchemaDefinition,
  options: WireOptions,
  keepsDefault = false,
): ZodValidationSchemaDefinition => {
  const { strict, mergesDefaults, closedDefinitions } = options;
  const keepsKeys = hasAnyFunction(definition, ['passthrough', 'catchall']);
  const toWire = (item: ZodValidationSchemaDefinition) =>
    toWireDefinition(item, options);
  const wire: ZodValidationSchemaDefinition = {
    ...definition,
    functions: definition.functions.flatMap((entry): [string, unknown][] => {
      const [fn, args] = entry;
      switch (fn) {
        case 'decode':
        case 'transform':
        case 'renameKeys': {
          return [];
        }
        case 'refine': {
          return Array.isArray(args) ? [] : [entry];
        }
        case 'codec': {
          return [['unknown', undefined]];
        }
        case 'default':
        case 'prefault': {
          return keepsDefault
            ? [entry]
            : [
                ['optional', undefined],
                ['meta', { default: args }],
              ];
        }
        case 'namedRef': {
          if (!isFunction(entry, 'namedRef') || !entry[1].circularRef) {
            return [entry];
          }
          const ref = entry[1];
          const step = ref.step === 'open' ? 'openWire' : 'wire';
          return [[fn, { ...ref, step }]];
        }
        case 'allOf': {
          const parts = childDefinitions(entry);
          const keepsDefaults = strict && mergesDefaults(parts);
          return [
            [
              fn,
              parts.map((part) =>
                toWireDefinition(part, options, keepsDefaults),
              ),
            ],
          ];
        }
        case 'object':
        case 'strictObject':
        case 'openObject': {
          const [, properties] = mapDefinitions(entry, toWire);
          if (keepsKeys || (strict && !isFunction(entry, 'openObject'))) {
            return [['object', properties]];
          }
          // An `object` without properties still merges with other objects.
          return Object.keys(properties as object).length > 0
            ? [['looseObject', properties]]
            : [
                ['object', properties],
                [
                  'catchall',
                  { functions: [['unknown', undefined]], consts: [] },
                ],
              ];
        }
        case 'oneOf': {
          // An exclusive union would reject a value that only one member
          // accepts once it is decoded.
          const isExclusive = !childDefinitions(entry).some(isLooserOnWire);
          const [, members] = mapDefinitions(entry, toWire);
          return [[isExclusive ? fn : 'anyOf', members]];
        }
        default: {
          return [mapDefinitions(entry, toWire)];
        }
      }
    }),
  };
  if (closedDefinitions.has(definition)) closedDefinitions.add(wire);
  return wire;
};

/**
 * The definition without the closure of its objects, for one part of an `allOf`:
 * the wire definition already rejected the keys that no part knows. The members
 * of a union stay closed, as that can decide which one applies.
 */
export const toOpenDefinition = (
  definition: ZodValidationSchemaDefinition,
): ZodValidationSchemaDefinition => ({
  ...definition,
  functions: definition.functions
    .filter((entry) => !isFunction(entry, 'strict'))
    .map((entry): [string, unknown] => {
      const [fn] = entry;
      if (isUnionEntry(entry) && entry[1].length > 1) return entry;
      if (isFunction(entry, 'namedRef')) {
        return entry[1].circularRef
          ? [fn, { ...entry[1], step: 'open' }]
          : entry;
      }
      const [, opened] = mapDefinitions(entry, toOpenDefinition);
      return isFunction(entry, 'object') || isFunction(entry, 'strictObject')
        ? ['openObject', opened]
        : [fn, opened];
    }),
});
