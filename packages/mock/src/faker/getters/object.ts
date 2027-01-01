import {
  compareNatural,
  type ContextSpec,
  type GeneratorImport,
  getGlobalTypeNames,
  getKey,
  getRefInfo,
  isClosedEmptyObjectSchema,
  isEmptySchemaObject,
  isInlineSchema,
  isSchemaNullable,
  type MockOptions,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  PropertySortOrder,
  requiresDeclaredProperty,
  safeNumericConstraint,
} from '@orval/core';

import type { MockDefinition, MockSchema, MockSchemaObject } from '../../types';
import { DEFAULT_OBJECT_KEY_MOCK } from '../constants';
import { mergeReturnedMockImports } from '../imports';
import {
  resolveMockValue,
  getNullable,
  isNullableSchema,
  resolveRefTarget,
} from '../resolvers/value';
import { combineSchemasMock, type VisitedAllOfState } from './combine';

export const overrideVarName = 'overrideResponse';

function wrapRootNullableObjectValue(
  value: string,
  schemaItem: MockSchemaObject,
  mockOptions: MockOptions | undefined,
  combine?: GetMockObjectOptions['combine'],
): { value: string; nullWrapped: boolean } {
  const nullableAtRoot =
    !combine && isNullableSchema(schemaItem) && !mockOptions?.nonNullable;

  return {
    value: nullableAtRoot ? getNullable(value, true) : value,
    nullWrapped: nullableAtRoot,
  };
}

function getReferenceName(
  ref: string | undefined,
  context: ContextSpec,
): string {
  if (!ref) return '';

  return getRefInfo(ref, context).name;
}

function isNullableRefTarget(
  ref: string | undefined,
  context: ContextSpec,
): boolean {
  return isNullableSchema(resolveRefTarget(ref, context));
}

// One-hop lookahead before re-expanding a recursive ref: when the target's
// own required refs already sit on the path and cannot be nulled, the
// re-expansion can only end in casts, so skip the wasted work.
function reExpansionWouldCollapse(
  ref: string | undefined,
  context: ContextSpec,
  existingReferencedProperties: string[],
  nonNullable: boolean | undefined,
): boolean {
  const target = resolveRefTarget(ref, context);
  const targetProperties = target?.properties as
    | Record<string, OpenApiReferenceObject | OpenApiSchemaObject>
    | undefined;
  const targetRequired = target?.required;
  if (!targetProperties || !Array.isArray(targetRequired)) return false;

  return Object.entries(targetProperties).some(([key, property]) => {
    if (!targetRequired.includes(key) || isInlineSchema(property)) return false;
    if (
      !existingReferencedProperties.includes(
        getReferenceName(property.$ref, context),
      )
    ) {
      return false;
    }
    return nonNullable || !isNullableRefTarget(property.$ref, context);
  });
}

// `false`, or `not: {}`, which rejects every value too.
const isNeverSchema = (
  schema: OpenApiReferenceObject | OpenApiSchemaObject,
): boolean =>
  schema === false ||
  (schema !== true &&
    isInlineSchema(schema) &&
    isEmptySchemaObject(schema.not));

interface GetMockObjectOptions {
  item: MockSchemaObject;
  operationId: string;
  mockOptions?: MockOptions;
  tags: string[];
  combine?: {
    separator: 'allOf' | 'oneOf' | 'anyOf';
    includedProperties: string[];
  };
  context: ContextSpec;
  imports: GeneratorImport[];
  // This is used to prevent recursion when combining schemas
  // When an element is added to the array, it means on this iteration, we've already seen this property
  existingReferencedProperties: string[];
  // Tracks the current contiguous `allOf` composition to break cyclic
  // inheritance. See `existingReferencedAllOfRefs` docs in getters/combine.ts.
  existingReferencedAllOfRefs?: string[];
  visitedAllOfRefs?: VisitedAllOfState;
  splitMockImplementations: string[];
  // This is used to add the overrideResponse to the object
  allowOverride?: boolean;
}

export function getMockObject({
  item,
  mockOptions,
  operationId,
  tags,
  combine,
  context,
  imports,
  existingReferencedProperties,
  existingReferencedAllOfRefs = [],
  visitedAllOfRefs,
  splitMockImplementations,
  allowOverride = false,
}: GetMockObjectOptions): MockDefinition {
  if (typeof item.$ref === 'string') {
    return resolveMockValue({
      schema: {
        ...item,
        name: item.name,
        path: item.path ? `${item.path}.${item.name}` : item.name,
      },
      mockOptions,
      operationId,
      tags,
      context,
      imports,
      existingReferencedProperties,
      existingReferencedAllOfRefs,
      visitedAllOfRefs,
      splitMockImplementations,
    });
  }

  const schemaItem = item as MockSchemaObject & Record<string, unknown>;
  const itemAllOf = schemaItem.allOf as MockSchema[] | undefined;
  const itemOneOf = schemaItem.oneOf as MockSchema[] | undefined;
  const itemAnyOf = schemaItem.anyOf as MockSchema[] | undefined;
  const itemType = schemaItem.type as string | string[] | undefined;
  const itemProperties = schemaItem.properties;
  const itemRequired = schemaItem.required;
  const itemAdditionalProperties = schemaItem.additionalProperties as
    | OpenApiReferenceObject
    | OpenApiSchemaObject
    | undefined;

  if (itemAllOf || itemOneOf || itemAnyOf) {
    const separator = itemAllOf ? 'allOf' : itemOneOf ? 'oneOf' : 'anyOf';
    // Dropping the combiner from the parent property fragment must not make
    // an already-constrained required-only anyOf opt in to minProperties.
    const composedItem =
      schemaItem.minProperties === 1 && !requiresDeclaredProperty(schemaItem)
        ? { ...schemaItem, minProperties: undefined }
        : schemaItem;
    return combineSchemasMock({
      item: composedItem,
      separator,
      mockOptions,
      operationId,
      tags,
      combine,
      context,
      imports,
      existingReferencedProperties,
      existingReferencedAllOfRefs,
      visitedAllOfRefs,
      splitMockImplementations,
    });
  }

  if (Array.isArray(itemType)) {
    const nonNullTypes = mockOptions?.nonNullable
      ? itemType.filter((type) => type !== 'null')
      : itemType;

    if (nonNullTypes.length === 0) {
      return { value: 'null', imports: [], name: schemaItem.name };
    }

    if (nonNullTypes.length === 1) {
      return getMockObject({
        item: {
          ...schemaItem,
          type: nonNullTypes[0],
        } as MockSchemaObject & Record<string, unknown>,
        mockOptions,
        operationId,
        tags,
        combine,
        context,
        imports,
        existingReferencedProperties,
        existingReferencedAllOfRefs,
        splitMockImplementations,
        allowOverride,
      });
    }

    // Spread the base schema into each type entry so that object properties
    // (e.g. `properties`, `required`, `additionalProperties`) are preserved.
    // Without this, `{ type: "object", properties: {...} }` collapses to
    // `{ type: "object" }` and the mock generator returns `{}` instead of
    // building the actual object shape. Mirrors the fix in core getters/object.ts.
    const isPropertylessObject =
      !itemProperties &&
      (!itemRequired || itemRequired.length === 0) &&
      !itemAdditionalProperties;

    if (
      isPropertylessObject &&
      nonNullTypes.includes('object') &&
      nonNullTypes.includes('null') &&
      nonNullTypes.every((type) => type === 'object' || type === 'null')
    ) {
      if (mockOptions?.nonNullable) {
        return { value: '{}', imports: [], name: schemaItem.name };
      }

      return {
        value: 'faker.helpers.arrayElement([{}, null])',
        imports: [],
        name: schemaItem.name,
        // The null branch is already in the value, so callers must not add a
        // second one. The 3.0 path reports this via
        // `wrapRootNullableObjectValue`; omitting it here made a nested
        // nullable object come out double-wrapped (#4141).
        nullWrapped: true,
      };
    }

    const baseItem = schemaItem as Record<string, unknown>;
    const combined = combineSchemasMock({
      item: {
        anyOf: nonNullTypes.map((type) => ({
          ...baseItem,
          type,
        })) as unknown as MockSchema[],
        name: schemaItem.name,
      },
      separator: 'anyOf',
      mockOptions,
      operationId,
      tags,
      combine,
      context,
      imports,
      existingReferencedProperties,
      existingReferencedAllOfRefs,
      visitedAllOfRefs,
      propagateTaintOnly: true,
      splitMockImplementations,
    });

    // The `null` member of the union became one of the `anyOf` branches above,
    // so the value already randomizes to null. Say so, or the property loop
    // wraps it a second time (#4141).
    return nonNullTypes.includes('null')
      ? { ...combined, nullWrapped: true }
      : combined;
  }

  if (itemProperties) {
    let value =
      !combine || combine.separator === 'oneOf' || combine.separator === 'anyOf'
        ? '{'
        : '';
    const imports: GeneratorImport[] = [];
    const includedProperties: string[] = [];

    const needsPresentProperty = requiresDeclaredProperty(schemaItem);
    const propertyEntries: [
      string,
      OpenApiReferenceObject | OpenApiSchemaObject,
    ][] = Object.entries(itemProperties);
    const entries = propertyEntries.filter(
      ([key, property]) =>
        !combine?.includedProperties.includes(key) &&
        (!needsPresentProperty || !isNeverSchema(property)),
    );
    if (context.output.propertySortOrder === PropertySortOrder.ALPHABETICAL) {
      entries.sort((a, b) => {
        return compareNatural(a[0], b[0]);
      });
    }
    // Keep an eligible property present. Prefer one that can be generated
    // without re-expanding a recursive reference.
    const presentProperty = needsPresentProperty
      ? (entries.find(
          ([, property]) =>
            isInlineSchema(property) ||
            !existingReferencedProperties.includes(
              getReferenceName(property.$ref, context),
            ),
        ) ?? entries.at(0))
      : undefined;
    const propertyScalars = entries
      .map(
        ([key, prop]: [
          string,
          OpenApiReferenceObject | OpenApiSchemaObject,
        ]) => {
          const isRequiredBySpec = (
            Array.isArray(itemRequired) ? itemRequired : []
          ).includes(key);
          const isRequired =
            key === presentProperty?.[0] ||
            (mockOptions?.required ?? isRequiredBySpec);

          // Reading `nullable` directly made this dead in the CLI pipeline --
          // `resolveSpec` deletes the keyword -- so an optional nullable
          // property could never pick `null` as its omission value (#4141).
          const hasNullable = isInlineSchema(prop) && isSchemaNullable(prop);

          const refName = !isInlineSchema(prop)
            ? getReferenceName(prop.$ref, context)
            : '';
          const isRecursiveRef =
            !!refName && existingReferencedProperties.includes(refName);

          // Recursive $ref. Optional properties are dropped, nullable ones
          // keep null. The rest expands one more level, letting the deeper
          // array/union guards close the cycle with a typed stub. One
          // re-expansion per path, and none when it could only end in casts:
          // an all-required cycle has no finite value, and unbounded
          // re-expansion blows up on dense specs.
          if (isRecursiveRef) {
            if (
              visitedAllOfRefs?.taint &&
              !visitedAllOfRefs.baseRefs.has(refName) &&
              refName !== item.name
            ) {
              visitedAllOfRefs.taint.value = true;
            }
            if (!isRequired) {
              return;
            }
            const keyDefinition = getKey(key);
            if (
              !mockOptions?.nonNullable &&
              (hasNullable ||
                (!isInlineSchema(prop) &&
                  isNullableRefTarget(prop.$ref, context)))
            ) {
              return `${keyDefinition}: null`;
            }
            const inReExpansion =
              new Set(existingReferencedProperties).size !==
              existingReferencedProperties.length;
            if (
              inReExpansion ||
              (!isInlineSchema(prop) &&
                reExpansionWouldCollapse(
                  prop.$ref,
                  context,
                  existingReferencedProperties,
                  mockOptions?.nonNullable,
                ))
            ) {
              imports.push({ name: refName });
              return `${keyDefinition}: {} as unknown as ${refName}`;
            }
          }

          const importsBefore = imports.length;
          const resolvedValue = resolveMockValue({
            schema: {
              ...(prop as Record<string, unknown>),
              name: key,
              parentName: schemaItem.name,
              path: schemaItem.path ? `${schemaItem.path}.${key}` : `#.${key}`,
            },
            mockOptions,
            operationId,
            tags,
            context,
            imports,
            existingReferencedProperties,
            // A property value is a fresh mock instance, not part of this
            // object's allOf composition — reset the chain.
            // See `existingReferencedAllOfRefs` docs in getters/combine.ts.
            existingReferencedAllOfRefs: [],
            splitMockImplementations,
          });

          mergeReturnedMockImports(
            imports,
            importsBefore,
            resolvedValue.imports,
          );

          includedProperties.push(key);

          const keyDefinition = getKey(key);

          // No value is valid here, so the property stays absent.
          if (
            !isRequiredBySpec &&
            !resolvedValue.overrided &&
            isNeverSchema(
              isInlineSchema(prop)
                ? prop
                : (resolveRefTarget(prop.$ref, context) ?? {}),
            )
          ) {
            return mockOptions?.exactOptional
              ? undefined
              : `${keyDefinition}: undefined`;
          }

          // A required $ref union whose variants were all recursively
          // skipped resolves to undefined; cast it to satisfy the type.
          if (isRequired && refName && resolvedValue.value === 'undefined') {
            imports.push({ name: refName });
            return `${keyDefinition}: undefined as unknown as ${refName}`;
          }

          // A re-expansion that still needed casts gained nothing over
          // casting here directly, so keep the smaller form.
          if (
            isRequired &&
            isRecursiveRef &&
            resolvedValue.value.includes(' as unknown as ')
          ) {
            imports.push({ name: refName });
            return `${keyDefinition}: {} as unknown as ${refName}`;
          }

          const hasDefault =
            /* oxlint-disable typescript/no-unnecessary-condition */
            typeof prop === 'object' &&
            prop !== null &&
            'default' in prop &&
            prop.default !== undefined;
          /* oxlint-enable typescript/no-unnecessary-condition */

          if (!isRequired && !resolvedValue.overrided && !hasDefault) {
            // A value that already carries its own null branch randomizes
            // between the value and `null` on its own; wrapping it again would
            // nest one `arrayElement` inside another. This is the shape the
            // 3.0 spelling has always produced, since its scalars are not
            // null-wrapped further down.
            if (resolvedValue.nullWrapped) {
              return `${keyDefinition}: ${resolvedValue.value}`;
            }
            const omitValue =
              mockOptions?.nonNullable || !hasNullable ? 'undefined' : 'null';
            // `exactOptionalPropertyTypes` rejects a present key holding
            // `undefined`, so express absence by leaving the key out (#3912).
            if (omitValue === 'undefined' && mockOptions?.exactOptional) {
              return `...(faker.datatype.boolean() ? {${keyDefinition}: ${resolvedValue.value}} : {})`;
            }
            return `${keyDefinition}: faker.helpers.arrayElement([${resolvedValue.value}, ${omitValue}])`;
          }

          const isNullable =
            /* oxlint-disable typescript/no-unnecessary-condition */
            typeof prop === 'object' &&
            prop !== null &&
            'type' in prop &&
            Array.isArray(prop.type) &&
            prop.type.includes('null');
          /* oxlint-enable typescript/no-unnecessary-condition */
          if (
            isNullable &&
            !resolvedValue.nullWrapped &&
            !resolvedValue.overrided &&
            !mockOptions?.nonNullable
          ) {
            return `${keyDefinition}: faker.helpers.arrayElement([${resolvedValue.value}, null])`;
          }

          return `${keyDefinition}: ${resolvedValue.value}`;
        },
      )
      .filter(Boolean);

    // A closed empty object is typed `{ [key: string]: never }`, so spreading a
    // `Partial<…>` override into it widens the values to `undefined` and fails
    // to type-check. It admits only `{}`, so there is nothing to override (#4473).
    if (allowOverride && !isClosedEmptyObjectSchema(schemaItem)) {
      propertyScalars.push(`...${overrideVarName}`);
    }

    value += propertyScalars.join(', ');
    value +=
      !combine || combine.separator === 'oneOf' || combine.separator === 'anyOf'
        ? '}'
        : '';

    const { value: finalValue, nullWrapped } = wrapRootNullableObjectValue(
      value,
      schemaItem,
      mockOptions,
      combine,
    );

    return {
      value: finalValue,
      nullWrapped,
      imports,
      name: schemaItem.name,
      includedProperties,
    };
  }

  if (itemAdditionalProperties) {
    // `additionalProperties: true` keeps its empty mock, which already meets a
    // `maxProperties`, unless `minProperties` requires entries; then they are
    // generated like those of `{}`.
    if (
      itemAdditionalProperties === true &&
      schemaItem.minProperties === undefined
    ) {
      const { value: finalValue, nullWrapped } = wrapRootNullableObjectValue(
        `{}`,
        schemaItem,
        mockOptions,
        combine,
      );

      return {
        value: finalValue,
        nullWrapped,
        imports: [],
        name: schemaItem.name,
      };
    }
    const additionalProperties =
      itemAdditionalProperties === true ? {} : itemAdditionalProperties;
    const additionalRefName = !isInlineSchema(additionalProperties)
      ? getReferenceName(additionalProperties.$ref, context)
      : '';
    if (
      additionalRefName &&
      existingReferencedProperties.includes(additionalRefName)
    ) {
      if (
        visitedAllOfRefs?.taint &&
        !visitedAllOfRefs.baseRefs.has(additionalRefName) &&
        additionalRefName !== item.name
      ) {
        visitedAllOfRefs.taint.value = true;
      }
      const { value: finalValue, nullWrapped } = wrapRootNullableObjectValue(
        `{}`,
        schemaItem,
        mockOptions,
        combine,
      );

      return {
        value: finalValue,
        nullWrapped,
        imports: [],
        name: schemaItem.name,
      };
    }

    const resolvedValue = resolveMockValue({
      schema: {
        ...additionalProperties,
        name: schemaItem.name,
        path: schemaItem.path ? `${schemaItem.path}.#` : '#',
      } as MockSchemaObject,
      mockOptions,
      operationId,
      tags,
      context,
      imports,
      existingReferencedProperties,
      // An additionalProperties value is a fresh mock instance — reset the
      // chain, as with property values above.
      // See `existingReferencedAllOfRefs` docs in getters/combine.ts.
      existingReferencedAllOfRefs: [],
      splitMockImplementations,
    });

    const minProperties = safeNumericConstraint(
      schemaItem.minProperties,
      'minProperties',
    );
    const maxProperties = safeNumericConstraint(
      schemaItem.maxProperties,
      'maxProperties',
    );
    // Without bounds, keep the single generated entry. With them, generate a
    // key count inside the bounds (one entry when a bound allows it), and
    // suffix each key with its index so the keys never collide.
    let objectValue = `{
        [${DEFAULT_OBJECT_KEY_MOCK}]: ${resolvedValue.value}
      }`;
    if (minProperties !== undefined || maxProperties !== undefined) {
      const min = minProperties ?? Math.min(1, maxProperties ?? 1);
      const max = maxProperties ?? Math.max(1, minProperties ?? 1);
      // Spread into an object literal, so an allOf member can spread it too.
      objectValue = `{...Object.fromEntries(${getGlobalTypeNames(context).array}.from({ length: faker.number.int({min: ${min}, max: ${max}}) }, (_, i) => [\`\${${DEFAULT_OBJECT_KEY_MOCK}}\${i}\`, ${resolvedValue.value}]))}`;
    }
    const { value: finalValue, nullWrapped } = wrapRootNullableObjectValue(
      objectValue,
      schemaItem,
      mockOptions,
      combine,
    );

    return {
      ...resolvedValue,
      value: finalValue,
      nullWrapped,
    };
  }

  const { value: finalValue, nullWrapped } = wrapRootNullableObjectValue(
    '{}',
    schemaItem,
    mockOptions,
    combine,
  );

  return { value: finalValue, nullWrapped, imports: [], name: schemaItem.name };
}
