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
  filterByContentType,
  getMediaTypeKind,
  isBinaryContentType,
  isEmptySchemaObject,
  isInlineSchema,
  isOctetStreamContentType,
} from '../utils';
import { getReferencedResponseTypes, getResReqTypes } from './res-req-types';
import { getGlobalTypeNames } from './scalar';

interface GetResponseOptions {
  responses: OpenApiResponsesObject;
  operationName: string;
  context: ContextSpec;
  contentType?: OverrideOutputContentType;
  generatePrimitiveSchemas?: boolean;
  /** Sets `representations` on the referenced success and `default` responses. */
  resolveRepresentations?: boolean;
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
) {
  if (!['204', '205', '304'].includes(status)) return;

  const resolved = isInlineSchema(response)
    ? response
    : resolveRef<OpenApiResponseObject>(response, context).schema;
  const mediaTypes = Object.entries(resolved.content ?? {});
  if (mediaTypes.length === 0) return;

  // Match the omitted-content path when an impossible schema denotes no body.
  const hasOnlyImpossibleSchemas = mediaTypes.every(([, { schema }]) => {
    if (schema === undefined) return false;
    const payload = isInlineSchema(schema)
      ? schema
      : resolveRef<OpenApiSchemaObject>(schema, context).schema;
    return (
      payload === false ||
      (!isBooleanJsonSchema(payload) && isEmptySchemaObject(payload.not))
    );
  });
  if (hasOnlyImpossibleSchemas) {
    return {
      response: { ...resolved, content: undefined },
      mediaTypes: mediaTypes.map(([contentType]) => ({ contentType })),
    };
  }
}

export function getResponse({
  responses,
  operationName,
  context,
  contentType,
  generatePrimitiveSchemas = false,
  resolveRepresentations = false,
}: GetResponseOptions): GetterResponse {
  const entries = Object.entries(responses) as [
    string,
    OpenApiResponseObject | OpenApiReferenceObject | undefined,
  ][];
  const filteredTypes = entries.flatMap(([status, response]) => {
    if (!response) return [];
    const noContent = normalizeNoContentResponse(status, response, context);
    // Apply the filter to the declared media types before dropping the body.
    if (
      noContent &&
      !filterByContentType(noContent.mediaTypes, contentType).length
    ) {
      return [];
    }
    const types = getResReqTypes(
      [[status, noContent?.response ?? response]],
      operationName,
      context,
      'void',
      (type) => `${type.value}-${type.contentType}`,
      generatePrimitiveSchemas,
      noContent ? undefined : contentType,
    );
    // A `default` response is read as the success one when there is no 2xx,
    // so it resolves the same representations (#5053).
    const representations =
      resolveRepresentations &&
      (status.startsWith('2') || status === 'default') &&
      !isInlineSchema(response)
        ? getReferencedResponseTypes(response, context, contentType)
        : undefined;
    return representations
      ? types.map((type) => ({ ...type, representations }))
      : types;
  });

  const hasUntypedJson = entries.some(([status, response]) => {
    if (!response || !status.startsWith('2')) return false;
    const { content } = isInlineSchema(response)
      ? response
      : resolveRef<OpenApiResponseObject>(response, context).schema;
    const untypedJson = Object.entries(content ?? {})
      .filter(
        ([contentType, { schema }]) =>
          getMediaTypeKind(contentType) === 'json' && schema === undefined,
      )
      .map(([contentType]) => ({ contentType }));
    return filterByContentType(untypedJson, contentType).length > 0;
  });

  const imports = filteredTypes.flatMap(({ imports, representations = [] }) => [
    ...imports,
    ...representations.flatMap((type) => type.imports),
  ]);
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

  const blobTypeName = getGlobalTypeNames(context).blob;
  const success = dedupeUnionType(
    groupedByStatus.success
      .map(({ value, formData }) => (formData ? blobTypeName : value))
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
    ...(blobTypeName !== 'Blob' && { blobTypeName }),
    types: groupedByStatus,
    contentTypes,
    ...(hasUntypedJson && { hasUntypedJson }),
    schemas,
    originalSchema: responses,
  };
}
