import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import type {
  GetterResponse,
  OpenApiSchemaObject,
  ResReqTypesValue,
} from '../types';
import { isStringLikeSchema } from './assertion';

// Known binary application/* types — add new entries here as needed
const binaryApplicationTypes = new Set([
  'application/octet-stream',
  'application/pdf',
  'application/zip',
]);

/**
 * The base media type: parameters (`; charset=utf-8`) stripped and the name
 * lower-cased, since media type names are case-insensitive (RFC 9110 §8.3.1).
 * Specs do declare parameterised keys such as
 * `multipart/form-data; charset=utf-8`, so every comparison below goes
 * through here instead of matching the declared string as-is.
 */
export const getBaseMediaType = (contentType: string): string =>
  contentType.split(';', 1)[0].trim().toLowerCase();

/**
 * The `;`-separated segments of a media type. A `;` inside a quoted parameter
 * value, where `\` escapes the next character, does not separate.
 */
const mediaTypeSegments = /(?:[^;"]|"(?:\\.|[^"\\])*"?)+/g;

/**
 * A parameter value without its quotes and backslash escapes, which are only
 * syntax: `"Foo"` and `Foo` are the same value (RFC 9110 §5.6.6).
 */
const decodeParameterValue = (value: string): string => {
  const quoted = /^"((?:\\.|[^"\\])*)"$/.exec(value);
  return quoted ? quoted[1].replaceAll(/\\(.)/g, '$1') : value;
};

/**
 * Whether two media types are the same: the type/subtype name is
 * case-insensitive (RFC 9110 §8.3.1), so `Application/JSON` matches
 * `application/json`, but parameter values keep their case.
 */
export const isSameMediaType = (a: string, b: string): boolean => {
  const normalize = (contentType: string) => {
    const [base = '', ...parameters] =
      contentType.match(mediaTypeSegments) ?? [];
    // Parameter names are case-insensitive too and their order does
    // not matter; values keep their case.
    const normalized = parameters
      .map((parameter) => parameter.trim())
      .filter(Boolean)
      .map((parameter) => {
        const eq = parameter.indexOf('=');
        return eq < 0
          ? parameter.toLowerCase()
          : `${parameter.slice(0, eq).trim().toLowerCase()}=${decodeParameterValue(
              parameter.slice(eq + 1).trim(),
            )}`;
      })
      .sort();
    // Not joined with `;`, which a decoded value can contain.
    return JSON.stringify([base.trim().toLowerCase(), ...normalized]);
  };
  return normalize(a) === normalize(b);
};

/**
 * Determine if a content type is binary.
 * Only known binary types return true. Unknown types default to false (non-binary)
 * so that schema type information is preserved rather than being overridden with Blob.
 */
export function isBinaryContentType(contentType: string): boolean {
  const baseType = getBaseMediaType(contentType);

  if (baseType.startsWith('image/')) return true;
  if (baseType.startsWith('audio/')) return true;
  if (baseType.startsWith('video/')) return true;
  if (baseType.startsWith('font/')) return true;

  return binaryApplicationTypes.has(baseType);
}

/** Whether a content type is an XML type, such as `application/atom+xml`. */
export function isXmlContentType(contentType: string): boolean {
  const baseType = getBaseMediaType(contentType);
  const subtype = baseType.slice(baseType.indexOf('/') + 1);
  // xml-dtd and xml-external-parsed-entity are the other registered XML
  // subtypes, which the old substring check also classified as text.
  return (
    subtype === 'xml' ||
    subtype === 'xml-dtd' ||
    subtype === 'xml-external-parsed-entity' ||
    subtype.endsWith('+xml')
  );
}

/**
 * Whether a content type is read as text: `text/*` or any XML type. Media type
 * names are case-insensitive (RFC 9110 §8.3.1), so `TEXT/PLAIN` counts.
 */
export function isTextContentType(contentType: string): boolean {
  return (
    getBaseMediaType(contentType).startsWith('text/') ||
    isXmlContentType(contentType)
  );
}

/** Whether a base media type is JSON Lines or an RFC 7464 JSON text sequence. */
const isSequentialJsonBaseType = (baseType: string): boolean =>
  baseType === 'application/jsonl' ||
  baseType === 'application/json-seq' ||
  /^[^/\s]+\/[^/\s]+\+json-seq$/.test(baseType);

export type MediaTypeKind =
  | 'json'
  | 'ndjson'
  | 'event-stream'
  | 'binary'
  | 'text'
  | 'other';

/**
 * Classifies a media type by its name. Parameters after `;` do not count. A
 * binary type stays `'binary'` whatever its subtype says, and a `+json` suffix
 * is `'json'`, as in `application/vnd.ndjson-service+json`.
 *
 * Standards cover part of this: names are case-insensitive and may carry
 * parameters (RFC 9110 section 8.3.1), the WHATWG MIME Sniffing standard
 * defines the JSON MIME types (`application/json`, `text/json` and `+json`),
 * and OpenAPI 3.2 names `application/x-ndjson`, `application/jsonl` and
 * `application/json-seq`, which all count as `'ndjson'`. Counting other names that
 * contain `json` or `ndjson` is for compatibility only.
 *
 * {@link isJsonValueContentType} stays strict, because request serialization
 * and spec imports need a single JSON value.
 */
export function getMediaTypeKind(contentType: string): MediaTypeKind {
  const baseType = getBaseMediaType(contentType);
  if (baseType === 'text/event-stream') return 'event-stream';
  if (isBinaryContentType(baseType)) return 'binary';
  if (
    !baseType.endsWith('+json') &&
    (/ndjson|(?:^|[^a-z0-9])nd-json/.test(baseType) ||
      isSequentialJsonBaseType(baseType))
  ) {
    return 'ndjson';
  }
  if (baseType.includes('json')) return 'json';
  if (isTextContentType(baseType)) return 'text';
  return 'other';
}

/** Whether the media type is JSON, as one value or one value per line. */
export function isJsonOrNdjsonContentType(contentType: string): boolean {
  const kind = getMediaTypeKind(contentType);
  return kind === 'json' || kind === 'ndjson';
}

/**
 * Whether a response media type is a stream that cannot back a Query/SWR hook:
 * Server-Sent Events or sequential JSON (ndjson, JSON Lines, JSON sequences).
 */
export function isStreamingContentType(contentType: string): boolean {
  const baseType = getBaseMediaType(contentType);
  return (
    baseType === 'text/event-stream' ||
    baseType === 'application/x-ndjson' ||
    baseType === 'application/ndjson' ||
    isSequentialJsonBaseType(baseType)
  );
}

/**
 * Whether an operation's success responses include a streaming media type.
 * Checks every success representation, plus the declared operation responses:
 * the response getter drops schema-less media types from `types.success`.
 *
 * The declared responses are classified as the response getter does: any
 * `2xx` key (including `2XX`) is a success, and `default` is one only when no
 * `2xx` response is declared. `contentTypeFilter` is the filter the getter
 * applied, so a media type it excluded does not count here either.
 */
export function hasStreamingSuccessResponse(
  response: Pick<GetterResponse, 'types' | 'originalSchema'>,
  contentTypeFilter?: ContentTypeFilter,
): boolean {
  const isStreamingRepresentation = ({
    contentType,
    additionalRepresentations,
  }: Pick<
    ResReqTypesValue,
    'contentType' | 'additionalRepresentations'
  >): boolean =>
    isStreamingContentType(contentType) ||
    (additionalRepresentations ?? []).some((representation) =>
      isStreamingContentType(representation.contentType),
    );

  if (response.types.success.some(isStreamingRepresentation)) {
    return true;
  }

  const declared = Object.entries(response.originalSchema ?? {});
  const hasSuccessStatus = declared.some(([status]) => status.startsWith('2'));

  return declared.some(([status, responseObject]) => {
    const isSuccess = hasSuccessStatus
      ? status.startsWith('2')
      : status === 'default';
    if (!isSuccess) {
      return false;
    }
    const content = (responseObject as { content?: Record<string, unknown> })
      .content;
    const mediaTypes = filterByContentType(
      Object.keys(content ?? {}).map((contentType) => ({ contentType })),
      contentTypeFilter,
    );
    return mediaTypes.some(({ contentType }) =>
      isStreamingContentType(contentType),
    );
  });
}

/**
 * Whether a media type is `application/octet-stream`, in any letter case. A
 * schema's `contentMediaType` carries it for the upgraded `format: binary`.
 */
export function isOctetStreamContentType(
  contentType: string | undefined,
): boolean {
  return (
    contentType !== undefined &&
    getBaseMediaType(contentType) === 'application/octet-stream'
  );
}

/**
 * Whether a content type is `multipart/form-data`, in any letter case.
 */
export function isFormDataContentType(contentType: string): boolean {
  return getBaseMediaType(contentType) === 'multipart/form-data';
}

/**
 * Whether a content type is `application/x-www-form-urlencoded`, in any
 * letter case.
 */
export function isFormUrlEncodedContentType(contentType: string): boolean {
  return getBaseMediaType(contentType) === 'application/x-www-form-urlencoded';
}

/**
 * Whether a content type is one JSON value: `application/json`, `text/json` or
 * a `+json` type, in any letter case. Newline-delimited JSON is not.
 */
export function isJsonValueContentType(contentType: string): boolean {
  return /[/+]json$/.test(getBaseMediaType(contentType));
}

/**
 * Looks up `mediaType` in a `content` map. Media type names are
 * case-insensitive (RFC 9110 §8.3.1) and may carry parameters, so a key
 * declared as `application/json; charset=utf-8` matches `application/json`.
 * The exact spelling wins when both are declared, then a case-insensitive
 * full-key match, so a parameterised key cannot shadow it.
 */
export function findMediaType<T>(
  content: Record<string, T> | undefined,
  mediaType: string,
): T | undefined {
  if (!content) return undefined;
  if (Object.hasOwn(content, mediaType)) return content[mediaType];

  const entries = Object.entries(content);
  const lowerMediaType = mediaType.toLowerCase();
  const baseType = getBaseMediaType(mediaType);
  return (
    entries.find(
      ([contentType]) => contentType.toLowerCase() === lowerMediaType,
    ) ??
    entries.find(([contentType]) => getBaseMediaType(contentType) === baseType)
  )?.[1];
}

/**
 * Determine if a form-data field should be treated as a file (binary or text).
 *
 * Precedence (per OAS 3.1): encoding.contentType > schema.contentMediaType
 *
 * Returns:
 * - 'binary': binary file (Blob)
 * - 'text': text file (Blob | string)
 * - undefined: not a file, use standard string resolution
 */
export function getFormDataFieldFileType(
  resolvedSchema: OpenApiSchemaObject,
  partContentType: string | undefined,
): 'binary' | 'text' | undefined {
  // Only override string fields - objects/arrays with encoding are just
  // serialized. The OAS 3.1 nullable union ['string', 'null'] counts: that is
  // what `resolveSpec` makes of a 3.0 `{ type: 'string', nullable: true }`
  // part, and rejecting it left nullable file fields typed `string | null`
  // while the zod/effect validators still emitted `instanceof Blob` (#4141).
  if (
    isBooleanJsonSchema(resolvedSchema) ||
    !isStringLikeSchema(resolvedSchema)
  ) {
    return undefined;
  }

  // contentEncoding (e.g., base64) means the value is an encoded string, not a file
  if (resolvedSchema.contentEncoding) {
    return undefined;
  }

  const contentMediaType = resolvedSchema.contentMediaType;
  const effectiveContentType = partContentType ?? contentMediaType;

  if (effectiveContentType) {
    return isBinaryContentType(effectiveContentType) ? 'binary' : 'text';
  }

  return undefined;
}

/**
 * Filter configuration for content types
 */
export interface ContentTypeFilter {
  include?: string[];
  exclude?: string[];
}

/**
 * Filters items by content type based on include/exclude rules. Media types
 * match case-insensitively (RFC 9110 §8.3.1) and ignoring parameters, so an
 * `application/json` rule also covers `application/json; charset=utf-8`.
 *
 * @param items - Array of items with contentType property
 * @param filter - Optional filter configuration
 * @returns Filtered array
 *
 * @example
 * ```ts
 * const types = [
 *   { contentType: 'application/json', value: '...' },
 *   { contentType: 'text/xml', value: '...' }
 * ];
 *
 * // Include only JSON
 * filterByContentType(types, { include: ['application/json'] });
 *
 * // Exclude XML
 * filterByContentType(types, { exclude: ['text/xml'] });
 * ```
 */
export function filterByContentType<T extends { contentType: string }>(
  items: T[],
  filter?: ContentTypeFilter,
): T[] {
  if (!filter) {
    return items;
  }

  const include = filter.include?.map(getBaseMediaType);
  const exclude = filter.exclude?.map(getBaseMediaType);

  return items.filter((item) => {
    const contentType = getBaseMediaType(item.contentType);
    const shouldInclude = !include || include.includes(contentType);

    const shouldExclude = exclude?.includes(contentType) ?? false;

    return shouldInclude && !shouldExclude;
  });
}
