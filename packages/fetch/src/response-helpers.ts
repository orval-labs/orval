import {
  type ContextSpec,
  filterByContentType,
  type GeneratedDateDeserializer,
  generateResponseDateDeserializer,
  getArrayResponseSchema,
  getContentTypeExpression,
  getGlobalTypeNames,
  getResponseStatusCondition,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  type GetterResponse,
  getSchemaLibrary,
  getSchemaOutputTypeRef,
  getSchemaValueRef,
  getStandardSchemaLibrary,
  getUnionSchema,
  hasSchemaImport,
  isBinaryResponseType,
  type OpenApiOperationObject,
  type OpenApiReferenceObject,
  type OpenApiResponseObject,
  OutputClient,
  resolveErrorSchemaAlias,
  resolveRef,
  type ResReqTypesValue,
  SSE_JSON_MARKER,
} from '@orval/core';

/**
 * Whether a response media type is an ndjson or sequential JSON stream, in any letter case.
 */
export const isContentTypeNdJson = (contentType: string) =>
  /^(application\/(x-ndjson|nd-?json|jsonl|json-seq)|[^/;\s]+\/[^/;\s]+\+json-seq)$/.test(
    normalizeMediaType(contentType),
  );

/**
 * Emitted regular expression matching the same `content-type` values as
 * `isContentTypeNdJson`, so a parameter naming ndjson doesn't count.
 */
export const NDJSON_CONTENT_TYPE_REGEX =
  '/^(application[/](x-ndjson|nd-?json|jsonl|json-seq)|[^/;\\s]+[/][^/;\\s]+\\+json-seq)\\s*(;|$)/i';

/**
 * Whether a response media type is a Server-Sent Events stream, in any letter
 * case, ignoring media-type parameters (e.g. `; charset=utf-8`).
 */
export const isContentTypeEventStream = (contentType: string) =>
  normalizeMediaType(contentType) === 'text/event-stream';

export type SseDataParseMode = 'json' | 'text' | 'auto';

/**
 * Splits a TypeScript type on its top-level `|`, so the members of a nested
 * union (`(string | number)[]`, `{ a: string | number }`) are not mistaken
 * for members of the event type itself. A fully parenthesized union is
 * unwrapped first.
 */
const getTopLevelUnionMembers = (type: string): string[] => {
  const members: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let current = '';
  let hasTopLevelText = false;
  for (let index = 0; index < type.length; index++) {
    const char = type[index];
    if (quote) {
      current += char;
      if (char === '\\') current += type[++index] ?? '';
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if ('<([{'.includes(char)) depth++;
    else if ('>)]}'.includes(char)) depth--;
    else if (char === '|' && depth === 0) {
      members.push(current);
      current = '';
      continue;
    } else if (depth === 0 && char.trim() !== '') hasTopLevelText = true;
    current += char;
  }
  members.push(current);
  const trimmed = members.map((member) => member.trim()).filter(Boolean);
  const [only] = trimmed;
  return trimmed.length === 1 &&
    !hasTopLevelText &&
    only.startsWith('(') &&
    only.endsWith(')')
    ? getTopLevelUnionMembers(only.slice(1, -1))
    : trimmed;
};

/**
 * Whether a JSON schema admits a bare string, looking through `$ref`s and
 * `oneOf` / `anyOf` members. A union of named schemas is spelled with their
 * names (`GameStatus | GameState`), so the type text alone cannot show that one
 * member is a string enum.
 */
const schemaAdmitsString = (
  schema: unknown,
  context: ContextSpec | undefined,
  seenRefs: Set<string> = new Set(),
): boolean => {
  if (typeof schema !== 'object' || schema === null) return false;
  if ('$ref' in schema && typeof schema.$ref === 'string') {
    if (!context || seenRefs.has(schema.$ref)) return false;
    seenRefs.add(schema.$ref);
    return schemaAdmitsString(
      resolveRef<object>(schema as OpenApiReferenceObject, context).schema,
      context,
      seenRefs,
    );
  }
  const {
    type,
    enum: enumValues,
    const: constValue,
    oneOf,
    anyOf,
  } = schema as {
    type?: unknown;
    enum?: unknown;
    const?: unknown;
    oneOf?: unknown;
    anyOf?: unknown;
  };
  if (type === 'string' || (Array.isArray(type) && type.includes('string'))) {
    return true;
  }
  if (
    (Array.isArray(enumValues) &&
      enumValues.some((enumValue) => typeof enumValue === 'string')) ||
    typeof constValue === 'string'
  ) {
    return true;
  }
  return [oneOf, anyOf].some(
    (members) =>
      Array.isArray(members) &&
      members.some((member) => schemaAdmitsString(member, context, seenRefs)),
  );
};

type SseEntry = Pick<
  ResReqTypesValue,
  'key' | 'value' | 'type' | 'originalSchema'
>;

const getSseEntryParseMode = (
  { value, type, originalSchema }: SseEntry,
  context: ContextSpec | undefined,
): SseDataParseMode => {
  const members = getTopLevelUnionMembers(value || 'unknown');
  // The resolved schema type covers what the type text cannot show: a string
  // enum or a `$ref` to a string schema is named, not spelled `string`.
  const enumValues: unknown =
    typeof originalSchema === 'object' ? originalSchema.enum : undefined;
  const isStringSchema =
    type === 'string' ||
    (type === 'enum' &&
      Array.isArray(enumValues) &&
      enumValues.every((enumValue) => typeof enumValue === 'string'));
  if (
    members.every(
      (member) => member === 'string' || /^(['"`]).*\1$/s.test(member),
    )
  ) {
    return 'text';
  }
  if (isStringSchema) {
    // `string | null` and friends still carry only text.
    return members.some((member) => member === 'unknown' || member === 'any')
      ? 'auto'
      : 'text';
  }
  if (
    members.some(
      (member) =>
        member === 'string' || member === 'unknown' || member === 'any',
    )
  ) {
    return 'auto';
  }
  // A named string alternative (`GameStatus | GameState`) is only visible in
  // the schema.
  return schemaAdmitsString(originalSchema, context) ? 'auto' : 'json';
};

const combineSseParseModes = (modes: SseDataParseMode[]): SseDataParseMode => {
  if (modes.every((mode) => mode === 'text')) return 'text';
  return modes.every((mode) => mode === 'json') ? 'json' : 'auto';
};

/** Whether the spec declares the `data` of an entry's events as JSON. */
const declaresSseJson = (
  { key, contentType }: Pick<ResReqTypesValue, 'key' | 'contentType'>,
  response: GeneratorVerbOptions['response'],
  context: ContextSpec | undefined,
): boolean => {
  const declared: unknown = response.originalSchema?.[key];
  if (typeof declared !== 'object' || declared === null) return false;
  if ('$ref' in declared && !context) return false;
  const { content } =
    '$ref' in declared && context
      ? resolveRef<OpenApiResponseObject>(
          declared as OpenApiReferenceObject,
          context,
        ).schema
      : (declared as OpenApiResponseObject);
  const mediaType = content?.[contentType] as
    | Record<string, unknown>
    | undefined;
  return mediaType?.[SSE_JSON_MARKER] === true;
};

/**
 * Determines how SSE `data:` payloads should be decoded for an operation:
 * - `'text'`: every event is declared as a string (a `string`, a string enum
 *   or a `$ref` to one), so the payload is never JSON-parsed and `data: 123`
 *   stays the text `123`
 * - `'auto'`: schema-less `unknown`/`any`, or a union that admits a string
 *   next to JSON values; invalid JSON falls back to the raw text
 * - `'json'`: typed JSON schema (throws on invalid JSON instead of yielding a
 *   mistyped string), or any type when the event declares its `data` as JSON
 *
 * When success statuses declare event types that decode differently, the
 * result maps each status key (`'200'`, `'2XX'`) to its own mode, so the
 * runtime picks the mode of the status the stream was opened with.
 */
export const getSseDataParseMode = (
  response: GeneratorVerbOptions['response'],
  context?: ContextSpec,
): SseDataParseMode | Record<string, SseDataParseMode> => {
  const sseEntries = response.types.success.filter(({ contentType }) =>
    isContentTypeEventStream(contentType),
  );
  if (sseEntries.length === 0) {
    return getSseEntryParseMode(
      { key: '', value: response.definition.success, type: 'unknown' },
      context,
    );
  }

  const modesByStatus = new Map<string, SseDataParseMode[]>();
  for (const entry of sseEntries) {
    const status = entry.key.toUpperCase();
    modesByStatus.set(status, [
      ...(modesByStatus.get(status) ?? []),
      declaresSseJson(entry, response, context)
        ? 'json'
        : getSseEntryParseMode(entry, context),
    ]);
  }
  const statusModes = [...modesByStatus].map(
    ([status, modes]) => [status, combineSseParseModes(modes)] as const,
  );
  const [first] = statusModes;
  return statusModes.every(([, mode]) => mode === first[1])
    ? first[1]
    : Object.fromEntries(statusModes);
};

/**
 * Serializes an SSE parse mode for generated code: a string literal, or an
 * object literal keyed by status (`{ 200: 'json', '2XX': 'text' }`).
 */
export const formatSseDataParseMode = (
  mode: SseDataParseMode | Record<string, SseDataParseMode>,
): string =>
  typeof mode === 'string'
    ? `'${mode}'`
    : `{ ${Object.entries(mode)
        .map(
          ([status, statusMode]) =>
            `${/^\d+$/.test(status) ? status : `'${status}'`}: '${statusMode}'`,
        )
        .join(', ')} }`;

/**
 * The type an SSE stream yields for an event with `dataType` as its data: the
 * data alone, or with `sseEvent: 'full'` the whole event. An empty `data` is no
 * JSON value, so there it is `undefined`. Without a `status` the type covers
 * the events of every success status.
 */
export const getSseYieldType = (
  dataType: string,
  { response, override }: Pick<GeneratorVerbOptions, 'response' | 'override'>,
  context: ContextSpec,
  status?: string,
): string => {
  if (override.fetch.sseEvent !== 'full') return dataType;
  const parseMode = getSseDataParseMode(response, context);
  const isJson =
    typeof parseMode === 'string'
      ? parseMode === 'json'
      : status
        ? parseMode[status.toUpperCase()] === 'json'
        : Object.values(parseMode).includes('json');
  const readonly = override.useReadonly ? 'readonly ' : '';
  return `{ ${readonly}event: string; ${readonly}data: ${dataType}${isJson ? ' | undefined' : ''}; ${readonly}id?: string }`;
};

const isBodylessNoContentEntry = ({
  key,
  value,
}: Pick<ResReqTypesValue, 'key' | 'value'>) =>
  (key === '204' || key === '205') && value === 'void';

/**
 * A referenced response is one entry whose alias covers all its media types.
 * Splits off the ndjson ones, which are read and typed unlike the others.
 */
export const splitNdJsonEntries = (
  entries: ResReqTypesValue[],
): ResReqTypesValue[] =>
  entries.flatMap((entry) => {
    const { additionalRepresentations = [], ...primary } = entry;
    const isNdJson = isContentTypeNdJson(entry.contentType);
    const others = additionalRepresentations.filter(
      ({ contentType }) => isContentTypeNdJson(contentType) !== isNdJson,
    );
    if (others.length === 0) return [entry];
    const same = additionalRepresentations.filter(
      (representation) => !others.includes(representation),
    );
    const [first, ...rest] = others;
    return [
      {
        ...primary,
        ...(same.length > 0 ? { additionalRepresentations: same } : {}),
      },
      {
        ...primary,
        ...first,
        ...(rest.length > 0 ? { additionalRepresentations: rest } : {}),
      },
    ];
  });

type ResponseTypes = Pick<GeneratorVerbOptions['response'], 'types'> &
  Partial<Pick<GeneratorVerbOptions['response'], 'originalSchema'>>;

/**
 * The responses describing a successful body: `default` is the success response
 * when no `2xx` one is declared. A declared one without a schema is missing
 * from `types.success`.
 */
const getSuccessEntries = ({
  types: { success, errors },
  originalSchema,
}: ResponseTypes): ResReqTypesValue[] =>
  splitNdJsonEntries(
    success.length > 0 ||
      Object.keys(originalSchema ?? {}).some((key) => key.startsWith('2'))
      ? success
      : errors.filter(({ key }) => key === 'default'),
  );

/** Whether an entry of the response type describes a successful body. */
export const isSuccessResponseEntry = (
  response: ResponseTypes,
  { key }: Pick<ResReqTypesValue, 'key'>,
): boolean => getSuccessEntries(response).some((entry) => entry.key === key);

/**
 * Whether every success content type of an operation satisfies `matches`.
 *
 * Inspects declared `originalSchema` success responses when available so that:
 * - bodyless 204/205 responses (no `content`) do not block streaming, and
 * - schema-less alternatives (e.g. `text/plain: {}`) prevent falsely treating
 *   a mixed-representation operation as a stream.
 */
const everySuccessContentType = (
  matches: (contentType: string) => boolean,
  response: GeneratorVerbOptions['response'],
  context?: ContextSpec,
  override?: GeneratorVerbOptions['override'],
  successEntries = response.types.success,
): boolean => {
  const successKeys = new Set(successEntries.map(({ key }) => key));
  const originalEntries = Object.entries(response.originalSchema ?? {}).filter(
    ([key]) => /^2(?:[0-9]{2}|xx)$/i.test(key) || successKeys.has(key),
  );

  if (originalEntries.length > 0) {
    let canInspectAll = true;
    const declaredSuccessContentTypes: string[] = [];

    for (const [, declaredResponse] of originalEntries) {
      let resolved: OpenApiResponseObject | undefined;
      if (
        typeof declaredResponse === 'object' &&
        declaredResponse !== null &&
        '$ref' in declaredResponse
      ) {
        if (!context) {
          canInspectAll = false;
          break;
        }
        resolved = resolveRef<OpenApiResponseObject>(
          declaredResponse as OpenApiReferenceObject,
          context,
        ).schema;
      } else {
        resolved = declaredResponse as OpenApiResponseObject | undefined;
      }

      const contentTypes = Object.keys(resolved?.content ?? {});
      if (contentTypes.length === 0) {
        continue;
      }
      const filtered = filterByContentType(
        contentTypes.map((contentType) => ({ contentType })),
        override?.contentType,
      );
      declaredSuccessContentTypes.push(
        ...filtered.map(({ contentType }) => contentType),
      );
    }

    if (canInspectAll) {
      return (
        declaredSuccessContentTypes.length > 0 &&
        declaredSuccessContentTypes.every((contentType) => matches(contentType))
      );
    }
  }

  const successContentTypes = successEntries
    .filter((entry) => !isBodylessNoContentEntry(entry))
    .flatMap((entry) => [
      entry.contentType,
      ...(entry.additionalRepresentations ?? []).map(
        ({ contentType }) => contentType,
      ),
    ]);
  return (
    successContentTypes.length > 0 &&
    successContentTypes.every(
      (contentType) => Boolean(contentType) && matches(contentType),
    )
  );
};

/** Whether an operation's only success content type is `text/event-stream`. */
export const isEventStreamResponse = (
  response: GeneratorVerbOptions['response'],
  context?: ContextSpec,
  override?: GeneratorVerbOptions['override'],
): boolean =>
  everySuccessContentType(
    isContentTypeEventStream,
    response,
    context,
    override,
  );

/**
 * Whether an operation is generated as an SSE stream. A custom mutator takes
 * part by resolving to the raw `Response`; an inferred mutator's return type
 * is unknown to orval, so its operation keeps the plain request.
 */
export const isStreamingEventStream = (
  {
    response,
    mutator,
    override,
  }: Pick<GeneratorVerbOptions, 'response' | 'mutator' | 'override'>,
  context?: ContextSpec,
): boolean =>
  !mutator?.inferred && isEventStreamResponse(response, context, override);

/**
 * How an operation returns ndjson, decided by its success responses alone:
 * `stream` when all of them with a body are ndjson, so the response is returned
 * unread; `mixed` when only some are, so the response's own media type decides;
 * `undefined` when none is. An ndjson error of an operation that is not a
 * `stream` is read as text, since it is not one JSON document.
 */
export const getNdJsonMode = (
  response: ResponseTypes,
): 'stream' | 'mixed' | undefined => {
  const withBody = getSuccessEntries(response).filter(
    (entry) => !isBodylessNoContentEntry(entry),
  );
  if (!withBody.some(({ contentType }) => isContentTypeNdJson(contentType))) {
    return undefined;
  }
  return withBody.every(({ contentType }) => isContentTypeNdJson(contentType))
    ? 'stream'
    : 'mixed';
};

/**
 * Whether an ndjson entry of the response type is an unread `stream`, rather
 * than the text of an error. A custom mutator's result is typed as a stream.
 */
export const isNdJsonStreamEntry = (
  { response, mutator }: Pick<GeneratorVerbOptions, 'response' | 'mutator'>,
  { key, contentType }: Pick<ResReqTypesValue, 'key' | 'contentType'>,
): boolean =>
  isContentTypeNdJson(contentType) &&
  (!!mutator ||
    getNdJsonMode(response) === 'stream' ||
    isSuccessResponseEntry(response, { key }));

/**
 * Whether an ndjson entry also describes an error whose text is returned: a
 * `default` response covers both when no `2xx` one is declared, and beside a
 * JSON representation only a successful ndjson body is returned as a stream.
 */
export const isNdJsonErrorTextEntry = (
  { response, mutator }: Pick<GeneratorVerbOptions, 'response' | 'mutator'>,
  entry: Pick<ResReqTypesValue, 'key' | 'contentType'>,
): boolean =>
  !mutator &&
  entry.key === 'default' &&
  isContentTypeNdJson(entry.contentType) &&
  getNdJsonMode(response) === 'mixed' &&
  isSuccessResponseEntry(response, entry);

/**
 * The condition on a failed response's status under which an operation that
 * returns an ndjson `stream` declares another media type for it, so its body is
 * returned as `data`. Any other error keeps the unread stream.
 */
export const getNdJsonErrorDataCondition = (
  { response }: Pick<GeneratorVerbOptions, 'response'>,
  accessor: string,
): string | undefined => {
  if (getNdJsonMode(response) !== 'stream') return undefined;
  const { success, errors } = response.types;
  const declaredKeys = [...success, ...errors].map(({ key }) => key);
  const keys = new Set(
    splitNdJsonEntries(errors)
      .filter(({ contentType }) => !isContentTypeNdJson(contentType))
      .map(({ key }) => key),
  );
  if (keys.size === 0) return undefined;
  return [...keys]
    .map(
      (key) =>
        `(${getResponseStatusCondition({ key, declaredKeys, accessor })})`,
    )
    .join(' || ');
};

/**
 * The condition under which an error matched by
 * {@link getNdJsonErrorDataCondition} is declared binary, and so typed as a
 * `Blob`. Only a status with other media types too inspects the header.
 */
export const getNdJsonErrorBlobCondition = (
  { response }: Pick<GeneratorVerbOptions, 'response'>,
  responseVarName: string,
): string | undefined => {
  const { success, errors } = response.types;
  const declaredKeys = [...success, ...errors].map(({ key }) => key);
  const byStatus = Map.groupBy(
    errors
      .flatMap((entry) => [
        entry,
        ...(entry.additionalRepresentations ?? []).map((representation) => ({
          ...representation,
          key: entry.key,
        })),
      ])
      .filter(({ contentType }) => !isContentTypeNdJson(contentType)),
    ({ key }) => key,
  );
  const conditions = [...byStatus].flatMap(([key, variants]) => {
    const binaryTypes = variants
      .filter((variant) => isBinaryResponseType(variant))
      .map(({ contentType }) => normalizeMediaType(contentType));
    if (binaryTypes.length === 0) return [];
    const statusCondition = getResponseStatusCondition({
      key,
      declaredKeys,
      accessor: `${responseVarName}.status`,
    });
    return binaryTypes.length === variants.length
      ? `(${statusCondition})`
      : `(${statusCondition} && ${JSON.stringify(binaryTypes)}.includes(${responseVarName}.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''))`;
  });
  return conditions.length > 0 ? conditions.join(' || ') : undefined;
};

/** The declared type of an operation returning its body without an envelope. */
export const getNdJsonBareType = (
  { response, mutator }: Pick<GeneratorVerbOptions, 'response' | 'mutator'>,
  context: ContextSpec,
): string => {
  const { response: rawResponse } = getGlobalTypeNames(context);
  const entryType = getNdJsonEntryType({ response, mutator });
  const streamType = entryType
    ? `${rawResponse} & AsyncIterable<${entryType}>`
    : rawResponse;
  if (getNdJsonMode(response) === 'stream') return streamType;
  const bodyTypes = new Set(
    getSuccessEntries(response)
      .filter(({ contentType }) => !isContentTypeNdJson(contentType))
      .map(({ value }) => value || 'unknown'),
  );
  return [...bodyTypes, `(${streamType})`].join(' | ');
};

/**
 * The type of one line of an operation's ndjson success stream, or `undefined`
 * when the generated client returns no iterable one. A custom mutator issues
 * the request itself, so what it resolves to is not made iterable.
 */
export const getNdJsonEntryType = ({
  response,
  mutator,
}: Pick<GeneratorVerbOptions, 'response' | 'mutator'>): string | undefined => {
  if (mutator) return undefined;
  const entryTypes = new Set(
    getSuccessEntries(response)
      .filter(({ contentType }) => isContentTypeNdJson(contentType))
      .map(({ value }) => value || 'unknown'),
  );
  return entryTypes.size > 0 ? [...entryTypes].join(' | ') : undefined;
};

/**
 * Whether the generated request function resolves to an `AsyncIterable` for
 * every success response with a body, so a client built on fetch can consume
 * the operation as a stream.
 */
export const isIterableStream = (
  verbOptions: Pick<GeneratorVerbOptions, 'response' | 'mutator' | 'override'>,
  context?: ContextSpec,
): boolean =>
  isStreamingEventStream(verbOptions, context) ||
  (getNdJsonEntryType(verbOptions) !== undefined &&
    everySuccessContentType(
      isContentTypeNdJson,
      verbOptions.response,
      context,
      verbOptions.override,
      getSuccessEntries(verbOptions.response),
    ));

/** Whether the response type a request resolves to leaves out the errors. */
export const returnsOnlySuccess = ({
  response,
  override,
}: Pick<GeneratorVerbOptions, 'response' | 'override'>): boolean =>
  override.fetch.forceSuccessResponse &&
  override.fetch.includeHttpResponseReturnType &&
  response.types.success.length > 0;

/** Whether a successful response of an operation can be a stream. */
export const canStreamSuccess = (
  verbOptions: Pick<GeneratorVerbOptions, 'response' | 'mutator' | 'override'>,
  context?: ContextSpec,
): boolean =>
  isStreamingEventStream(verbOptions, context) ||
  getNdJsonMode(verbOptions.response) !== undefined;

/**
 * How the `stream` of an operation's response type is read, or `undefined` when
 * the type has none. `ndjson` includes the unread `Response` of a failed
 * request, and of a custom mutator, whose lines are not iterable.
 */
export const getStreamFormat = (
  verbOptions: Pick<GeneratorVerbOptions, 'response' | 'mutator' | 'override'>,
  context?: ContextSpec,
): 'sse' | 'ndjson' | undefined => {
  if (isStreamingEventStream(verbOptions, context)) return 'sse';
  const { success, errors } = verbOptions.response.types;
  const entries = returnsOnlySuccess(verbOptions)
    ? success
    : [...success, ...errors];
  return splitNdJsonEntries(entries).some((entry) =>
    isNdJsonStreamEntry(verbOptions, entry),
  )
    ? 'ndjson'
    : undefined;
};

/** The schema each event of a stream is validated with. */
export interface StreamEventValidation {
  /** Declared type of one event, e.g. `Progress`. */
  eventType: string;
  /** Expression to validate with, e.g. `Progress` or `zod.union([A, B])`. */
  schemaRef: string;
  /** Type of a validated event, e.g. `ProgressOutput`. */
  outputTypeRef: string;
  /** Schemas the expression refers to, which become value imports. */
  schemaImportNames: readonly string[];
  /** Whether the expression calls the schema library's own namespace. */
  composesZod: boolean;
}

/**
 * How `runtimeValidation.streamEvents` validates an operation's SSE events or
 * ndjson lines, or `undefined` when they are yielded as parsed. One gate for
 * the parse, the types and the imports, so they never disagree. The generated
 * client reads an SSE stream itself, whichever issues the request, so a custom
 * mutator's events are validated too. A stream of several success statuses is
 * left alone, as it is for date conversion.
 */
export const getStreamEventValidation = (
  {
    response,
    mutator,
    override,
  }: Pick<GeneratorVerbOptions, 'response' | 'mutator' | 'override'>,
  context: ContextSpec,
): StreamEventValidation | undefined => {
  const { enabled, streamEvents } = override.fetch.runtimeValidation;
  if (!enabled || !streamEvents || !getSchemaLibrary(context.output)) {
    return undefined;
  }
  const isEventStream = isStreamingEventStream(
    { response, mutator, override },
    context,
  );
  if (
    !isEventStream &&
    (mutator !== undefined || getNdJsonMode(response) !== 'stream')
  ) {
    return undefined;
  }

  const isStreamed = isEventStream
    ? isContentTypeEventStream
    : isContentTypeNdJson;
  const streamed = response.types.success.filter(({ contentType }) =>
    isStreamed(contentType),
  );
  if (streamed.length !== 1) return undefined;

  const eventType = streamed[0].value;
  // The type of a `formatType` has an `importPath`, and no generated schema.
  const imports = response.imports.filter(({ importPath }) => !importPath);
  const errorAlias = resolveErrorSchemaAlias(context);
  const toValueRef = (name: string) => getSchemaValueRef(name, errorAlias);
  if (hasSchemaImport(imports, eventType)) {
    return {
      eventType,
      schemaRef: toValueRef(eventType),
      outputTypeRef: getSchemaOutputTypeRef(eventType),
      schemaImportNames: [eventType],
      composesZod: false,
    };
  }
  const arraySchema = getArrayResponseSchema(
    imports,
    eventType,
    toValueRef,
    context.output,
  );
  if (arraySchema) {
    return {
      eventType,
      schemaRef: arraySchema.schemaRef,
      outputTypeRef: arraySchema.outputTypeRef,
      schemaImportNames: arraySchema.elementNames,
      composesZod: true,
    };
  }
  // Streams often declare one schema per kind of event.
  const unionSchema = getUnionSchema(
    imports,
    eventType,
    toValueRef,
    context.output,
  );
  return (
    unionSchema && {
      eventType,
      schemaRef: unionSchema.schemaRef,
      outputTypeRef: unionSchema.outputTypeRef,
      schemaImportNames: unionSchema.memberNames,
      composesZod: true,
    }
  );
};

/** Types the streamed events of `response` as what their validation returns. */
export const withValidatedEventType = (
  response: GeneratorVerbOptions['response'],
  validation: StreamEventValidation | undefined,
): GeneratorVerbOptions['response'] => {
  if (!validation) return response;
  const toOutput = (entry: ResReqTypesValue): ResReqTypesValue =>
    entry.value === validation.eventType &&
    (isContentTypeEventStream(entry.contentType) ||
      isContentTypeNdJson(entry.contentType))
      ? { ...entry, value: validation.outputTypeRef }
      : entry;
  return {
    ...response,
    types: {
      success: response.types.success.map((entry) => toOutput(entry)),
      errors: response.types.errors,
    },
  };
};

export const isContentTypeJson = (contentType: string) =>
  contentType.toLowerCase().includes('json') &&
  !isContentTypeNdJson(contentType);

export const getNoContentSuccessStatuses = (
  response: GeneratorVerbOptions['response'],
): number[] =>
  response.types.success
    .filter(
      ({ key, value }) => (key === '204' || key === '205') && value === 'void',
    )
    .map(({ key }) => Number(key));

export interface SseNoContentMatch {
  statuses: number[];
  fallback2xx: boolean;
  sseStatuses: number[];
}

export const getSseNoContentMatch = (
  response: GeneratorVerbOptions['response'],
  context?: ContextSpec,
  override?: GeneratorVerbOptions['override'],
): SseNoContentMatch => {
  const statuses = new Set<number>();
  const sseStatuses = new Set<number>();
  let fallback2xx = false;

  const originalEntries = Object.entries(response.originalSchema ?? {}).filter(
    ([key]) => /^2(?:[0-9]{2}|xx)$/i.test(key),
  );

  if (originalEntries.length > 0) {
    let canInspectAll = true;
    for (const [key, declaredResponse] of originalEntries) {
      let resolved: OpenApiResponseObject | undefined;
      if (
        typeof declaredResponse === 'object' &&
        declaredResponse !== null &&
        '$ref' in declaredResponse
      ) {
        if (!context) {
          canInspectAll = false;
          break;
        }
        resolved = resolveRef<OpenApiResponseObject>(
          declaredResponse as OpenApiReferenceObject,
          context,
        ).schema;
      } else {
        resolved = declaredResponse as OpenApiResponseObject | undefined;
      }

      const contentTypes = Object.keys(resolved?.content ?? {});
      if (contentTypes.length === 0) {
        if (/^2xx$/i.test(key)) {
          fallback2xx = true;
        } else if (/^2\d{2}$/.test(key)) {
          statuses.add(Number(key));
        }
      } else {
        const filtered = filterByContentType(
          contentTypes.map((contentType) => ({ contentType })),
          override?.contentType,
        ).map(({ contentType }) => contentType);
        if (
          /^2\d{2}$/.test(key) &&
          filtered.length > 0 &&
          filtered.every((ct) => isContentTypeEventStream(ct))
        ) {
          sseStatuses.add(Number(key));
        }
      }
    }

    if (canInspectAll) {
      return {
        statuses: [...statuses],
        fallback2xx,
        sseStatuses: [...sseStatuses],
      };
    }
  }

  for (const { key, value, contentType } of response.types.success) {
    if (isContentTypeEventStream(contentType)) {
      if (/^2\d{2}$/.test(key)) sseStatuses.add(Number(key));
    } else if (value === 'void') {
      if (/^2xx$/i.test(key)) fallback2xx = true;
      else if (/^2\d{2}$/.test(key)) statuses.add(Number(key));
    }
  }

  return {
    statuses: [...statuses],
    fallback2xx,
    sseStatuses: [...sseStatuses],
  };
};

const normalizeMediaType = (contentType: string) =>
  contentType.split(';', 1)[0].trim().toLowerCase();

/** A referenced response uses one type alias for all its representations. */
export const getResponseContentTypes = (
  entries: ResReqTypesValue[],
): string[] =>
  entries
    .flatMap(({ contentType, additionalRepresentations }) => [
      contentType,
      ...(additionalRepresentations ?? []).map((entry) => entry.contentType),
    ])
    .filter(Boolean);

/** Keep the text fallback for bodyless statuses covered by a mixed response reference. */
export const getBodylessTextResponseCondition = (
  response: GeneratorVerbOptions['response'],
  accessor: string,
): string => {
  const entries = [...response.types.success, ...response.types.errors];
  const declaredKeys = entries.map(({ key }) => key);
  return entries
    .filter((entry) => {
      if (!entry.additionalRepresentations?.length) return false;
      const types = getResponseContentTypes([entry]);
      return (
        types.some(isContentTypeJson) &&
        types.some((type) => !isContentTypeJson(type))
      );
    })
    .map(
      ({ key }) =>
        `(${getResponseStatusCondition({ key, declaredKeys, accessor })})`,
    )
    .join(' || ');
};

/**
 * Selects JSON responses on operations that also have a binary success.
 * Only statuses with multiple representations need to inspect Content-Type.
 */
export const getMixedBinaryJsonCondition = ({
  override,
  response,
}: Pick<GeneratorVerbOptions, 'override' | 'response'>): string | undefined => {
  const representations = (entry: ResReqTypesValue) => [
    entry,
    ...(entry.additionalRepresentations ?? []).map((representation) => ({
      ...representation,
      key: entry.key,
    })),
  ];
  const isJson = (
    variant: Pick<ResReqTypesValue, 'contentType' | 'originalSchema'>,
  ) =>
    !isBinaryResponseType(variant) &&
    isContentTypeJson(normalizeMediaType(variant.contentType));
  const successes = response.types.success.flatMap(representations);
  if (!successes.some(isBinaryResponseType) || !successes.some(isJson)) {
    return undefined;
  }

  const byStatus = Map.groupBy(
    [...successes, ...response.types.errors.flatMap(representations)],
    ({ key }) => key,
  );
  const declaredKeys = [...byStatus.keys()];

  return [...byStatus]
    .flatMap(([key, variants]) => {
      if (override.fetch.forceSuccessResponse && !key.startsWith('2'))
        return [];

      const jsonTypes = variants
        .filter(isJson)
        .map(({ contentType }) => normalizeMediaType(contentType));
      if (jsonTypes.length === 0) return [];

      const statusCondition = getResponseStatusCondition({
        key,
        declaredKeys,
        accessor: 'res.status',
      });
      if (jsonTypes.length === variants.length) return `(${statusCondition})`;

      return `(${statusCondition} && ${JSON.stringify(jsonTypes)}.includes(res.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''))`;
    })
    .join(' || ');
};

/**
 * The content types the generated response parse has to handle. With
 * `forceSuccessResponse` off the same parse block handles both 2xx and error
 * status codes, so the error content types count too.
 */
export const getParseTimeContentTypes = ({
  override,
  response,
}: Pick<GeneratorVerbOptions, 'override' | 'response'>): string[] => {
  const successContentTypes = getResponseContentTypes(response.types.success);
  return override.fetch.forceSuccessResponse
    ? successContentTypes
    : [
        ...successContentTypes,
        ...getResponseContentTypes(response.types.errors),
      ];
};

/**
 * Whether a response parse can read a JSON body, which is what response
 * validation runs on. Declaring no content type falls back to JSON; a response
 * declared only with other content types is returned as the raw text.
 */
export const parsesJsonBody = (contentTypes: string[]): boolean =>
  contentTypes.length === 0 || contentTypes.some((ct) => isContentTypeJson(ct));

/**
 * Whether a success body is read as JSON and validated, so that its declared
 * type is the schema's output. A success response declared only with other
 * content types is returned as the raw text, whatever its error responses
 * declare.
 */
export const validatesSuccessBody = (
  verbOptions: Pick<GeneratorVerbOptions, 'override' | 'response'>,
): boolean =>
  parsesJsonBody(getParseTimeContentTypes(verbOptions)) &&
  parsesJsonBody(getResponseContentTypes(verbOptions.response.types.success));

/** Resolves the flag, falling back to the legacy field for older overrides. */
export const resolveIncludeSchemaInArguments = (
  override: ContextSpec['output']['override'],
) =>
  !!(override.includeSchemaInArguments ?? override.includeZodSchemaInArguments);

/**
 * Whether a custom mutator receives the response's zod schema as `schema:`.
 * When the response also has a date deserializer, the inline style's schema
 * converts dates first. The emitted option and the `zod` import decision both
 * read this.
 */
export const passesZodSchemaToMutator = (
  mutator: GeneratorVerbOptions['mutator'],
  context: ContextSpec,
) =>
  mutator !== undefined &&
  resolveIncludeSchemaInArguments(context.output.override) &&
  getSchemaLibrary(context.output) !== undefined;

export const getMutatorErrorResponses = (
  {
    response,
    override,
    mutator,
    operationName,
  }: Pick<
    GeneratorVerbOptions,
    'response' | 'override' | 'mutator' | 'operationName'
  >,
  context: GeneratorOptions['context'],
) => {
  if (!override.fetch.includeHttpErrorResponse) {
    return undefined;
  }
  if (
    !override.fetch.includeHttpResponseReturnType ||
    !override.fetch.forceSuccessResponse ||
    !mutator ||
    mutator.isHook ||
    !mutator.hasThirdArg
  ) {
    throw new Error(
      'includeHttpErrorResponse requires includeHttpResponseReturnType, forceSuccessResponse, and a non-hook mutator accepting three arguments.',
    );
  }

  // Type resolution may supply a default JSON media type or collapse
  // referenced content. Runtime metadata must preserve the source declaration.
  const errorResponses = Object.entries(response.originalSchema ?? {})
    .filter(([key]) => response.types.errors.some((entry) => entry.key === key))
    .flatMap(([key, declaredResponse]) => {
      // Range/default responses need a runtime precedence contract. Reject them
      // in this opt-in mode instead of emitting metadata that cannot match its types.
      if (!/^[1-5]\d\d$/.test(key)) {
        throw new Error(
          `includeHttpErrorResponse requires explicit error status codes; received ${key} in ${operationName}.`,
        );
      }
      const { schema } = resolveRef<OpenApiResponseObject>(
        declaredResponse as OpenApiReferenceObject,
        context,
      );
      const contentTypes = Object.keys(schema.content ?? {});
      const status = Number(key);
      if (contentTypes.length === 0) {
        return [{ status, contentType: '' }];
      }
      return filterByContentType(
        contentTypes.map((contentType) => ({ status, contentType })),
        override.contentType,
      );
    });

  return errorResponses;
};

/**
 * The operation's effective security requirements for `includeSecurity`: its
 * own `security`, else the document's, else none. Requirement objects are
 * passed as written, so `{}` (credentials optional) and scopes survive.
 */
export const getMutatorSecurity = (
  {
    originalOperation,
    override,
    mutator,
  }: Pick<GeneratorVerbOptions, 'originalOperation' | 'override' | 'mutator'>,
  context: GeneratorOptions['context'],
): OpenApiOperationObject['security'] => {
  if (!override.fetch.includeSecurity) {
    return undefined;
  }
  if (!mutator || mutator.isHook || !mutator.hasThirdArg) {
    throw new Error(
      'includeSecurity requires a non-hook mutator accepting three arguments.',
    );
  }
  return originalOperation.security ?? context.spec.security ?? [];
};

/** Whether `useDatesTransform` converts the dates of JSON request bodies. */
export const getIsRequestDatesTransformEnabled = (
  override: GeneratorVerbOptions['override'],
  context: ContextSpec,
) =>
  override.useDatesTransform &&
  // A Valibot or Effect schema converts the date strings itself and rejects a
  // `Date`.
  !getStandardSchemaLibrary(context.output);

/**
 * Whether `useDatesTransform` converts the dates of JSON response bodies. MCP
 * handlers forward the result to the model as JSON, where a `Date` adds nothing
 * and re-serializes a `format: date` value as a full datetime.
 */
export const getIsDatesTransformEnabled = (
  override: GeneratorVerbOptions['override'],
  context: ContextSpec,
) =>
  getIsRequestDatesTransformEnabled(override, context) &&
  context.output.client !== OutputClient.MCP;

/**
 * Builds the `deserialize{Op}Response` function for a verb's response, or
 * returns `undefined` when its dates are not converted.
 */
export const getResponseDateDeserializer = (
  {
    operationName,
    response,
    mutator,
    override,
  }: Pick<
    GeneratorVerbOptions,
    'operationName' | 'response' | 'mutator' | 'override'
  >,
  context: ContextSpec,
) => {
  // ndjson skips date deserialization: its media type contains `json`, but
  // the body is a stream of values. An SSE stream converts each event instead
  // of the whole body, and so does an ndjson one whose lines are validated,
  // since the schema expects a `Date`. A JSON body declared beside ndjson is
  // still converted.
  const isEventStream = isEventStreamResponse(response, context, override);
  const isValidatedNdJson =
    !isEventStream &&
    getStreamEventValidation({ response, mutator, override }, context) !==
      undefined;
  const isNdJson =
    !isEventStream &&
    !isValidatedNdJson &&
    getNdJsonMode(response) === 'stream';
  // An inferred mutator's return type is unknown to orval — it may not even be
  // a promise — so its response cannot be converted. Skipping the deserializer
  // entirely (rather than generating it and simply never wiring it up) keeps
  // the output free of an unreferenced const, which `tsc --noUnusedLocals`
  // rejects. The request serializer still applies regardless.
  return getIsDatesTransformEnabled(override, context) &&
    !isNdJson &&
    !mutator?.inferred
    ? generateResponseDateDeserializer({
        operationName,
        response,
        context,
        eventStream: isEventStream || isValidatedNdJson,
        parsesJsonParameters: true,
      })
    : undefined;
};

/** The condition under which a declared success body with dates was sent. */
export const getSuccessBodyCondition = (
  { types: { success, errors } }: GetterResponse,
  accessor: string,
) => {
  const keys = new Set(
    success
      .filter(({ originalSchema }) => originalSchema)
      .map(({ key }) => key),
  );
  // A range need not exclude a status that is converted too.
  const declaredKeys = [...success, ...errors]
    .map(({ key }) => key)
    .filter((key) => !keys.has(key));
  return [...keys]
    .map((key) => getResponseStatusCondition({ key, declaredKeys, accessor }))
    .join(' || ');
};

/**
 * The condition under which a mutator's response envelope `res` holds a body
 * to convert. An ndjson response declared beside JSON has a `stream` instead of
 * `data`.
 */
export const getEnvelopeDataCondition = (response: GetterResponse) => {
  const condition = getSuccessBodyCondition(response, 'res.status');
  return getNdJsonMode(response) === 'mixed'
    ? `'data' in res && (${condition})`
    : condition;
};

/**
 * Converts what a mutator without a response envelope resolves to. For JSON
 * declared beside ndjson that can be the unread `Response` of the stream, whose
 * properties must not be converted.
 */
export const getBareMutatorDateTransform = (
  response: GetterResponse,
  { name }: GeneratedDateDeserializer,
  isHook = false,
) => {
  const converted = `${name}(value as ${response.definition.success})`;
  if (getNdJsonMode(response) === 'mixed') {
    return `.then((value) => value instanceof globalThis.Response ? value : ${converted})`;
  }
  return isHook ? `.then((value) => ${converted})` : `.then(${name})`;
};

/**
 * Where a mutator's response envelope `res` takes the converted body. The
 * envelopes of several responses form a union, whose own `data` accepts only
 * what every one of them does.
 */
export const getEnvelopeDataTarget = (
  { types, definition }: GetterResponse,
  useReadonly = false,
) => {
  if (types.success.length > 1) {
    return `(res as { data: ${definition.success} }).data`;
  }
  return useReadonly ? '(res as { data: typeof res.data }).data' : 'res.data';
};

/**
 * The second argument of `deserializer` for a mutator's response envelope
 * `res`. A mutator may leave out the headers.
 */
export const getEnvelopeContentTypeArgument = (
  { takesContentType }: GeneratedDateDeserializer,
  { fetch }: GeneratorVerbOptions['override'],
) =>
  takesContentType
    ? `, ${fetch.serializeResponseHeaders ? getContentTypeExpression('res.headers') : "res.headers?.get?.('content-type')"}`
    : '';

/**
 * Wraps `schemaRef` so it converts dates with `deserializer` before it
 * validates. A value the deserializer can't walk, such as an error string,
 * passes through unchanged, so `safeParse` reports the mismatch instead of
 * throwing.
 *
 * `zod.preprocess` would type the schema's input as `unknown`, which zod v3
 * won't assign to the documented mutator option `schema?: ZodType<T>`.
 * `zod.custom<T>()` accepts any value but keeps the input typed as the
 * response. `zod/mini` has neither method chains nor `preprocess`.
 */
export const wrapSchemaWithDateDeserializer = (
  schemaRef: string,
  deserializer: GeneratedDateDeserializer,
  responseType: string,
  context: ContextSpec,
) => {
  const convert = `(value: unknown) => {
      try {
        return ${deserializer.name}(value as ${responseType});
      } catch {
        return value;
      }
    }`;
  return context.output.override.zod.variant === 'mini'
    ? `zod.pipe(zod.transform(${convert}), ${schemaRef})`
    : `zod.custom<${responseType}>().transform(${convert}).pipe(${schemaRef})`;
};
