import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  DeclaredSuccess,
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
  isXmlContentType,
} from '../utils';
import {
  getDeclaredMediaTypeSchema,
  getReferencedResponseTypes,
  getResReqTypes,
  getSwaggerSchema,
} from './res-req-types';
import { getGlobalTypeNames } from './scalar';
import { getSchemaKind } from './schema-kind';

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

/**
 * Whether a body is text that is never JSON. HTML needs a string schema,
 * because some servers send JSON with their default `text/html`.
 */
function isRawText(
  contentType: string,
  schema: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
): boolean {
  const kind = getMediaTypeKind(contentType);
  if (kind !== 'text') return kind === 'event-stream' || kind === 'ndjson';
  const schemaKind = getSchemaKind(schema, context);
  return (
    schemaKind === 'string' ||
    (isXmlContentType(contentType) && schemaKind !== 'binary')
  );
}

/** Reads what the 2xx responses declare, see {@link DeclaredSuccess}. */
function getDeclaredSuccess(
  entries: [
    string,
    OpenApiResponseObject | OpenApiReferenceObject | undefined,
  ][],
  context: ContextSpec,
  filter?: OverrideOutputContentType,
): DeclaredSuccess {
  const declared: DeclaredSuccess = { mediaTypes: [], bodylessStatuses: [] };
  for (const [status, response] of entries) {
    if (!response || !status.startsWith('2')) continue;

    const noContent = normalizeNoContentResponse(status, response, context);
    if (noContent) {
      if (filterByContentType(noContent.mediaTypes, filter).length > 0) {
        declared.bodylessStatuses.push(status);
      }
      continue;
    }

    const resolved = isInlineSchema(response)
      ? response
      : resolveRef<OpenApiResponseObject>(response, context).schema;
    const mediaTypes = Object.entries(resolved.content ?? {}).map(
      ([contentType, mediaType]) => ({
        status,
        contentType,
        hasSchema:
          getDeclaredMediaTypeSchema(mediaType, contentType) !== undefined,
      }),
    );
    if (!resolved.content && getSwaggerSchema(resolved)) {
      mediaTypes.push({
        status,
        contentType: 'application/json',
        hasSchema: true,
      });
    }

    if (mediaTypes.length === 0) {
      declared.bodylessStatuses.push(status);
    } else {
      declared.mediaTypes.push(...filterByContentType(mediaTypes, filter));
    }
  }
  return declared;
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

  const successContents = entries.flatMap(([status, response]) => {
    if (!response || !status.startsWith('2')) return [];
    const { content } =
      normalizeNoContentResponse(status, response, context)?.response ??
      (isInlineSchema(response)
        ? response
        : resolveRef<OpenApiResponseObject>(response, context).schema);
    return [content ?? {}];
  });
  // `types` leaves out inline media types without a schema.
  const successMediaTypes = filterByContentType(
    successContents.flatMap((content) =>
      Object.entries(content).map(([contentType, { schema }]) => ({
        contentType,
        schema,
      })),
    ),
    contentType,
  );
  const hasUntypedJson = successMediaTypes.some(
    ({ contentType, schema }) =>
      getMediaTypeKind(contentType) === 'json' && schema === undefined,
  );
  const hasBodyless = successContents.some(
    (content) => Object.keys(content).length === 0,
  );
  const hasOnlyRawText =
    !hasBodyless &&
    successMediaTypes.length > 0 &&
    successMediaTypes.every(({ contentType, schema }) =>
      isRawText(contentType, schema, context),
    );
  const hasNoParsedBody =
    hasOnlyRawText &&
    successMediaTypes.every(
      ({ contentType }) =>
        getMediaTypeKind(contentType) === 'text' &&
        !isXmlContentType(contentType),
    ) &&
    // The media type filter is for typing, so errors are checked without it.
    entries.every(([status, response]) => {
      if (!response || status.startsWith('2')) return true;
      const { content } = isInlineSchema(response)
        ? response
        : resolveRef<OpenApiResponseObject>(response, context).schema;
      // One ndjson record is valid JSON, which axios parses.
      return Object.entries(content ?? {}).every(
        ([contentType, { schema }]) =>
          getMediaTypeKind(contentType) !== 'ndjson' &&
          isRawText(contentType, schema, context),
      );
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
    declaredSuccess: getDeclaredSuccess(entries, context, contentType),
    ...(hasUntypedJson && { hasUntypedJson }),
    ...(hasOnlyRawText && { hasOnlyRawText }),
    ...(hasNoParsedBody && { hasNoParsedBody }),
    schemas,
    originalSchema: responses,
  };
}
