import { resolveRef } from '../resolvers/ref';
import { withoutRef } from '../schema-graph/alias';
import { resolveSelf } from '../schema-graph/ref-policy';
import { getComponentSchema, getRef } from '../schema-graph/refs';
import { hasOnlyAnnotations } from '../schema-graph/schema-keys';
import { withoutOuterAnnotations } from '../schema-graph/schema-type';
import type {
  ContextSpec,
  OpenApiNonBooleanSchemaObject,
  OpenApiReferenceObject,
  OpenApiRequestBodyObject,
  OpenApiResponseObject,
  OpenApiSchemaObject,
} from '../types';
import {
  hasSchemaDefinition,
  isInlineSchema,
  isObject,
  toObjectSchema,
} from '../utils';
import { isBinaryContentType } from '../utils/content-type';
import { getRefInfo } from './ref';
import { hasZodSchemaTypes, isBinaryScalarSchema } from './scalar';

// The Zod client can also emit reusable components inline, without a model path.
export const hasZodComponents = (context: ContextSpec) =>
  hasZodSchemaTypes(context) ||
  (!context.output.schemas &&
    context.output.client === 'zod' &&
    context.output.override.zod.generateReusableSchemas);

export const isUntypedMediaSchema = (schema: OpenApiNonBooleanSchemaObject) =>
  hasOnlyAnnotations(withoutOuterAnnotations(schema));

const acceptsBlob = (schema: OpenApiNonBooleanSchemaObject) =>
  isBinaryScalarSchema(schema) || isUntypedMediaSchema(schema);

export function resolveMediaSchema(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject {
  if (isInlineSchema(schema)) return toObjectSchema(schema);
  const target = toObjectSchema(
    resolveRef<OpenApiSchemaObject>(schema, context).schema,
  );
  if (!acceptsBlob(target)) return target;
  // resolveRef follows the type. Keep defaults and descriptions beside a
  // $ref anywhere in the chain, including a final reference to `true`.
  const { schema: merged } = resolveSelf(schema, context, new Set());
  return isObject(merged) && acceptsBlob(merged) ? withoutRef(merged) : target;
}

/**
 * A schema can already own a response or body component's export name.
 * Keep the shared schema usable by JSON fields. A binary operation still
 * takes a Blob when the schema accepts anything or defaults a missing file.
 */
export function getZodComponentInfo(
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
  const alias = aliases.length > 0 && aliases.length === schemas.length;
  if (!Object.keys(content).every(isBinaryContentType)) return { alias };

  let inlineBlob = false;
  for (const media of schemas) {
    const resolved = resolveMediaSchema(media.schema, context);
    if (!acceptsBlob(resolved)) return { alias };
    inlineBlob ||=
      resolved.default !== undefined ||
      (aliases.includes(media) && isUntypedMediaSchema(resolved));
  }
  return { alias: aliases.length > 0, inlineBlob };
}
