import {
  type CircularRefTarget,
  type ContextSpec,
  type DecodeStep,
  findCustomFormatType,
  getGlobalTypeNames,
  isDynamicReference,
  isObject,
  isOctetStreamContentType,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiSchemaObject,
  safeNumericConstraint,
} from '@orval/core';

import { type CircularRef, getCircularRef } from './circular-refs';
import {
  getSchemaNodeKey,
  hasEmittedZod3Default,
  isDateSchema,
  resolveDefaultSchema,
} from './defaults';
import { tryResolveRefSchema } from './dereference';
import {
  isFunction,
  type NamedRefArgs,
  type ZodValidationSchemaDefinition,
} from './ir';
import { isObjectFunction, isUnionEntry } from './json-input';
import type { parseZodValidationSchemaDefinition } from './render';
import { generateZodValidationSchemaDefinition } from './schema-definition';
import {
  getModelRenames,
  getObjectLevel,
  getRequiredByMember,
  inlineCircularMembers,
  resolveUnionMemberSchema,
} from './schema-helpers';

/**
 * Whether the type of the schema has an optional key that its model requires, so
 * the schema does not fit the type of its model without an assertion. That
 * happens where a recursive ref `lacksRequired`. Zod 3 also does it for each
 * value that can be `undefined`, which includes `unknown`.
 */
export const loosensRequiredKeys = (
  definition: ZodValidationSchemaDefinition,
  context: ContextSpec,
  isZodV4: boolean,
): boolean => {
  const unknownRefs = new Map<string, boolean>();
  const isUnknownRef = ({ sourceRef, circularRef }: NamedRefArgs): boolean => {
    if (circularRef) return false;
    const known = unknownRefs.get(sourceRef);
    if (known !== undefined) return known;
    // Ends a cycle of refs.
    unknownRefs.set(sourceRef, false);
    const target = tryResolveRefSchema(sourceRef, context);
    const result =
      target !== undefined &&
      isUnknown(
        generateZodValidationSchemaDefinition(
          target,
          context,
          'schema',
          false,
          false,
          { required: true, useReusableSchemas: true },
        ),
      );
    unknownRefs.set(sourceRef, result);
    return result;
  };
  const isUnknown = ({ functions }: ZodValidationSchemaDefinition): boolean => {
    const [first, ...rest] = functions;
    if (
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      !first ||
      rest.some(
        (entry) =>
          isFunction(entry, 'optional') || isFunction(entry, 'nullish'),
      )
    ) {
      return false;
    }
    if (isFunction(first, 'unknown') || isFunction(first, 'any')) return true;
    if (isUnionEntry(first)) {
      return first[1].some((member) => isUnknown(member));
    }
    if (isFunction(first, 'allOf')) {
      return first[1].every((member) => isUnknown(member));
    }
    return isFunction(first, 'namedRef') && isUnknownRef(first[1]);
  };
  const isDefinition = (
    value: unknown,
  ): value is ZodValidationSchemaDefinition =>
    isObject(value) && Array.isArray(value.functions);
  const loosens = ({ functions }: ZodValidationSchemaDefinition): boolean =>
    functions.some((entry) => {
      if (isFunction(entry, 'namedRef')) return !!entry[1].lacksRequired;
      const [fn, args] = entry;
      if (isDefinition(args)) return loosens(args);
      const children: unknown[] =
        Array.isArray(args) || isObject(args) ? Object.values(args) : [];
      return children
        .filter((child) => isDefinition(child))
        .some(
          (child) =>
            (!isZodV4 && isObjectFunction(fn, args) && isUnknown(child)) ||
            loosens(child),
        );
    });
  return loosens(definition);
};

export interface RenderedCircularEntry {
  key: string;
  target: CircularRefTarget;
  required: readonly string[];
  constName: string;
  step?: DecodeStep;
  schema: OpenApiSchemaObject;
  component: ReturnType<typeof parseZodValidationSchemaDefinition>;
  /** See `loosensRequiredKeys`. */
  needsAssertion: boolean;
  outputType: string;
  baseModelType?: string;
}

const findRenderedTarget = (
  circularRef: CircularRef,
  entries: readonly RenderedCircularEntry[],
  required: readonly string[] = [],
  step?: DecodeStep,
): RenderedCircularEntry | undefined =>
  entries.find(
    (entry) =>
      entry.target.key === circularRef.key &&
      entry.step === step &&
      entry.required.length === required.length &&
      entry.required.every((key, index) => key === required[index]),
  ) ?? entries.find((entry) => entry.target.key === circularRef.key);

const zod3SchemaAcceptsUndefined = (
  node: unknown,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  seen = new Set<object>(),
): boolean => {
  if (!isObject(node) || seen.has(node)) return false;
  if (hasEmittedZod3Default(node, context)) return true;
  const circularRef = getCircularRef(node);
  if (circularRef) {
    const entry = findRenderedTarget(circularRef, entries);
    return (
      !!entry &&
      affected.has(entry.key) &&
      isObject(entry.schema) &&
      hasEmittedZod3Default(entry.schema, context)
    );
  }
  seen.add(node);
  for (const key of ['oneOf', 'anyOf'] as const) {
    const members = node[key];
    if (
      Array.isArray(members) &&
      members.some((member) =>
        zod3SchemaAcceptsUndefined(member, context, entries, affected, seen),
      )
    ) {
      return true;
    }
  }
  return false;
};

const getObjectAdditionalProperties = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): OpenApiSchemaObject | undefined => {
  if (seen.has(schema)) return undefined;
  seen.add(schema);
  if (
    isObject(schema.additionalProperties) &&
    (getCircularRef(schema.additionalProperties) !== undefined ||
      Object.keys(schema.additionalProperties).length > 0)
  ) {
    return schema.additionalProperties as OpenApiSchemaObject;
  }
  if (Array.isArray(schema.allOf)) {
    for (const member of schema.allOf) {
      const resolved = resolveUnionMemberSchema(member, context);
      if (!resolved) continue;
      const found = getObjectAdditionalProperties(resolved, context, seen);
      if (found) return found;
    }
  }
  return undefined;
};

// Whether the object or a member of its `allOf` allows any extra key.
const allowsAnyExtraKey = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): boolean => {
  if (seen.has(schema)) return false;
  seen.add(schema);
  const { additionalProperties } = schema;
  if (
    additionalProperties === true ||
    (isObject(additionalProperties) &&
      getCircularRef(additionalProperties) === undefined &&
      Object.keys(additionalProperties).length === 0)
  ) {
    return true;
  }
  return (Array.isArray(schema.allOf) ? schema.allOf : []).some((member) => {
    if (!isObject(member) || getCircularRef(member) !== undefined) return false;
    const resolved = resolveUnionMemberSchema(
      member as OpenApiSchemaObject,
      context,
    );
    return !!resolved && allowsAnyExtraKey(resolved, context, seen);
  });
};

/** Inlines the recursive members of a union where the validator does so. */
const inlineUnionMembers = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): { schema: OpenApiNonBooleanSchemaObject; context: ContextSpec } => {
  const inlined = schema.allOf
    ? schema
    : inlineCircularMembers(schema, context, '', false);
  return inlined === schema
    ? { schema, context }
    : {
        schema: inlined,
        context: {
          ...context,
          circularRefs: { ...context.circularRefs, isInlined: true },
        },
      };
};

/** The keys that a union, or an `allOf` around it, requires in each member. */
const getUnionRequired = (
  schema: OpenApiNonBooleanSchemaObject,
  extraRequired: readonly string[],
): string[] => [
  ...new Set([
    ...(Array.isArray(schema.required) ? schema.required : []),
    ...extraRequired,
  ]),
];

/**
 * Whether a Zod 3 recursive schema node's input type differs from its output
 * type due to a default (a default on a required position or component root, or
 * a reference to another affected recursive component).
 */
export const schemaNeedsZod3Input = (
  node: unknown,
  extraRequired: readonly string[],
  isRequiredPosition: boolean,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  // A node can be reached again with other keys required, or as required itself.
  seen = new Map<string, Set<object>>(),
): boolean => {
  const seenKey = JSON.stringify([isRequiredPosition, ...extraRequired]);
  const visited = seen.get(seenKey) ?? new Set();
  seen.set(seenKey, visited);
  if (!isObject(node) || visited.has(node)) return false;
  if (isRequiredPosition && hasEmittedZod3Default(node, context)) return true;
  const circularRef = getCircularRef(node);
  if (circularRef) {
    const entry = findRenderedTarget(
      circularRef,
      entries,
      getRequiredByMember(circularRef, [...extraRequired], context),
    );
    return !!entry && affected.has(entry.key);
  }
  visited.add(node);

  let schema = node as OpenApiNonBooleanSchemaObject;
  ({ schema, context } = inlineUnionMembers(schema, context));
  if (
    schema.items !== undefined &&
    schemaNeedsZod3Input(
      schema.items,
      [],
      true,
      context,
      entries,
      affected,
      seen,
    )
  ) {
    return true;
  }
  if (
    Array.isArray(schema.prefixItems) &&
    schema.prefixItems.some((item) =>
      schemaNeedsZod3Input(item, [], true, context, entries, affected, seen),
    )
  ) {
    return true;
  }
  const additionalPropertiesSchema = getObjectAdditionalProperties(
    schema,
    context,
  );
  if (
    additionalPropertiesSchema !== undefined &&
    schemaNeedsZod3Input(
      additionalPropertiesSchema,
      [],
      true,
      context,
      entries,
      affected,
      seen,
    )
  ) {
    return true;
  }
  for (const key of ['oneOf', 'anyOf'] as const) {
    const members = schema[key];
    if (
      Array.isArray(members) &&
      members.some((member) =>
        schemaNeedsZod3Input(
          member,
          getUnionRequired(schema, extraRequired),
          isRequiredPosition,
          context,
          entries,
          affected,
          seen,
        ),
      )
    ) {
      return true;
    }
  }
  if (
    schema.type === 'object' ||
    isObject(schema.properties) ||
    Array.isArray(schema.allOf)
  ) {
    const { properties, required } = getObjectLevel(schema, '', context);
    const reqSet = new Set([...required, ...extraRequired]);
    for (const [propKey, propSchema] of Object.entries(properties)) {
      if (
        schemaNeedsZod3Input(
          propSchema,
          [],
          reqSet.has(propKey),
          context,
          entries,
          affected,
          seen,
        )
      ) {
        return true;
      }
    }
    if (
      Array.isArray(schema.allOf) &&
      schema.allOf.some(
        (member) =>
          isObject(member) &&
          getCircularRef(member) !== undefined &&
          schemaNeedsZod3Input(
            member,
            [],
            isRequiredPosition,
            context,
            entries,
            affected,
            seen,
          ),
      )
    ) {
      return true;
    }
    // `getObjectLevel` does not read the properties of a union in an `allOf`.
    if (
      getAllOfUnionMembers(schema, context).some((member) =>
        schemaNeedsZod3Input(
          member,
          [...reqSet],
          false,
          context,
          entries,
          affected,
          seen,
        ),
      )
    ) {
      return true;
    }
  }
  return false;
};

/** The `allOf` members that are a `oneOf` or `anyOf`, which is not a ref to a recursive schema. */
const getAllOfUnionMembers = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject[] =>
  (Array.isArray(schema.allOf) ? schema.allOf : []).flatMap((member) => {
    if (!isObject(member) || getCircularRef(member) !== undefined) return [];
    const resolved = resolveUnionMemberSchema(
      member as OpenApiSchemaObject,
      context,
    );
    return resolved &&
      (Array.isArray(resolved.oneOf) || Array.isArray(resolved.anyOf))
      ? [resolved]
      : [];
  });

const renderZod3StringInputType = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  urlEncoded: boolean,
): string => {
  if (isDateSchema(schema, context)) return 'Date';
  if (
    !urlEncoded &&
    !findCustomFormatType(schema, context) &&
    (schema.format === 'binary' ||
      (isOctetStreamContentType(schema.contentMediaType) &&
        !schema.contentEncoding))
  ) {
    return getGlobalTypeNames(context).blob;
  }
  return 'string';
};

/**
 * Renders the TypeScript input type for an affected Zod 3 recursive component,
 * making only defaulted fields optional and adding top-level `undefined` only
 * when the schema itself has a default.
 */
export const renderZod3InputType = (
  node: unknown,
  baseModelType: string | undefined,
  extraRequired: readonly string[],
  renames: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  inputTypeNames: ReadonlyMap<string, string>,
  useDistributiveOmit: () => string,
  urlEncoded: boolean,
  seen = new Set<unknown>(),
): string => {
  const withDefaultUndefined = (typeExpr: string, hasDefault: boolean) =>
    hasDefault ? `(${typeExpr}) | undefined` : typeExpr;

  // `false` and an empty `not` admit no value, as in `resolveZodType`.
  if (node === false) return 'never';
  if (!isObject(node)) return baseModelType ?? 'unknown';
  if (isObject(node.not) && Object.keys(node.not).length === 0) return 'never';
  let schema = node as OpenApiNonBooleanSchemaObject;
  const hasDefault = hasEmittedZod3Default(node, context);
  const isNullable =
    schema.nullable === true ||
    (Array.isArray(schema.type) && schema.type.includes('null'));
  const withWrappers = (typeExpr: string) =>
    withDefaultUndefined(
      isNullable ? `(${typeExpr}) | null` : typeExpr,
      hasDefault,
    );
  const nonNullBase = baseModelType
    ? isNullable
      ? `NonNullable<${baseModelType}>`
      : baseModelType
    : undefined;

  const circularRef = getCircularRef(node);
  if (circularRef) {
    const targetEntry = findRenderedTarget(
      circularRef,
      entries,
      getRequiredByMember(circularRef, [...extraRequired], context),
    );
    const refType = targetEntry
      ? (inputTypeNames.get(targetEntry.key) ?? targetEntry.outputType)
      : (baseModelType ?? 'unknown');
    return withWrappers(refType);
  }

  if (typeof node.$ref === 'string' || isDynamicReference(node)) {
    const key = getSchemaNodeKey(node);
    if (!seen.has(key)) {
      const resolved = resolveDefaultSchema(node, context);
      if (resolved) {
        seen.add(key);
        try {
          return renderZod3InputType(
            resolved,
            baseModelType,
            extraRequired,
            renames,
            context,
            entries,
            affected,
            inputTypeNames,
            useDistributiveOmit,
            urlEncoded,
            seen,
          );
        } finally {
          seen.delete(key);
        }
      }
    }
  }

  // A recursive member of an `allOf` is its own input type. Reading its
  // properties here would not end.
  if (
    Array.isArray(schema.allOf) &&
    schema.allOf.some((member) => getCircularRef(member) !== undefined)
  ) {
    const others = schema.allOf.filter(
      (member) => getCircularRef(member) === undefined,
    );
    const required = [
      ...new Set([
        ...(Array.isArray(schema.required) ? schema.required : []),
        ...extraRequired,
        ...others.flatMap(
          (member) => resolveDefaultSchema(member, context)?.required ?? [],
        ),
      ]),
    ];
    const renderOther = (part: unknown) =>
      renderZod3InputType(
        part,
        undefined,
        required,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
    const parts = [
      ...schema.allOf.flatMap((member) => {
        const ref = getCircularRef(member);
        if (!ref) return [];
        const target = findRenderedTarget(
          ref,
          entries,
          getRequiredByMember(ref, required, context),
        );
        return [
          target
            ? (inputTypeNames.get(target.key) ?? target.outputType)
            : (nonNullBase ?? 'unknown'),
        ];
      }),
      ...others.map((member) => renderOther(member)),
      ...(isObject(schema.properties)
        ? [
            renderOther({
              type: 'object',
              properties: schema.properties,
              required: schema.required,
              additionalProperties: schema.additionalProperties,
            }),
          ]
        : []),
      // A member that only requires keys adds no type of its own.
    ].filter((part) => part !== '{ [key: string]: unknown }');
    return withWrappers(parts.map((part) => `(${part})`).join(' & '));
  }

  const nonNullTypes = [schema.type]
    .flat()
    .filter((t) => typeof t === 'string' && t !== 'null');
  if (nonNullTypes.length > 1) {
    if (schema.const !== undefined) {
      return withWrappers(JSON.stringify(schema.const));
    }
    if (Array.isArray(schema.enum) && schema.enum.length > 0) {
      const enumType = schema.enum
        .map((value) => JSON.stringify(value))
        .join(' | ');
      return withWrappers(enumType);
    }
    if (
      baseModelType &&
      !nonNullTypes.includes('array') &&
      !nonNullTypes.includes('object')
    ) {
      return withDefaultUndefined(baseModelType, hasDefault);
    }
    const memberTypes = nonNullTypes.map((memberType) => {
      if (memberType === 'array') {
        return renderZod3InputType(
          {
            type: 'array',
            items: schema.items,
            prefixItems: schema.prefixItems,
            minItems: schema.minItems,
            maxItems: schema.maxItems,
          },
          nonNullBase
            ? `Extract<${nonNullBase}, readonly unknown[]>`
            : undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
      }
      if (memberType === 'object') {
        return renderZod3InputType(
          {
            type: 'object',
            properties: schema.properties,
            required: schema.required,
            additionalProperties: schema.additionalProperties,
            allOf: schema.allOf,
            oneOf: schema.oneOf,
            anyOf: schema.anyOf,
          },
          nonNullBase
            ? `Exclude<${nonNullBase}, string | number | boolean | readonly unknown[] | null | undefined>`
            : undefined,
          extraRequired,
          renames,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
      }
      if (memberType === 'string') {
        return renderZod3StringInputType(schema, context, urlEncoded);
      }
      if (memberType === 'number' || memberType === 'integer') return 'number';
      return 'boolean';
    });
    return withWrappers(memberTypes.join(' | '));
  }

  if (Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0) {
    const minItems = safeNumericConstraint(schema.minItems, 'minItems') ?? null;
    const maxItems = safeNumericConstraint(schema.maxItems, 'maxItems') ?? null;
    const slicedPrefix = schema.prefixItems.slice(
      0,
      Math.max(0, maxItems ?? schema.prefixItems.length),
    );
    const hasRest =
      !!schema.items &&
      (maxItems === null || maxItems > schema.prefixItems.length);
    const itemTypes = slicedPrefix.map((item, idx) =>
      renderZod3InputType(
        item,
        nonNullBase
          ? `Exclude<(${nonNullBase})[${idx}], undefined>`
          : undefined,
        [],
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      ),
    );
    const restType = hasRest
      ? renderZod3InputType(
          schema.items,
          undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        )
      : undefined;
    const fullTuple = `[${[
      ...itemTypes,
      ...(restType !== undefined ? [`...(${restType})[]`] : []),
    ].join(', ')}]`;
    const shortest = Math.max(
      0,
      Math.ceil(
        minItems ??
          (slicedPrefix.length < schema.prefixItems.length
            ? 0
            : slicedPrefix.length),
      ),
    );
    const tupleType =
      shortest < itemTypes.length
        ? [
            ...Array.from(
              { length: itemTypes.length - shortest },
              (_, index) =>
                `[${itemTypes.slice(0, shortest + index).join(', ')}]`,
            ),
            fullTuple,
          ].join(' | ')
        : fullTuple;
    return withWrappers(tupleType);
  }

  if (
    schema.type === 'array' ||
    nonNullTypes.includes('array') ||
    schema.items !== undefined
  ) {
    const itemBase = nonNullBase ? `(${nonNullBase})[number]` : undefined;
    const arrType = `(${renderZod3InputType(
      schema.items,
      itemBase,
      [],
      undefined,
      context,
      entries,
      affected,
      inputTypeNames,
      useDistributiveOmit,
      urlEncoded,
      seen,
    )})[]`;
    return withWrappers(arrType);
  }

  ({ schema, context } = inlineUnionMembers(schema, context));
  const additionalSchema = getObjectAdditionalProperties(schema, context);
  const unionMembers = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(unionMembers)) {
    const memberRequired = getUnionRequired(schema, extraRequired);
    const parts = unionMembers.map((member) =>
      renderZod3InputType(
        member,
        undefined,
        memberRequired,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      ),
    );
    const unionExpr = parts.join(' | ');
    if (isObject(schema.properties)) {
      const siblingSchema = {
        ...schema,
        oneOf: undefined,
        anyOf: undefined,
        default: undefined,
        nullable: undefined,
      };
      const siblingType = renderZod3InputType(
        siblingSchema,
        undefined,
        extraRequired,
        renames,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
      return withWrappers(`(${unionExpr}) & (${siblingType})`);
    }
    return withWrappers(unionExpr);
  }

  if (
    schema.type === 'object' ||
    nonNullTypes.includes('object') ||
    isObject(schema.properties) ||
    Array.isArray(schema.allOf) ||
    additionalSchema !== undefined
  ) {
    const { properties, required } = getObjectLevel(schema, '', context);
    const propEntries = Object.entries(properties);
    const renderPart = (part: unknown, partRequired: readonly string[] = []) =>
      renderZod3InputType(
        part,
        undefined,
        partRequired,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
    // An `allOf` without properties can hold scalars, so each member is
    // rendered as it is.
    if (
      Array.isArray(schema.allOf) &&
      schema.allOf.length > 0 &&
      propEntries.length === 0 &&
      additionalSchema === undefined &&
      !nonNullBase &&
      !isObject(schema.properties)
    ) {
      return withWrappers(
        schema.allOf.map((member) => `(${renderPart(member)})`).join(' & '),
      );
    }
    // The input type of a union in the `allOf` differs from the model, so the
    // object is rebuilt beside it.
    const allOfUnions = getAllOfUnionMembers(schema, context);
    const reqSet = new Set([...required, ...extraRequired]);
    const hasChangedUnion = allOfUnions.some((member) =>
      schemaNeedsZod3Input(
        member,
        [...reqSet],
        false,
        context,
        entries,
        affected,
      ),
    );
    const additionalNeedsCustom =
      additionalSchema !== undefined &&
      schemaNeedsZod3Input(
        additionalSchema,
        [],
        true,
        context,
        entries,
        affected,
      );

    if (propEntries.length === 0 && !hasChangedUnion) {
      if (additionalSchema !== undefined) {
        const valueBase = nonNullBase ? `(${nonNullBase})[string]` : undefined;
        const valueType = renderZod3InputType(
          additionalSchema,
          valueBase,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
        // Use an index signature rather than `Record<string, ...>` so a
        // self-referencing root record alias does not trigger TS2456.
        return withWrappers(`{ [key: string]: ${valueType} }`);
      }
      return withWrappers(nonNullBase ?? '{ [key: string]: unknown }');
    }

    const ownRenames = renames ?? getModelRenames(schema, context);
    const rebuildAll = !nonNullBase || additionalNeedsCustom || hasChangedUnion;
    const changedKeys: string[] = [];
    const renderedEntries: string[] = [];
    for (const [propKey, propSchema] of propEntries) {
      const propIsRequired = reqSet.has(propKey);
      const propAcceptsUndefined = zod3SchemaAcceptsUndefined(
        propSchema,
        context,
        entries,
        affected,
      );
      const propNeedsCustom = schemaNeedsZod3Input(
        propSchema,
        [],
        propIsRequired,
        context,
        entries,
        affected,
      );
      // The model type keeps a key optional that only this variant requires.
      const isMadeRequired =
        !!nonNullBase &&
        extraRequired.includes(propKey) &&
        !propAcceptsUndefined;
      const isChanged =
        (propIsRequired && propAcceptsUndefined) ||
        propNeedsCustom ||
        isMadeRequired;
      if (!rebuildAll && !isChanged) {
        continue;
      }
      const [modelKey = propKey] = ownRenames.get(propKey) ?? [];
      const keyLiteral = JSON.stringify(modelKey);
      const propBaseType = nonNullBase
        ? `Exclude<(${nonNullBase})[${keyLiteral}], undefined>`
        : undefined;
      if (!isChanged && nonNullBase) {
        const optionalMark = propIsRequired ? '' : '?';
        renderedEntries.push(
          `${keyLiteral}${optionalMark}: (${nonNullBase})[${keyLiteral}]`,
        );
        continue;
      }
      changedKeys.push(keyLiteral);
      const propType =
        !propNeedsCustom && nonNullBase
          ? isMadeRequired
            ? `Exclude<(${nonNullBase})[${keyLiteral}], undefined>`
            : `(${nonNullBase})[${keyLiteral}] | undefined`
          : renderZod3InputType(
              propSchema,
              propBaseType,
              [],
              undefined,
              context,
              entries,
              affected,
              inputTypeNames,
              useDistributiveOmit,
              urlEncoded,
              seen,
            );
      const optionalMark = !propIsRequired || propAcceptsUndefined ? '?' : '';
      renderedEntries.push(`${keyLiteral}${optionalMark}: ${propType}`);
    }

    let objType: string;
    if (rebuildAll) {
      const baseObj = `{ ${renderedEntries.join('; ')} }`;
      if (additionalSchema !== undefined) {
        const valueType = renderZod3InputType(
          additionalSchema,
          undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
        objType = `${baseObj} & { [key: string]: ${valueType} }`;
      } else if (nonNullBase && allowsAnyExtraKey(schema, context)) {
        // The model type has this index signature, which the rebuild loses.
        objType = `${baseObj} & { [key: string]: unknown }`;
      } else {
        objType = baseObj;
      }
    } else {
      objType =
        changedKeys.length === 0
          ? nonNullBase
          : `${useDistributiveOmit()}<${nonNullBase}, ${changedKeys.join(' | ')}> & { ${renderedEntries.join('; ')} }`;
    }
    // A rebuilt object has lost the unions that the model type held.
    if (rebuildAll) {
      for (const member of allOfUnions) {
        objType = `(${objType}) & (${renderPart(member, [...reqSet])})`;
      }
    }
    return withWrappers(objType);
  }

  if (baseModelType) {
    return withDefaultUndefined(baseModelType, hasDefault);
  }
  if (schema.const !== undefined) {
    return withWrappers(JSON.stringify(schema.const));
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const enumType = schema.enum
      .map((value) => JSON.stringify(value))
      .join(' | ');
    return withWrappers(enumType);
  }
  if (schema.type === 'null' || (nonNullTypes.length === 0 && isNullable)) {
    return withDefaultUndefined('null', hasDefault);
  }
  const primitiveTypes = nonNullTypes.map((t) =>
    t === 'string'
      ? renderZod3StringInputType(schema, context, urlEncoded)
      : t === 'number' || t === 'integer'
        ? 'number'
        : t === 'boolean'
          ? 'boolean'
          : 'unknown',
  );
  const leafType =
    primitiveTypes.length > 0 ? primitiveTypes.join(' | ') : 'unknown';
  return withWrappers(leafType);
};
