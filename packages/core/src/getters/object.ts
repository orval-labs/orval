import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { resolveExampleRefs, resolveValue } from '../resolvers';
import { resolveObject } from '../resolvers/object';
import { atRequestEnumPath } from '../schema-graph/read-only';
import {
  getRequiredOnlyAnyOf,
  requiresDeclaredProperty,
} from '../schema-graph/schema-keys';
import type { SchemaType } from '../types';
import {
  type ContextSpec,
  type GeneratorImport,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  PropertySortOrder,
  type ScalarValue,
} from '../types';
import {
  compareNatural,
  getComponentBaseNameSet,
  isInlineSchema,
  isObject,
  isString,
  jsDoc,
  jsStringLiteralEscape,
  pascal,
  toJsLiteral,
  toObjectSchema,
  toTypeLiteral,
} from '../utils';
import { conventionName } from '../utils/case';
import { combineSchemas } from './combine';
import { getAliasedImports, getImportAliasForRefOrValue } from './imports';
import { getKey, getPropertyNameCollisionKeys } from './keys';
import { getRefInfo } from './ref';
import { getGlobalTypeNames, hasNonLiteralModelFormat } from './scalar';

interface PropertyNamesKeyType {
  value: string;
  imports: GeneratorImport[];
  dependencies: string[];
}

function getPropertyNamesEnumKeyType(
  item: OpenApiSchemaObject,
): PropertyNamesKeyType | undefined {
  if (
    isBooleanJsonSchema(item) ||
    !('propertyNames' in item) ||
    !item.propertyNames
  ) {
    return undefined;
  }

  const propertyNames = item.propertyNames as {
    enum?: unknown[];
    const?: unknown;
  };

  if (Array.isArray(propertyNames.enum)) {
    const enumValues = propertyNames.enum.filter((val): val is string =>
      isString(val),
    );

    if (enumValues.length > 0) {
      return {
        value: enumValues
          .map((val) => `'${jsStringLiteralEscape(val)}'`)
          .join(' | '),
        imports: [],
        dependencies: [],
      };
    }
  }

  if (isString(propertyNames.const)) {
    return {
      value: `'${jsStringLiteralEscape(propertyNames.const)}'`,
      imports: [],
      dependencies: [],
    };
  }

  return undefined;
}

/**
 * Resolve a narrowed key type from OpenAPI 3.1 propertyNames.
 * Supports inline enum/const and $ref string enums.
 */
function getPropertyNamesKeyType(
  item: OpenApiSchemaObject,
  context: ContextSpec,
): PropertyNamesKeyType | undefined {
  if (isBooleanJsonSchema(item)) {
    return undefined;
  }
  const inlineKeyType = getPropertyNamesEnumKeyType(item);
  if (inlineKeyType) {
    return inlineKeyType;
  }

  const propertyNames = item.propertyNames;
  if (!propertyNames || isInlineSchema(propertyNames)) {
    return undefined;
  }

  const resolvedValue = resolveValue({
    schema: propertyNames,
    context,
  });

  const originalSchema = resolvedValue.originalSchema;
  if (isBooleanJsonSchema(originalSchema)) {
    return undefined;
  }
  const resolvedConst = originalSchema.const;
  const isStringConst =
    resolvedValue.type === 'string' && isString(resolvedConst);

  if (!resolvedValue.isEnum && !isStringConst) {
    return undefined;
  }

  return {
    value: resolvedValue.value,
    imports: resolvedValue.imports,
    dependencies: resolvedValue.dependencies,
  };
}

/**
 * True when `propertyNames` narrows the key type to a finite set of literals
 * — an inline `enum`/`const`, or a `$ref` to a string enum/const — the only
 * cases `getObject` types as `Partial<Record<K, V>>` rather than a plain
 * index signature. Anything else under `propertyNames` (`format`, `pattern`,
 * `minLength`, or its absence) types as `[key: string]: V`, which an
 * `Object.keys` loop can index without a compile error. Callers outside this
 * module (the date transform's map-traversal gate) should use this instead
 * of re-deriving the predicate, so both stay in lockstep with `getObject`.
 */
export function hasNarrowedPropertyNames(
  item: OpenApiSchemaObject,
  context: ContextSpec,
): boolean {
  return getPropertyNamesKeyType(item, context) !== undefined;
}

/**
 * Generate index signature key type based on propertyNames enum or const
 * Returns union type string like "'foo' | 'bar'", "'x'", or 'string' if neither
 */
function getIndexSignatureKey(item: OpenApiSchemaObject): string {
  return getPropertyNamesEnumKeyType(item)?.value ?? 'string';
}

function getPropertyNamesRecordType(
  item: OpenApiSchemaObject,
  valueType: string,
  context: ContextSpec,
): (PropertyNamesKeyType & { value: string }) | undefined {
  const keyType = getPropertyNamesKeyType(item, context);
  if (!keyType) {
    return undefined;
  }

  const record = `Partial<${getGlobalTypeNames(context).record}<${keyType.value}, ${valueType}>>`;
  return {
    ...keyType,
    value: context.output.override.useReadonly
      ? `globalThis.Readonly<${record}>`
      : record,
  };
}

/**
 * Context for form request body (multipart/form-data and
 * application/x-www-form-urlencoded) type generation.
 * Discriminated union with two states:
 *
 * 1. `{ atPart: false, encoding }` - At form root, before property iteration
 *    - May traverse through allOf/anyOf/oneOf to reach properties
 *    - Carries encoding map so getObject can look up `encoding[key]`
 *
 * 2. `{ atPart: true, partContentType }` - At a multipart part (top-level property)
 *    - `partContentType` = Encoding Object's `contentType` for this part
 *    - Used by getScalar for file type detection (precedence over contentMediaType)
 *    - Arrays pass this through to items; combiners inside arrays also get context
 *
 * `urlEncoded` marks an application/x-www-form-urlencoded body. Such bodies are
 * built with URLSearchParams, whose values are always strings, so getScalar
 * keeps file/binary fields as `string` instead of `Blob` (#1624).
 *
 * `undefined` means not in form context (or nested inside plain object field = JSON)
 */
export type FormDataContext =
  | {
      atPart: false;
      encoding: Record<string, { contentType?: string }>;
      urlEncoded?: boolean;
    }
  | { atPart: true; partContentType?: string; urlEncoded?: boolean };

interface GetObjectOptions {
  item: OpenApiSchemaObject;
  name?: string;
  context: ContextSpec;
  nullable: string;
  /**
   * Multipart/form-data context for file type handling.
   * @see FormDataContext
   */
  formDataContext?: FormDataContext;
}

/**
 * True when a schema is a closed object with no declared properties, i.e. it
 * admits only `{}`: the effective `additionalProperties ??
 * unevaluatedProperties` is `false`, and nothing else can contribute a key.
 *
 * - `patternProperties` with at least one pattern still allows matching keys;
 *   an empty map allows nothing.
 * - In-place conditional applicators (`if`/`then`/`else`, `dependentSchemas`)
 *   can evaluate properties that `unevaluatedProperties: false` then allows,
 *   and getObject does not model them.
 * - Composition keywords (`allOf`/`oneOf`/`anyOf`) are resolved elsewhere and
 *   contribute their own keys.
 *
 * See #4429.
 */
export function isClosedEmptyObjectSchema(
  schema: OpenApiSchemaObject,
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  const item = schema as OpenApiNonBooleanSchemaObject &
    Record<string, unknown>;
  const hasKeys = (value: unknown): boolean =>
    isObject(value) && Object.keys(value).length > 0;
  return (
    (item.additionalProperties ?? item.unevaluatedProperties) === false &&
    !hasKeys(item.properties) &&
    !hasKeys(item.patternProperties) &&
    item.if === undefined &&
    item.then === undefined &&
    item.else === undefined &&
    item.dependentSchemas === undefined &&
    item.allOf === undefined &&
    item.oneOf === undefined &&
    item.anyOf === undefined
  );
}

/**
 * Return the output type from an object
 *
 * @param item item with type === "object"
 */
export function getObject({
  item,
  name,
  context,
  nullable,
  formDataContext,
}: GetObjectOptions): ScalarValue {
  if (!isInlineSchema(item)) {
    const { name } = getRefInfo((item as OpenApiReferenceObject).$ref, context);
    return {
      value: name + nullable,
      imports: [{ name }],
      schemas: [],
      isEnum: false,
      type: 'object',
      isRef: true,
      hasReadonlyProps: Boolean((item as Record<string, unknown>).readOnly),
      dependencies: [name],
      example: (item as Record<string, unknown>).example,
      examples: resolveExampleRefs(
        (item as Record<string, unknown>).examples as
          | Record<string, OpenApiReferenceObject | { value?: unknown }>
          | undefined,
        context,
      ),
    };
  }

  const objectItem = toObjectSchema(item);
  const schemaItem = objectItem as OpenApiNonBooleanSchemaObject &
    Record<string, unknown>;
  const itemAllOf = schemaItem.allOf;
  const itemOneOf = schemaItem.oneOf;
  const itemAnyOf = schemaItem.anyOf;
  const itemType = schemaItem.type as string | string[] | undefined;
  const readonly = context.output.override.useReadonly ? 'readonly ' : '';
  const requiredAlternatives = itemAnyOf && getRequiredOnlyAnyOf(schemaItem);

  if ((itemAllOf || itemOneOf || itemAnyOf) && !requiredAlternatives) {
    const separator = itemAllOf ? 'allOf' : itemOneOf ? 'oneOf' : 'anyOf';

    // A nullable object spelled as the explicit OAS 3.1 composition
    // `anyOf|oneOf: [{ inline object with properties }, { type: 'null' }]` must
    // keep its `name` so nested enum properties are extracted into named
    // `as const` consts. Routing it through combineSchemas resolves the object
    // member with `combined: true` and an undefined propName, which drops the
    // name and inlines those enums. Divert the single object member to the
    // property-iteration path instead — the same fix #3340 applied one level
    // down for the `type: ['object', 'null']` shape. See issue #3563.
    // Real unions, `$ref` object members, primitive members, and empty objects
    // keep the combineSchemas behavior via the guard below.
    //
    // Read members from the active `separator` (not `itemAnyOf ?? itemOneOf`)
    // so this check and the combineSchemas fallback below operate on the same
    // composition. `allOf` is intersection, not a nullable union, so it yields
    // no members here and always falls through to combineSchemas.
    const members =
      separator === 'anyOf'
        ? itemAnyOf
        : separator === 'oneOf'
          ? itemOneOf
          : undefined;
    if (members) {
      const isNullMember = (
        member: OpenApiSchemaObject | OpenApiReferenceObject,
      ): boolean => {
        if (!isInlineSchema(member) || isBooleanJsonSchema(member)) {
          return false;
        }
        const memberType = member.type as string | string[] | undefined;
        return (
          memberType === 'null' ||
          (Array.isArray(memberType) &&
            memberType.length === 1 &&
            memberType[0] === 'null')
        );
      };

      const nonNullMembers = members.filter((member) => !isNullMember(member));
      const nonNullMember = nonNullMembers[0];
      // Bridge assertion: AnyOtherAttribute infects member property access to
      // `any`; cast to the documented shapes after excluding `$ref` members.
      const nonNullMemberType =
        nonNullMember &&
        isInlineSchema(nonNullMember) &&
        !isBooleanJsonSchema(nonNullMember)
          ? (nonNullMember.type as string | string[] | undefined)
          : undefined;
      const nonNullMemberProperties =
        nonNullMember &&
        isInlineSchema(nonNullMember) &&
        !isBooleanJsonSchema(nonNullMember)
          ? nonNullMember.properties
          : undefined;

      const isNullableObjectComposition =
        members.some(isNullMember) &&
        /* oxlint-disable typescript/no-unnecessary-condition */
        nonNullMembers.length === 1 &&
        nonNullMember !== undefined &&
        isInlineSchema(nonNullMember) &&
        (nonNullMemberType === 'object' ||
          (nonNullMemberType === undefined &&
            nonNullMemberProperties !== undefined)) &&
        nonNullMemberProperties !== undefined &&
        Object.keys(nonNullMemberProperties).length > 0;
      /* oxlint-enable typescript/no-unnecessary-condition */

      if (isNullableObjectComposition) {
        // `nullable` is empty for the composition form (the null lives in a
        // member, not on the parent), so synthesize ` | null`; the
        // property-iteration path appends it to the rendered object.
        return getObject({
          item: nonNullMember,
          name,
          context,
          nullable: nullable || ' | null',
          formDataContext,
        });
      }
    }

    return combineSchemas({
      schema: schemaItem,
      name,
      separator,
      context,
      nullable,
      formDataContext,
    });
  }

  if (Array.isArray(itemType)) {
    const typeArray = itemType;
    // A nullable object (`type: ['object', 'null']`, e.g. OAS 3.0 `nullable: true`
    // after the @scalar upgrade) must stay on the object property-iteration path
    // below so its `name` is preserved and nested enum properties keep being
    // extracted into named consts. Routing it through combineSchemas resolves the
    // object variant with an undefined propName, which drops the name and inlines
    // those enums instead. See issue #3340. Real unions (e.g. `['string', 'number']`)
    // keep the combineSchemas path.
    const nonNullTypes = typeArray.filter((type) => type !== 'null');
    const typeArrayProperties = schemaItem.properties;
    // Only divert when there are properties to walk — an empty nullable object
    // has no nested enums to extract, and routing it through the property path
    // would render it as `unknown` instead of `{ [key: string]: unknown }`.
    const isNullableObject =
      nonNullTypes.length === 1 &&
      nonNullTypes[0] === 'object' &&
      typeArrayProperties !== undefined &&
      Object.keys(typeArrayProperties).length > 0;

    if (!isNullableObject) {
      // Bridge: item is OpenApiSchemaObject which includes AnyOtherAttribute index signature.
      // Spreading it directly would carry `any` into the result. Cast to break the chain.
      const baseItem = schemaItem as Record<string, unknown>;
      return combineSchemas({
        schema: {
          anyOf: typeArray.map(
            (type) => ({ ...baseItem, type }) as OpenApiSchemaObject,
          ),
        },
        name,
        separator: 'anyOf',
        context,
        nullable,
      });
    }
    // Fall through to the property-iteration path; `nullable` already carries
    // the ` | null` computed by getScalar for this type array.
  }

  const itemProperties = schemaItem.properties;

  if (itemProperties && Object.entries(itemProperties).length > 0) {
    const entries = Object.entries(itemProperties);
    if (context.output.propertySortOrder === PropertySortOrder.ALPHABETICAL) {
      entries.sort((a, b) => {
        return compareNatural(a[0], b[0]);
      });
    }

    // Phase 1: detect property-name collisions from namingConvention
    const propertyConvention =
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      context.output.override.namingConvention?.properties;
    const collisionKeys = getPropertyNameCollisionKeys(
      entries.map(([key]) => key),
      propertyConvention
        ? (name) => conventionName(name, propertyConvention)
        : undefined,
    );

    const acc: ScalarValue = {
      imports: [],
      schemas: [],
      value: '',
      isEnum: false,
      type: 'object' as SchemaType,
      isRef: false,
      hasReadonlyProps: false,
      useTypeAlias: false,
      dependencies: [],
      example: schemaItem.example,
      examples: resolveExampleRefs(
        schemaItem.examples as
          | Record<string, OpenApiReferenceObject | { value?: unknown }>
          | undefined,
        context,
      ),
    };
    const constObject = entries.every(
      ([, property]) => !isBooleanJsonSchema(property) && 'const' in property,
    )
      ? { properties: [] as string[], requiredKeys: [] as string[] }
      : undefined;
    const itemRequired = schemaItem.required;
    const minProperties = requiresDeclaredProperty(schemaItem);
    const alternatives =
      requiredAlternatives ??
      (minProperties ? entries.map(([key]) => [key]) : undefined);
    const requiredPropertyTypes = alternatives
      ? new Map<string, string>()
      : undefined;
    for (const [index, [key, schema]] of entries.entries()) {
      const isRequired = (
        Array.isArray(itemRequired) ? itemRequired : []
      ).includes(key);

      let propName = '';

      if (name) {
        const isKeyStartWithUnderscore = key.startsWith('_');

        propName += pascal(
          `${isKeyStartWithUnderscore ? '_' : ''}${name}_${key}`,
        );
      }

      const isNameAlreadyTaken = getComponentBaseNameSet(
        context.spec.components?.schemas,
      ).has(propName);

      if (isNameAlreadyTaken) {
        propName = propName + 'Property';
      }

      // Transition form context: atPart: false → atPart: true
      // Look up encoding[key].contentType and pass to property resolution.
      // The urlEncoded flag is carried through so nested scalars stay strings.
      const propertyFormDataContext: FormDataContext | undefined =
        formDataContext && !formDataContext.atPart
          ? {
              atPart: true,
              partContentType: formDataContext.encoding[key]?.contentType,
              urlEncoded: formDataContext.urlEncoded,
            }
          : undefined;

      const resolvedValue = resolveObject({
        schema,
        propName,
        context: atRequestEnumPath(context, 'properties', key),
        formDataContext: propertyFormDataContext,
      });

      const propertyReadOnly =
        /* oxlint-disable typescript/no-unnecessary-condition */
        typeof schema === 'object' && schema !== null
          ? (schema as OpenApiNonBooleanSchemaObject).readOnly
          : undefined;
      /* oxlint-enable typescript/no-unnecessary-condition */
      const isReadOnly =
        Boolean(schemaItem.readOnly) || Boolean(propertyReadOnly);
      if (!index) {
        acc.value += '{';
      }

      const doc = jsDoc(schema, true, context);
      const propertyDoc = doc
        ? `${doc
            .trimEnd()
            .split('\n')
            .map((line) => `  ${line}`)
            .join('\n')}\n`
        : '';

      // Propagate readonly state from nested schemas ($ref targets or inline
      // objects), not just this property's own readOnly flag. Otherwise an
      // object whose readonly props come solely from nested schemas is never
      // wrapped in `NonReadonly<>`, leaking the readonly modifier into request
      // body types. See issue #826.
      if (isReadOnly || resolvedValue.hasReadonlyProps) {
        acc.hasReadonlyProps = true;
      }

      const constValue =
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        typeof schema === 'object' && schema !== null && 'const' in schema
          ? schema.const
          : undefined;
      const hasMappedArrayConst =
        context.output.override.useReadonly &&
        Array.isArray(constValue) &&
        hasNonLiteralModelFormat(resolvedValue.originalSchema, context);
      const hasConst = constValue !== undefined && !hasMappedArrayConst;
      const constLiteral =
        constValue !== undefined
          ? toTypeLiteral(constValue, context.output.override, propertyReadOnly)
          : undefined;

      const needsValueImport =
        hasConst && (resolvedValue.isEnum || resolvedValue.type === 'enum');
      const usedResolvedValue = !hasConst || needsValueImport;

      const aliasedImports: GeneratorImport[] = needsValueImport
        ? resolvedValue.imports.map((imp) => ({ ...imp, isConstant: true }))
        : hasConst
          ? []
          : getAliasedImports({ name, context, resolvedValue });

      if (aliasedImports.length > 0) {
        acc.imports.push(...aliasedImports);
      }

      const alias = getImportAliasForRefOrValue({
        context,
        resolvedValue,
        imports: aliasedImports,
      });

      const propValue =
        hasConst && !needsValueImport ? (constLiteral ?? alias) : alias;

      const optionalPropValue =
        context.output.override.useNullForOptional === true
          ? `${propValue} | null`
          : propValue;
      const finalPropValue = isRequired
        ? propValue
        : context.optionalAcceptsUndefined
          ? `${optionalPropValue} | undefined`
          : optionalPropValue;

      const keyName =
        propertyConvention && !collisionKeys.has(key)
          ? conventionName(key, propertyConvention)
          : key;
      const renderedKey = getKey(keyName);
      const propertyKey = `${
        (isReadOnly && !context.output.override.suppressReadonlyModifier) ||
        context.output.override.useReadonly
          ? 'readonly '
          : ''
      }${renderedKey}`;
      if (constObject) {
        if (hasMappedArrayConst) acc.constObjectValueHasDifferentType = true;
        if (isRequired) constObject.requiredKeys.push(keyName);
        const valueKey =
          keyName === '__proto__' ? "['__proto__']" : renderedKey;
        let value = needsValueImport ? alias : toJsLiteral(constValue);
        // A const assertion normally freezes nested tuples. Give a structured
        // property its declared type when the caller opts out of readonly arrays.
        if (
          !needsValueImport &&
          context.output.override.useReadonly &&
          context.output.override.useReadonlyArrays === false &&
          (Array.isArray(constValue) || isObject(constValue))
        ) {
          value += ` as ${constLiteral}`;
        }
        constObject.properties.push(`\n${propertyDoc}  ${valueKey}: ${value},`);
      }
      acc.value += `\n${propertyDoc}  ${propertyKey}${isRequired ? '' : '?'}: ${finalPropValue};`;
      requiredPropertyTypes?.set(
        key,
        `${propertyKey}: ${minProperties ? finalPropValue : propValue};`,
      );
      if (usedResolvedValue) {
        acc.schemas.push(...resolvedValue.schemas);
        acc.dependencies.push(...resolvedValue.dependencies);
      }

      if (entries.length - 1 === index) {
        // OpenAPI 3.1: `unevaluatedProperties` supersedes `additionalProperties`
        // in composed schemas. Both carry boolean | SchemaObject | ReferenceObject
        // and both mean "extra keys are allowed with this value type", so they
        // render identically as an index signature / Record intersection.
        // See issue #2156.
        const additionalProps =
          schemaItem.additionalProperties ?? schemaItem.unevaluatedProperties;
        if (additionalProps) {
          if (additionalProps === true) {
            const recordType = getPropertyNamesRecordType(
              schemaItem,
              'unknown',
              context,
            );
            if (recordType) {
              acc.value += '\n}';
              acc.value += ` & ${recordType.value}`;
              acc.useTypeAlias = true;
              acc.imports.push(...recordType.imports);
              acc.dependencies.push(...recordType.dependencies);
            } else {
              const keyType = getIndexSignatureKey(schemaItem);
              acc.value += `\n  ${readonly}[key: ${keyType}]: unknown;\n }`;
            }
          } else {
            const resolvedValue = resolveValue({
              schema: additionalProps,
              name,
              context: atRequestEnumPath(context, 'additionalProperties'),
            });
            const recordType = getPropertyNamesRecordType(
              schemaItem,
              resolvedValue.value,
              context,
            );
            if (recordType) {
              // `propertyNames` constrains the keys to a literal union, so this
              // emits `Partial<Record<'a' | 'b', T>>` — specific optional keys,
              // not a string index signature. Named properties never collide
              // with it, so keep the precise additionalProperties value type.
              acc.value += '\n}';
              acc.value += ` & ${recordType.value}`;
              acc.useTypeAlias = true;
              acc.imports.push(...recordType.imports);
              acc.dependencies.push(...recordType.dependencies);
              acc.imports.push(...resolvedValue.imports);
              acc.schemas.push(...resolvedValue.schemas);
              acc.dependencies.push(...resolvedValue.dependencies);
            } else {
              // A bare `[key: string]: T` index signature also covers the named
              // keys, so any named property whose type differs from T makes the
              // object unrepresentable (TS2411) — or unconstructable if T is
              // pushed into an intersection, since the index still constrains
              // the named keys. Fall back to `unknown`, matching
              // `additionalProperties: true`, so the generated type stays valid
              // and assignable regardless of the named property types. The
              // additionalProperties value type (and its imports) is dropped
              // here, so it is intentionally not pushed. See issues #3321 / #3255.
              const keyType = getIndexSignatureKey(schemaItem);
              acc.value += `\n  ${readonly}[key: ${keyType}]: unknown;\n}`;
            }
          }
        } else {
          acc.value += '\n}';
        }
      }
    }
    if (alternatives && requiredPropertyTypes) {
      // The base shape owns the property types and their declarations. Reuse
      // the rendered keys and types to require each entire alternative, without
      // forbidding keys from another alternative that may also match.
      const branches = alternatives.map(
        (keys) =>
          `{ ${keys.map((key) => requiredPropertyTypes.get(key)).join(' ')} }`,
      );
      acc.value += ` & (${branches.join(' | ')})`;
      if (minProperties) acc.requiresDeclaredProperty = true;
      else acc.useTypeAlias = true;
    }
    if (constObject) {
      acc.constObjectValue = `{${constObject.properties.join('')}\n}`;
      if (constObject.requiredKeys.length < entries.length) {
        acc.constObjectRequiredKeys = constObject.requiredKeys;
      }
    }
    acc.value += nullable;
    return acc;
  }

  // Unevaluated fallback mirrors the first spot above (see issue #2156).
  const outerAdditionalProps =
    schemaItem.additionalProperties ?? schemaItem.unevaluatedProperties;
  const readOnlyFlag = schemaItem.readOnly;
  if (outerAdditionalProps) {
    if (outerAdditionalProps === true) {
      const recordType = getPropertyNamesRecordType(
        schemaItem,
        'unknown',
        context,
      );
      if (recordType) {
        return {
          value: recordType.value + nullable,
          imports: recordType.imports,
          schemas: [],
          isEnum: false,
          type: 'object',
          isRef: false,
          hasReadonlyProps: readOnlyFlag ?? false,
          useTypeAlias: true,
          dependencies: recordType.dependencies,
        };
      }
      const keyType = getIndexSignatureKey(schemaItem);
      return {
        value: `{ ${readonly}[key: ${keyType}]: unknown }` + nullable,
        imports: [],
        schemas: [],
        isEnum: false,
        type: 'object',
        isRef: false,
        hasReadonlyProps: readOnlyFlag ?? false,
        useTypeAlias: false,
        dependencies: [],
      };
    }
    const resolvedValue = resolveValue({
      schema: outerAdditionalProps,
      name,
      context: atRequestEnumPath(context, 'additionalProperties'),
    });
    const recordType = getPropertyNamesRecordType(
      schemaItem,
      resolvedValue.value,
      context,
    );
    if (recordType) {
      return {
        value: recordType.value + nullable,
        imports: [...recordType.imports, ...resolvedValue.imports],
        schemas: resolvedValue.schemas,
        isEnum: false,
        type: 'object',
        isRef: false,
        hasReadonlyProps: resolvedValue.hasReadonlyProps,
        useTypeAlias: true,
        dependencies: [
          ...recordType.dependencies,
          ...resolvedValue.dependencies,
        ],
      };
    }
    const keyType = getIndexSignatureKey(schemaItem);
    return {
      value:
        `{${readonly}[key: ${keyType}]: ${resolvedValue.value}}` + nullable,
      imports: resolvedValue.imports,
      schemas: resolvedValue.schemas,
      isEnum: false,
      type: 'object',
      isRef: false,
      hasReadonlyProps: resolvedValue.hasReadonlyProps,
      useTypeAlias: false,
      dependencies: resolvedValue.dependencies,
    };
  }

  const constValue = schemaItem.const;
  if (constValue !== undefined) {
    let type: SchemaType;
    if (Array.isArray(constValue)) {
      type = 'array';
    } else if (constValue === null) {
      type = 'null';
    } else if (typeof constValue === 'string') {
      type = 'string';
    } else if (typeof constValue === 'number') {
      type = 'number';
    } else if (typeof constValue === 'boolean') {
      type = 'boolean';
    } else {
      type = 'object';
    }

    return {
      value: toTypeLiteral(constValue, context.output.override),
      imports: [],
      schemas: [],
      isEnum: false,
      type,
      isRef: false,
      hasReadonlyProps: readOnlyFlag ?? false,
      dependencies: [],
    };
  }

  // A closed empty object admits only `{}`, so emit a `never` string index
  // signature. `propertyNames` cannot widen that (no key is allowed at all),
  // and a `Partial<Record<K, never>>` form would still accept
  // `{ k: undefined, extra: 1 }` through a variable without
  // `exactOptionalPropertyTypes`, so it is ignored here. See #4429.
  if (itemType === 'object' && isClosedEmptyObjectSchema(schemaItem)) {
    return {
      value: `{ ${readonly}[key: string]: never }` + nullable,
      imports: [],
      schemas: [],
      isEnum: false,
      type: 'object',
      isRef: false,
      hasReadonlyProps: readOnlyFlag ?? false,
      useTypeAlias: false,
      dependencies: [],
    };
  }

  const keyType =
    itemType === 'object' ? getIndexSignatureKey(schemaItem) : 'string';
  const recordType = getPropertyNamesRecordType(schemaItem, 'unknown', context);
  if (itemType === 'object' && recordType) {
    return {
      value: recordType.value + nullable,
      imports: recordType.imports,
      schemas: [],
      isEnum: false,
      type: 'object',
      isRef: false,
      hasReadonlyProps: readOnlyFlag ?? false,
      useTypeAlias: true,
      dependencies: recordType.dependencies,
    };
  }
  return {
    value:
      (itemType === 'object'
        ? `{ ${readonly}[key: ${keyType}]: unknown }`
        : 'unknown') + nullable,
    imports: [],
    schemas: [],
    isEnum: false,
    type: 'object',
    isRef: false,
    hasReadonlyProps: readOnlyFlag ?? false,
    useTypeAlias: false,
    dependencies: [],
  };
}
