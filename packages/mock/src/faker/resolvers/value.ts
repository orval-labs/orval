import {
  type ContextSpec,
  type GeneratorImport,
  getGlobalTypeNames,
  getRefInfo,
  isInlineSchema,
  getRequiredKeys,
  getStringLiteralType,
  isBrandablePrimitiveSchema,
  isFunction,
  isSchemaNullable,
  type MockOptions,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiSchemaObject,
  OutputMockType,
  pascal,
} from '@orval/core';
import { getAtPath } from '@orval/core';

import {
  formatMockFactoryDeclaration,
  getMockFactorySignatureParts,
  getStrictMockTypeName,
  isStrictMock,
} from '../../mock-types';
import type { MockDefinition, MockSchema, MockSchemaObject } from '../../types';
import { overrideVarName } from '../getters';
import {
  collectAllOfRequired,
  collectOptionalKeys,
} from '../getters/all-of-required';
import type { VisitedAllOfState } from '../getters/combine';
import { type ArrayBounds, getMockScalar } from '../getters/scalar';
import { appendImportsDelta, mergeReturnedMockImports } from '../imports';

function isRegex(key: string) {
  return key.startsWith('/') && key.endsWith('/');
}

// Drop `[]` array-items segments from a dotted JSON-pointer-ish path. Treating
// the marker as transparent for property override matching lets a bare
// property-name override apply wherever the property literally appears, even
// inside arrays (#2465). Segment-based so both leading (`[].id`) and embedded
// (`foo.[].id`) markers normalize equivalently.
function stripArrayMarkerSegments(s: string): string {
  return s
    .split('.')
    .filter((seg) => seg !== '[]')
    .join('.');
}

export function resolveMockOverride(
  properties: Record<string, unknown> | undefined = {},
  item: OpenApiSchemaObject & { name: string; path?: string },
  nonNullableOption?: boolean,
) {
  const path = item.path ?? `#.${item.name}`;
  // Regex keys still match against the original (un-normalized) path so users
  // can opt into array-scoped targeting explicitly if ever needed.
  const normalizedPath = stripArrayMarkerSegments(path);
  const entries = Object.entries(properties);

  // Tier 1 — explicit matches: regex (against name or full path) and exact
  // array-transparent path. Checked first so a specific override (regex or
  // dotted path like `country.name`) always wins over the bare-name fallback.
  let property = entries.find(([key]) => {
    if (isRegex(key)) {
      const regex = new RegExp(key.slice(1, -1));
      if (regex.test(item.name) || regex.test(path)) {
        return true;
      }
    }

    if (`#.${stripArrayMarkerSegments(key)}` === normalizedPath) {
      return true;
    }

    return false;
  });

  // Tier 2 — bare property-name transparency (#3470): a dot-less key applies
  // wherever the property literally appears, including inside non-array nested
  // objects, mirroring the array transparency from #2465. Only reached when no
  // explicit Tier 1 key matched, so it never overrides a more specific key.
  if (!property) {
    property = entries.find(
      ([key]) => !isRegex(key) && !key.includes('.') && key === item.name,
    );
  }

  if (!property) {
    return;
  }

  return {
    value: getNullable(
      property[1] as string,
      isNullableSchema(item),
      nonNullableOption,
    ),
    imports: [],
    name: item.name,
    overrided: true,
  };
}

/** Resolves a `$ref` string to its schema in the loaded spec, if any. */
export function resolveRefTarget(
  ref: string | undefined,
  context: ContextSpec,
): Partial<OpenApiNonBooleanSchemaObject> | undefined {
  if (typeof ref !== 'string') return undefined;
  // getRefInfo throws on refs without a '#' fragment
  const [, fragment] = ref.split('#');
  if (!fragment) return undefined;
  const { refPaths } = getRefInfo(ref, context);
  if (!Array.isArray(refPaths)) return undefined;

  return getAtPath(context.spec, refPaths) as
    | Partial<OpenApiNonBooleanSchemaObject>
    | undefined;
}

/**
 * Whether a schema accepts `null`, in any of the spellings orval sees.
 *
 * Delegates to core's {@link isSchemaNullable} rather than keeping a second,
 * narrower copy: this one knew only the 3.0 `nullable` keyword and a 3.1 `type`
 * union, so a schema nullable through a bare `type: 'null'`, a `null` member of
 * an `enum`, or a `{ type: 'null' }` branch of a `oneOf`/`anyOf` read as
 * non-nullable here while the type generator emitted `| null` (#4141).
 *
 * Kept as a thin wrapper because callers pass `unknown` — resolved `$ref`
 * targets and mock schemas that are not typed as Schema Objects.
 */
export function isNullableSchema(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') {
    return false;
  }

  return isSchemaNullable(schema as OpenApiSchemaObject);
}

/** When `nonNullableOption` is true (`override.mock.nonNullable`), omit the null branch. */
export function getNullable(
  value: string,
  nullable?: boolean,
  nonNullableOption?: boolean,
) {
  if (!nullable || nonNullableOption) {
    return value;
  }

  return `faker.helpers.arrayElement([${value}, null])`;
}

/**
 * True when the active faker generator entry asks for consolidated schema
 * mock factories and the output is configured to host them (i.e. there is a
 * dedicated schemas directory we can import `index.faker` from). Used to
 * decide whether an operation factory should inline a `$ref`'d schema or
 * delegate to its `get<X>Mock` factory.
 */
function shouldDelegateToSchemaFactories(context: ContextSpec): boolean {
  if (!context.output.schemas) return false;
  // The duplicate-type guard in `normalizeMocksOption` (see
  // `packages/orval/src/utils/options.ts`) ensures at most one faker entry
  // exists per output, so finding the first one that opted into schemas is
  // unambiguous today and remains correct if that guard ever loosens.
  const fakerEntry = context.output.mock.generators.find(
    (g) =>
      !isFunction(g) && g.type === OutputMockType.FAKER && g.schemas === true,
  );
  return !!fakerEntry;
}

/**
 * Predicate: this `$ref` points at a top-level `#/components/schemas/<Name>`
 * (vs. a parameter, response, or inline schema). Only those have a
 * corresponding `get<Name>Mock` factory in the consolidated faker file.
 */
function isComponentsSchemaRef(refPaths: string[] | undefined): boolean {
  return (
    Array.isArray(refPaths) &&
    refPaths[0] === 'components' &&
    refPaths[1] === 'schemas'
  );
}

/**
 * Returns true when an operation- or tag-level mock override touches any
 * property declared on the referenced schema. In that case we must inline
 * the schema body so the override actually applies; the shared
 * `get<X>Mock` factory has no knowledge of operation-scoped overrides.
 *
 * Schema-scoped overrides (`override.mock.schemas`) need no special handling
 * here: they target a schema's *own* properties, so the schema's `get<X>Mock`
 * factory — built with the same mock options — already bakes them in, and
 * delegating to it preserves the override.
 *
 * Reuses `resolveMockOverride` so the same matching rules apply as for
 * regular property mocks — bare name, regex (`/.../`), and exact-path
 * (`#.foo.bar`). The parent's `path` (where the `$ref` appears in the
 * surrounding schema) gets composed into each synthetic property item so
 * exact-path overrides like `#.color.value` resolve correctly.
 */
function hasOverrideTouchingSchema(
  schemaProperties: Record<string, unknown> | undefined,
  mockOptions: MockOptions | undefined,
  operationId: string,
  tags: string[],
  parentPath: string | undefined,
): boolean {
  if (!schemaProperties) return false;
  const propertyNames = Object.keys(schemaProperties);
  if (propertyNames.length === 0) return false;

  const overrideBuckets: (Record<string, unknown> | undefined)[] = [
    mockOptions?.operations?.[operationId]?.properties,
  ];
  for (const tag of tags) {
    overrideBuckets.push(mockOptions?.tags?.[tag]?.properties);
  }

  return overrideBuckets.some((bucket) => {
    if (!bucket) return false;
    return propertyNames.some((propertyName) => {
      const synthetic = {
        name: propertyName,
        path: parentPath ? `${parentPath}.${propertyName}` : propertyName,
      } as OpenApiSchemaObject & { name: string; path?: string };
      return !!resolveMockOverride(bucket, synthetic);
    });
  });
}

interface ResolveMockValueOptions {
  schema: MockSchema;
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
  // inheritance; threaded through to `combineSchemasMock`.
  // See `existingReferencedAllOfRefs` docs in getters/combine.ts.
  existingReferencedAllOfRefs?: string[];
  visitedAllOfRefs?: VisitedAllOfState;
  splitMockImplementations: string[];
  allowOverride?: boolean;
  isArrayItems?: boolean;
  tupleRestIndex?: number;
  arrayBounds?: ArrayBounds;
}

export function resolveMockValue({
  schema,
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
  allowOverride,
  isArrayItems,
  tupleRestIndex,
  arrayBounds,
}: ResolveMockValueOptions): MockDefinition & { type?: string } {
  if (!isInlineSchema(schema)) {
    const schemaReference = schema as MockSchema & {
      path?: string;
      required?: string[];
    };
    const schemaRefPath = typeof schema.$ref === 'string' ? schema.$ref : '';
    const { name, refPaths } = getRefInfo(schemaRefPath, context);

    const schemaRef = resolveRefTarget(schemaRefPath, context);

    const newSchema = {
      ...schemaRef,
      name,
      path: schemaReference.path,
      isRef: true,
      required: [
        ...(schemaRef?.required ?? []),
        // oxlint-disable-next-line typescript/no-unsafe-assignment
        ...getRequiredKeys(schemaReference, name),
      ],
      // A reference site spells its nullability as a `type` array beside the
      // `$ref`. `core/src/resolvers/ref.ts` propagates it onto the resolved
      // schema so the type generator honours the hint; not carrying it here
      // left the mock unable to produce the `null` the type promises (#4141).
      ...('type' in schemaReference && Array.isArray(schemaReference.type)
        ? { type: schemaReference.type }
        : {}),
    } as MockSchemaObject;

    if (
      tupleRestIndex !== undefined &&
      existingReferencedProperties.includes(name)
    ) {
      if (isNullableSchema(newSchema) && !mockOptions?.nonNullable) {
        return { value: 'null', imports: [], name, nullWrapped: true };
      }
      if (
        newSchema.prefixItems?.length &&
        (newSchema.minItems ?? 0) > newSchema.prefixItems.length
      ) {
        throw new Error(
          `Cannot mock required recursive tuple items for ${name}`,
        );
      }
    }

    // When a discriminator parent ($ref-loaded schema with both `discriminator`
    // and `oneOf`) is being expanded inside an `allOf` chain AND the chain
    // is rooted at one of that parent's mapping targets (i.e. the current
    // schema *is* a variant via `allOf: [parent, ...extras]`), the parent's
    // `oneOf` is descriptive of the union, not additive to this specific
    // variant. Re-expanding it inlines sibling factory calls into the derived
    // variant's mock body (#2155). Drop the `oneOf` side here; the parent
    // still contributes its own `properties` and other base attributes
    // through the remaining schema fields.
    //
    // The mapping-target check guards against cases like
    // `someField: allOf: [<discriminator parent>]` (e.g. #one-of-nested
    // `Example2.expiry`), where the surrounding schema is NOT a variant of
    // the parent and we still need the full union to randomize over.
    //
    // Symmetrically with the oneOf-side fix in `combineSchemasMock` (#3429),
    // also drop the discriminator key from the parent's `properties`: each
    // variant already carries a constrained discriminator value via
    // `resolveDiscriminators`, so leaving the parent's free-choice enum in
    // would just emit dead code (immediately shadowed by the variant's
    // constrained value through spread merge).
    if (
      combine?.separator === 'allOf' &&
      newSchema.discriminator &&
      newSchema.oneOf
    ) {
      const parentDiscriminator = newSchema.discriminator as {
        propertyName?: string;
        mapping?: Record<string, string>;
      };
      const mappingTargetNames = parentDiscriminator.mapping
        ? Object.values(parentDiscriminator.mapping).map((ref) =>
            pascal(ref.split('/').pop() ?? ''),
          )
        : [];
      const expandingAsVariant = existingReferencedProperties.some((refName) =>
        mappingTargetNames.includes(refName),
      );

      if (expandingAsVariant) {
        if (visitedAllOfRefs?.taint) {
          visitedAllOfRefs.taint.value = true;
        }
        const mutableSchema = newSchema as Record<string, unknown>;
        delete mutableSchema.oneOf;
        const parentProperties = newSchema.properties as
          | Record<string, unknown>
          | undefined;
        if (
          parentDiscriminator.propertyName &&
          parentProperties &&
          parentDiscriminator.propertyName in parentProperties
        ) {
          const remainingProperties = Object.fromEntries(
            Object.entries(parentProperties).filter(
              ([key]) => key !== parentDiscriminator.propertyName,
            ),
          );
          if (Object.keys(remainingProperties).length === 0) {
            delete mutableSchema.properties;
          } else {
            mutableSchema.properties = remainingProperties;
          }
          const parentRequired = newSchema.required;
          if (Array.isArray(parentRequired)) {
            const filteredRequired = parentRequired.filter(
              (key) => key !== parentDiscriminator.propertyName,
            );
            if (filteredRequired.length === 0) {
              delete mutableSchema.required;
            } else {
              mutableSchema.required = filteredRequired;
            }
          }
        }
      }
    }

    const newSeparator = newSchema.allOf
      ? 'allOf'
      : newSchema.oneOf
        ? 'oneOf'
        : 'anyOf';

    // A shared factory only encodes the referenced schema's OWN optionality.
    // When this $ref sits inside a composition, combineSchemasMock
    // attaches the composition-wide `required` union (schemaReference.required),
    // e.g. a constraint-only sibling `{ required: [id] }` makes the base's
    // optional `id` required. Delegating would keep the factory's
    // `arrayElement([..., undefined])` branch for that property and emit a
    // mock the composed type rejects, so inline the schema body instead.
    // The target can declare and require the key behind its own composition.
    const requiredKeys = schemaReference.required ?? [];
    const optionalKeys =
      schemaRef && requiredKeys.length > 0
        ? collectOptionalKeys(schemaRef as MockSchema, context)
        : new Set<string>();
    const targetRequired =
      optionalKeys.size > 0
        ? collectAllOfRequired([schemaRef as MockSchema], context)
        : [];
    const delegationDropsRequired = requiredKeys.some(
      (key) => optionalKeys.has(key) && !targetRequired.includes(key),
    );

    // When schema-level faker factories are being emitted (`schemas: true`),
    // delegate to `get<X>Mock()` instead of inlining the body. The factory
    // already encodes the same fields, so this both deduplicates the output
    // and lets a single source of truth drive shared mocks.
    const canDelegate =
      shouldDelegateToSchemaFactories(context) &&
      isComponentsSchemaRef(refPaths) &&
      // A ref already on the resolution path is recursive: delegating would
      // emit a factory call that re-enters itself at runtime. Inline it so
      // the recursion terminators can cut the cycle instead.
      !existingReferencedProperties.includes(name) &&
      !delegationDropsRequired &&
      !hasOverrideTouchingSchema(
        schemaRef?.properties as Record<string, unknown> | undefined,
        mockOptions,
        operationId,
        tags,
        schemaReference.path,
      );

    if (canDelegate) {
      const factoryName = `get${pascal(name)}Mock`;
      const factoryImport: GeneratorImport = {
        name: factoryName,
        values: true,
        schemaFactory: true,
      };
      // Where the nullability sits decides the call shape. A nullable *target*
      // makes `get<X>Mock()` return `X | null` already, so the call must stay
      // bare: spreading it drops the null and widens every required property
      // to optional, which the composed type rejects (TS2322). A nullability
      // hint on the *reference site* leaves the factory non-null, so that one
      // is spread as usual and wrapped below. (#4141)
      const targetNullable = !!schemaRef && isNullableSchema(schemaRef);
      const siteNullable = isNullableSchema(schemaReference);

      const isObjectLike =
        !targetNullable &&
        (newSchema.type === 'object' ||
          !!newSchema.allOf ||
          resolvesToObjectLike(newSchema, context));
      const mockTypeName = getStrictMockTypeName(pascal(name));
      const strictMockTypeImport: GeneratorImport | undefined =
        isStrictMock(mockOptions) && isObjectLike
          ? {
              name: mockTypeName,
              values: false,
              schemaFactory: true,
            }
          : undefined;
      // For object-like refs the historical inline output is `{ ...body }`
      // so the spread form keeps callers (combineSchemasMock, object
      // properties) working without other changes. For everything else
      // (scalars, arrays, nullables) emit the bare call.
      //
      // A `oneOf`/`anyOf` is only object-like when *every* branch resolves to
      // an object. A composition of primitives (e.g. `number | string`) makes
      // the factory return a primitive union, which is not spreadable: emitting
      // `{ ...get<X>Mock() }` is invalid TypeScript (TS2698) and would discard
      // the value as `{}` at runtime, so it must use the bare call (#3200).
      const strictObjectCast =
        isStrictMock(mockOptions) && isObjectLike ? ` as ${mockTypeName}` : '';
      const callValue = isObjectLike
        ? `{ ...${factoryName}()${strictObjectCast} }`
        : `${factoryName}()`;

      // `resolveSpec` deletes `nullable`, so reading it directly made this
      // branch dead in the CLI pipeline and the delegated factory call could
      // never be null — while the emitted type still said `X | null` (#4141).
      // Only a site-level hint needs a wrapper: a nullable target already
      // randomizes to null inside its own factory.
      const delegatesNullable = targetNullable || siteNullable;

      return {
        value: getNullable(
          callValue,
          siteNullable && !targetNullable,
          mockOptions?.nonNullable,
        ),
        imports: strictMockTypeImport
          ? [factoryImport, strictMockTypeImport]
          : [factoryImport],
        name: newSchema.name,
        type: getType(newSchema),
        nullWrapped: delegatesNullable && !mockOptions?.nonNullable,
      };
    }

    const importsBefore = imports.length;
    const scalar = getMockScalar({
      item: newSchema,
      mockOptions,
      operationId,
      tags,
      combine: combine
        ? {
            separator:
              combine.separator === 'anyOf' ? newSeparator : combine.separator,
            includedProperties:
              newSeparator === 'allOf' ? [] : combine.includedProperties,
          }
        : undefined,
      context,
      imports,
      existingReferencedProperties,
      existingReferencedAllOfRefs,
      visitedAllOfRefs:
        newSchema.oneOf || newSchema.anyOf ? undefined : visitedAllOfRefs,
      splitMockImplementations,
      allowOverride,
      isArrayItems,
      arrayBounds,
    });
    if (
      scalar.value &&
      (newSchema.type === 'object' || newSchema.allOf) &&
      combine?.separator === 'oneOf' &&
      !delegationDropsRequired
    ) {
      const funcName = `get${pascal(operationId)}Response${pascal(newSchema.name)}Mock`;
      if (
        !splitMockImplementations.some((f) =>
          f.includes(`export const ${funcName}`),
        )
      ) {
        const discriminator = newSchema.discriminator as
          | { propertyName?: string }
          | undefined;
        const discriminatedProperty = discriminator?.propertyName;

        let overrideType = `${getGlobalTypeNames(context).partial}<${newSchema.name}>`;
        if (discriminatedProperty) {
          overrideType = `Omit<${overrideType}, ${getStringLiteralType(
            discriminatedProperty,
          )}>`;
        }

        const { param, returnType, returnCast } = getMockFactorySignatureParts(
          newSchema.name,
          mockOptions,
          {
            isOverridable: true,
            overrideType,
          },
        );
        const func = formatMockFactoryDeclaration(
          funcName,
          param,
          returnType,
          `{${scalar.value.startsWith('...') ? '' : '...'}${scalar.value}, ...${overrideVarName}}`,
          returnCast,
          { terminateStatement: true },
        );
        splitMockImplementations.push(func);
      }

      // A factory that can return `null` must be called bare: spreading it
      // would collapse the null to `{}`. Reading `nullable` directly made this
      // dead post-`resolveSpec`, so every nullable variant took the spread
      // (#4141). Only the `allOf` arm of the guard above reaches here with a
      // nullable schema -- a plain `type: ['object', 'null']` fails the
      // `type === 'object'` test -- but the predicate covers both spellings.
      scalar.value = isNullableSchema(newSchema)
        ? `${funcName}()`
        : `{...${funcName}()}`;

      const typeImport: GeneratorImport = {
        name: newSchema.name,
        values: false,
      };
      scalar.imports.push(typeImport);
      if (scalar.imports !== imports) {
        // Forward the helper's whole import set, not just the type import.
        // Pushing only `typeImport` mutates `imports`, which suppresses the
        // `mergeReturnedMockImports` call below and drops the imports the
        // helper body needs at runtime — e.g. an enum referenced through
        // `Object.values(...)` (#3656).
        appendImportsDelta(imports, scalar.imports, 0);
      }
    }

    mergeReturnedMockImports(imports, importsBefore, scalar.imports);

    if (
      context.output.override.useBrandedTypes &&
      isComponentsSchemaRef(refPaths) &&
      isBrandablePrimitiveSchema(schemaRef)
    ) {
      scalar.value = `${scalar.value} as ${name}`;
      const typeImport: GeneratorImport = { name, values: false };
      scalar.imports.push(typeImport);
      if (scalar.imports !== imports) {
        imports.push(typeImport);
      }
    }

    return {
      ...scalar,
      type: getType(newSchema),
    };
  }

  const importsBefore = imports.length;
  const scalar = getMockScalar({
    item: schema,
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
    allowOverride,
    isArrayItems,
    tupleRestIndex,
    arrayBounds,
  });
  mergeReturnedMockImports(imports, importsBefore, scalar.imports);
  return {
    ...scalar,
    type: getType(schema),
  };
}

function getType(schema: MockSchema) {
  if (!isInlineSchema(schema)) {
    return;
  }

  return (
    (schema.type as string | undefined) ??
    (schema.properties ? 'object' : schema.items ? 'array' : undefined)
  );
}

// Whether a schema (or a `$ref` to one) ultimately produces an object mock.
// Used to decide if a delegated `get<X>Mock()` call may be spread into an
// object literal. Object-like schemas are `type: 'object'`, `properties`,
// `additionalProperties` and `allOf`; a `oneOf`/`anyOf` qualifies only when
// every branch resolves to an object. A union containing a primitive
// (e.g. `number | string`) does not, since spreading that union is invalid
// TypeScript. `seen` carries the `$ref`s on the current resolution path to
// guard against self-referential compositions. A fresh copy is taken at each
// `$ref` hop so sibling branches sharing a `$ref` don't falsely trip the guard.
function resolvesToObjectLike(
  schema: MockSchema,
  context: ContextSpec,
  seen = new Set<string>(),
): boolean {
  let resolved: Partial<OpenApiNonBooleanSchemaObject> | undefined;

  if (!isInlineSchema(schema)) {
    // A non-string or already-visited `$ref` can't be resolved further here.
    if (typeof schema.$ref !== 'string' || seen.has(schema.$ref)) {
      return false;
    }
    seen = new Set(seen).add(schema.$ref);
    resolved = resolveRefTarget(schema.$ref, context);
  } else {
    resolved = schema as Partial<OpenApiNonBooleanSchemaObject>;
  }

  if (!resolved) {
    return false;
  }

  if (
    resolved.type === 'object' ||
    resolved.properties ||
    resolved.additionalProperties ||
    resolved.allOf
  ) {
    return true;
  }

  const branches = (resolved.oneOf ?? resolved.anyOf) as
    | MockSchema[]
    | undefined;
  if (branches && branches.length > 0) {
    return branches.every((branch) =>
      resolvesToObjectLike(branch, context, seen),
    );
  }

  return false;
}
