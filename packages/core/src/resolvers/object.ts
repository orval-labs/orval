import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import {
  getEnum,
  getEnumMembers,
  isEnumReferenceMissingNull,
} from '../getters/enum';
import type { FormDataContext } from '../getters/object';
import { getGlobalTypeNames } from '../getters/scalar';
import type {
  ContextSpec,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
  ResolverValue,
  ScalarValue,
} from '../types';
import {
  isObject,
  isSchemaNullable,
  jsDoc,
  toJsLiteral,
  toTypeLiteral,
} from '../utils';
import { resolveValue } from './value';

interface ResolveOptions {
  schema: OpenApiSchemaObject | OpenApiReferenceObject;
  propName?: string;
  combined?: boolean;
  context: ContextSpec;
  formDataContext?: FormDataContext;
}

interface CreateTypeAliasOptions {
  resolvedValue: ResolverValue;
  propName: string | undefined;
  context: ContextSpec;
}

/**
 * Wraps inline object type in a type alias.
 * E.g. `{ foo: string }` → value becomes `FooBody`, schema gets `export type FooBody = { foo: string };`
 */
export function createTypeAliasIfNeeded({
  resolvedValue,
  propName,
  context,
}: CreateTypeAliasOptions): ScalarValue | undefined {
  if (!propName) {
    return undefined;
  }

  // A referenced component already defines this name. Wrapping its nullable
  // value in another alias would emit `Foo = Foo | null` alongside that type.
  if (
    resolvedValue.isRef &&
    resolvedValue.imports.some((imp) => imp.name === propName)
  ) {
    return undefined;
  }

  if (resolvedValue.isEnum || resolvedValue.type !== 'object') {
    return undefined;
  }

  // aliasCombinedTypes (v7 compat): match '|' and '&' so 'string | number' creates named type
  // v8 default: only match '{' so combined primitives are inlined
  const aliasPattern = context.output.override.aliasCombinedTypes
    ? String.raw`{|&|\|`
    : '{';
  if (!new RegExp(aliasPattern).test(resolvedValue.value)) {
    return undefined;
  }

  const { originalSchema } = resolvedValue;
  if (isBooleanJsonSchema(originalSchema)) {
    return undefined;
  }
  const doc = jsDoc(originalSchema);
  const isConstant = 'const' in originalSchema;
  const useConstObjectType =
    context.output.override.useReadonly && isObject(originalSchema.const);
  const assertion =
    useConstObjectType && context.output.override.useReadonlyArrays === false
      ? toTypeLiteral(originalSchema.const, context.output.override)
      : 'const';

  // The constant lands in value position (`export const X = <here> as const`),
  // so it has to be serialized from what it actually is. Quoting off the
  // declared `type` left every non-string schema — an inline object being the
  // reachable case, via an array component's `items` — emitting the document's
  // text raw, which runs as an expression on import.
  const model = isConstant
    ? `${doc}export const ${propName} = ${toJsLiteral(originalSchema.const)} as ${assertion};\n`
    : `${doc}export type ${propName} = ${resolvedValue.value};\n`;

  return {
    value: useConstObjectType ? `typeof ${propName}` : propName,
    imports: [{ name: propName, isConstant }],
    schemas: [
      ...resolvedValue.schemas,
      {
        name: propName,
        model,
        imports: resolvedValue.imports,
        dependencies: resolvedValue.dependencies,
        kind: 'schema',
      },
    ],
    isEnum: false,
    type: 'object',
    isRef: resolvedValue.isRef,
    hasReadonlyProps: resolvedValue.hasReadonlyProps,
    dependencies: resolvedValue.dependencies,
  };
}

function resolveObjectOriginal({
  schema,
  propName,
  combined = false,
  context,
  formDataContext,
}: ResolveOptions): ResolverValue {
  const resolvedValue = resolveValue({
    schema,
    name: propName,
    context,
    formDataContext,
  });

  // Try to create a type alias for object types
  const aliased = createTypeAliasIfNeeded({
    resolvedValue,
    propName,
    context,
  });
  if (aliased) {
    return {
      ...aliased,
      originalSchema: resolvedValue.originalSchema,
    };
  }

  if (propName && resolvedValue.isEnum && !combined && !resolvedValue.isRef) {
    const doc = jsDoc(resolvedValue.originalSchema);
    const enumMembers = getEnumMembers(resolvedValue.originalSchema);
    const scope = context.requestEnums;
    if (scope) {
      const path = JSON.stringify(scope.path);
      const members = JSON.stringify(enumMembers);
      if (scope.projected) {
        const source = scope.declarations.get(path);
        if (source?.members === members) propName = source.name;
      } else {
        scope.declarations.set(path, { name: propName, members });
      }
    }
    const nullable = isSchemaNullable(resolvedValue.originalSchema);
    const { enumGenerationType } = context.output.override;
    const enumValue = getEnum(
      enumMembers,
      propName,
      nullable,
      enumGenerationType,
      context.output.override.namingConvention.enum,
    );

    return {
      value: isEnumReferenceMissingNull(
        enumMembers,
        nullable,
        enumGenerationType,
      )
        ? `${propName} | null`
        : propName,
      imports: [{ name: propName }],
      schemas: [
        ...resolvedValue.schemas,
        {
          name: propName,
          model: doc + enumValue,
          imports: resolvedValue.imports,
          dependencies: resolvedValue.dependencies,
          kind: 'enum',
        },
      ],
      isEnum: false,
      type: 'enum',
      originalSchema: resolvedValue.originalSchema,
      isRef: resolvedValue.isRef,
      hasReadonlyProps: resolvedValue.hasReadonlyProps,
      dependencies: [...resolvedValue.dependencies, propName],
    };
  }

  return resolvedValue;
}

const resolveObjectCaches = new WeakMap<object, Map<string, ResolverValue>>();

export function resolveObject({
  schema,
  propName,
  combined = false,
  context,
  formDataContext,
}: ResolveOptions): ResolverValue {
  // A `$ref` resolves against the spec, so results are only reused within one
  // spec. Native enum names belong to one projection, which has its own cache.
  const cacheKey = context.requestEnums?.declarations ?? context.spec;
  let resolveObjectCacheMap = resolveObjectCaches.get(cacheKey);
  if (!resolveObjectCacheMap) {
    resolveObjectCacheMap = new Map();
    resolveObjectCaches.set(cacheKey, resolveObjectCacheMap);
  }
  const hashKey = JSON.stringify({
    schema,
    propName,
    combined,
    enumPath: context.requestEnums?.path,
    projectedEnums: context.requestEnums?.projected,
    projectName: context.projectName ?? context.output.target,
    enumGenerationType: context.output.override.enumGenerationType,
    namingConvention: context.output.override.namingConvention,
    useDates: context.output.override.useDates,
    formatType: context.output.override.formatType,
    useReadonly: context.output.override.useReadonly,
    useReadonlyArrays: context.output.override.useReadonlyArrays,
    formDataContext,
    dynamicScope: context.dynamicScope,
    optionalAcceptsUndefined: context.optionalAcceptsUndefined,
    // The component prefixes and suffixes of the output decide these too.
    globalTypeNames: getGlobalTypeNames(context),
  });

  if (resolveObjectCacheMap.has(hashKey)) {
    // .has(...) guarantees existence
    // oxlint-disable-next-line typescript/no-non-null-assertion
    return resolveObjectCacheMap.get(hashKey)!;
  }

  const result = resolveObjectOriginal({
    schema,
    propName,
    combined,
    context,
    formDataContext,
  });

  resolveObjectCacheMap.set(hashKey, result);

  return result;
}
