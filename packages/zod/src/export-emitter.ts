import { type ZodVariantOption, type ZodVersionOption } from '@orval/core';
import type { BoundRefinement } from '@orval/core';

import {
  serializeCallable,
  serializeCallableParts,
} from './callable-serializer';
import { getZodTypeName } from './compatible-v4';

/** Marks a call as side-effect-free for bundlers' tree-shaking passes. */
export const PURE_COMMENT = '/*#__PURE__*/ ';

/**
 * A dotted path of JavaScript identifiers — the only shape a Zod method name
 * may take. The dots are for zod v4's namespaced constructors (`iso.datetime`,
 * `iso.date`), which the emitters reach through this same path.
 */
const ZOD_METHOD_NAME_PATTERN = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/**
 * Refuses a Zod method name that is not a plain (optionally dotted) identifier.
 *
 * Method names are interpolated unquoted into generated source (`zod.<fn>()`,
 * `.<fn>(...)`), so anything else there is executable code rather than a call.
 * Every name reaching an emitter is generator-chosen, so this only fires when a
 * spec-derived string has leaked into a code position — which is exactly how a
 * schema's scalar `type` became import-time RCE.
 *
 * Called at each interpolation site rather than once up front: a definition
 * tuple's name is not always a method name. The discriminator path smuggles
 * `oneOf::discriminator::<property>` through the same field, and the branches
 * that consume those decode them instead of emitting them.
 *
 * @see GHSA-v263-cp2v-vrrx
 */
export const assertZodMethodName = (fn: string): void => {
  if (ZOD_METHOD_NAME_PATTERN.test(fn)) return;

  throw new Error(
    `orval: refusing to generate a Zod schema with "${fn}" as a method name — it is not a plain identifier. This value would otherwise be emitted verbatim into generated source.`,
  );
};

/** Renders a Zod Mini functional call, e.g. `zod.minLength(1)`, with the pure-call comment. */
export const zodMiniCall = (fn: string, args = '') => {
  assertZodMethodName(fn);
  return `${PURE_COMMENT}zod.${fn}(${args})`;
};

/**
 * Descriptor for one generated Zod `export const` block. Everything on this
 * type is already resolved by the caller (a chosen export name, a rendered
 * zod expression) so this module can stay a pure string renderer: no
 * `ContextSpec`, no OpenAPI, testable with plain objects.
 *
 * What this module does NOT own, and callers must resolve first:
 * - name allocation (collision handling needs ref context)
 * - the recursive TS type body (`recursivePin.tsBody`) — produced by the
 *   caller's own model generator
 * - hoisted consts (`…Default`, `…RegExp0`, …) — callers prepend these
 *   themselves as pre-rendered strings
 */
export interface ZodExportBlock {
  /** Already-allocated export name. */
  name: string;
  /** Already-rendered zod expression, the RHS of the `export const`. */
  expression: string;
  /** 'classic' zod calls vs the Zod Mini functional API. */
  variant: ZodVariantOption;
  /**
   * Append a `.brand(...)` call to the wrapper (never to the `Item` schema).
   * `isZodV4` selects the v4 vs v3 brand call syntax and is required here so
   * a caller can't opt into branding without also saying which syntax it
   * wants — omit the whole field at call sites that never brand (e.g.
   * companion-type or recursive-pin blocks).
   */
  brand?: { isZodV4: boolean };
  /** Emit `zod.input`/`zod.output` companion type aliases. */
  companionTypes?: boolean;
  /** Split into an `<name>Item` schema plus a bounded array wrapper. */
  arrayItem?: { rules?: { min?: number; max?: number } };
  /**
   * Pin a recursive schema to hand-written TS types instead of inferring them.
   * `input` is the type `parse` takes. Without it Zod 4 falls back to `unknown`
   * and Zod 3 to the output type.
   */
  recursivePin?: {
    tsBody: string;
    input?: { name: string; tsBody: string; isZodV4: boolean };
    /** Assert the type, for a schema that `loosensRequiredKeys` applies to. */
    needsAssertion?: boolean;
  };
}

const renderArrayWithBounds = (
  itemName: string,
  variant: ZodVariantOption,
  rules: { min?: number; max?: number } | undefined,
) => {
  if (variant === 'mini') {
    const checks = [
      ...(rules?.min ? [zodMiniCall('minLength', `${rules.min}`)] : []),
      ...(rules?.max ? [zodMiniCall('maxLength', `${rules.max}`)] : []),
    ];
    return `${zodMiniCall('array', itemName)}${checks
      .map((check) => `.check(${check})`)
      .join('')}`;
  }

  return `zod.array(${itemName})${rules?.min ? `.min(${rules.min})` : ''}${
    rules?.max ? `.max(${rules.max})` : ''
  }`;
};

/**
 * The `.brand(...)` call that brands a schema with `name`, in the zod v4
 * (`.brand("X")`) or v3 (`.brand<"X">()`) syntax.
 */
export const renderZodBrand = (name: string, isZodV4: boolean) =>
  isZodV4 ? `.brand("${name}")` : `.brand<"${name}">()`;

const renderBrand = (block: ZodExportBlock) =>
  block.brand ? renderZodBrand(block.name, block.brand.isZodV4) : '';

/**
 * Renders one generated Zod export block: the `export const`, its optional
 * `Item` split, brand, and either `zod.input`/`zod.output` companion types
 * or a recursive `zod.ZodType<X>` pin. See {@link ZodExportBlock} for what
 * this deliberately leaves to the caller.
 */
export const renderZodExport = (block: ZodExportBlock): string => {
  if (block.recursivePin) {
    const typeName = getZodTypeName(block.variant);
    const { tsBody, input, needsAssertion } = block.recursivePin;
    const typeArgs = [
      block.name,
      // Zod 3 has the definition between the output and the input.
      ...(input && !input.isZodV4 ? ['zod.ZodTypeDef'] : []),
      ...(input ? [input.name] : []),
    ].join(', ');
    const type = `zod.${typeName}<${typeArgs}>`;
    const assertion = needsAssertion ? ` as ${type}` : '';
    return (
      `export type ${block.name} = ${tsBody};\n\n` +
      (input ? `export type ${input.name} = ${input.tsBody};\n\n` : '') +
      `export const ${block.name}: ${type} = ${block.expression}${assertion};\n\n` +
      `export type ${block.name}Output = zod.output<typeof ${block.name}>;`
    );
  }

  const companionLines = (name: string) =>
    `export type ${name} = zod.input<typeof ${name}>;\n` +
    `export type ${name}Output = zod.output<typeof ${name}>;`;

  if (block.arrayItem) {
    const itemName = `${block.name}Item`;
    const itemConst = `export const ${itemName} = ${block.expression}`;
    const wrapperConst = `export const ${block.name} = ${renderArrayWithBounds(
      itemName,
      block.variant,
      block.arrayItem.rules,
    )}${renderBrand(block)}`;

    if (!block.companionTypes) {
      return `${itemConst}\n${wrapperConst}`;
    }

    // Item and wrapper are independently type-inferable `export const`s, so
    // each gets its own companion pair (matching the schema-file convention),
    // separated by a blank line the way two unrelated export blocks are.
    return (
      `${itemConst}\n\n${companionLines(itemName)}\n\n` +
      `${wrapperConst}\n\n${companionLines(block.name)}`
    );
  }

  const constLine = `export const ${block.name} = ${block.expression}${renderBrand(block)}`;

  if (!block.companionTypes) {
    return constLine;
  }

  return `${constLine}\n\n${companionLines(block.name)}`;
};

const isBoundRefinement = (value: unknown): value is BoundRefinement => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  if (!('callable' in value) || typeof value.callable !== 'function') {
    return false;
  }

  if (!('bindings' in value)) {
    return false;
  }

  if ('message' in value) return false;
  if ('options' in value && value.options !== undefined) {
    const options = value.options;
    if (
      typeof options !== 'string' &&
      typeof options !== 'function' &&
      (typeof options !== 'object' ||
        options === null ||
        Array.isArray(options))
    )
      return false;
  }

  return (
    value.bindings === null ||
    (typeof value.bindings === 'object' && !Array.isArray(value.bindings))
  );
};

function assertBoundRefinements(
  value: unknown,
): asserts value is BoundRefinement | BoundRefinement[] {
  const valid = Array.isArray(value)
    ? value.every(isBoundRefinement)
    : isBoundRefinement(value);

  if (!valid) {
    throw new TypeError(
      'schemaExtension must return refinement descriptors ' +
        'with a callable function and bindings object or null',
    );
  }
}

/**
 * Serialize extension predicates into Zod refinements. Classic Zod uses
 * `.refine(predicate)`; Zod Mini uses `.check(zod.refine(predicate))`.
 * Supply `{ callable, options, bindings }` to customize the entire second
 * argument; option callbacks can share the callable's bound lexical scope.
 */
export const renderZodRefine = (
  validators: unknown,
  variant: ZodVariantOption = 'classic',
  version: ZodVersionOption = 'auto',
  expression?: string,
): string => {
  assertBoundRefinements(validators);

  const refinements = Array.isArray(validators) ? validators : [validators];

  let result = expression ?? '';

  for (const refinement of refinements) {
    if (version === 4 && typeof refinement.options === 'function') {
      throw new TypeError(
        'Zod 4 does not support a function as the second refine argument',
      );
    }

    // Keep the public suffix-only renderer compatible with existing callers.
    // When given an expression, however, scope bindings around the *entire*
    // refinement call, not the callbacks. Zod can then contextually type both
    // the predicate and any option callbacks, without OpenAPI type hints.
    if (expression === undefined) {
      const args = serializeCallable(refinement);
      result +=
        variant === 'mini'
          ? `.check(${zodMiniCall('refine', args)})`
          : `.refine(${args})`;
      continue;
    }

    const { predicate, options, declarations } =
      serializeCallableParts(refinement);
    const args = options === undefined ? predicate : `${predicate}, ${options}`;
    const suffix =
      variant === 'mini'
        ? `.check(${zodMiniCall('refine', args)})`
        : `.refine(${args})`;
    const refinedExpression = `${result}${suffix}`;
    result =
      declarations.length === 0
        ? refinedExpression
        : `(() => {\n${declarations.join('\n')}\n  return ${refinedExpression};\n})()`;
  }

  return result;
};

export const appendZodRefinements = (
  expression: string,
  functions: ReadonlyArray<readonly [string, unknown]>,
  variant: ZodVariantOption = 'classic',
  version: ZodVersionOption = 'auto',
): string => {
  let result = expression;

  for (const [name, args] of functions) {
    if (name === 'refine') {
      result = renderZodRefine(args, variant, version, result);
    }
  }

  return result;
};
