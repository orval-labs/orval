/* oxlint-disable unicorn/no-array-reduce */

import {
  type ContextSpec,
  type DecodeStep,
  type GeneratorImport,
  type GeneratorMutator,
  isBoolean,
  isNumber,
  isObject,
  isString,
  jsStringEscape,
  jsStringLiteralEscape,
  stringify,
  type ZodCoerceType,
  type ZodVariantOption,
} from '@orval/core';

import {
  ANNOTATION_FUNCTIONS,
  distributeOverUnion,
  flattenAllOf,
  hasRenamedKeys,
  isAbsorbedOpenPart,
  isNullablePart,
  isPlainObjectPart,
  lossyAllOfMerge,
  mergeAllOfDefaults,
  mergeAllOfObjectParts,
  mergeOpenAllOf,
  renderKeyCheck,
  splitFunctionsAtNullable,
} from './all-of';
import { getRefinementImports } from './callable-serializer';
import { getObjectFunctionName } from './compatible-v4';
import { renderZod3UnparsedDefault } from './defaults';
import {
  appendZodRefinements,
  assertZodMethodName,
  renderZodBrand,
  renderZodRefine,
  zodMiniCall,
} from './export-emitter';
import {
  DECODE_JSON,
  decodeDiscriminatorSeparator,
  explicitlyClosedDefinitions,
  getBaseArgs,
  hasAnyFunction,
  hasBaseFunction,
  isFunction,
  type PropertyRename,
  unparsedDefaults,
  type ZodFunctionName,
  type ZodMetaArgs,
  type ZodParamsContext,
  type ZodParamsInjection,
  type ZodUnionFunctionName,
  type ZodValidationSchemaDefinition,
} from './ir';
import {
  decodesInput,
  isAnyObjectEntry,
  isUnionEntry,
  type NamedRefArgs,
} from './json-input';
import {
  COERCIBLE_TYPES,
  mergePropertyRenames,
  renderRenameTransform,
  zodMiniCoerceCall,
} from './schema-helpers';
import { reportUnsupported } from './unsupported';
import {
  isWireStep,
  renderDecode,
  renderDecodeAllOf,
  toOpenDefinition,
  toPartStep,
  toWireDefinition,
} from './zod-intersection-workaround';

const PARAMS_MODIFIER_VALIDATORS = new Set([
  'optional',
  'nullable',
  'nullish',
  'default',
  'prefault',
  'describe',
  'refine',
  'transform',
  // Nullary / degenerate validators — either no params arg accepted in zod v3
  // (e.g. .unknown(), .any(), .never(), .null(), .undefined(), .void()) or no
  // meaningful error to attach (unknown/any accept everything).
  'unknown',
  'any',
  'never',
  'null',
  'undefined',
  'void',
]);

// Validators whose single argument is already a params-shaped options object
// (e.g. `z.iso.datetime({ offset, precision })`). For these, the injected
// params must merge into the existing object rather than be appended as a
// second argument.
const PARAMS_MERGE_INTO_OPTIONS_VALIDATORS = new Set([
  'datetime',
  'time',
  'iso.datetime',
  'iso.time',
  // Zod v3 `.ip({ version })`
  'ip',
]);

// The functions that a component brand goes before.
const BRAND_WRAPPER_FUNCTIONS = new Set<string>([
  'nullable',
  'nullish',
  'optional',
  'meta',
  'describe',
] satisfies ZodFunctionName[]);

// The object literal for a `.meta(...)` call, built explicitly rather than via
// `stringify` so the strings are JS-escaped and the key order is stable: id,
// title, description, deprecated. Every key is optional. A schema name (`id`)
// is only available for top-level component schemas, while a `oneOf` const
// branch carries member metadata and no name. Returns undefined when nothing
// is left to emit, so the caller can skip the call entirely.
const buildMetaArgs = (args: ZodMetaArgs): string | undefined => {
  const parts: string[] = [];
  if (args.id !== undefined) {
    parts.push(`id: '${jsStringLiteralEscape(args.id)}'`);
  }
  if (args.title !== undefined) {
    parts.push(`title: '${jsStringLiteralEscape(args.title)}'`);
  }
  if (args.description !== undefined) {
    parts.push(`description: '${jsStringLiteralEscape(args.description)}'`);
  }
  if (args.deprecated) {
    parts.push('deprecated: true');
  }
  if (args.default !== undefined) {
    parts.push(`default: ${args.default}`);
  }
  return parts.length > 0 ? `{ ${parts.join(', ')} }` : undefined;
};

/**
 * Collect imports referenced by refinements anywhere in this schema tree.
 * Keep the result separate from `consts`, since imports belong in the module's
 * import section and must be deduplicated across schemas in the same file.
 */
const collectRefinementImports = (
  definition: ZodValidationSchemaDefinition,
): GeneratorImport[] => {
  const imports: GeneratorImport[] = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      const entry = value as [string, unknown];
      if (
        value.length === 2 &&
        isFunction(entry, 'refine') &&
        Array.isArray(entry[1])
      ) {
        for (const refinement of entry[1]) {
          imports.push(...getRefinementImports(refinement));
        }
        return;
      }
      for (const item of value) visit(item);
      return;
    }

    for (const item of Object.values(value)) visit(item);
  };
  visit(definition);
  return imports;
};

/** Merge by local identifier and reject imports that would create invalid JS. */
export const mergeRefinementImports = (
  imports: readonly GeneratorImport[],
): GeneratorImport[] => {
  const byLocal = new Map<string, GeneratorImport>();
  for (const item of imports) {
    const local = item.alias ?? item.name;
    const previous = byLocal.get(local);
    if (previous) {
      if (
        previous.importPath !== item.importPath ||
        previous.name !== item.name ||
        previous.default !== item.default ||
        previous.namespaceImport !== item.namespaceImport
      ) {
        throw new TypeError(`Conflicting callable imports for ${local}`);
      }
      continue;
    }
    byLocal.set(local, item);
  }
  return [...byLocal.values()];
};

export const parseZodValidationSchemaDefinition = (
  input: ZodValidationSchemaDefinition,
  context: ContextSpec,
  coerceTypes: boolean | ZodCoerceType[] = false,
  strict: boolean,
  isZodV4: boolean,
  preprocess?: GeneratorMutator,
  paramsInjection?: ZodParamsInjection,
  variant: ZodVariantOption = 'classic',
  exactOptional = false,
  // Whether the installed Zod has `zod.xor` (`supportsZodXor`). Resolved once
  // by the caller next to `isZodV4` rather than per parse.
  hasZodXor = false,
  componentBrand?: string,
  step?: DecodeStep,
): {
  zod: string;
  consts: string;
  usedRefs: Set<string>;
  imports: GeneratorImport[];
} => {
  if (input.functions.length === 0) {
    return { zod: '', consts: '', usedRefs: new Set(), imports: [] };
  }

  if (componentBrand) {
    const functions = [...input.functions];
    const wrapperIndex = functions.findIndex(([fn]) =>
      BRAND_WRAPPER_FUNCTIONS.has(fn),
    );
    functions.splice(wrapperIndex < 0 ? functions.length : wrapperIndex, 0, [
      'componentBrand',
      componentBrand,
    ]);
    input = { ...input, functions };
  }

  let consts = '';
  // Shorter tuple alternatives reuse validators from the same prefix.
  const appendedConsts = new Set<string>();
  const usedRefs = new Set<string>();
  // Whether the current schema is a part that `splitDecodingAllOf` made.
  let isPart = step === 'open' || step === 'part';
  const renderNamedRef = (ref: NamedRefArgs) => {
    const { name, circularRef, required = [], input } = ref;
    const render = context.circularRefs?.render;
    if (render && circularRef) {
      const step = isPart ? toPartStep(ref) : ref.step;
      return render(circularRef, required, input, step);
    }
    usedRefs.add(name);
    return `__REF_${name}__`;
  };
  const imports = mergeRefinementImports(collectRefinementImports(input));

  // Deduplicated per declaration, as merged `allOf` parts and their combined
  // default list the same constants in different groups.
  const appendConsts = (declarations: readonly string[]) => {
    const fresh = declarations.filter((declaration) => {
      if (declaration.trim() === '') return true;
      if (appendedConsts.has(declaration)) return false;
      appendedConsts.add(declaration);
      return true;
    });
    if (fresh.every((declaration) => declaration.trim() === '')) return;
    const chunk = fresh.join('\n');

    if (
      consts.length > 0 &&
      !consts.endsWith('\n') &&
      !chunk.startsWith('\n')
    ) {
      consts += '\n';
    }

    consts += chunk;
  };

  const formatFunctionArgs = (value: unknown): string => {
    if (value === undefined) return '';
    if (value === null) return 'null';
    if (isString(value)) return value;
    if (Array.isArray(value)) {
      return value.map((item) => formatFunctionArgs(item)).join(', ');
    }
    if (isObject(value)) {
      return stringify(value) ?? '';
    }
    if (isNumber(value) || isBoolean(value)) return `${value}`;
    return '';
  };

  const buildParamsArg = (
    fn: string,
    fieldPath: readonly string[],
  ): string | undefined => {
    if (!paramsInjection) return undefined;
    if (PARAMS_MODIFIER_VALIDATORS.has(fn)) return undefined;
    const ctx: ZodParamsContext = {
      operationId: paramsInjection.operationId,
      location: paramsInjection.location,
      schemaName: paramsInjection.schemaName,
      fieldPath: [...fieldPath],
      validator: fn,
    };
    return `${paramsInjection.mutator.name}(${JSON.stringify(ctx)})`;
  };

  const shouldCoerce = (fn: string) =>
    coerceTypes &&
    (Array.isArray(coerceTypes)
      ? coerceTypes.includes(fn as ZodCoerceType)
      : COERCIBLE_TYPES.has(fn));
  // `date` also names Zod 3's `zod.string().date()` check, which follows the
  // string it validates; only a `zod.date()` schema coerces.
  const coercesType = (fn: string, isBase: boolean) =>
    !!shouldCoerce(fn) &&
    (fn !== ('date' satisfies ZodFunctionName) || isZodV4 || isBase);

  // `oneOf` is an exclusive union, but `zod.xor` is opt-in: non-strict object
  // branches strip unknown keys, so a subtype payload also matches its
  // supertype (`oneOf: [Pet, Dog]`) and would start failing validation.
  // `zod.xor` only exists from Zod 4.2 (`hasZodXor`).
  const useXor =
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    !!context.output?.override?.zod?.generateXor && isZodV4 && hasZodXor;

  // Coercion can make distinct branches overlap (`"42"` passes both
  // `zod.string()` and `zod.coerce.number()`), so a `oneOf` with a coerced
  // validator anywhere in a branch keeps a plain union. Mirrors the coercion
  // checks of both emitters below. A `namedRef` component is rendered
  // elsewhere, so it counts as coerced whenever coercion is enabled.
  const isCoercedFn = (fn: string): boolean =>
    fn === ('namedRef' satisfies ZodFunctionName)
      ? !!coerceTypes && (!Array.isArray(coerceTypes) || coerceTypes.length > 0)
      : fn === ('int' satisfies ZodFunctionName)
        ? !!shouldCoerce('number')
        : !!shouldCoerce(fn);
  const containsCoercion = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(containsCoercion);
    if (!isObject(value)) return false;
    if (Array.isArray(value.functions)) {
      return (value.functions as [string, unknown][]).some(
        ([fn, args]) => isCoercedFn(fn) || containsCoercion(args),
      );
    }
    return Object.values(value).some(containsCoercion);
  };
  const unionFn = (
    fn: ZodUnionFunctionName,
    members: ZodValidationSchemaDefinition[],
    fieldPath: readonly string[],
  ) => {
    if (fn !== 'oneOf' || !useXor) return 'union';
    const isCoerced = containsCoercion(members);
    if (
      !isCoerced &&
      !members.some((member) => decodesInput(member, getDefinition, true))
    ) {
      return 'xor';
    }
    reportUnsupported(
      context,
      `\`oneOf\` with a ${isCoerced ? 'coerced' : 'decoded string'} alternative is validated like \`anyOf\`, so a value that matches several alternatives is accepted.`,
      fieldPath.length > 0 ? fieldPath.join(' > ') : 'the schema root',
    );
    return 'union';
  };

  const getDefinition = context.circularRefs?.getDefinition;
  const toWire = (definition: ZodValidationSchemaDefinition) =>
    toWireDefinition(definition, {
      strict,
      mergesDefaults: (parts) => !!mergeAllOfDefaults(parts),
      closedDefinitions: explicitlyClosedDefinitions,
    });
  // Merges an intersection that decodes a value into one object, or splits it
  // into its checks and the function that decodes the result, see `jsonInput`.
  const splitDecodingAllOf = (
    allOfArgs: ZodValidationSchemaDefinition[],
    fieldPath: readonly string[],
  ) => {
    const allOf: ZodValidationSchemaDefinition = {
      functions: [['allOf', allOfArgs]],
      consts: [],
    };
    if (allOfArgs.length < 2 || !decodesInput(allOf, getDefinition)) return;
    const merged = strict ? undefined : mergeOpenAllOf(allOfArgs);
    if (merged) {
      appendConsts(merged.consts);
      return { definition: merged };
    }
    let parts = allOfArgs;
    if (strict) {
      // Strict mode merges the objects of an `allOf`, see below.
      const flat = flattenAllOf(allOfArgs);
      const objectParts = flat.filter(isPlainObjectPart);
      if (objectParts.length > 1) {
        parts = [
          { functions: [['allOf', objectParts]], consts: [] },
          ...flat.filter((part) => !isPlainObjectPart(part)),
        ];
      }
      parts = parts.map(toOpenDefinition);
    }
    const isNested = isPart;
    isPart = true;
    const rendered = parts.map((part) => {
      appendConsts(part.consts);
      if (variant === 'mini') return renderMiniDefinition(part, fieldPath).expr;
      const value = parsePropertyChain(part.functions, fieldPath);
      return `${value.startsWith('.') ? 'zod' : ''}${value}`;
    });
    isPart = isNested;
    return {
      definition: toWire(allOf),
      transform: renderDecodeAllOf(rendered),
    };
  };

  const buildCombinedArgs = (
    fn: string,
    args: unknown,
    fieldPath: readonly string[],
  ) => {
    const formattedArgs = formatFunctionArgs(args);
    const paramsArg = buildParamsArg(fn, fieldPath);
    if (
      paramsArg &&
      formattedArgs &&
      PARAMS_MERGE_INTO_OPTIONS_VALIDATORS.has(fn)
    ) {
      return `{ ...${formattedArgs}, ...${paramsArg} }`;
    }
    if (paramsArg) {
      return formattedArgs ? `${formattedArgs}, ${paramsArg}` : paramsArg;
    }
    return formattedArgs;
  };

  type MiniRendered = { expr: string; kind?: string };

  const renameMiniKeys = (
    value: MiniRendered,
    renames: PropertyRename[],
  ): MiniRendered =>
    renames.length === 0
      ? value
      : {
          expr: zodMiniCall(
            'pipe',
            `${value.expr}, ${zodMiniCall('transform', renderRenameTransform(renames))}`,
          ),
          kind: 'pipe',
        };

  const renderMiniDefinition = (
    definition: ZodValidationSchemaDefinition,
    fieldPath: readonly string[] = [],
  ): MiniRendered => {
    let current: MiniRendered | undefined;

    const requireCurrent = (fn: string) => {
      if (!current) {
        throw new Error(`Cannot render zod mini ${fn} without a base schema`);
      }
      return current;
    };

    const renderObject = (
      objectArgs: Record<string, ZodValidationSchemaDefinition>,
      objectType: string,
    ): MiniRendered => ({
      kind: 'object',
      expr: `${zodMiniCall(
        objectType,
        `{
${Object.entries(objectArgs)
  .map(([key, schema]) => {
    const rendered = renderMiniDefinition(schema, [...fieldPath, key]);
    appendConsts(schema.consts);
    const coerceArrays =
      Array.isArray(coerceTypes) &&
      coerceTypes.includes('array' as ZodCoerceType);
    let expr = rendered.expr;
    if (coerceArrays && hasAnyFunction(schema, ['array'])) {
      expr = zodMiniCall(
        'pipe',
        `${zodMiniCall('transform', '(value) => value === undefined || Array.isArray(value) ? value : [value]')}, ${expr}`,
      );
    }
    if (schema.decodeJson) {
      // A bare transform makes the key required.
      const decoded = zodMiniCall(
        'pipe',
        `${zodMiniCall('optional', zodMiniCall('transform', DECODE_JSON))}, ${expr}`,
      );
      expr =
        schema.decodeJson === 'fallback'
          ? zodMiniCall('union', `[${expr}, ${decoded}]`)
          : decoded;
    }
    return `  ${JSON.stringify(key)}: ${expr}`;
  })
  .join(',\n')}
}`,
      )}`,
    });

    // Merge an `allOf` of object schemas into one set of properties, or null
    // when a part isn't a plain object. Mirrors `mergeAllOfObjectsClassic`.
    const mergeAllOfObjectsMini = (
      allOfArgs: ZodValidationSchemaDefinition[],
      nullableOverride?: boolean,
      allowOpenParts = false,
    ): MiniRendered | null => {
      const allNullable =
        nullableOverride ??
        (allOfArgs.length > 0 && allOfArgs.every(isNullablePart));
      const defaultEntry = mergeAllOfDefaults(allOfArgs);
      const parts = flattenAllOf(allOfArgs);
      const merged = mergeAllOfObjectParts(
        parts,
        allNullable,
        defaultEntry,
        allowOpenParts,
      );
      if (!merged) return null;

      for (const partSchema of parts) {
        if (partSchema.consts.length > 0) {
          appendConsts(partSchema.consts);
        }
      }
      if (defaultEntry) {
        appendConsts(defaultEntry.consts);
      }
      const {
        properties: mergedProperties,
        additional,
        closed,
        explicitlyClosed,
        nullable: mergedNullable,
        keySchemas,
      } = merged;
      let rendered: MiniRendered;
      if (additional === 'any') {
        rendered = renderObject(mergedProperties, 'looseObject');
      } else if (additional) {
        const catchallValue = renderMiniDefinition(additional, fieldPath);
        appendConsts(additional.consts);
        rendered = {
          kind: 'object',
          expr: zodMiniCall(
            'catchall',
            `${renderObject(mergedProperties, 'object').expr}, ${catchallValue.expr}`,
          ),
        };
      } else {
        rendered = renderObject(
          mergedProperties,
          getObjectFunctionName(true, (strict || explicitlyClosed) && closed),
        );
      }
      const splitParts = parts.map((part) => {
        const { before, after } = splitFunctionsAtNullable(part.functions);
        const renameIdx = before.findIndex((entry) =>
          isFunction(entry, 'renameKeys'),
        );
        return {
          beforeRename: renameIdx === -1 ? before : before.slice(0, renameIdx),
          afterRename: renameIdx === -1 ? [] : before.slice(renameIdx + 1),
          after,
        };
      });
      for (const { beforeRename } of splitParts) {
        rendered = {
          ...rendered,
          expr: appendZodRefinements(
            rendered.expr,
            beforeRename,
            variant,
            isZodV4 ? 4 : 3,
          ),
        };
      }
      for (const keySchema of keySchemas) {
        appendConsts(keySchema.consts);
        const key = renderMiniDefinition(keySchema, fieldPath).expr;
        rendered = {
          kind: 'intersection',
          expr: zodMiniCall(
            'intersection',
            `${rendered.expr}, ${renderKeyCheck(key, variant, additional ? undefined : Object.keys(mergedProperties))}`,
          ),
        };
      }
      rendered = renameMiniKeys(
        rendered,
        mergePropertyRenames(parts, Object.keys(mergedProperties)),
      );
      for (const { afterRename } of splitParts) {
        rendered = {
          ...rendered,
          expr: appendZodRefinements(
            rendered.expr,
            afterRename,
            variant,
            isZodV4 ? 4 : 3,
          ),
        };
      }
      if (mergedNullable) {
        rendered = {
          ...rendered,
          expr: zodMiniCall('nullable', rendered.expr),
        };
      }
      for (const { after } of splitParts) {
        rendered = {
          ...rendered,
          expr: appendZodRefinements(
            rendered.expr,
            after,
            variant,
            isZodV4 ? 4 : 3,
          ),
        };
      }
      if (defaultEntry) {
        rendered = {
          ...rendered,
          expr: zodMiniCall(
            defaultEntry.fn === 'default' ? '_default' : defaultEntry.fn,
            `${rendered.expr}, ${defaultEntry.expr}`,
          ),
        };
      }
      return rendered;
    };

    // Render a single discriminated-union branch as a `ZodObject` (see
    // `renderDiscriminatedUnionMember` for the classic-variant counterpart).
    const renderDiscriminatedUnionMemberMini = (
      member: ZodValidationSchemaDefinition,
    ): string => {
      const allOfArgs = getBaseArgs(member, 'allOf');
      if (allOfArgs) {
        const merged = mergeAllOfObjectsMini(allOfArgs);
        if (merged !== null) {
          let result = appendZodRefinements(
            merged.expr,
            member.functions,
            variant,
            isZodV4 ? 4 : 3,
          );
          for (const entry of member.functions) {
            if (isFunction(entry, 'describe')) {
              const [fn, fnArgs] = entry;
              const combinedArgs = buildCombinedArgs(fn, fnArgs, fieldPath);
              result = `${result}.check(${zodMiniCall(fn, combinedArgs)})`;
            } else if (isFunction(entry, 'meta')) {
              const metaArgs = buildMetaArgs(entry[1]);
              if (metaArgs) {
                result = `${result}.check(${zodMiniCall(entry[0], metaArgs)})`;
              }
            }
          }
          return result;
        }
      }
      appendConsts(member.consts);
      return renderMiniDefinition(member, fieldPath).expr;
    };

    for (let index = 0; index < definition.functions.length; index++) {
      const entry = definition.functions[index];
      const [fn, args = ''] = entry;

      if (isFunction(entry, 'componentBrand')) {
        current = {
          expr: (current?.expr ?? '') + renderZodBrand(entry[1], isZodV4),
        };
        continue;
      }

      if (isFunction(entry, 'namedRef')) {
        current = { expr: renderNamedRef(entry[1]), kind: 'ref' };
        continue;
      }

      if (isFunction(entry, 'fileOrString')) {
        current = {
          expr: zodMiniCall(
            'union',
            `[${zodMiniCall('instanceof', entry[1])}, ${zodMiniCall('string')}]`,
          ),
          kind: 'union',
        };
        continue;
      }

      if (
        isFunction(entry, 'enumObject') ||
        isFunction(entry, 'numberEnumObject')
      ) {
        // Mini's `_enum` has no `const` type parameter, so an object literal
        // would widen to `Record<string, string | number>` and the generated
        // schema would lose its member literal types. Classic v3 already
        // appends `as const` for the same reason; mirror it here.
        current = {
          expr: zodMiniCall('enum', `${String(args)} as const`),
          kind: 'enum',
        };
        continue;
      }

      if (isFunction(entry, 'allOf')) {
        const allOfArgs = entry[1];
        const flatParts = flattenAllOf(allOfArgs);
        const hasOpenPart = flatParts.some(
          (part) =>
            isAbsorbedOpenPart(part) ||
            hasBaseFunction(part, 'looseObject') ||
            hasAnyFunction(part, ['passthrough']),
        );
        const renameMerge =
          hasRenamedKeys(flatParts) &&
          (strict || (hasOpenPart && !lossyAllOfMerge(flatParts, false, true)));
        const merged =
          strict || renameMerge
            ? mergeAllOfObjectsMini(allOfArgs, undefined, renameMerge)
            : null;

        if (merged !== null) {
          current = merged;
          continue;
        }

        const distributed = strict
          ? distributeOverUnion(allOfArgs, isZodV4)
          : null;
        if (distributed) {
          appendConsts(distributed.consts);
          current = renderMiniDefinition(distributed, fieldPath);
          continue;
        }

        const split = splitDecodingAllOf(allOfArgs, fieldPath);
        if (split) {
          current = renderMiniDefinition(split.definition, fieldPath);
          if (split.transform) {
            current = {
              expr: zodMiniCall(
                'pipe',
                `${current.expr}, ${zodMiniCall('transform', split.transform)}`,
              ),
              kind: 'pipe',
            };
          }
          continue;
        }

        if (strict) {
          const allNullable =
            allOfArgs.length > 0 && allOfArgs.every(isNullablePart);
          const flat = flattenAllOf(allOfArgs);
          const objectParts = flat.filter(isPlainObjectPart);
          if (objectParts.length >= 2) {
            const mergedObjects = mergeAllOfObjectsMini(
              objectParts,
              allNullable || objectParts.every(isNullablePart),
            );
            if (mergedObjects !== null) {
              let emittedMerged = false;
              const renderedParts: string[] = [];
              for (const part of flat) {
                if (isPlainObjectPart(part)) {
                  if (!emittedMerged) {
                    renderedParts.push(mergedObjects.expr);
                    emittedMerged = true;
                  }
                  continue;
                }
                appendConsts(part.consts);
                renderedParts.push(renderMiniDefinition(part, fieldPath).expr);
              }
              current = {
                expr: renderedParts.reduce((acc, value) =>
                  acc ? zodMiniCall('intersection', `${acc}, ${value}`) : value,
                ),
                kind: 'intersection',
              };
              continue;
            }
          }
        }

        const rendered = allOfArgs.map((partSchema) => {
          appendConsts(partSchema.consts);
          return renderMiniDefinition(partSchema, fieldPath).expr;
        });
        if (rendered.length === 0) {
          current = { expr: '' };
          continue;
        }
        current = {
          expr: rendered.reduce((acc, value) =>
            acc ? zodMiniCall('intersection', `${acc}, ${value}`) : value,
          ),
          kind: 'intersection',
        };
        continue;
      }

      const discriminator = decodeDiscriminatorSeparator(fn);
      if (isUnionEntry(entry)) {
        const unionArgs = entry[1];
        if (unionArgs.length === 1) {
          appendConsts(unionArgs[0].consts);
          current = renderMiniDefinition(unionArgs[0], fieldPath);
          continue;
        }
        if (discriminator) {
          current = {
            expr: zodMiniCall(
              'discriminatedUnion',
              `'${jsStringEscape(discriminator.property)}', [${unionArgs
                .map((arg) => renderDiscriminatedUnionMemberMini(arg))
                .join(',')}]`,
            ),
            kind: 'union',
          };
          continue;
        }
        current = {
          expr: zodMiniCall(
            unionFn(entry[0], unionArgs, fieldPath),
            `[${unionArgs
              .map((arg) => {
                appendConsts(arg.consts);
                return renderMiniDefinition(arg, fieldPath).expr;
              })
              .join(',')}]`,
          ),
          kind: 'union',
        };
        continue;
      }

      if (isFunction(entry, 'additionalProperties')) {
        const additionalPropertiesArgs = entry[1];
        let keyExpr = zodMiniCall('string');
        if (additionalPropertiesArgs.propertyNames) {
          const key = renderMiniDefinition(
            additionalPropertiesArgs.propertyNames,
            fieldPath,
          );
          appendConsts(additionalPropertiesArgs.propertyNames.consts);
          keyExpr = key.expr;
        }
        const rendered = renderMiniDefinition(
          additionalPropertiesArgs,
          fieldPath,
        );
        if (Array.isArray(additionalPropertiesArgs.consts)) {
          appendConsts(additionalPropertiesArgs.consts);
        }
        current = {
          expr: zodMiniCall('record', `${keyExpr}, ${rendered.expr}`),
          kind: 'object',
        };
        continue;
      }

      if (isAnyObjectEntry(entry)) {
        const objectType = isFunction(entry, 'looseObject')
          ? 'looseObject'
          : getObjectFunctionName(
              true,
              strict && !isFunction(entry, 'openObject'),
            );
        current = renderObject(entry[1] ?? {}, objectType);
        continue;
      }

      if (isFunction(entry, 'passthrough') || isFunction(entry, 'strict')) {
        continue;
      }

      if (isFunction(entry, 'catchall')) {
        const catchallArgs = entry[1];
        const rendered = renderMiniDefinition(catchallArgs, fieldPath);
        if (Array.isArray(catchallArgs.consts)) {
          appendConsts(catchallArgs.consts);
        }
        current = {
          expr: zodMiniCall(
            'catchall',
            `${requireCurrent(fn).expr}, ${rendered.expr}`,
          ),
          kind: 'object',
        };
        continue;
      }

      if (isFunction(entry, 'renameKeys')) {
        current = renameMiniKeys(requireCurrent(fn), entry[1]);
        continue;
      }

      if (isFunction(entry, 'refine')) {
        const value = requireCurrent(fn);
        current = {
          ...value,
          expr: renderZodRefine(args, variant, isZodV4 ? 4 : 3, value.expr),
        };
        continue;
      }

      if (isFunction(entry, 'array')) {
        const arrayArgs = entry[1];
        const rendered = renderMiniDefinition(arrayArgs, fieldPath);
        if (isString(arrayArgs.consts)) {
          appendConsts([arrayArgs.consts]);
        } else if (Array.isArray(arrayArgs.consts)) {
          appendConsts(arrayArgs.consts);
        }
        current = { expr: zodMiniCall('array', rendered.expr), kind: 'array' };
        continue;
      }

      if (isFunction(entry, 'tuple')) {
        const tupleItems = entry[1]
          .map((x) => {
            const rendered = renderMiniDefinition(x, fieldPath);
            appendConsts(x.consts);
            return rendered.expr;
          })
          .join(',\n');
        const next = definition.functions[index + 1];
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        if (next && isFunction(next, 'rest')) {
          const restDefinition = next[1];
          const rest = renderMiniDefinition(restDefinition, fieldPath).expr;
          appendConsts(restDefinition.consts);
          current = {
            expr: zodMiniCall('tuple', `[${tupleItems}], ${rest}`),
            kind: 'tuple',
          };
          index++;
        } else {
          current = {
            expr: zodMiniCall('tuple', `[${tupleItems}]`),
            kind: 'tuple',
          };
        }
        continue;
      }

      if (isFunction(entry, 'codec')) {
        current = { expr: entry[1], kind: fn };
        continue;
      }

      if (isFunction(entry, 'decode')) {
        const transform = renderDecode(entry[1], isPart);
        const { check } = entry[1];
        const pipe = zodMiniCall(
          'pipe',
          `${requireCurrent(fn).expr}, ${zodMiniCall('transform', transform)}`,
        );
        current = {
          expr: check ? `${pipe}.check(${zodMiniCall('refine', check)})` : pipe,
          kind: 'pipe',
        };
        continue;
      }

      const combinedArgs = buildCombinedArgs(fn, args, fieldPath);

      if (isFunction(entry, 'transform')) {
        const value = requireCurrent(fn);
        current = {
          expr: zodMiniCall(
            'pipe',
            `${value.expr}, ${zodMiniCall(fn, combinedArgs)}`,
          ),
          kind: 'pipe',
        };
        continue;
      }

      if (isFunction(entry, 'int') && shouldCoerce('number')) {
        const numberArgs = buildCombinedArgs('number', undefined, fieldPath);
        current = {
          expr: zodMiniCall(
            'pipe',
            `${zodMiniCoerceCall('number', numberArgs)}, ${zodMiniCall('int', combinedArgs)}`,
          ),
          kind: 'number',
        };
        continue;
      }

      if (
        isFunction(entry, 'optional') ||
        isFunction(entry, 'nullable') ||
        isFunction(entry, 'nullish')
      ) {
        const value = requireCurrent(fn);
        const exact = exactOptional && isZodV4;
        if (exact && isFunction(entry, 'nullish')) {
          current = {
            expr: zodMiniCall(
              'exactOptional',
              zodMiniCall('nullable', value.expr),
            ),
            kind: value.kind,
          };
          continue;
        }
        const miniFn =
          exact && isFunction(entry, 'optional') ? 'exactOptional' : fn;
        current = { expr: zodMiniCall(miniFn, value.expr), kind: value.kind };
        continue;
      }

      if (isFunction(entry, 'default') || isFunction(entry, 'prefault')) {
        const value = requireCurrent(fn);
        current = {
          expr: zodMiniCall(
            isFunction(entry, 'default') ? '_default' : fn,
            `${value.expr}, ${combinedArgs}`,
          ),
          kind: value.kind,
        };
        continue;
      }

      // Mini has no `.meta()` method, so registry metadata rides in as a
      // check. The argument goes through the same builder as the classic path,
      // so both variants emit the same keys in the same order.
      if (isFunction(entry, 'meta')) {
        const value = requireCurrent(fn);
        const metaArgs = buildMetaArgs(entry[1]);
        if (metaArgs) {
          current = {
            expr: `${value.expr}.check(${zodMiniCall(fn, metaArgs)})`,
            kind: value.kind,
          };
        }
        continue;
      }

      if (isFunction(entry, 'describe')) {
        const value = requireCurrent(fn);
        current = {
          expr: `${value.expr}.check(${zodMiniCall(fn, combinedArgs)})`,
          kind: value.kind,
        };
        continue;
      }

      if (
        isFunction(entry, 'min') ||
        isFunction(entry, 'max') ||
        isFunction(entry, 'gt') ||
        isFunction(entry, 'lt') ||
        isFunction(entry, 'multipleOf') ||
        isFunction(entry, 'regex') ||
        isFunction(entry, 'length')
      ) {
        const value = requireCurrent(fn);
        const checkName = isFunction(entry, 'min')
          ? value.kind === 'number'
            ? 'gte'
            : 'minLength'
          : isFunction(entry, 'max')
            ? value.kind === 'number'
              ? 'lte'
              : 'maxLength'
            : fn;
        current = {
          expr: `${value.expr}.check(${zodMiniCall(checkName, combinedArgs)})`,
          kind: value.kind,
        };
        continue;
      }

      if (coercesType(fn, current === undefined)) {
        current = {
          expr: zodMiniCoerceCall(fn, combinedArgs),
          kind: fn,
        };
        continue;
      }

      current = {
        expr: zodMiniCall(fn, combinedArgs),
        kind: isFunction(entry, 'int')
          ? 'number'
          : isFunction(entry, 'enum') ||
              isFunction(entry, 'literal') ||
              isFunction(entry, 'stringFormat')
            ? 'string'
            : fn.split('.')[0],
      };
    }

    return current ?? { expr: '' };
  };

  // Merge an `allOf` of object schemas into a single `zod.object({...})`.
  // Returns null when a part isn't a plain object (so the caller can fall back
  // to `.and()`). Used both for strict-mode object merging and to turn an
  // inheritance branch of a discriminated union into a valid object option.
  function mergeAllOfObjectsClassic(
    allOfArgs: ZodValidationSchemaDefinition[],
    fieldPath: readonly string[],
    nullableOverride?: boolean,
    allowOpenParts = false,
  ): string | null {
    // Zod v3 renders a strict object as `object(...).strict()`, so the object
    // constructor is still the first function of each part.
    const allNullable =
      nullableOverride ??
      (allOfArgs.length > 0 && allOfArgs.every(isNullablePart));
    const defaultEntry = mergeAllOfDefaults(allOfArgs);
    const parts = flattenAllOf(allOfArgs);
    const merged = mergeAllOfObjectParts(
      parts,
      allNullable,
      defaultEntry,
      allowOpenParts,
    );
    if (!merged) return null;

    for (const partSchema of parts) {
      appendConsts(partSchema.consts);
    }
    if (defaultEntry) {
      appendConsts(defaultEntry.consts);
    }

    const {
      properties: mergedProperties,
      additional,
      closed,
      explicitlyClosed,
      nullable: mergedNullable,
      keySchemas,
    } = merged;
    const objectType =
      additional === 'any' && isZodV4
        ? 'looseObject'
        : additional
          ? 'object'
          : getObjectFunctionName(
              isZodV4,
              (strict || explicitlyClosed) && closed,
            );
    const coerceArrays =
      Array.isArray(coerceTypes) &&
      coerceTypes.includes('array' as ZodCoerceType);
    const mergedObjectString = `zod.${objectType}({
${Object.entries(mergedProperties)
  .map(([key, schema]) => {
    const value = parsePropertyChain(schema.functions, [...fieldPath, key]);
    appendConsts(schema.consts);
    let fieldZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
    if (coerceArrays && hasAnyFunction(schema, ['array'])) {
      fieldZod = `zod.preprocess((value) => value === undefined || Array.isArray(value) ? value : [value], ${fieldZod})`;
    }
    if (schema.decodeJson) {
      const decoded = `zod.preprocess(${DECODE_JSON}, ${fieldZod})`;
      fieldZod =
        schema.decodeJson === 'fallback'
          ? `zod.union([${fieldZod}, ${decoded}])`
          : decoded;
    }
    return `  ${JSON.stringify(key)}: ${fieldZod}`;
  })
  .join(',\n')}
})`;

    // Open objects keep undeclared keys; otherwise apply strict only once for
    // Zod v3 (v4 uses strictObject above).
    let objectString = mergedObjectString;
    if (additional === 'any') {
      if (!isZodV4) objectString += '.passthrough()';
    } else if (additional) {
      objectString += parseProperty(['catchall', additional], fieldPath);
    } else if ((strict || explicitlyClosed) && !isZodV4) {
      objectString += '.strict()';
    }
    const splitParts = parts.map((part) => {
      const { before, after } = splitFunctionsAtNullable(part.functions);
      const renameIdx = before.findIndex((entry) =>
        isFunction(entry, 'renameKeys'),
      );
      return {
        beforeRename: renameIdx === -1 ? before : before.slice(0, renameIdx),
        afterRename: renameIdx === -1 ? [] : before.slice(renameIdx + 1),
        after,
      };
    });
    for (const { beforeRename } of splitParts) {
      objectString = appendZodRefinements(
        objectString,
        beforeRename,
        variant,
        isZodV4 ? 4 : 3,
      );
    }
    for (const keySchema of keySchemas) {
      appendConsts(keySchema.consts);
      const key = parsePropertyChain(keySchema.functions, fieldPath);
      objectString += `.and(${renderKeyCheck(
        `${key.startsWith('.') ? 'zod' : ''}${key}`,
        variant,
        additional ? undefined : Object.keys(mergedProperties),
      )})`;
    }
    const renames = mergePropertyRenames(parts, Object.keys(mergedProperties));
    if (renames.length > 0) {
      objectString += `.transform(${renderRenameTransform(renames)})`;
    }
    for (const { afterRename } of splitParts) {
      objectString = appendZodRefinements(
        objectString,
        afterRename,
        variant,
        isZodV4 ? 4 : 3,
      );
    }
    if (mergedNullable) {
      objectString += '.nullable()';
    }
    for (const { after } of splitParts) {
      objectString = appendZodRefinements(
        objectString,
        after,
        variant,
        isZodV4 ? 4 : 3,
      );
    }
    if (defaultEntry) {
      objectString += defaultEntry.isUnparsed
        ? renderZod3UnparsedDefault(defaultEntry.expr)
        : `.${defaultEntry.fn}(${defaultEntry.expr})`;
    }
    return objectString;
  }

  // Render a single discriminated-union branch as a `ZodObject`. `allOf`
  // (inheritance) branches are merged into one object; every other branch is a
  // plain object or a `$ref` identifier and renders as-is. Generation only
  // marks the union as discriminated when all branches satisfy this, so the
  // fallback here should not trigger in practice.
  const renderDiscriminatedUnionMember = (
    member: ZodValidationSchemaDefinition,
    fieldPath: readonly string[],
  ): string => {
    const allOfArgs = getBaseArgs(member, 'allOf');
    if (allOfArgs) {
      const merged = mergeAllOfObjectsClassic(allOfArgs, fieldPath);
      if (merged !== null) {
        let result = appendZodRefinements(
          merged,
          member.functions,
          variant,
          isZodV4 ? 4 : 3,
        );
        for (const entry of member.functions) {
          if (ANNOTATION_FUNCTIONS.has(entry[0])) {
            result += parseProperty(entry, fieldPath);
          }
        }
        return result;
      }
    }
    appendConsts(member.consts);
    const value = parsePropertyChain(member.functions, fieldPath);
    return `${value.startsWith('.') ? 'zod' : ''}${value}`;
  };

  const parseProperty = (
    property: readonly [string, unknown],
    fieldPath: readonly string[] = [],
    isBase = false,
  ): string => {
    const [fn, args = ''] = property;

    if (unparsedDefaults.has(property)) {
      return renderZod3UnparsedDefault(args as string);
    }

    if (isFunction(property, 'componentBrand')) {
      return renderZodBrand(property[1], isZodV4);
    }

    if (isFunction(property, 'namedRef')) {
      return renderNamedRef(property[1]);
    }

    if (
      isFunction(property, 'enumObject') ||
      isFunction(property, 'numberEnumObject')
    ) {
      const enumObjectImplementation = property[1];
      return isZodV4
        ? `.enum(${enumObjectImplementation})`
        : `.nativeEnum(${enumObjectImplementation} as const)`;
    }

    // `.meta({ id?, title?, description?, deprecated? })`, registry metadata
    // for zod v4. `id` names a top-level component schema; a `oneOf` const
    // branch has no name and carries only member metadata.
    if (isFunction(property, 'meta')) {
      const metaArgs = buildMetaArgs(property[1]);
      return metaArgs ? `.meta(${metaArgs})` : '';
    }

    if (isFunction(property, 'refine')) {
      // Refinements need the complete schema expression for contextual typing.
      // They are handled by parsePropertyChain, never as detached suffixes.
      throw new TypeError('Cannot render refinement without its schema');
    }

    // formatType codec: emit bare reference instead of zod.xxx() chain
    if (isFunction(property, 'codec')) {
      return property[1];
    }

    // File | string for text contentMediaType/encoding (user can pass string, runtime wraps in Blob)
    if (isFunction(property, 'fileOrString')) {
      return `zod.instanceof(${property[1]}).or(zod.string())`;
    }

    if (isFunction(property, 'allOf')) {
      const allOfArgs = property[1];
      const flatParts = flattenAllOf(allOfArgs);
      const hasOpenPart = flatParts.some(
        (part) =>
          isAbsorbedOpenPart(part) ||
          hasBaseFunction(part, 'looseObject') ||
          hasAnyFunction(part, ['passthrough']),
      );
      const renameMerge =
        hasRenamedKeys(flatParts) &&
        (strict || (hasOpenPart && !lossyAllOfMerge(flatParts, false, true)));
      // In strict mode (or when renaming keys across a non-lossy `allOf`), merge
      // object parts into one object so strict checks and key renames apply once.
      if (strict || renameMerge) {
        const merged = mergeAllOfObjectsClassic(
          allOfArgs,
          fieldPath,
          undefined,
          renameMerge,
        );
        if (merged !== null) {
          return merged;
        }
      }
      if (strict) {
        const distributed = distributeOverUnion(allOfArgs, isZodV4);
        if (distributed) {
          appendConsts(distributed.consts);
          return parsePropertyChain(distributed.functions, fieldPath);
        }
      }

      const split = splitDecodingAllOf(allOfArgs, fieldPath);
      if (split) {
        const value = parsePropertyChain(split.definition.functions, fieldPath);
        return split.transform
          ? `${value}.transform(${split.transform})`
          : value;
      }

      if (strict) {
        const allNullable =
          allOfArgs.length > 0 && allOfArgs.every(isNullablePart);
        const flat = flattenAllOf(allOfArgs);
        const objectParts = flat.filter(isPlainObjectPart);
        if (objectParts.length >= 2) {
          const mergedObjects = mergeAllOfObjectsClassic(
            objectParts,
            fieldPath,
            allNullable || objectParts.every(isNullablePart),
          );
          if (mergedObjects !== null) {
            let emittedMerged = false;
            const renderedParts: string[] = [];
            for (const part of flat) {
              if (isPlainObjectPart(part)) {
                if (!emittedMerged) {
                  renderedParts.push(mergedObjects);
                  emittedMerged = true;
                }
                continue;
              }
              appendConsts(part.consts);
              const value = parsePropertyChain(part.functions, fieldPath);
              renderedParts.push(
                `${value.startsWith('.') ? 'zod' : ''}${value}`,
              );
            }
            return renderedParts.reduce((acc, value) => `${acc}.and(${value})`);
          }
        }
      }

      // Fallback to original .and() approach for non-object or non-strict cases
      let acc = '';
      for (const partSchema of allOfArgs) {
        const value = parsePropertyChain(partSchema.functions, fieldPath);
        const valueWithZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;

        if (partSchema.consts.length > 0) {
          appendConsts(partSchema.consts);
        }

        if (acc.length === 0) {
          acc = valueWithZod;
        } else {
          acc += `.and(${valueWithZod})`;
        }
      }

      return acc;
    }
    const discriminator = decodeDiscriminatorSeparator(fn);
    if (isUnionEntry(property)) {
      const unionArgs = property[1];
      // Can't use zod.union() with a single item
      if (unionArgs.length === 1) {
        appendConsts(unionArgs[0].consts);
        return parsePropertyChain(unionArgs[0].functions, fieldPath);
      }

      if (discriminator) {
        const members = unionArgs.map((member) =>
          renderDiscriminatedUnionMember(member, fieldPath),
        );
        return `.discriminatedUnion('${jsStringEscape(discriminator.property)}', [${members.join(',')}])`;
      }

      const union = unionArgs.map(
        ({
          functions,
          consts: argConsts,
        }: {
          functions: [string, unknown][];
          consts: string[];
        }) => {
          const value = parsePropertyChain(functions, fieldPath);
          const valueWithZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
          // consts are missing here
          appendConsts(argConsts);
          return valueWithZod;
        },
      );

      return `.${unionFn(property[0], unionArgs, fieldPath)}([${union.join(',')}])`;
    }

    if (isFunction(property, 'additionalProperties')) {
      const additionalPropertiesArgs = property[1];
      let keyWithZod = 'zod.string()';
      if (additionalPropertiesArgs.propertyNames) {
        const key = parsePropertyChain(
          additionalPropertiesArgs.propertyNames.functions,
          fieldPath,
        );
        keyWithZod = `${key.startsWith('.') ? 'zod' : ''}${key}`;
        if (Array.isArray(additionalPropertiesArgs.propertyNames.consts)) {
          appendConsts(additionalPropertiesArgs.propertyNames.consts);
        }
      }
      const value = parsePropertyChain(
        additionalPropertiesArgs.functions,
        fieldPath,
      );
      const valueWithZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
      if (Array.isArray(additionalPropertiesArgs.consts)) {
        appendConsts(additionalPropertiesArgs.consts);
      }
      return `zod.record(${keyWithZod}, ${valueWithZod})`;
    }

    if (isFunction(property, 'catchall')) {
      const catchallArgs = property[1];
      const value = parsePropertyChain(catchallArgs.functions, fieldPath);
      if (Array.isArray(catchallArgs.consts)) {
        appendConsts(catchallArgs.consts);
      }
      return `.catchall(${value.startsWith('.') ? 'zod' : ''}${value})`;
    }

    if (isAnyObjectEntry(property)) {
      const objectArgs = property[1] ?? {};
      const objectType = isFunction(property, 'looseObject')
        ? isZodV4
          ? 'looseObject'
          : 'object'
        : getObjectFunctionName(
            isZodV4,
            strict && !isFunction(property, 'openObject'),
          );

      const parsedObject = `zod.${objectType}({
${Object.entries(objectArgs)
  .map(([key, schema]) => {
    const value = parsePropertyChain(schema.functions, [...fieldPath, key]);
    appendConsts(schema.consts);
    let fieldZod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
    // Opt-in via `coerce.<location>: ['array', ...]`: a server framework (e.g.
    // Hono) delivers a single repeated-key value as a scalar, not a 1-element
    // array, so `?t=a` would fail z.array(...). Wrap so both `?t=a` and
    // `?t=a&t=b` parse. Undefined passes through so an outer `.optional()`/
    // `.default()` still applies. Already-arrays are left untouched (no-op for
    // JSON-body arrays).
    const coerceArrays =
      Array.isArray(coerceTypes) &&
      coerceTypes.includes('array' as ZodCoerceType);
    if (coerceArrays && hasAnyFunction(schema, ['array'])) {
      fieldZod = `zod.preprocess((value) => value === undefined || Array.isArray(value) ? value : [value], ${fieldZod})`;
    }
    if (schema.decodeJson) {
      const decoded = `zod.preprocess(${DECODE_JSON}, ${fieldZod})`;
      fieldZod =
        schema.decodeJson === 'fallback'
          ? `zod.union([${fieldZod}, ${decoded}])`
          : decoded;
    }
    return `  ${JSON.stringify(key)}: ${fieldZod}`;
  })
  .join(',\n')}
})`;

      if (isFunction(property, 'looseObject') && !isZodV4) {
        return `${parsedObject}.passthrough()`;
      }

      return parsedObject;
    }

    if (isFunction(property, 'decode')) {
      const { check } = property[1];
      return `.transform(${renderDecode(property[1], isPart)})${check ? `.refine(${check})` : ''}`;
    }

    if (isFunction(property, 'passthrough')) {
      return '.passthrough()';
    }

    if (isFunction(property, 'renameKeys')) {
      return `.transform(${renderRenameTransform(property[1])})`;
    }

    if (isFunction(property, 'array')) {
      const arrayArgs = property[1];
      const value = parsePropertyChain(arrayArgs.functions, fieldPath);
      if (isString(arrayArgs.consts)) {
        appendConsts([arrayArgs.consts]);
      } else if (Array.isArray(arrayArgs.consts)) {
        appendConsts(arrayArgs.consts);
      }
      return `.array(${value.startsWith('.') ? 'zod' : ''}${value})`;
    }

    if (isFunction(property, 'strict') && !isZodV4) {
      return '.strict()';
    }

    if (isFunction(property, 'tuple')) {
      return `zod.tuple([${property[1]
        .map((x) => {
          const value = parsePropertyChain(x.functions, fieldPath);
          // Tuple-item consts (e.g. min/max on prefixItems, #3983) must be
          // emitted just like `array` does above, or the generated code
          // references undeclared constants.
          if (Array.isArray(x.consts)) {
            appendConsts(x.consts);
          }
          return `${value.startsWith('.') ? 'zod' : ''}${value}`;
        })
        .join(',\n')}])`;
    }
    if (isFunction(property, 'rest')) {
      const restArgs = property[1];
      const restValue = parsePropertyChain(restArgs.functions, fieldPath);
      if (Array.isArray(restArgs.consts)) {
        appendConsts(restArgs.consts);
      }
      return `.rest(${restValue.startsWith('.') ? 'zod' : ''}${restValue})`;
    }
    const formattedArgs = formatFunctionArgs(args);
    const paramsArg = buildParamsArg(fn, fieldPath);
    let combinedArgs: string;
    if (
      paramsArg &&
      formattedArgs &&
      PARAMS_MERGE_INTO_OPTIONS_VALIDATORS.has(fn)
    ) {
      combinedArgs = `{ ...${formattedArgs}, ...${paramsArg} }`;
    } else if (paramsArg) {
      combinedArgs = formattedArgs
        ? `${formattedArgs}, ${paramsArg}`
        : paramsArg;
    } else {
      combinedArgs = formattedArgs;
    }

    if (isFunction(property, 'int')) {
      const numberArgs = buildCombinedArgs('number', undefined, fieldPath);
      if (shouldCoerce('number')) {
        return `.coerce.number(${numberArgs}).int(${combinedArgs})`;
      }
      if (!isZodV4) {
        return `.number(${numberArgs}).int(${combinedArgs})`;
      }
    }

    if (coercesType(fn, isBase)) {
      assertZodMethodName(fn);
      return `.coerce.${fn}(${combinedArgs})`;
    }

    // `.exactOptional()` (zod v4 only) narrows an optional property to `{ x?: T }`
    // for `exactOptionalPropertyTypes` consumers. Zod v3 has no such method, so
    // the flag no-ops there and a plain `.optional()` is emitted. A nullish
    // property becomes `{ x?: T | null }`.
    if (exactOptional && isZodV4 && isFunction(property, 'optional')) {
      return '.exactOptional()';
    }
    if (exactOptional && isZodV4 && isFunction(property, 'nullish')) {
      return '.nullable().exactOptional()';
    }

    assertZodMethodName(fn);

    return `.${fn}(${combinedArgs})`;
  };

  // Render refinements with the schema they extend. Passing an expression to
  // renderZodRefine scopes captured bindings outside the Zod call, so the
  // predicate and options callbacks retain TypeScript contextual typing.
  // Rendering each function separately and joining with `.join('')` instead
  // would route refinements through the legacy, untyped tuple serializer.
  const parsePropertyChain = (
    functions: ReadonlyArray<readonly [string, unknown]>,
    fieldPath: readonly string[] = [],
  ): string => {
    let expression = '';
    for (const property of functions) {
      if (isFunction(property, 'refine')) {
        expression = renderZodRefine(
          property[1],
          variant,
          isZodV4 ? 4 : 3,
          `${expression.startsWith('.') ? 'zod' : ''}${expression}`,
        );
      } else {
        expression += parseProperty(property, fieldPath, expression === '');
      }
    }
    return expression;
  };

  if (step === 'open' || step === 'openWire') input = toOpenDefinition(input);
  if (isWireStep(step)) input = toWire(input);
  appendConsts(input.consts);

  if (variant === 'mini') {
    const rendered = renderMiniDefinition(input);
    const value = preprocess
      ? zodMiniCall(
          'pipe',
          `${zodMiniCall('transform', preprocess.name)}, ${rendered.expr}`,
        )
      : rendered.expr;
    if (consts.includes(',export')) {
      consts = consts.replaceAll(',export', '\nexport');
    }
    return { zod: value, consts, usedRefs, imports };
  }

  const schema = parsePropertyChain(input.functions);
  const value = preprocess
    ? `.preprocess(${preprocess.name}, ${schema.startsWith('.') ? 'zod' : ''}${schema})`
    : schema;

  const zod = `${value.startsWith('.') ? 'zod' : ''}${value}`;
  // Some export consts includes `,` as prefix, adding replace to remove those
  if (consts.includes(',export')) {
    consts = consts.replaceAll(',export', '\nexport');
  }
  return { zod, consts, usedRefs, imports };
};
