import {
  type ContextSpec,
  filterByContentType,
  type GeneratedDateDeserializer,
  generateResponseDateDeserializer,
  getResponseStatusCondition,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getSchemaLibrary,
  getStandardSchemaLibrary,
  isBinaryResponseType,
  type OpenApiReferenceObject,
  type OpenApiResponseObject,
  OutputClient,
  resolveRef,
  type ResReqTypesValue,
} from '@orval/core';

/**
 * Whether a response media type is an ndjson stream, in any letter case.
 */
export const isContentTypeNdJson = (contentType: string) => {
  const lowerContentType = contentType.toLowerCase();
  return (
    lowerContentType === 'application/nd-json' ||
    lowerContentType === 'application/x-ndjson'
  );
};

export const isContentTypeJson = (contentType: string) =>
  contentType.toLowerCase().includes('json');

export const getNoContentSuccessStatuses = (
  response: GeneratorVerbOptions['response'],
): number[] =>
  response.types.success
    .filter(
      ({ key, value }) => (key === '204' || key === '205') && value === 'void',
    )
    .map(({ key }) => Number(key));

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

// `useDatesTransform` converts only JSON bodies. MCP handlers forward the
// result to the model as JSON, where a `Date` adds nothing and re-serializes
// a `format: date` value as a full datetime, so MCP gets no transform.
export const getIsDatesTransformEnabled = (
  override: GeneratorVerbOptions['override'],
  context: ContextSpec,
) =>
  override.useDatesTransform &&
  context.output.client !== OutputClient.MCP &&
  // A Valibot or Effect schema converts the date strings itself and rejects a
  // `Date`.
  !getStandardSchemaLibrary(context.output);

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
  // ndjson is excluded explicitly: its media type contains `json`, which the
  // core deserializer's content-type check accepts.
  const isNdJson = response.contentTypes.some(isContentTypeNdJson);
  // An inferred mutator's return type is unknown to orval — it may not even be
  // a promise — so its response cannot be converted. Skipping the deserializer
  // entirely (rather than generating it and simply never wiring it up) keeps
  // the output free of an unreferenced const, which `tsc --noUnusedLocals`
  // rejects. The request serializer still applies regardless.
  return getIsDatesTransformEnabled(override, context) &&
    !isNdJson &&
    !mutator?.inferred
    ? generateResponseDateDeserializer({ operationName, response, context })
    : undefined;
};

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
