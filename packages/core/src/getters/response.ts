import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GetterResponse,
  OpenApiReferenceObject,
  OpenApiResponseObject,
  OpenApiResponsesObject,
  OpenApiSchemaObject,
  OverrideOutputContentType,
  ResReqTypesValue,
} from '../types';
import {
  dedupeUnionType,
  isBinaryContentType,
  isEmptySchemaObject,
  isInlineSchema,
  isOctetStreamContentType,
} from '../utils';
import { getResReqTypes } from './res-req-types';

interface GetResponseOptions {
  responses: OpenApiResponsesObject;
  operationName: string;
  context: ContextSpec;
  contentType?: OverrideOutputContentType;
  generatePrimitiveSchemas?: boolean;
}

export const isBinaryResponseType = ({
  contentType,
  originalSchema,
}: Pick<ResReqTypesValue, 'contentType' | 'originalSchema'>): boolean =>
  (!!contentType && isBinaryContentType(contentType)) ||
  (originalSchema !== undefined &&
    !isBooleanJsonSchema(originalSchema) &&
    (originalSchema.format === 'binary' ||
      (isOctetStreamContentType(originalSchema.contentMediaType) &&
        !originalSchema.contentEncoding)));

function normalizeNoContentResponse(
  status: string,
  response: OpenApiResponseObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiResponseObject | OpenApiReferenceObject {
  if (!['204', '205', '304'].includes(status)) return response;

  const resolved = isInlineSchema(response)
    ? response
    : resolveRef<OpenApiResponseObject>(response, context).schema;
  const mediaTypes = Object.values(resolved.content ?? {});
  if (mediaTypes.length === 0) return response;

  // Match the omitted-content path when an impossible schema denotes no body.
  const hasOnlyImpossibleSchemas = mediaTypes.every(({ schema }) => {
    if (schema === undefined) return false;
    const payload = isInlineSchema(schema)
      ? schema
      : resolveRef<OpenApiSchemaObject>(schema, context).schema;
    return (
      payload === false ||
      (!isBooleanJsonSchema(payload) && isEmptySchemaObject(payload.not))
    );
  });
  return hasOnlyImpossibleSchemas
    ? { ...resolved, content: undefined }
    : response;
}

export function getResponse({
  responses,
  operationName,
  context,
  contentType,
  generatePrimitiveSchemas = false,
}: GetResponseOptions): GetterResponse {
  const entries = Object.entries(responses) as [
    string,
    OpenApiResponseObject | OpenApiReferenceObject | undefined,
  ][];
  const filteredTypes = getResReqTypes(
    entries.flatMap(([status, response]) =>
      response
        ? [[status, normalizeNoContentResponse(status, response, context)]]
        : [],
    ),
    operationName,
    context,
    'void',
    (type) => `${type.key}-${type.value}-${type.contentType}`,
    generatePrimitiveSchemas,
    contentType,
  );

  const imports = filteredTypes.flatMap(({ imports }) => imports);
  const schemas = filteredTypes.flatMap(({ schemas }) => schemas);

  const contentTypes = [
    ...new Set(filteredTypes.map(({ contentType }) => contentType)),
  ];

  const groupedByStatus: {
    success: ResReqTypesValue[];
    errors: ResReqTypesValue[];
  } = { success: [], errors: [] };
  for (const type of filteredTypes) {
    if (type.key.startsWith('2')) {
      groupedByStatus.success.push(type);
    } else {
      groupedByStatus.errors.push(type);
    }
  }

  const success = dedupeUnionType(
    groupedByStatus.success
      .map(({ value, formData }) => (formData ? 'Blob' : value))
      .join(' | '),
  );
  const errors = dedupeUnionType(
    groupedByStatus.errors.map(({ value }) => value).join(' | '),
  );

  const defaultType = filteredTypes.find(({ key }) => key === 'default')?.value;

  return {
    imports,
    definition: {
      success: success || (defaultType ?? 'unknown'),
      errors: errors || (defaultType ?? 'unknown'),
    },
    isBlob: groupedByStatus.success.some(isBinaryResponseType),
    types: groupedByStatus,
    contentTypes,
    schemas,
    originalSchema: responses,
  };
}
