import { resolveExampleRefs } from '../resolvers';
import { resolveObject } from '../resolvers/object';
import { atRequestEnumPath } from '../schema-graph/read-only';
import type {
  ContextSpec,
  OpenApiSchemaObject,
  ResolverValue,
  ScalarValue,
} from '../types';
import { compareVersions, toObjectSchema, toTypeLiteral } from '../utils';
import type { FormDataContext } from './object';
import { hasNonLiteralModelFormat } from './scalar';

interface GetArrayOptions {
  schema: OpenApiSchemaObject;
  name?: string;
  context: ContextSpec;
  formDataContext?: FormDataContext;
}

/**
 * Return the output type from an array
 *
 * @param item item with type === "array"
 */
export function getArray({
  schema,
  name,
  context,
  formDataContext,
}: GetArrayOptions): ScalarValue {
  schema = toObjectSchema(schema);
  const schemaPrefixItems = schema.prefixItems;
  const schemaItems = schema.items;
  const schemaExample = schema.example as unknown;
  const schemaExamples = schema.examples as Parameters<
    typeof resolveExampleRefs
  >[0];

  const itemPrefix =
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    context.output.override.components.schemas.itemPrefix ?? '';
  const itemSuffix =
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    context.output.override.components.schemas.itemSuffix ?? '';
  const useReadonlyArrays = context.output.override.useReadonlyArrays ?? false;
  if (
    context.output.override.useReadonly &&
    Array.isArray(schema.const) &&
    !hasNonLiteralModelFormat(schema, context)
  ) {
    return {
      value: toTypeLiteral(
        schema.const,
        context.output.override,
        schema.readOnly,
      ),
      imports: [],
      schemas: [],
      dependencies: [],
      isEnum: false,
      type: 'array',
      isRef: false,
      hasReadonlyProps: false,
      example: schemaExample,
      examples: resolveExampleRefs(schemaExamples, context),
    };
  }
  if (schemaPrefixItems) {
    const resolvedObjects: ResolverValue[] = schemaPrefixItems.map(
      (item, index) =>
        resolveObject({
          schema: item,
          propName: name
            ? itemPrefix + name + itemSuffix + String(index)
            : undefined,
          context: atRequestEnumPath(context, 'prefixItems', index),
        }),
    );
    if (schemaItems) {
      const additional = resolveObject({
        schema: schemaItems,
        propName: name
          ? itemPrefix + name + itemSuffix + 'Additional'
          : undefined,
        context: atRequestEnumPath(context, 'items'),
      });
      resolvedObjects.push({
        ...additional,
        value: `...${
          useReadonlyArrays &&
          (additional.value.includes('|') ||
            additional.value.includes('&') ||
            additional.value.startsWith('readonly '))
            ? `(${additional.value})`
            : additional.value
        }[]`,
      });
    }
    return {
      type: 'array',
      isEnum: false,
      isRef: false,
      value: `${useReadonlyArrays ? 'readonly ' : ''}[${resolvedObjects.map((o) => o.value).join(', ')}]`,
      imports: resolvedObjects.flatMap((o) => o.imports),
      schemas: resolvedObjects.flatMap((o) => o.schemas),
      dependencies: resolvedObjects.flatMap((o) => o.dependencies),
      hasReadonlyProps: resolvedObjects.some((o) => o.hasReadonlyProps),
      example: schemaExample,
      examples: resolveExampleRefs(schemaExamples, context),
    };
  }
  if (schemaItems) {
    const resolvedObject = resolveObject({
      schema: schemaItems,
      propName: name ? itemPrefix + name + itemSuffix : undefined,
      context: atRequestEnumPath(context, 'items'),
      formDataContext,
    });
    return {
      value: `${
        useReadonlyArrays ||
        (schema.readOnly === true &&
          !context.output.override.suppressReadonlyModifier)
          ? 'readonly '
          : ''
      }${
        resolvedObject.value.includes('|') ||
        resolvedObject.value.includes('&') ||
        (useReadonlyArrays && resolvedObject.value.startsWith('readonly '))
          ? `(${resolvedObject.value})[]`
          : `${resolvedObject.value}[]`
      }`,
      imports: resolvedObject.imports,
      schemas: resolvedObject.schemas,
      dependencies: resolvedObject.dependencies,
      isEnum: false,
      type: 'array',
      isRef: false,
      hasReadonlyProps: resolvedObject.hasReadonlyProps,
      example: schemaExample,
      examples: resolveExampleRefs(schemaExamples, context),
    };
    // oxlint-disable-next-line typescript/no-unnecessary-condition
  } else if (compareVersions(context.spec.openapi ?? '3.0.0', '3.1', '>=')) {
    return {
      value: useReadonlyArrays ? 'readonly unknown[]' : 'unknown[]',
      imports: [],
      schemas: [],
      dependencies: [],
      isEnum: false,
      type: 'array',
      isRef: false,
      hasReadonlyProps: false,
    };
  } else {
    throw new Error(
      `All arrays must have an \`items\` key defined (name=${name}, schema=${JSON.stringify(schema)})`,
    );
  }
}
