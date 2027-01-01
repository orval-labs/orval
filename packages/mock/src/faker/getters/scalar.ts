import {
  compareNatural,
  type ContextSpec,
  EnumGeneration,
  type GeneratorImport,
  callFormatTypeFunction,
  getGlobalTypeNames,
  getModelFormatType,
  getFormatTypeConfig,
  getFormatTypeError,
  getRefInfo,
  isInlineSchema,
  getStringLiteralType,
  isBoolean,
  isDateFormatType,
  isPlainStringFormatType,
  isSchemaNullable,
  isNullOnlyEnum,
  isNumber,
  isString,
  jsStringLiteralEscape,
  mergeDeep,
  safeNumericConstraint,
  toJsLiteral,
  type MockOptions,
  type NormalizedFormatTypeConfig,
  type OpenApiSchemaObject,
  isOctetStreamContentType,
} from '@orval/core';

import type { MockDefinition, MockSchema, MockSchemaObject } from '../../types';
import { isFakerVersionV9 } from '../compatible-v9';
import { DEFAULT_FORMAT_MOCK } from '../constants';
import { formatSchemaExampleValue } from '../format-example-value';
import {
  getNullable,
  resolveMockOverride,
  resolveMockValue,
} from '../resolvers';
import { extractArrayItemMock } from './array-item-factory';
import type { VisitedAllOfState } from './combine';
import { getMockObject } from './object';

interface GetMockScalarOptions {
  item: MockSchemaObject;
  imports: GeneratorImport[];
  mockOptions?: MockOptions;
  operationId: string;
  isRef?: boolean;
  tags: string[];
  combine?: {
    separator: 'allOf' | 'oneOf' | 'anyOf';
    includedProperties: string[];
  };
  context: ContextSpec;
  // This is used to prevent recursion when combining schemas
  // When an element is added to the array, it means on this iteration, we've already seen this property
  existingReferencedProperties: string[];
  // Tracks the current contiguous `allOf` composition to break cyclic
  // inheritance; threaded through to `combineSchemasMock`.
  // See `existingReferencedAllOfRefs` docs in getters/combine.ts.
  existingReferencedAllOfRefs?: string[];
  visitedAllOfRefs?: VisitedAllOfState;
  splitMockImplementations: string[];
  // This is used to add the overrideResponse to the object
  allowOverride?: boolean;
  // Set only by the array case for its `items`: an enum there mocks the whole
  // array, so it picks a subset instead of a single value.
  isArrayItems?: boolean;
  tupleRestIndex?: number;
  // The `minItems`/`maxItems` of that array, which bound the subset
  arrayBounds?: ArrayBounds;
}

export interface ArrayBounds {
  /** Whether `uniqueItems` forbids repeated values. */
  unique?: boolean;
  min?: number;
  max?: number;
}

/**
 * The mock of a value whose `formatType` mapping changes the type of
 * `fakerValue`, the wire string Orval would otherwise mock.
 */
function getFormatTypeMock(
  format: string | undefined,
  config: NormalizedFormatTypeConfig,
  fakerValue: string,
  imports: GeneratorImport[],
): string {
  if (config.mock) {
    if (config.mockImport) imports.push({ ...config.mockImport, values: true });
    return config.mock;
  }
  if (config.decode) {
    if (config.decodeImport) {
      imports.push({ ...config.decodeImport, values: true });
    }
    return callFormatTypeFunction(config.decode, fakerValue);
  }
  throw getFormatTypeError(format, config, 'mocks need `mock` or `decode`');
}

// Width of the range used when a number schema only sets one bound.
const MOCK_BOUND_SPAN = 100;

// Beyond this many digits faker's own scaling no longer stays inside the bounds.
const MAX_BOUND_FRACTION_DIGITS = 8;

// faker picks a multiple of `step` with `int({min: min * scale, max: max * scale})`,
// which throws when no integer lies between the scaled bounds.
const hasFakerValueBetween = (min: number, max: number, step: number) => {
  const exponent = Math.log10(step);
  const scale =
    step < 1 && Number.isInteger(exponent) ? 10 ** -exponent : 1 / step;
  return Math.ceil(min * scale) <= Math.floor(max * scale);
};

// faker's float bounds are inclusive, so an exclusive bound moves one step
// inward. The step is the last digit faker rounds to, and the digits grow
// until faker still has a value between the moved bounds.
const getBoundsInsideExclusive = ({
  min,
  max,
  isMinExclusive,
  isMaxExclusive,
  fractionDigits,
  multipleOf,
}: {
  min: number | undefined;
  max: number | undefined;
  isMinExclusive: boolean;
  isMaxExclusive: boolean;
  fractionDigits: number;
  multipleOf?: number;
}) => {
  const movesMin = isMinExclusive && min !== undefined;
  const movesMax = isMaxExclusive && max !== undefined;
  if (!movesMin && !movesMax) return { min, max, fractionDigits };

  for (
    let digits = fractionDigits;
    digits <= MAX_BOUND_FRACTION_DIGITS;
    digits++
  ) {
    const step = 10 ** -digits;
    const innerMin = movesMin ? Number((min + step).toFixed(digits)) : min;
    const innerMax = movesMax ? Number((max - step).toFixed(digits)) : max;
    // Check the range faker will really get: a missing bound is filled the
    // same way as the caller does, from faker's own defaults.
    const fullMin =
      innerMin ??
      (innerMax !== undefined && innerMax <= 0
        ? innerMax - MOCK_BOUND_SPAN
        : 0);
    const fullMax =
      innerMax ??
      (innerMin !== undefined && innerMin >= 1
        ? innerMin + MOCK_BOUND_SPAN
        : 1);
    // On large numbers a step can vanish in floating point, so a bound that
    // did not really move inward does not count.
    const movedInward =
      (!movesMin || (innerMin as number) > (min as number)) &&
      (!movesMax || (innerMax as number) < (max as number));
    if (
      movedInward &&
      fullMin <= fullMax &&
      hasFakerValueBetween(fullMin, fullMax, multipleOf ?? step)
    )
      return { min: innerMin, max: innerMax, fractionDigits: digits };
  }
  // No inner range has a value faker can pick: keep the spec's own bounds.
  return { min, max, fractionDigits };
};

export function getMockScalar({
  item,
  imports,
  mockOptions,
  operationId,
  tags,
  combine,
  context,
  existingReferencedProperties,
  existingReferencedAllOfRefs = [],
  visitedAllOfRefs,
  splitMockImplementations,
  allowOverride = false,
  isArrayItems,
  tupleRestIndex,
  arrayBounds,
}: GetMockScalarOptions): MockDefinition {
  const safeMockOptions: MockOptions = mockOptions ?? {};
  const enumOptions = {
    exactOptional: safeMockOptions.exactOptional,
    nonNullable: safeMockOptions.nonNullable,
    isArrayItems,
    tupleRestIndex,
    arrayBounds,
  };
  const nonNullableOption = safeMockOptions.nonNullable;
  // Add the property to the existing properties to validate on object recursion
  if (item.isRef) {
    existingReferencedProperties = [...existingReferencedProperties, item.name];
  }

  const operationProperty = resolveMockOverride(
    safeMockOptions.operations?.[operationId]?.properties,
    item,
    nonNullableOption,
  );

  if (operationProperty) {
    return operationProperty;
  }

  let overrideTag: { properties: Record<string, unknown> } = {
    properties: {},
  };
  const sortedTags = Object.entries(safeMockOptions.tags ?? {}).toSorted(
    (a, b) => compareNatural(a[0], b[0]),
  );
  for (const [tag, options] of sortedTags) {
    if (!tags.includes(tag)) {
      continue;
    }
    overrideTag = mergeDeep(overrideTag, options);
  }

  const tagProperty = resolveMockOverride(
    overrideTag.properties,
    item,
    nonNullableOption,
  );

  if (tagProperty) {
    return tagProperty;
  }

  // Schema-scoped overrides (#override.mock.schemas): apply only to properties
  // of a named schema. `item.parentName` is the enclosing schema name, set when
  // an object property is resolved (see getters/object.ts) — so the same
  // property name can mock differently per schema. More specific
  // operation/tag rules above still win; this beats the global `properties`.
  const schemaName = item.parentName;
  const schemaProperty = schemaName
    ? resolveMockOverride(
        safeMockOptions.schemas?.[schemaName]?.properties,
        item,
        nonNullableOption,
      )
    : undefined;

  if (schemaProperty) {
    return schemaProperty;
  }

  const property = resolveMockOverride(
    safeMockOptions.properties,
    item,
    nonNullableOption,
  );

  if (property) {
    return property;
  }

  if (
    context.output.override.mock?.useExamples ||
    safeMockOptions.useExamples
  ) {
    // OAS 3.0 inputs go through @scalar/openapi-parser's upgrade(), which
    // rewrites property-level `example: <value>` into `examples: [<value>]`
    // and deletes the singular field. Fall back to the array form so this
    // option keeps working post-upgrade.
    const propertyExample =
      item.example === undefined
        ? Array.isArray(item.examples) && item.examples.length > 0
          ? item.examples[0]
          : undefined
        : item.example;
    if (propertyExample !== undefined) {
      const exampleImports: GeneratorImport[] = [];
      return {
        value: formatSchemaExampleValue(
          propertyExample,
          item as OpenApiSchemaObject,
          context,
          exampleImports,
        ),
        imports: exampleImports,
        name: item.name,
        overrided: true,
      };
    }
  }

  if (isNullOnlyEnum(item)) {
    return { value: 'null', imports: [], name: item.name, nullWrapped: true };
  }

  // An untyped `const` (e.g. `{ const: null }`) has no `type` to switch on;
  // mock its literal before the format mocks can replace it, and instead of
  // falling through to the object mock, which emitted `{}` (#4204).
  if ('const' in item && item.type === undefined) {
    return {
      value: toJsLiteral(item.const),
      imports: [],
      name: item.name,
      // A null const already covers both "nullable" and "omitted".
      nullWrapped: item.const === null,
    };
  }

  const formatOverrides = safeMockOptions.format ?? {};
  const ALL_FORMAT: Record<string, string> = {
    ...DEFAULT_FORMAT_MOCK,
    binary: DEFAULT_FORMAT_MOCK.binary.replace(
      'Blob',
      getGlobalTypeNames(context).blob,
    ),
    ...Object.fromEntries(
      Object.entries(formatOverrides).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
  };

  // Nullability reaches here as the 3.1 null union `type: [..., 'null']`,
  // because `resolveSpec` upgrades 3.0 inputs before mock generation. When
  // this getter wraps the value via `getNullable` it flags the returned
  // MockDefinition with `nullWrapped` so the object property layer does not
  // add a second `arrayElement([..., null])`.
  // The values of an enum under `items` are the whole array, which the null of
  // an item must not replace.
  const isNullable =
    Array.isArray(item.type) &&
    item.type.includes('null') &&
    !(isArrayItems && item.enum);
  const nullWrapped = isNullable && !nonNullableOption;
  // The @scalar/openapi-parser upgrader rewrites `format: binary` to
  // `contentMediaType: application/octet-stream` when upgrading OAS 3.0 → 3.1;
  // treat both equivalently so the mock emits the binary format value
  // (Blob) instead of falling through to the string case.
  const schemaContentMediaType = item.contentMediaType;
  if (
    !item.format &&
    isOctetStreamContentType(schemaContentMediaType) &&
    !item.contentEncoding &&
    ALL_FORMAT.binary
  ) {
    return {
      value: getNullable(ALL_FORMAT.binary, isNullable, nonNullableOption),
      imports: [],
      name: item.name,
      overrided: false,
      nullWrapped,
    };
  }
  // `item.format` is a free-form annotation straight from the spec, so a plain
  // index would resolve inherited members: `format: constructor` returns the
  // Object constructor and `format: __proto__` returns Object.prototype, both
  // truthy non-strings that get interpolated into the generated mock (emitting
  // uncompilable TypeScript) or crash the `.startsWith` check in combine.ts.
  // Mirrors the guard on the media-type map in core's `body.ts`.
  const modelFormatType = getModelFormatType(
    item as OpenApiSchemaObject,
    context,
  );
  const customFormatType =
    modelFormatType &&
    (!isPlainStringFormatType(modelFormatType) ||
      modelFormatType.mock ||
      modelFormatType.decode)
      ? modelFormatType
      : undefined;
  const hasExplicitBinaryFormatOverride =
    Object.hasOwn(formatOverrides, 'binary') &&
    typeof formatOverrides.binary === 'string';
  const isPlainBinaryString =
    item.format === 'binary' &&
    isPlainStringFormatType(modelFormatType) &&
    !modelFormatType?.mock &&
    !hasExplicitBinaryFormatOverride;
  // `enum` and `const` list the only allowed values, so they win over the
  // format.
  const hasFixedValues = 'const' in item || !!item.enum;
  if (
    item.format &&
    Object.hasOwn(ALL_FORMAT, item.format) &&
    !isPlainBinaryString &&
    !hasFixedValues
  ) {
    let value = ALL_FORMAT[item.format];
    const mockImports: GeneratorImport[] = [];

    if (customFormatType) {
      value = getFormatTypeMock(
        item.format,
        customFormatType,
        value,
        mockImports,
      );
    } else if (isDateFormatType(item.format, context.output.override)) {
      const dateConfig = getFormatTypeConfig(
        item.format,
        context.output.override,
      );
      value = dateConfig?.mock
        ? getFormatTypeMock(item.format, dateConfig, value, mockImports)
        : `new Date(${value})`;
    }

    return {
      value: getNullable(value, isNullable, nonNullableOption),
      imports: mockImports,
      name: item.name,
      overrided: false,
      nullWrapped,
    };
  }

  const type = getItemType(item);
  const isFakerV9 =
    !!context.output.packageJson &&
    isFakerVersionV9(context.output.packageJson);

  switch (type) {
    case 'number':
    case 'integer': {
      const intFunction =
        context.output.override.useBigInt &&
        (item.format === 'int64' || item.format === 'uint64')
          ? 'bigInt'
          : 'int';
      // `exclusiveMinimum`/`exclusiveMaximum` are the exclusive boundary value
      // itself, so they are used directly. Spec-supplied bounds land in
      // `faker.number.int({min: ${numMin}})` as
      // bare expressions, so assert them rather than casting. `typeof` is not
      // enough for the exclusive branches: a YAML document can say `.nan` or
      // `.inf`, which are numbers but would emit `min: NaN` / `max: Infinity`.
      const minimum = safeNumericConstraint(item.minimum, 'minimum');
      const maximum = safeNumericConstraint(item.maximum, 'maximum');
      const exclusiveMinimum =
        typeof item.exclusiveMinimum === 'number'
          ? safeNumericConstraint(item.exclusiveMinimum, 'exclusiveMinimum')
          : undefined;
      const exclusiveMaximum =
        typeof item.exclusiveMaximum === 'number'
          ? safeNumericConstraint(item.exclusiveMaximum, 'exclusiveMaximum')
          : undefined;
      // A schema can set both the inclusive and the exclusive bound on a side,
      // and both apply, so the tighter one wins. An exclusive bound equal to
      // the inclusive one is the tighter of the two.
      const isMinExclusive =
        exclusiveMinimum !== undefined &&
        (minimum === undefined || exclusiveMinimum >= minimum);
      const isMaxExclusive =
        exclusiveMaximum !== undefined &&
        (maximum === undefined || exclusiveMaximum <= maximum);
      const specMin = isMinExclusive ? exclusiveMinimum : minimum;
      const specMax = isMaxExclusive ? exclusiveMaximum : maximum;
      // The global `numberMin`/`numberMax` only fill a side the schema leaves
      // open, and not when they would land past the schema's other bound:
      // faker throws on `{min: 1000, max: 100}`. Meeting an inclusive bound is
      // a valid single-value range; meeting an exclusive one leaves no value.
      const { numberMin, numberMax } = safeMockOptions;
      const numMin =
        specMin ??
        (numberMin !== undefined &&
        (specMax === undefined ||
          (isMaxExclusive ? numberMin < specMax : numberMin <= specMax))
          ? numberMin
          : undefined);
      const numMax =
        specMax ??
        (numberMax !== undefined &&
        (specMin === undefined ||
          (isMinExclusive ? numberMax > specMin : numberMax >= specMin))
          ? numberMax
          : undefined);
      // faker's bounds are inclusive, so an integer starts at the first value
      // past an exclusive bound, and at the first whole value inside an
      // inclusive one: `bigInt` hands its bounds to `BigInt()`, which throws on
      // a fraction. The global bounds are checked against these integers, as
      // `int` throws when rounding leaves none (`{min: 10.2, max: 10.5}`).
      const specIntMin =
        specMin === undefined
          ? undefined
          : isMinExclusive
            ? Math.floor(specMin) + 1
            : Math.ceil(specMin);
      const specIntMax =
        specMax === undefined
          ? undefined
          : isMaxExclusive
            ? Math.ceil(specMax) - 1
            : Math.floor(specMax);
      const globalIntMin =
        numberMin === undefined ? undefined : Math.ceil(numberMin);
      const globalIntMax =
        numberMax === undefined ? undefined : Math.floor(numberMax);
      const intMin =
        specIntMin ??
        (globalIntMin !== undefined &&
        (specIntMax === undefined || globalIntMin <= specIntMax)
          ? globalIntMin
          : undefined);
      const intMax =
        specIntMax ??
        (globalIntMax !== undefined &&
        (specIntMin === undefined || globalIntMax >= specIntMin)
          ? globalIntMax
          : undefined);
      // faker fills a missing bound with its own default (`min: 0`, and
      // `max: 1` for floats) and throws when the spec's only bound is on the
      // wrong side of it, so derive the missing side from the given one.
      const intParts: string[] = [];
      const intFloor =
        intMin === undefined && intMax !== undefined && intMax < 0
          ? intMax - MOCK_BOUND_SPAN
          : intMin;
      if (intFloor !== undefined) intParts.push(`min: ${intFloor}`);
      if (intMax !== undefined) intParts.push(`max: ${intMax}`);
      if (isFakerV9 && item.multipleOf !== undefined)
        intParts.push(
          `multipleOf: ${safeNumericConstraint(item.multipleOf, 'multipleOf')}`,
        );
      let value = getNullable(
        `faker.number.${intFunction}(${intParts.length > 0 ? `{${intParts.join(', ')}}` : ''})`,
        isNullable,
        nonNullableOption,
      );
      if (type === 'number') {
        const floatParts: string[] = [];
        const hasMultipleOf = isFakerV9 && item.multipleOf !== undefined;
        const floatDigits = hasMultipleOf
          ? undefined
          : safeMockOptions.fractionDigits;
        // Without `fractionDigits` or `multipleOf`, faker leaves the upper
        // bound out and does not round, so a bound is not reached in practice.
        const gridDigits = floatDigits ?? (hasMultipleOf ? 2 : undefined);
        const insideBounds =
          gridDigits === undefined
            ? { min: numMin, max: numMax, fractionDigits: undefined }
            : getBoundsInsideExclusive({
                min: numMin,
                max: numMax,
                isMinExclusive,
                isMaxExclusive,
                fractionDigits: gridDigits,
                multipleOf: hasMultipleOf
                  ? safeNumericConstraint(item.multipleOf, 'multipleOf')
                  : undefined,
              });
        const [boundMin, boundMax] = [insideBounds.min, insideBounds.max];
        const floatMin =
          boundMin === undefined && boundMax !== undefined && boundMax <= 0
            ? boundMax - MOCK_BOUND_SPAN
            : boundMin;
        const floatMax =
          boundMax === undefined && boundMin !== undefined && boundMin >= 1
            ? boundMin + MOCK_BOUND_SPAN
            : boundMax;
        if (floatMin !== undefined) floatParts.push(`min: ${floatMin}`);
        if (floatMax !== undefined) floatParts.push(`max: ${floatMax}`);
        if (hasMultipleOf) {
          floatParts.push(
            `multipleOf: ${safeNumericConstraint(item.multipleOf, 'multipleOf')}`,
          );
        } else if (floatDigits !== undefined) {
          floatParts.push(`fractionDigits: ${insideBounds.fractionDigits}`);
        }
        value = getNullable(
          `faker.number.float(${floatParts.length > 0 ? `{${floatParts.join(', ')}}` : ''})`,
          isNullable,
          nonNullableOption,
        );
      }
      const numberImports: GeneratorImport[] = [];

      if (item.enum) {
        value = getEnum(
          item,
          numberImports,
          context,
          existingReferencedProperties,
          { type: 'number', ...enumOptions },
        );
      } else if ('const' in item) {
        value = JSON.stringify(item.const);
      }

      return {
        value,
        enums: item.enum,
        imports: numberImports,
        name: item.name,
        // `item.enum` / `const` reassign `value` after `getNullable`, discarding
        // the wrap — so only the plain numeric path is actually null-wrapped.
        nullWrapped: nullWrapped && !item.enum && !('const' in item),
      };
    }

    case 'boolean': {
      let value = 'faker.datatype.boolean()';
      const booleanImports: GeneratorImport[] = [];
      if (item.enum) {
        value = getEnum(
          item,
          booleanImports,
          context,
          existingReferencedProperties,
          { type: 'boolean', ...enumOptions },
        );
      } else if ('const' in item) {
        value = JSON.stringify(item.const);
      }
      return {
        value,
        enums: item.enum,
        imports: booleanImports,
        name: item.name,
      };
    }

    case 'array': {
      // OpenAPI 3.1 tuples carry their positional element schemas in
      // `prefixItems`. Generate enough `items` to meet `minItems` when the
      // prefix alone is too short.
      const prefixItems = item.prefixItems as MockSchema[] | undefined;
      if (prefixItems && prefixItems.length > 0) {
        const tupleImports: GeneratorImport[] = [];
        const resolveTupleItem = (
          tupleItem: MockSchema,
          position: string,
          tupleRestIndex?: number,
        ) => {
          const { value: elementValue, imports: elementImports } =
            resolveMockValue({
              schema: {
                ...tupleItem,
                name: item.name,
                parentName: item.parentName,
                path: `${item.path || '#'}.${position}`,
              },
              mockOptions,
              operationId,
              tags,
              context,
              imports,
              existingReferencedProperties,
              existingReferencedAllOfRefs,
              splitMockImplementations,
              tupleRestIndex,
            });
          tupleImports.push(...elementImports);
          return elementValue;
        };
        const tupleValues = prefixItems.map((prefixItem, index) =>
          resolveTupleItem(prefixItem, `[${index}]`),
        );
        const minItems = safeNumericConstraint(item.minItems, 'minItems') ?? 0;
        const restLength = minItems - prefixItems.length;
        if (restLength > 0 && item.items === true && item.uniqueItems) {
          // The generated rest numbers must also differ from the evaluated
          // prefix. The prefix stays inside the returned tuple literal so it
          // keeps its contextual type. The helper's locals take names that
          // no prefix expression mentions, so they cannot shadow a binding
          // those expressions use. The helper references no globals such as
          // `Array`, `Set` or `globalThis`, which an imported schema could
          // shadow.
          // Decode Unicode escapes so raw override code that spells an
          // identifier as `\u0073eenTupleItems` still counts as a use.
          const prefixSource = tupleValues
            .join('\n')
            .replaceAll(
              /\\u\{([\da-f]+)\}|\\u([\da-f]{4})/gi,
              (escape, braced?: string, fixed?: string) => {
                const codePoint = Number.parseInt(braced ?? fixed ?? '', 16);
                return codePoint <= 0x10_ff_ff
                  ? String.fromCodePoint(codePoint)
                  : escape;
              },
            );
          const unusedName = (base: string) => {
            let name = base;
            for (
              let suffix = 1;
              new RegExp(String.raw`\b${name}\b`).test(prefixSource);
              suffix++
            ) {
              name = `${base}${suffix}`;
            }
            return name;
          };
          const seen = unusedName('seenTupleItems');
          const remember = unusedName('rememberTupleItem');
          const next = unusedName('nextTupleItem');
          const take = unusedName('takeTupleItem');
          const prefix = tupleValues
            .map((value) => `${remember}(${value})`)
            .join(', ');
          const rest = `, ${take}()`.repeat(restLength);
          return {
            value: `(() => {
              const ${seen}: unknown[] = [];
              const ${remember} = <T,>(value: T): T => {
                ${seen}.push(value);
                return value;
              };
              let ${next} = 0;
              const ${take} = (): number => {
                while (${seen}.includes(${next})) ${next}++;
                return ${next}++;
              };
              return [${prefix}${rest}];
            })()`,
            imports: tupleImports,
            name: item.name,
          };
        }

        let restValues = '';
        if (restLength > 0) {
          if (item.items === true) {
            // Emit literal indices rather than `Array.from`, which an imported
            // schema named `Array` could shadow.
            restValues = Array.from(
              { length: restLength },
              (_, index) => `, ${index}`,
            ).join('');
          } else if (item.items && typeof item.items === 'object') {
            // Keep each typed rest item in the tuple literal so TypeScript
            // contextually types literal properties such as discriminators.
            restValues =
              `, ${resolveTupleItem(item.items as MockSchema, '[]', prefixItems.length)}`.repeat(
                restLength,
              );
          }
        }
        return {
          value: `[${tupleValues.join(', ')}${restValues}]`,
          imports: tupleImports,
          name: item.name,
        };
      }

      if (!item.items || typeof item.items !== 'object') {
        const minItems =
          item.items === false
            ? 0
            : (safeNumericConstraint(item.minItems, 'minItems') ?? 0);
        return {
          value:
            minItems > 0
              ? `${getGlobalTypeNames(context).array}.from({ length: ${minItems} }, (_, i) => i)`
              : '[]',
          imports: [],
          name: item.name,
        };
      }

      const itemsSchema = item.items as MockSchema;
      const itemsRef = extractItemsRef(itemsSchema);
      if (
        itemsRef &&
        existingReferencedProperties.includes(
          getRefInfo(itemsRef, context).name,
        )
      ) {
        return { value: '[]', imports: [], name: item.name };
      }

      // If `items` is a single-element `allOf`/`oneOf`/`anyOf` wrapping a
      // `$ref`, treat it as a direct `$ref`. This avoids double-wrapping when
      // the inner schema is an enum array (whose `getEnum` already emits
      // `faker.helpers.arrayElements(...)`) and keeps recursion semantics in
      // line with direct-$ref items.
      const resolvedItems =
        itemsRef && !('$ref' in itemsSchema) ? { $ref: itemsRef } : itemsSchema;

      const {
        value,
        enums,
        imports: resolvedImports,
      } = resolveMockValue({
        schema: {
          ...resolvedItems,
          name: item.name,
          parentName: item.parentName,
          path: item.path ? `${item.path}.[]` : '#.[]',
        },
        isArrayItems: true,
        arrayBounds: {
          min: safeNumericConstraint(item.minItems, 'minItems'),
          max: safeNumericConstraint(item.maxItems, 'maxItems'),
          unique: item.uniqueItems === true,
        },
        mockOptions,
        operationId,
        tags,
        context,
        imports,
        existingReferencedProperties,
        existingReferencedAllOfRefs,
        splitMockImplementations,
      });

      if (enums) {
        return {
          value,
          imports: resolvedImports,
          name: item.name,
        };
      }

      let mapValue = value;

      const extractedItemCall = extractArrayItemMock({
        items: resolvedItems,
        propertyName: item.name,
        parentName: item.parentName,
        operationId,
        tags,
        mapValue,
        context,
        splitMockImplementations,
        imports: resolvedImports,
      });
      if (extractedItemCall) {
        mapValue = extractedItemCall;
      }

      // Use global defaults for the missing bound only when they do not
      // invert the range; otherwise reuse the explicit schema bound so we
      // never invent values the user did not supply (and never produce
      // min > max). This also avoids relying on faker's internal default
      // upper bound when only `minItems` is specified, which can otherwise
      // produce very large arrays.
      const arrSchemaMin = safeNumericConstraint(item.minItems, 'minItems');
      const arrSchemaMax = safeNumericConstraint(item.maxItems, 'maxItems');
      const arrGlobalMin = safeMockOptions.arrayMin;
      const arrGlobalMax = safeMockOptions.arrayMax;

      let arrMin: number | undefined;
      if (arrSchemaMin !== undefined) {
        arrMin = arrSchemaMin;
      } else if (arrSchemaMax === undefined) {
        arrMin = arrGlobalMin;
      } else if (arrGlobalMin === undefined || arrGlobalMin > arrSchemaMax) {
        arrMin = arrSchemaMax;
      } else {
        arrMin = arrGlobalMin;
      }

      let arrMax: number | undefined;
      if (arrSchemaMax !== undefined) {
        arrMax = arrSchemaMax;
      } else if (arrSchemaMin === undefined) {
        arrMax = arrGlobalMax;
      } else if (arrGlobalMax === undefined || arrGlobalMax < arrSchemaMin) {
        arrMax = arrSchemaMin;
      } else {
        arrMax = arrGlobalMax;
      }

      const arrParts: string[] = [];
      if (arrMin !== undefined) arrParts.push(`min: ${arrMin}`);
      if (arrMax !== undefined) arrParts.push(`max: ${arrMax}`);
      const arrLengthArg =
        arrParts.length > 0 ? `{${arrParts.join(', ')}}` : '';

      // A plain `map` can repeat primitives such as small integers or
      // booleans. Collect distinct values with a bounded number of attempts:
      // `faker.helpers.uniqueArray` has no attempt limit before Faker 8.1, so
      // it never returns when fewer distinct values exist than requested.
      if (item.uniqueItems === true) {
        return {
          value:
            `(<T,>(length: number, next: () => T) => { const values = new Set<T>(); ` +
            `for (let attempt = 0; values.size < length && attempt < length * 10; attempt++) { values.add(next()); } ` +
            `return ${getGlobalTypeNames(context).array}.from(values); })(faker.number.int(${arrLengthArg}), () => (${mapValue}))`,
          imports: resolvedImports,
          name: item.name,
        };
      }

      return {
        value:
          `${getGlobalTypeNames(context).array}.from({ length: faker.number.int(` +
          `${arrLengthArg}) ` +
          `}, (_, i) => i + 1).map(() => (${mapValue}))`,
        imports: resolvedImports,
        name: item.name,
      };
    }

    case 'string': {
      // faker.string.alpha's `length: { min, max }` form requires BOTH bounds.
      // When only one side is schema-specified, fall back to the global default
      // for the missing side only if it does not invert the range; otherwise
      // reuse the explicit bound so we never invent values the user did not
      // supply (and never produce min > max).
      const schemaMin = safeNumericConstraint(item.minLength, 'minLength');
      const schemaMax = safeNumericConstraint(item.maxLength, 'maxLength');
      const globalMin = safeMockOptions.stringMin;
      const globalMax = safeMockOptions.stringMax;

      let strMin: number | undefined;
      if (schemaMin !== undefined) {
        strMin = schemaMin;
      } else if (schemaMax === undefined) {
        strMin = globalMin;
      } else if (globalMin === undefined || globalMin > schemaMax) {
        strMin = schemaMax;
      } else {
        strMin = globalMin;
      }

      let strMax: number | undefined;
      if (schemaMax !== undefined) {
        strMax = schemaMax;
      } else if (schemaMin === undefined) {
        strMax = globalMax;
      } else if (globalMax === undefined || globalMax < schemaMin) {
        strMax = schemaMin;
      } else {
        strMax = globalMax;
      }

      // faker.string.alpha's `length: { min, max }` requires both bounds, so
      // only emit a length argument when we have a complete pair. If only one
      // side could be resolved (e.g., no schema bound and only one global is
      // configured) we fall back to faker's own default length.
      const strLenParts: string[] = [];
      if (strMin !== undefined && strMax !== undefined) {
        strLenParts.push(`min: ${strMin}`, `max: ${strMax}`);
      }
      const length =
        strLenParts.length > 0 ? `{length: {${strLenParts.join(', ')}}}` : '';
      let value = `faker.string.alpha(${length})`;
      const stringImports: GeneratorImport[] = [];

      if (item.enum) {
        value = getEnum(
          item,
          stringImports,
          context,
          existingReferencedProperties,
          { type: 'string', ...enumOptions },
        );
      } else if (item.pattern) {
        value = `faker.helpers.fromRegExp(${JSON.stringify(item.pattern)})`;
      } else if ('const' in item) {
        value = JSON.stringify(item.const);
      }
      if (customFormatType) {
        value = getFormatTypeMock(
          item.format,
          customFormatType,
          value,
          stringImports,
        );
      }

      return {
        value: getNullable(value, isNullable, nonNullableOption),
        enums: item.enum,
        name: item.name,
        imports: stringImports,
        nullWrapped,
      };
    }

    case 'null': {
      return {
        value: 'null',
        imports: [],
        name: item.name,
        // The value *is* null, so it already covers both "nullable" and
        // "omitted". Without this the object property loop wrapped it into
        // `arrayElement([null, null])` — a random choice between null and
        // null (#4141).
        nullWrapped: true,
      };
    }

    default: {
      if (item.enum) {
        const enumImports: GeneratorImport[] = [];
        const value = getEnum(
          item,
          enumImports,
          context,
          existingReferencedProperties,
          enumOptions,
        );

        return {
          value,
          enums: item.enum,
          imports: enumImports,
          name: item.name,
        };
      }

      return getMockObject({
        item,
        mockOptions,
        operationId,
        tags,
        combine: combine
          ? {
              separator: combine.separator,
              includedProperties: [],
            }
          : undefined,
        context,
        imports,
        existingReferencedProperties,
        existingReferencedAllOfRefs,
        visitedAllOfRefs,
        splitMockImplementations,
        allowOverride,
      });
    }
  }
}

// Returns the $ref string from array `items` — either direct ($ref on items
// itself) or wrapped in a single-element allOf/oneOf/anyOf composition.
// Multi-element compositions return undefined to preserve combine semantics.
export function extractItemsRef(items: MockSchema): string | undefined {
  if (!isInlineSchema(items)) {
    return items.$ref;
  }
  for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
    const composed = items[key] as MockSchema[] | undefined;
    if (
      Array.isArray(composed) &&
      composed.length === 1 &&
      !isInlineSchema(composed[0])
    ) {
      return composed[0].$ref;
    }
  }
  return;
}

function getItemType(item: MockSchemaObject) {
  if (Array.isArray(item.type) && item.type.includes('null')) {
    const typesWithoutNull = item.type.filter((x) => x !== 'null');
    const itemType =
      typesWithoutNull.length === 1 ? typesWithoutNull[0] : typesWithoutNull;

    return itemType;
  }

  if (item.type) return item.type;
  if (!item.enum) return;

  const uniqTypes = new Set(item.enum.map((value) => typeof value));
  if (uniqTypes.size > 1) return;

  const type = [...uniqTypes.values()].at(0);
  if (!type) return;
  return ['string', 'number'].includes(type) ? type : undefined;
}

/**
 * Renders one enum member as a literal for the generated faker array.
 *
 * The branch is on the member's own type, never on the schema's declared
 * `type`: both come from the document and nothing makes them agree. Keying off
 * the declared type meant a string member under `type: 'integer'` was spliced
 * in as a live expression, a numeric member under `type: 'string'` crashed the
 * generator, and an object member emitted `[object Object]`.
 */
function formatEnumMember(value: unknown): string {
  if (isString(value)) {
    return `'${jsStringLiteralEscape(value)}'`;
  }

  if (isNumber(value) || isBoolean(value)) {
    return String(value);
  }

  return JSON.stringify(value);
}

/**
 * Returns the type identifier `name` refers to — `MyEnum` for both `MyEnum`
 * and `MyEnum[]` — or `undefined` when it is not safe to emit as one.
 *
 * The identifier lands in identifier position inside a cast, where there is no
 * quote to escape and nothing to escape it with — the only safe handling is to
 * reject it. Names here are OpenAPI property keys and schema names, neither of
 * which is constrained to an identifier, and a name carrying `'` or `)` closed
 * the cast and the enclosing call so the rest became sibling object-literal
 * properties with live initializers (GHSA-w68h-2r38-4cqq).
 *
 * The array suffix is stripped rather than carried along because callers need
 * the identifier for both halves of the job: the cast reads `MyEnum[]`, but the
 * import has to name the type itself.
 *
 * Same guard `getArrayItemFactory` applies before naming a type.
 */
function safeTypeIdentifier(
  name: string,
  useReadonlyArrays = false,
): string | undefined {
  const base = name.endsWith('[]') ? name.slice(0, -2) : name;
  const identifier =
    useReadonlyArrays && name.endsWith('[]')
      ? base.replace(/^readonly /, '')
      : base;
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(identifier) ? identifier : undefined;
}

/**
 * The type of the array that holds the item at `path`, where `type` is the
 * type of the property `name`: walks the array and tuple positions around the
 * item.
 */
function getEnclosingArrayType(
  type: string,
  name: string,
  path: string | undefined,
) {
  // A name such as `days.[]` is not a position, so look after it only.
  const nameStart = path?.lastIndexOf(`.${name}`) ?? -1;
  const ownPath =
    nameStart === -1 ? path : path?.slice(nameStart + name.length + 1);
  // The last position is the item itself.
  const suffix = ownPath?.match(/(?:\.\[\d*\])+$/)?.[0];
  const positions = suffix?.split('.').slice(1, -1) ?? [];
  for (const position of positions) {
    type = `NonNullable<${type}>${position === '[]' ? '[number]' : position}`;
  }
  return `NonNullable<${type}>`;
}

function getTupleRestType(
  type: string,
  name: string,
  path: string | undefined,
  index: number,
) {
  // The index of the rest item is known from the prefix.
  return `${getEnclosingArrayType(type, name, path)}[${index}]`;
}

function getEnum(
  item: MockSchemaObject,
  imports: GeneratorImport[],
  context: ContextSpec,
  existingReferencedProperties: string[],
  {
    type,
    exactOptional,
    nonNullable,
    isArrayItems,
    tupleRestIndex,
    arrayBounds,
  }: {
    // Only gates the `Object.values(...)` reference shortcut below. It must not
    // decide how a member is quoted — see `formatEnumMember`.
    type?: 'string' | 'number' | 'boolean';
    exactOptional?: boolean;
    nonNullable?: boolean;
    isArrayItems?: boolean;
    tupleRestIndex?: number;
    arrayBounds?: ArrayBounds;
  } = {},
) {
  if (!item.enum) return '';
  // The caller adds the null of a single value. The values under `items` are
  // the items of the array, so null is one of them where the type allows it.
  const keepsNull = isArrayItems && !nonNullable && isSchemaNullable(item);
  const enumMembers = item.enum.filter((e) => e !== null || keepsNull);
  const joinedEnumValues = enumMembers
    .map((e) => formatEnumMember(e))
    .join(',');

  let enumValue = `[${joinedEnumValues}]`;
  if (context.output.override.enumGenerationType === EnumGeneration.ENUM) {
    const isRootSchema =
      !item.parentName && existingReferencedProperties.at(-1) === item.name;
    if (
      item.isRef ||
      existingReferencedProperties.length === 0 ||
      isRootSchema
    ) {
      // A name that is not a type reference cannot be cast to: there is no
      // type by that name to import, and the cast would only carry the name's
      // text into the expression. Fall back to the `as const` the other
      // generation types emit, which is always well-formed.
      const typeIdentifier = safeTypeIdentifier(
        item.name,
        context.output.override.useReadonlyArrays,
      );
      if (typeIdentifier) {
        // Always an array of the element type — `item.name` arrives either
        // bare or already carrying the suffix, and the identifier is the same
        // either way. It is also what gets imported: the type is `MyEnum`,
        // never `MyEnum[]`.
        const enumType =
          tupleRestIndex === undefined
            ? typeIdentifier
            : getTupleRestType(
                typeIdentifier,
                item.name,
                item.path,
                tupleRestIndex,
              );
        enumValue += ` as ${enumType}[]`;
        imports.push({ name: typeIdentifier });
      } else {
        enumValue += ' as const';
      }
    } else {
      const parentReference = existingReferencedProperties.at(-1);
      if (!parentReference) {
        return '';
      }

      // The property name is an indexed-access key — a TS string literal type,
      // so always quoted and therefore always escaped. `getKey` covers the key
      // side of the object-literal entry this expression ends up in; the value
      // side is this cast, and it was quoting the name by hand.
      const parentIdentifier = safeTypeIdentifier(
        parentReference,
        context.output.override.useReadonlyArrays,
      );
      if (parentIdentifier) {
        const indexedType = `${parentIdentifier}[${getStringLiteralType(item.name)}]`;
        // On an optional key the indexed access includes `undefined`, which
        // `exactOptional` no longer offers as a value — only as absence.
        if (tupleRestIndex === undefined) {
          if (item.path?.endsWith('[]')) {
            // The property is the array itself, or holds it, and faker takes no
            // array that can be missing or null.
            enumValue += ` as ${getEnclosingArrayType(indexedType, item.name, item.path)}`;
          } else {
            enumValue += exactOptional
              ? ` as Exclude<${indexedType}, undefined>[]`
              : ` as ${indexedType}[]`;
          }
        } else {
          enumValue += ` as ${getTupleRestType(indexedType, item.name, item.path, tupleRestIndex)}[]`;
        }
        imports.push({
          name: parentIdentifier,
        });
      } else {
        enumValue += ' as const';
      }
    }
  } else {
    enumValue += ' as const';
  }

  // But if the value is a reference to a schema that emits a runtime value
  // (a native `enum` object or a `const` object), we can use it directly via
  // the imports and `Object.values`. A `union` reference is a pure type with
  // no runtime value, so `Object.values` would fail (TS2693) — keep the
  // inlined values in that case (#3690).
  //
  // Members must all actually be strings, not merely declared `type: 'string'`.
  // A numeric member emits a numeric TS enum, which compiles to a two-way map
  // (`{1: 'NUMBER_1', NUMBER_1: 1}`), so `Object.values` would also yield the
  // member *names* and the mock could return a value the schema never declared.
  if (
    item.isRef &&
    type === 'string' &&
    item.enum.every((e) => isString(e)) &&
    context.output.override.enumGenerationType !== EnumGeneration.UNION &&
    (typeof context.output.schemas !== 'object' ||
      context.output.schemas.type === 'typescript')
  ) {
    enumValue = `Object.values(${item.name})`;
    imports.push({
      name: item.name,
      values: true,
    });
  }

  if (!isArrayItems) return `faker.helpers.arrayElement(${enumValue})`;
  if (arrayBounds?.min === undefined && arrayBounds?.max === undefined) {
    return `faker.helpers.arrayElements(${enumValue})`;
  }
  // Without a count, `arrayElements` picks from one to all of the values
  const size = enumMembers.length;
  // It never repeats a value either, which more items than values need.
  const minItems = arrayBounds.min ?? 0;
  if (size > 0 && minItems > size && !arrayBounds.unique) {
    const maxItems = Math.max(arrayBounds.max ?? minItems, minItems);
    // Not `Array.from`, which an imported enum named `Array` would shadow.
    return `faker.helpers.multiple(() => faker.helpers.arrayElement(${enumValue}), { count: { min: ${minItems}, max: ${maxItems} } })`;
  }
  const max = Math.min(arrayBounds.max ?? size, size);
  const min = Math.min(arrayBounds.min ?? 1, max);
  return `faker.helpers.arrayElements(${enumValue}, { min: ${min}, max: ${max} })`;
}
