import { resolveRef } from '../resolvers/ref';
import { getComponentSchema, getRef } from '../schema-graph/refs';
import { hasOnlyAnnotations } from '../schema-graph/schema-keys';
import type {
  ContextSpec,
  OpenApiReferenceObject,
  OpenApiRequestBodyObject,
  OpenApiResponseObject,
  OpenApiSchemaObject,
} from '../types';
import { hasSchemaDefinition, isInlineSchema, toObjectSchema } from '../utils';
import { isBinaryContentType } from '../utils/content-type';
import { getRefInfo } from './ref';
import { hasZodSchemaTypes, isBinaryScalarSchema } from './scalar';

// The Zod client can also emit reusable components inline, without a model path.
export const hasZodComponents = (context: ContextSpec) =>
  hasZodSchemaTypes(context) ||
  (!context.output.schemas &&
    context.output.client === 'zod' &&
    context.output.override.zod.generateReusableSchemas);

export const resolveMediaSchema = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
) =>
  isInlineSchema(schema)
    ? schema
    : resolveRef<OpenApiSchemaObject>(schema, context).schema;

/**
 * A schema can already own a response or body component's export name.
 * Reuse it, except when only the media type tells us the value is a Blob:
 * the original schema can still describe unrelated JSON fields.
 */
export function getZodComponentAlias(
  component:
    | OpenApiResponseObject
    | OpenApiRequestBodyObject
    | OpenApiReferenceObject,
  name: string,
  context: ContextSpec,
) {
  if (!hasZodComponents(context)) return;
  const { content } = isInlineSchema(component)
    ? component
    : resolveRef<OpenApiRequestBodyObject | OpenApiResponseObject>(
        component,
        context,
      ).schema;
  if (!content) return;

  const schemas = Object.values(content).filter(hasSchemaDefinition);
  const aliases = schemas.filter(({ schema }) => {
    const ref = getRef(schema);
    return (
      ref !== undefined &&
      getComponentSchema(ref, context) !== undefined &&
      getRefInfo(ref, context).name === name
    );
  });
  if (aliases.length === 0) return;
  if (
    Object.entries(content).every(([type, { schema }]) => {
      if (!isBinaryContentType(type)) return false;
      const resolved = resolveMediaSchema(schema ?? true, context);
      return (
        isBinaryScalarSchema(resolved) ||
        hasOnlyAnnotations(toObjectSchema(resolved))
      );
    })
  ) {
    return isBinaryScalarSchema(resolveMediaSchema(aliases[0].schema, context))
      ? 'schema'
      : 'blob';
  }
  if (aliases.length === schemas.length) return 'schema';
}
