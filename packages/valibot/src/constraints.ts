import {
  assertSafeNumericConstraint,
  type ContextSpec,
  hasPackageVersionAtLeast,
  isOctetStreamContentType,
  jsStringLiteralEscape,
  type OpenApiNonBooleanSchemaObject,
} from '@orval/core';

import { warnOnce } from './logger';
import {
  type BaseSchema,
  type FlagActionKind,
  plainBase,
  type ValibotAction,
} from './nodes';

const FORMATS = new Map<string, FlagActionKind>([
  ['email', 'email'],
  ['uri', 'url'],
  ['uuid', 'uuid'],
  ['ipv4', 'ipv4'],
  ['ipv6', 'ipv6'],
  ['byte', 'base64'],
]);

export const INT32_MIN = -2_147_483_648;
export const INT32_MAX = 2_147_483_647;

// An explicit bound inside the `int32` range is kept; one outside it, or a
// missing one with no exclusive bound inside the range on that side, is the
// format's own limit.
const int32Bound = (
  declared: number | undefined,
  exclusive: number | undefined,
  limit: number,
  pick: (a: number, b: number) => number,
): number | undefined =>
  declared === undefined
    ? exclusive !== undefined && pick(exclusive, limit) === exclusive
      ? undefined
      : limit
    : pick(declared, limit);

export const numberActions = (
  schema: OpenApiNonBooleanSchemaObject,
  path?: string,
  int32 = false,
): ValibotAction[] => {
  // Declared bounds are checked before clamping, so a malformed one is
  // rejected instead of being coerced by `Math.max`/`Math.min`.
  if (int32) {
    for (const [value, label] of [
      [schema.minimum, 'minimum'],
      [schema.maximum, 'maximum'],
    ] as const) {
      if (value !== undefined) assertSafeNumericConstraint(value, label);
    }
  }
  const minimum = int32
    ? int32Bound(schema.minimum, schema.exclusiveMinimum, INT32_MIN, Math.max)
    : schema.minimum;
  const maximum = int32
    ? int32Bound(schema.maximum, schema.exclusiveMaximum, INT32_MAX, Math.min)
    : schema.maximum;
  const constraints = [
    ['minValue', minimum, 'minimum'],
    ['gtValue', schema.exclusiveMinimum, 'exclusiveMinimum'],
    ['maxValue', maximum, 'maximum'],
    ['ltValue', schema.exclusiveMaximum, 'exclusiveMaximum'],
    ['multipleOf', schema.multipleOf, 'multipleOf'],
  ] as const;
  return constraints.flatMap(([kind, value, label]): ValibotAction[] => {
    if (kind === 'multipleOf' && !Number.isInteger(value)) {
      // `v.multipleOf` uses `%`, which rejects valid decimals such as 19.99.
      if (value !== undefined) {
        assertSafeNumericConstraint(value, label);
        warnOnce(`Skipping non-integer multipleOf ${value}.`, path);
      }
      return [];
    }
    return value === undefined
      ? []
      : [{ kind, value: `${assertSafeNumericConstraint(value, label)}` }];
  });
};

// `v.minCodePoints`/`v.maxCodePoints` shipped in valibot 1.5.0. They are only
// emitted when every valibot the project can run has them, the installed
// version or the lower bound of the declared range; an undetectable version
// keeps the `v.check` that runs on every 1.x release.
export const supportsValibotCodePoints = (context: ContextSpec) =>
  hasPackageVersionAtLeast(context.output.packageJson, 'valibot', '1.5.0') ===
  true;

export const sizeActions = (
  kind: 'string' | 'array',
  schema: OpenApiNonBooleanSchemaObject,
  nativeCodePoints = false,
): ValibotAction[] => {
  const min = kind === 'array' ? schema.minItems : schema.minLength;
  const max = kind === 'array' ? schema.maxItems : schema.maxLength;
  const actions: ValibotAction[] = [];
  if (min !== undefined) {
    const value = `${assertSafeNumericConstraint(min, 'minLength/minItems')}`;
    // JSON Schema counts code points, `v.minLength` counts UTF-16 units. A
    // minimum of 0 or 1 reads the same in both.
    actions.push(
      kind === 'array' || Number(min) <= 1
        ? { kind: 'minLength', value }
        : { kind: 'minCodePoints', value, native: nativeCodePoints },
    );
  }
  if (max !== undefined) {
    const value = `${assertSafeNumericConstraint(max, 'maxLength/maxItems')}`;
    actions.push(
      kind === 'array'
        ? { kind: 'maxLength', value }
        : { kind: 'maxCodePoints', value, native: nativeCodePoints },
    );
  }
  return actions;
};

export const patternActions = (
  pattern: string,
  path?: string,
): ValibotAction[] => {
  // `\p{...}` only means a Unicode property with the `u` flag.
  const flags = /(^|[^\\])(?:\\\\)*\\[pPu]\{/.test(pattern) ? 'u' : '';
  // A pattern JavaScript cannot compile (`(?i)`, `\A`, ...) would throw
  // when the generated module loads, so it is skipped instead.
  try {
    new RegExp(pattern, flags);
    return [
      {
        kind: 'regex',
        pattern: `new RegExp('${jsStringLiteralEscape(pattern)}'${flags ? `, '${flags}'` : ''})`,
      },
    ];
  } catch {
    warnOnce(
      `Skipping pattern that is not a JavaScript RegExp: ${pattern}`,
      path,
    );
    return [];
  }
};

export const stringBase = (
  schema: OpenApiNonBooleanSchemaObject,
  urlEncoded = false,
): BaseSchema => {
  if (
    !urlEncoded &&
    (schema.format === 'binary' ||
      (isOctetStreamContentType(schema.contentMediaType) &&
        !schema.contentEncoding))
  ) {
    return plainBase({ kind: 'file' });
  }
  const actions: ValibotAction[] = [];
  if (schema.format === 'date') actions.push({ kind: 'isoDate' });
  if (schema.format === 'date-time') actions.push({ kind: 'isoTimestamp' });
  const format =
    FORMATS.get(schema.format ?? '') ??
    (schema.contentEncoding === 'base64' ? 'base64' : undefined);
  if (format) actions.push({ kind: format });
  return { schema: { kind: 'string' }, actions };
};
