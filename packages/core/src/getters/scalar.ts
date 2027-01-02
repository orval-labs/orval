import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { getStandardSchemaLibrary } from '../generators/runtime-validation';
import { resolveExampleRefs, resolveRef } from '../resolvers';
import { getReferencedFormatTypeImports } from '../schema-graph/inline-module';
import type {
  ContextSpec,
  GeneratorImport,
  GlobalTypeContext,
  NormalizedFormatTypeConfig,
  NormalizedOverrideOutput,
  OpenApiDocument,
  OpenApiNonBooleanSchemaObject,
  OpenApiPrimitiveSchemaType,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
  ScalarValue,
} from '../types';
import {
  getComponentBaseNames,
  isObject,
  sanitize,
  toJsLiteral,
  toTypeLiteral,
} from '../utils';
import {
  isEmptySchemaObject,
  isNullOnlyEnum,
  isStringLikeSchema,
} from '../utils/assertion';
import {
  getFormDataFieldFileType,
  isOctetStreamContentType,
} from '../utils/content-type';
import { getArray } from './array';
import { combineSchemas } from './combine';
import type { FormDataContext } from './object';
import { getObject } from './object';

/**
 * The `override.formatType` entry for a format. Formats come from the
 * document, so `format: constructor` must not resolve an inherited member.
 */
export function getFormatTypeConfig(
  format: string | undefined,
  override: Pick<NormalizedOverrideOutput, 'formatType'>,
): NormalizedFormatTypeConfig | undefined {
  const { formatType } = override;
  return format !== undefined && formatType && Object.hasOwn(formatType, format)
    ? formatType[format]
    : undefined;
}

const isDateFormat = (format: string | undefined) =>
  format === 'date' || format === 'date-time';

/** The type of a format: its `formatType` entry, else `Date` under `useDates`. */
export function resolveFormatType(
  format: string | undefined,
  override: NormalizedOverrideOutput,
): { type: string; import?: GeneratorImport } | undefined {
  if (!format) return undefined;
  const config = getFormatTypeConfig(format, override);
  if (config) return { type: config.type, import: config.import };
  if (override.useDates && isDateFormat(format)) {
    return { type: 'Date' };
  }
  return undefined;
}

/**
 * Whether values of the format are built-in `Date`s, converted the way
 * `useDates` converts them: `useDates`, or a `type: 'Date'` mapping of
 * `date` / `date-time`.
 */
export const isDateFormatType = (
  format: string | undefined,
  override: NormalizedOverrideOutput,
) =>
  isDateFormat(format) && resolveFormatType(format, override)?.type === 'Date';

/**
 * Whether the schema lists its allowed scalar values. Those are typed as their
 * literals, so nothing in the schema's composition makes them a `Date`.
 */
export const hasScalarEnum = (schema: OpenApiNonBooleanSchemaObject) =>
  !!schema.enum?.every((value) => value === null || typeof value !== 'object');

/**
 * Whether the schema itself is typed as a built-in `Date`: it has a format of
 * {@link isDateFormatType}, and no `enum` or `const` that keeps its literal
 * type.
 */
export const isDateModelSchema = (
  schema: OpenApiSchemaObject,
  override: NormalizedOverrideOutput,
) =>
  !isBooleanJsonSchema(schema) &&
  !schema.enum &&
  schema.const === undefined &&
  isDateFormatType(schema.format, override);

/**
 * Whether the `formatType` entry keeps the wire `string` type without a custom
 * type import (e.g. `date: { type: 'string' }` to opt out of `useDates`).
 */
export const isPlainStringFormatType = (
  config: NormalizedFormatTypeConfig | undefined,
): boolean => config?.type === 'string' && !config.import;

/**
 * The `formatType` entry behind the type `getScalar` gives this schema when
 * that type is not a built-in `Date`, so generated code has to convert its
 * values with the entry's own functions. Only strings take a mapped type, and
 * enums and constants keep their literal types.
 */
export function getCustomFormatType(
  schema: OpenApiSchemaObject,
  override: NormalizedOverrideOutput,
): NormalizedFormatTypeConfig | undefined {
  if (
    isBooleanJsonSchema(schema) ||
    !isStringLikeSchema(schema) ||
    schema.enum ||
    schema.const !== undefined ||
    isDateFormatType(schema.format, override)
  ) {
    return undefined;
  }
  return getFormatTypeConfig(schema.format, override);
}

/**
 * The context for the string member of a `type: [...]` union such as
 * `['string', 'number']`, which keeps a custom `formatType` format a plain
 * string: only string schemas take a custom type (see
 * {@link getCustomFormatType}), so nothing converts the union's values. The
 * other members keep the context.
 */
export function getUnionMemberContext(
  context: ContextSpec,
  format: string | undefined,
): ContextSpec {
  const { override } = context.output;
  if (
    !getFormatTypeConfig(format, override) ||
    isDateFormatType(format, override)
  ) {
    return context;
  }
  return {
    ...context,
    output: {
      ...context.output,
      override: {
        ...override,
        useDates: false,
        formatType: Object.fromEntries(
          Object.entries(override.formatType ?? {}).filter(
            ([key]) => key !== format,
          ),
        ),
      },
    },
  };
}

/**
 * The first schema in a tree whose values take a custom `formatType` that
 * `matches`, for paths that can only pass such values through unconverted.
 */
export function findCustomFormatType(
  schemaOrRef: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
  matches: (config: NormalizedFormatTypeConfig) => boolean = () => true,
  seenRefs = new Set<string>(),
):
  | { format: string | undefined; config: NormalizedFormatTypeConfig }
  | undefined {
  if (!context.output.override.formatType) return undefined;
  return findSchemaFormat(
    schemaOrRef,
    context,
    (schema) => {
      const config = getCustomFormatType(schema, context.output.override);
      return config && matches(config)
        ? { format: schema.format, config }
        : undefined;
    },
    seenRefs,
  );
}

function findSchemaFormat<T>(
  schemaOrRef: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
  match: (schema: OpenApiNonBooleanSchemaObject) => T | undefined,
  seenRefs = new Set<string>(),
): T | undefined {
  if (schemaOrRef === undefined || isBooleanJsonSchema(schemaOrRef)) {
    return undefined;
  }
  if ('$ref' in schemaOrRef && typeof schemaOrRef.$ref === 'string') {
    if (seenRefs.has(schemaOrRef.$ref)) return undefined;
    seenRefs.add(schemaOrRef.$ref);
    return findSchemaFormat(
      resolveRef<OpenApiSchemaObject>(
        schemaOrRef as OpenApiReferenceObject,
        context,
      ).schema,
      context,
      match,
      seenRefs,
    );
  }
  const schema = schemaOrRef as OpenApiNonBooleanSchemaObject;
  const found = match(schema);
  if (found !== undefined) return found;
  const children: unknown[] = [
    ...Object.values(schema.properties ?? {}),
    ...(Array.isArray(schema.items) ? schema.items : [schema.items]),
    ...((schema.prefixItems as unknown[] | undefined) ?? []),
    schema.additionalProperties ?? schema.unevaluatedProperties,
    ...(schema.allOf ?? []),
    ...(schema.oneOf ?? []),
    ...(schema.anyOf ?? []),
  ];
  for (const child of children) {
    if (child === null || typeof child !== 'object') continue;
    const childMatch = findSchemaFormat(
      child as OpenApiSchemaObject | OpenApiReferenceObject,
      context,
      match,
      seenRefs,
    );
    if (childMatch !== undefined) return childMatch;
  }
  return undefined;
}

/** The contexts {@link getUnnamedValueContext} made, to their originals. */
const unnamedValueContexts = new WeakMap<object, ContextSpec>();

/**
 * With Zod schema output the generated types are the schemas' input, where a
 * mapped value is still its wire string: only the schemas convert it. The zod
 * client's `generateReusableSchemas` makes a string `schemas` path Zod too.
 */
export const hasZodSchemaTypes = (context: Pick<ContextSpec, 'output'>) => {
  const { output } = context;
  if (unnamedValueContexts.has(context)) return false;
  return isObject(output.schemas)
    ? output.schemas.type === 'zod'
    : !!output.schemas &&
        output.client === 'zod' &&
        output.override.zod.generateReusableSchemas;
};

/**
 * The context for code handling an operation's own body or response value
 * where its type is not named: a bare value or an array of them. getScalar
 * types such a value with the mapped type even with Zod schema output, so the
 * model format type there is the custom one. A `$ref` or an object level has a
 * named type (an inline object gets an alias), from where
 * {@link getNamedValueContext} gives the original context back.
 */
export const getUnnamedValueContext = (context: ContextSpec): ContextSpec => {
  if (!hasZodSchemaTypes(context)) return context;
  const unnamed = { ...context };
  unnamedValueContexts.set(unnamed, context);
  return unnamed;
};

/** The context for a named value, see {@link getUnnamedValueContext}. */
export const getNamedValueContext = (context: ContextSpec): ContextSpec =>
  unnamedValueContexts.get(context) ?? context;

/**
 * {@link getCustomFormatType} for code that handles the values the generated
 * types describe (mocks, factories, `useDatesTransform`, query and form
 * values).
 */
export const getModelFormatType = (
  schema: OpenApiSchemaObject,
  context: Pick<ContextSpec, 'output'>,
) =>
  hasZodSchemaTypes(context)
    ? undefined
    : getCustomFormatType(schema, context.output.override);

/** {@link findCustomFormatType} for such code, see {@link getModelFormatType}. */
export const findModelFormatType = (
  schemaOrRef: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
  matches?: (config: NormalizedFormatTypeConfig) => boolean,
) =>
  hasZodSchemaTypes(context)
    ? undefined
    : findCustomFormatType(schemaOrRef, context, matches);

/** A formatted member whose model type cannot be represented by its wire literal. */
export const hasNonLiteralModelFormat = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean => {
  const { override } = context.output;
  if (
    (!override.useDates && !override.formatType) ||
    getStandardSchemaLibrary(context.output)
  ) {
    return false;
  }
  return (
    findSchemaFormat(schema, context, (member) =>
      ((member.type === 'string' ||
        (Array.isArray(member.type) && member.type.includes('string'))) &&
        isDateModelSchema(member, override)) ||
      getModelFormatType(member, context) !== undefined
        ? true
        : undefined,
    ) === true
  );
};

export { getReferencedFormatTypeImports };

/** The `decode` and `encode` imports that generated `code` references. */
export const getFormatTypeFunctionImports = (
  code: string,
  override: Pick<NormalizedOverrideOutput, 'formatType'>,
): GeneratorImport[] =>
  getReferencedFormatTypeImports(code, override, (config) => [
    config.decodeImport,
    config.encodeImport,
  ]);

/** A call of a `formatType` function expression such as `decode`. */
export const callFormatTypeFunction = (fn: string, argument: string) =>
  `${/^[\w$.]+$/.test(fn) ? fn : `(${fn})`}(${argument})`;

/** The generation error for a path that cannot convert a mapped format. */
export const getFormatTypeError = (
  format: string | undefined,
  config: NormalizedFormatTypeConfig,
  requirement: string,
) =>
  new Error(`override.formatType.${format} (${config.type}): ${requirement}`);

/** Bridge type for enum values extracted from OpenAPI schemas infected by AnyOtherAttribute */
type SchemaEnumValue = string | number | boolean | null;

/**
 * Returns true when a schema describes a raw binary string scalar — i.e. one
 * that getScalar's `case 'string':` branch would coerce to `Blob` outside a
 * url-encoded context (see the formDataContext.urlEncoded gate below). Shared
 * with resolveValue so the component-`$ref` urlEncoded short-circuit and the
 * inline scalar path stay in lockstep when new binary shapes are added
 * (#1624 / #3395 / #2410).
 *
 * Accepts OAS 3.1 nullable unions (`type: ['string', 'null']`) since getScalar
 * normalizes those into `case 'string':` before invoking this predicate.
 */
export function isBinaryScalarSchema(schema: OpenApiSchemaObject): boolean {
  if (isBooleanJsonSchema(schema) || !isStringLikeSchema(schema)) {
    return false;
  }
  if (schema.format === 'binary') {
    return true;
  }
  // The @scalar/openapi-parser upgrader rewrites format: binary to
  // contentMediaType: application/octet-stream during Swagger 2.0 / OAS 3.0 →
  // OAS 3.1 upgrades; treat the upgraded shape the same. A non-empty
  // contentEncoding signals an encoded string payload (e.g. base64), not raw
  // binary.
  const contentMediaType = schema.contentMediaType;
  const contentEncoding = schema.contentEncoding;
  return isOctetStreamContentType(contentMediaType) && !contentEncoding;
}

export interface GlobalTypeNames {
  blob: string;
  file: string;
  promise: string;
  record: string;
  response: string;
  array: string;
  partial: string;
}

// Keyed by spec, then by the component naming overrides, since one spec can be
// generated by several outputs whose prefixes/suffixes decide the collision.
const globalTypeNamesCache = new WeakMap<
  object,
  WeakMap<object, GlobalTypeNames>
>();
const noComponentOverrides = {};
const noSpec: Partial<OpenApiDocument> = {};

/**
 * Returns the names to emit for built-ins, as types and as values. A component
 * with the same name (e.g. a `File` metadata schema) shadows the global wherever
 * both live in one module, so the global is qualified with `globalThis.` in that
 * case (#4259, #5001).
 */
export function getGlobalTypeNames(
  context: GlobalTypeContext,
): GlobalTypeNames {
  // Hand-built contexts (tests, programmatic callers) may omit these.
  const spec = context.spec ?? noSpec;
  const overrides: Partial<
    Record<
      'schemas' | 'responses' | 'requestBodies' | 'parameters',
      { prefix?: string; suffix?: string }
    >
  > =
    (
      context.output.override as
        | Partial<typeof context.output.override>
        | undefined
    )?.components ?? noComponentOverrides;

  let specCache = globalTypeNamesCache.get(spec);
  if (!specCache) {
    specCache = new WeakMap();
    globalTypeNamesCache.set(spec, specCache);
  }
  const cached = specCache.get(overrides);
  if (cached) {
    return cached;
  }

  const { components } = spec;
  const sections = [
    [components?.schemas, overrides.schemas],
    [components?.responses, overrides.responses],
    [components?.requestBodies, overrides.requestBodies],
    [components?.parameters, overrides.parameters],
  ] as const;

  const componentNames = new Set<string>();
  for (const [section, { prefix = '', suffix = '' } = {}] of sections) {
    for (const baseName of getComponentBaseNames(section).values()) {
      componentNames.add(
        sanitize(`${prefix}${baseName}${suffix}`, {
          underscore: '_',
          whitespace: '_',
          dash: true,
          es5keyword: true,
          es5IdentifierName: true,
        }),
      );
    }
  }

  const qualify = (name: string) =>
    componentNames.has(name) ? `globalThis.${name}` : name;
  const names = {
    blob: qualify('Blob'),
    file: qualify('File'),
    promise: qualify('Promise'),
    record: qualify('Record'),
    response: qualify('Response'),
    array: qualify('Array'),
    partial: qualify('Partial'),
  };
  specCache.set(overrides, names);
  return names;
}

/** @deprecated Use {@link getGlobalTypeNames}. */
export const getBinaryTypeNames = getGlobalTypeNames;

/**
 * Applies {@link getGlobalTypeNames} to a constant template of orval itself, such
 * as a runtime helper. Text from the spec or the config must not pass through
 * here: call it before such text is inserted.
 */
export function qualifyTemplate(
  template: string,
  context: GlobalTypeContext,
): string {
  const { promise, record, response, array, partial } =
    getGlobalTypeNames(context);
  return template
    .replaceAll(/(?<![\w$.])Promise(?=<|\.\w)/g, promise)
    .replaceAll(/(?<![\w$.])Record(?=<)/g, record)
    .replaceAll(/(?<![\w$.])Response(?![\w$])/g, response)
    .replaceAll(/(?<![\w$.])Array(?=<|\.\w)/g, array)
    .replaceAll(/(?<![\w$.])Partial(?=<)/g, partial);
}

interface GetScalarOptions {
  item: OpenApiSchemaObject;
  name?: string;
  context: ContextSpec;
  formDataContext?: FormDataContext;
}

/**
 * Return the typescript equivalent of open-api data type
 *
 * @param item
 * @ref https://github.com/OAI/OpenAPI-Specification/blob/main/versions/3.1.1.md#data-types
 */
const booleanSchemaScalar = (value: 'unknown' | 'never'): ScalarValue => ({
  value,
  isEnum: false,
  hasReadonlyProps: false,
  type: 'unknown',
  imports: [],
  schemas: [],
  isRef: false,
  dependencies: [],
});

export function getScalar({
  item,
  name,
  context,
  formDataContext,
}: GetScalarOptions): ScalarValue {
  if (item === true) {
    return booleanSchemaScalar('unknown');
  }
  // Negating the empty schema rejects every value, like boolean false.
  if (item === false || isEmptySchemaObject(item.not)) {
    return booleanSchemaScalar('never');
  }

  // Bridge assertions: extract typed values from AnyOtherAttribute-infected schema
  const schemaEnum = item.enum as SchemaEnumValue[] | undefined;
  const schemaType = item.type as
    | OpenApiPrimitiveSchemaType
    | OpenApiPrimitiveSchemaType[]
    | undefined;
  const schemaReadOnly = item.readOnly;
  const schemaExample = item.example as unknown;
  const schemaExamples = item.examples as Parameters<
    typeof resolveExampleRefs
  >[0];
  const schemaConst = item.const as unknown;
  const schemaFormat = item.format as string | undefined;

  const nullable =
    Array.isArray(schemaType) && schemaType.includes('null') ? ' | null' : '';

  const enumItems = schemaEnum?.filter(
    (enumItem): enumItem is Exclude<SchemaEnumValue, null> => enumItem !== null,
  );

  let itemType:
    | OpenApiPrimitiveSchemaType
    | OpenApiPrimitiveSchemaType[]
    | undefined = schemaType;
  if (!itemType && item.items) {
    item.type = 'array';
    itemType = 'array';
  }
  if (Array.isArray(schemaType) && schemaType.includes('null')) {
    const typesWithoutNull = schemaType.filter(
      (x): x is OpenApiPrimitiveSchemaType => x !== 'null',
    );
    itemType =
      typesWithoutNull.length === 1 ? typesWithoutNull[0] : typesWithoutNull;
  }
  if (isNullOnlyEnum(item)) {
    itemType = 'null';
  }

  switch (itemType) {
    case 'number':
    case 'integer': {
      let value =
        context.output.override.useBigInt &&
        (schemaFormat === 'int64' || schemaFormat === 'uint64')
          ? 'bigint'
          : 'number';
      let isEnum = false;

      if (enumItems) {
        value = enumItems.map((enumItem) => toJsLiteral(enumItem)).join(' | ');
        isEnum = true;
      }

      value += nullable;

      // Keep the type value a string. Numeric `const` values (common from
      // FastAPI/Pydantic Literal[int] fields that also emit `enum`) must not
      // replace the union with a raw number, or getTypeConstEnum crashes on
      // `value.endsWith(...)` (#3758).
      if (schemaConst !== undefined) {
        value = `${toTypeLiteral(schemaConst, context.output.override)}${nullable}`;
      }

      return {
        value,
        isEnum,
        type: 'number',
        schemas: [],
        imports: [],
        isRef: false,
        hasReadonlyProps: schemaReadOnly ?? false,
        dependencies: [],
        example: schemaExample,
        examples: resolveExampleRefs(schemaExamples, context),
      };
    }

    case 'boolean': {
      let value = 'boolean';

      if (
        enumItems &&
        !(enumItems.includes(true) && enumItems.includes(false))
      ) {
        value = enumItems.map((enumItem) => toJsLiteral(enumItem)).join(' | ');
      }

      value += nullable;

      // Same string-coercion as integer/number so const never becomes a
      // non-string type-value for downstream enum helpers (#3758).
      if (schemaConst !== undefined) {
        value = `${toTypeLiteral(schemaConst, context.output.override)}${nullable}`;
      }

      return {
        value: value,
        type: 'boolean',
        isEnum: false,
        schemas: [],
        imports: [],
        isRef: false,
        hasReadonlyProps: schemaReadOnly ?? false,
        dependencies: [],
        example: schemaExample,
        examples: resolveExampleRefs(schemaExamples, context),
      };
    }

    case 'array': {
      const { value, ...rest } = getArray({
        schema: item,
        name,
        context,
        formDataContext,
      });
      return {
        value: value + nullable,
        ...rest,
        dependencies: rest.dependencies,
      };
    }

    case 'string': {
      let value = 'string';
      let isEnum = false;

      if (enumItems) {
        value = enumItems
          .map((enumItem) => toJsLiteral(enumItem))
          .filter(Boolean)
          .join(` | `);

        isEnum = true;
      }

      // application/x-www-form-urlencoded bodies are built with URLSearchParams,
      // whose values are always strings. Skip Blob/file coercion so file/binary
      // fields stay `string`; enum unions computed above are left intact (#1624).
      if (!formDataContext?.urlEncoded) {
        const { blob, file } = getGlobalTypeNames(context);
        if (schemaFormat === 'binary') {
          // In multipart/form-data context, accept both Blob and File so the
          // filename is preserved in the Content-Disposition header (#3662).
          // Blob | File is wider than the original Blob, so existing callers
          // keep compiling (#3915).
          value = formDataContext ? `${blob} | ${file}` : blob;
        } else if (formDataContext?.atPart) {
          const fileType = getFormDataFieldFileType(
            item,
            formDataContext.partContentType,
          );
          if (fileType) {
            value =
              fileType === 'binary'
                ? `${blob} | ${file}`
                : `${blob} | ${file} | string`;
          }
        } else if (isBinaryScalarSchema(item)) {
          // The previous arm caught format: binary directly; this matches the
          // OAS 3.1 contentMediaType: application/octet-stream variant via the
          // shared predicate so any future binary shapes added there flow
          // through here too (#2410). In multipart context accept both Blob and
          // File so existing callers keep compiling (#3915).
          value = formDataContext ? `${blob} | ${file}` : blob;
        }
      }

      const formatImports: GeneratorImport[] = [];
      const formatResolved = resolveFormatType(
        schemaFormat,
        context.output.override,
      );
      // An enum keeps its literals, whatever its format maps to.
      if (
        formatResolved &&
        // A Valibot or Effect schema is what converts dates, and only when it
        // validates.
        !getStandardSchemaLibrary(context.output) &&
        !isEnum
      ) {
        value = formatResolved.type;
        if (formatResolved.import) formatImports.push(formatResolved.import);
      }

      value += nullable;

      // Presence, not truthiness: `const: ''` / `0` / `false` are all real
      // constants, and a truthiness check dropped them back to the wide type.
      // The nullable suffix has to be re-applied because this overwrites the
      // value assigned above, which is how the number and boolean branches do
      // it too.
      if (schemaConst !== undefined) {
        // A non-string `const` under `type: string` is another mismatch; the
        // helper renders whichever literal the value actually is. Previously
        // this reached the string escaper with a non-string and threw.
        value = `${toTypeLiteral(schemaConst, context.output.override)}${nullable}`;
      }

      return {
        value: value,
        isEnum,
        type: 'string',
        imports: formatImports,
        schemas: [],
        isRef: false,
        hasReadonlyProps: schemaReadOnly ?? false,
        dependencies: [],
        example: schemaExample,
        examples: resolveExampleRefs(schemaExamples, context),
      };
    }

    case 'null': {
      // Some OAS 3.1 generators emit a nullable composition in the
      // non-canonical form `{ type: 'null', allOf|oneOf|anyOf: [...] }`
      // (e.g. Swashbuckle with UseAllOfToExtendReferenceSchemas; passed
      // through by @scalar/openapi-upgrader) rather than the canonical
      // `{ anyOf: [...], type: 'null' }` member form. Treat the composition as
      // the value and `null` as a union member so this yields `T | null`
      // instead of collapsing to `null` and dropping the refs.
      const itemAllOf = item.allOf as unknown[] | undefined;
      const itemOneOf = item.oneOf as unknown[] | undefined;
      const itemAnyOf = item.anyOf as unknown[] | undefined;
      let separator: 'allOf' | 'oneOf' | 'anyOf' | undefined;
      if (itemAllOf?.length) {
        separator = 'allOf';
      } else if (itemOneOf?.length) {
        separator = 'oneOf';
      } else if (itemAnyOf?.length) {
        separator = 'anyOf';
      }
      if (separator) {
        // Drop the consumed `type: 'null'` before delegating: its nullability
        // is carried by `nullable` below, and leaving it on the schema makes
        // combineSchemas' merged-properties recursion re-enter this `case` and
        // collapse the object part back to `null`.
        const schemaWithoutNull = Object.fromEntries(
          Object.entries(item as Record<string, unknown>).filter(
            ([key]) => key !== 'type',
          ),
        ) as OpenApiSchemaObject;
        return combineSchemas({
          schema: schemaWithoutNull,
          name,
          separator,
          context,
          nullable: nullable || ' | null',
          formDataContext,
        });
      }

      return {
        value: 'null',
        isEnum: false,
        type: 'null',
        imports: [],
        schemas: [],
        isRef: false,
        hasReadonlyProps: schemaReadOnly ?? false,
        dependencies: [],
      };
    }

    default: {
      if (Array.isArray(itemType)) {
        // The string member types a format `getUnionMemberContext` leaves
        // unmapped as a plain string.
        const unmapsFormat =
          getUnionMemberContext(context, schemaFormat) !== context;
        const anyOfVariants = itemType.map((type) =>
          Object.assign(
            {},
            item,
            { type },
            type === 'string' && unmapsFormat ? { format: undefined } : {},
          ),
        ) as OpenApiSchemaObject[];
        return combineSchemas({
          schema: { anyOf: anyOfVariants } as OpenApiSchemaObject,
          name,
          separator: 'anyOf',
          context,
          nullable,
        });
      }

      if (enumItems) {
        const value = enumItems
          .map((enumItem) => toJsLiteral(enumItem))
          .filter(Boolean)
          .join(` | `);

        return {
          value: value + nullable,
          isEnum: true,
          type: 'string',
          imports: [],
          schemas: [],
          isRef: false,
          hasReadonlyProps: schemaReadOnly ?? false,
          dependencies: [],
          example: schemaExample,
          examples: resolveExampleRefs(schemaExamples, context),
        };
      }

      // Determine if we should pass form-data context:
      // - atPart: false -> always pass (navigating to properties)
      // - atPart: true + combiner -> pass (combiner members are still the same part)
      // - atPart: true + plain object -> don't pass (nested properties are JSON)
      const hasCombiners = (item.allOf ?? item.anyOf ?? item.oneOf) as
        | unknown[]
        | undefined;
      const shouldPassContext =
        formDataContext?.atPart === false ||
        (formDataContext?.atPart && hasCombiners);

      const { value, ...rest } = getObject({
        item,
        name,
        context,
        nullable,
        formDataContext: shouldPassContext ? formDataContext : undefined,
      });
      return { value: value, ...rest };
    }
  }
}
