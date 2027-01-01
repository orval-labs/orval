import {
  type ContextSpec,
  dedupeUnionType,
  type GeneratorVerbOptions,
  getComponentBaseNameSet,
  getComponentModelName,
  getMediaTypeKind,
  getSchemaKind,
  getSuccessResponseType,
  getUniqueName,
  isBinaryResponseType,
  isSameMediaType,
  isBodylessResponse,
  isTextContentType,
  jsStringLiteralEscape,
  OutputHttpClient,
  pascal,
  type ResReqTypesValue,
  type SchemaVisits,
} from '@orval/core';

type HttpResponseType = 'json' | 'text' | 'blob';

/** The success media types of an operation that declares several. */
interface MediaTypes {
  /** The media type to ask for when the caller names none. */
  defaultContentType: string;
  /**
   * The `HttpClient` `responseType` that reads each media type that a caller
   * can ask for. A media type is spelled as in the spec.
   */
  responseTypes: ReadonlyMap<string, HttpResponseType>;
  /** Some status declares one of the JSON media types without a schema. */
  hasUntypedJson: boolean;
  /** The media types that `HttpClient` reads as JSON. */
  jsonContentTypes: string[];
}

/** How an operation with several success media types picks one of them. */
export interface ResponseAccept extends MediaTypes {
  /** The name of the union of media types, `ReportAccept`. */
  typeName: string;
}

type Response = GeneratorVerbOptions['response'];

const isJsonContentType = (contentType: string) =>
  getMediaTypeKind(contentType) === 'json';

const getAcceptTypeName = (
  {
    typeName,
    response,
    body,
    queryParams,
    headers,
    params,
  }: GeneratorVerbOptions,
  { spec, output }: ContextSpec,
) => {
  const { prefix, suffix } = output.override.components.schemas;
  const modelNames = [
    ...[...getComponentBaseNameSet(spec.components?.schemas)].map((name) =>
      getComponentModelName(name, prefix, suffix),
    ),
    ...[
      ...response.imports,
      ...response.schemas,
      ...body.imports,
      ...body.schemas,
      ...params.flatMap(({ imports }) => imports),
      ...[queryParams, headers].flatMap((group) =>
        group ? [group.schema, ...group.deps] : [],
      ),
    ].map(({ name }) => name),
  ];
  return getUniqueName(`${pascal(typeName)}Accept`, new Set(modelNames));
};

// A `$ref` response lists its further media types on the first one.
const getRepresentations = (types: ResReqTypesValue[]) =>
  types
    .flatMap((type) =>
      [type, ...(type.additionalRepresentations ?? [])].map(
        ({ contentType, originalSchema }) => ({
          status: type.key,
          contentType,
          originalSchema,
          hasSchema: true,
        }),
      ),
    )
    .filter(({ contentType }) => contentType);

const countContentTypes = (types: { contentType: string }[]) =>
  new Set(types.map(({ contentType }) => contentType)).size;

const joinTypes = (
  { blobTypeName = 'Blob' }: Response,
  types: ResReqTypesValue[],
) =>
  dedupeUnionType(
    types
      .map(({ value, formData }) => (formData ? blobTypeName : value))
      .join(' | '),
  );

const getSuccessStatuses = ({ originalSchema = {} }: Response) =>
  Object.keys(originalSchema).filter((status) => status.startsWith('2'));

/** Whether a transformer changed the success type that core joins. */
export const hasCustomDefinition = (response: Response) => {
  const { definition, types } = response;
  const fallback = types.errors.find(({ key }) => key === 'default')?.value;
  return (
    !!response.hasCustomDefinition ||
    definition.success !==
      (joinTypes(response, types.success) || fallback || 'unknown')
  );
};

/**
 * The response with one `void` type for each status that declares no body. Core
 * names an alias for a `$ref` one, which can be `unknown`, and omits one with an
 * empty `content` or that `override.contentType` drops. A definition that a
 * transformer changed stays as it is.
 */
export const addBodylessTypes = (response: Response): Response => {
  const { declaredSuccess, definition, types } = response;
  if (!declaredSuccess || hasCustomDefinition(response)) return response;

  const { bodylessStatuses } = declaredSuccess;
  const success = types.success.filter(
    (type) => isBodylessResponse(type) || !bodylessStatuses.includes(type.key),
  );
  const missing = bodylessStatuses.filter(
    (status) => !success.some(({ key }) => key === status),
  );
  // Another status has a body without a type: it declares no schema, or
  // `override.contentType` drops its media types.
  const hasUnknownBody =
    success.length === 0 &&
    getSuccessStatuses(response).some((key) => !bodylessStatuses.includes(key));
  if (missing.length === 0 || hasUnknownBody) return response;

  success.push(
    ...missing.map((key) => ({
      key,
      value: 'void',
      type: 'unknown' as const,
      contentType: '',
      imports: [],
      schemas: [],
      dependencies: [],
      isEnum: false,
      isRef: false,
      hasReadonlyProps: false,
    })),
  );
  return {
    ...response,
    definition: { ...definition, success: joinTypes(response, success) },
    types: { ...types, success },
  };
};

/** The type of the success bodies, without the `void` of a missing body. */
export const getBodyType = (response: Response): string => {
  const { declaredSuccess, definition, types } = response;
  const bodies = types.success.filter((type) => !isBodylessResponse(type));
  return declaredSuccess && bodies.length > 0 && !hasCustomDefinition(response)
    ? joinTypes(response, bodies)
    : definition.success || 'unknown';
};

/**
 * The media types that core records, for a response that `getResponse` did not
 * build. Core records a response without `content` as `application/json`. That
 * counts only next to declared JSON, or next to a single media type that core
 * doesn't read as text or binary, such as text with an `enum`.
 */
const getRecordedRepresentations = (response: Response) => {
  const { success } = response.types;
  const bodies = getRepresentations(
    success.filter((type) => !isBodylessResponse(type)),
  );
  const hasOnlyRawBodies =
    !response.hasUntypedJson &&
    (countContentTypes(bodies) === 1
      ? !!getSuccessResponseType(response)
      : !bodies.some(({ contentType }) => isJsonContentType(contentType)));
  return hasOnlyRawBodies ? bodies : getRepresentations(success);
};

/** The declared media types of the success responses, with their schemas. */
const getSuccessRepresentations = (response: Response) => {
  if (!response.declaredSuccess) return getRecordedRepresentations(response);

  const recorded = getRepresentations(response.types.success);
  const typed = getRepresentations(
    response.types.success.filter((type) => !isBodylessResponse(type)),
  );
  // `HttpClient` reads a media type such as `*/*` as JSON only when there is no
  // choice, so one without a schema does not take its place.
  const isOnlyReadAlone =
    countContentTypes(typed) === 1 &&
    ['other', 'ndjson'].includes(getMediaTypeKind(typed[0].contentType));
  const declared = isOnlyReadAlone
    ? typed
    : response.declaredSuccess.mediaTypes.map((type) => ({
        ...type,
        originalSchema: typed.find(
          ({ status, contentType }) =>
            status === type.status && contentType === type.contentType,
        )?.originalSchema,
      }));
  // Core does not tell how to read some media types next to a response without
  // `content`, such as text with an `enum`. Those still offer the
  // `application/json` that core records for the missing body.
  return countContentTypes(declared) === 1 &&
    !isJsonContentType(declared[0].contentType) &&
    !getSuccessResponseType(response)
    ? recorded
    : declared;
};

/**
 * `undefined` when the operation declares one success media type, or when a
 * custom mutator or another `httpClient` sends the request.
 */
const getMediaTypes = (
  { mutator, response }: GeneratorVerbOptions,
  context: ContextSpec,
): MediaTypes | undefined => {
  if (mutator || context.output.httpClient !== OutputHttpClient.ANGULAR) {
    return;
  }

  const representations = getSuccessRepresentations(response);
  // One JSON media type next to a 204 without `content`, which core records as
  // `application/json`. The request asks for the declared one.
  const isJsonNextToBodyless =
    representations.length > 0 &&
    isJsonContentType(representations[0].contentType) &&
    countContentTypes(getRepresentations(response.types.success)) > 1;
  if (countContentTypes(representations) <= 1 && !isJsonNextToBodyless) {
    return;
  }

  const responseTypes = new Map<string, HttpResponseType>();
  const mistyped = new Set<string>();
  const visits: SchemaVisits = { open: new Set(), known: new Map() };
  let hasJson = false;
  for (const { contentType, originalSchema } of representations) {
    const kind = getSchemaKind(originalSchema, context, visits);
    const isBinary = kind === 'binary' || isBinaryResponseType({ contentType });
    let responseType: HttpResponseType = 'blob';
    if (!isBinary) {
      if (isJsonContentType(contentType)) {
        responseType = 'json';
      } else if (
        kind === 'string' ||
        isTextContentType(contentType) ||
        getMediaTypeKind(contentType) === 'ndjson'
      ) {
        responseType = 'text';
      }
    }
    hasJson ||= responseType === 'json';
    const known = responseTypes.get(contentType) ?? responseType;
    responseTypes.set(contentType, known);
    if (
      known !== responseType ||
      (responseType === 'text' && kind !== 'string') ||
      (responseType === 'blob' && !isBinary)
    ) {
      mistyped.add(contentType);
    }
  }

  // Next to JSON, the request keeps the types of the schemas. An XML body with
  // an object schema arrives as a string, which contradicts its type, so a
  // caller cannot ask for it. Without JSON, the request has the types that
  // `HttpClient` returns.
  if (hasJson) {
    for (const contentType of mistyped) responseTypes.delete(contentType);
  }

  const contentTypes = [...responseTypes.keys()];
  const jsonRepresentations = representations.filter(
    ({ contentType }) => responseTypes.get(contentType) === 'json',
  );
  return {
    defaultContentType: contentTypes.find(isJsonContentType) ?? contentTypes[0],
    responseTypes,
    hasUntypedJson: jsonRepresentations.some(({ hasSchema }) => !hasSchema),
    jsonContentTypes: [
      ...new Set(jsonRepresentations.map(({ contentType }) => contentType)),
    ],
  };
};

/**
 * The media types that a caller of an angular-query operation can choose from,
 * or `undefined` when there is no choice.
 */
export const getResponseAccept = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): ResponseAccept | undefined => {
  const mediaTypes = getMediaTypes(verbOptions, context);
  return mediaTypes && mediaTypes.responseTypes.size > 1
    ? { ...mediaTypes, typeName: getAcceptTypeName(verbOptions, context) }
    : undefined;
};

/**
 * The JSON media types that the request can name. `undefined` when it names
 * none, or when a transformer sets the type of every body.
 */
export const getRequestedJson = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): Pick<MediaTypes, 'hasUntypedJson' | 'jsonContentTypes'> | undefined =>
  hasCustomDefinition(verbOptions.response)
    ? undefined
    : getMediaTypes(verbOptions, context);

/**
 * The condition on `status` under which a response to a request for
 * `contentType` has a schema, or whether it always or never has one. A status
 * that does not declare `contentType` answers with its other JSON.
 */
export const getSchemaCondition = (
  response: Response,
  contentType: string,
): string | boolean => {
  const { mediaTypes = [], bodylessStatuses = [] } =
    response.declaredSuccess ?? {};
  const hasNoSchema = (status: string) => {
    const declared = mediaTypes.filter((type) => type.status === status);
    const asked = declared.filter((type) => type.contentType === contentType);
    const bodies =
      asked.length > 0
        ? asked
        : declared.filter((type) => isJsonContentType(type.contentType));
    return (
      bodylessStatuses.includes(status) ||
      bodies.some(({ hasSchema }) => !hasSchema)
    );
  };
  const isRange = (status: string) => !/^\d+$/.test(status);

  const statuses = getSuccessStatuses(response);
  const excluded = statuses.filter(hasNoSchema);
  if (excluded.length === 0) return true;
  if (excluded.length === statuses.length) return false;
  const hasUnvalidatedFallback =
    excluded.some(isRange) ||
    (!statuses.some(isRange) && 'default' in (response.originalSchema ?? {}));
  if (!hasUnvalidatedFallback) {
    return excluded.map((status) => `status !== ${status}`).join(' && ');
  }
  // A range (`2XX`) or `default` covers every status the spec does not list.
  const conditions = statuses
    .filter((status) => !isRange(status) && !hasNoSchema(status))
    .map((status) => `status === ${status}`);
  return conditions.length > 1 ? `(${conditions.join(' || ')})` : conditions[0];
};

/** The JSON responses of an operation that have the same schemas. */
export interface JsonResponse {
  contentTypes: string[];
  /** The response as if it declared only `contentTypes`. */
  response: GeneratorVerbOptions['response'];
}

/**
 * The JSON part of a response that declares several media types, which is empty
 * when the request reads none of them as JSON. `undefined` when the operation
 * declares one media type, or when a `$ref` response names one type for all of
 * them.
 */
export const getJsonResponses = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): JsonResponse[] | undefined => {
  const { response } = verbOptions;
  const { success } = response.types;
  const mediaTypes = getMediaTypes(verbOptions, context);
  if (!mediaTypes) return;
  const hasJson = [...mediaTypes.responseTypes.values()].includes('json');
  if (
    hasJson &&
    success.some((type) => type.additionalRepresentations?.length)
  ) {
    return;
  }

  const groups = new Map<string, JsonResponse>();
  for (const [contentType, responseType] of mediaTypes.responseTypes) {
    if (responseType !== 'json') continue;

    const types = success.filter((type) => type.contentType === contentType);
    const key = JSON.stringify(
      types.map(({ value, originalSchema }) => [value, originalSchema]),
    );
    const group = groups.get(key);
    if (group) {
      group.contentTypes.push(contentType);
      continue;
    }
    groups.set(key, {
      contentTypes: [contentType],
      response: {
        ...response,
        definition: {
          ...response.definition,
          success: dedupeUnionType(types.map(({ value }) => value).join(' | ')),
        },
        types: { ...response.types, success: types },
        isBlob: false,
      },
    });
  }
  // A schema-less JSON body suppresses only its own media type's
  // deserializer, not a sibling branch's (#5053).
  return [...groups.values()].map((group) => ({
    ...group,
    response: {
      ...group.response,
      hasUntypedJson: response.untypedJsonMediaTypes
        ? response.untypedJsonMediaTypes.some((contentType) =>
            group.contentTypes.some((selected) =>
              isSameMediaType(contentType, selected),
            ),
          )
        : response.hasUntypedJson,
    },
  }));
};

/** Whether `$accept` is one of the media types. */
export const getAcceptCondition = (
  contentTypes: string[],
  variable = '$accept',
) =>
  contentTypes
    .map((contentType) => `${variable} === ${quote(contentType)}`)
    .join(' || ');

const quote = (contentType: string) =>
  `'${jsStringLiteralEscape(contentType)}'`;

export const getAcceptTypeDefinition = ({
  typeName,
  responseTypes,
}: ResponseAccept) =>
  `export type ${typeName} = ${[...responseTypes.keys()].map(quote).join(' | ')};`;

/** The media types that a caller can ask for, as a tuple. */
export const getAcceptValuesExpression = ({ responseTypes }: ResponseAccept) =>
  `([${[...responseTypes.keys()].map(quote).join(', ')}] as const)`;

const getAcceptHeaderName = (headers: GeneratorVerbOptions['headers']) =>
  headers?.paramNames?.find((name) => name.toLowerCase() === 'accept');

/**
 * The media type that a caller asks for through a declared `Accept` header
 * parameter. A value that is not one of the media types counts as none, since
 * the request could not tell how to read its response.
 */
export const getHeaderAcceptChoice = (
  accept: ResponseAccept,
  headers: GeneratorVerbOptions['headers'],
) => {
  const name = getAcceptHeaderName(headers);
  return name === undefined
    ? undefined
    : `${getAcceptValuesExpression(accept)}.find((type) => type === headers?.${name}?.toString())`;
};

/** The choice of {@link getHeaderAcceptChoice}, or the default. */
export const getHeaderAcceptExpression = (
  accept: ResponseAccept,
  headers: GeneratorVerbOptions['headers'],
) => {
  const choice = getHeaderAcceptChoice(accept, headers);
  return choice && `${choice} ?? ${quote(accept.defaultContentType)}`;
};

/** The value of `$accept`: what the caller asks for, or the default. */
export const getAcceptExpression = (
  accept: ResponseAccept,
  headers: GeneratorVerbOptions['headers'],
) =>
  `options?.accept ?? ${getHeaderAcceptExpression(accept, headers) ?? quote(accept.defaultContentType)}`;

/**
 * The `Accept` value and the `responseType` of an operation that declares
 * several media types but leaves the caller no choice.
 */
export const getOnlyAccept = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
) => {
  const mediaTypes = getMediaTypes(verbOptions, context);
  if (mediaTypes?.responseTypes.size !== 1) return;
  const [[contentType, responseType]] = mediaTypes.responseTypes;
  return { value: quote(contentType), responseType };
};

/**
 * The `responseType` for `$accept`, and its `constant` value when every media
 * type is read the same way.
 */
export const getAcceptResponseType = ({
  defaultContentType,
  responseTypes,
}: ResponseAccept): {
  expression: string;
  constant?: HttpResponseType;
} => {
  const defaultResponseType = responseTypes.get(defaultContentType) ?? 'json';
  const others = [...new Set(responseTypes.values())].filter(
    (responseType) => responseType !== defaultResponseType,
  );
  const conditions = others.map((responseType) => {
    const contentTypes = [...responseTypes]
      .filter(([, type]) => type === responseType)
      .map(([contentType]) => contentType);
    return `${getAcceptCondition(contentTypes)} ? '${responseType}' : `;
  });
  return {
    expression: `${conditions.join('')}'${defaultResponseType}'`,
    ...(others.length === 0 ? { constant: defaultResponseType } : {}),
  };
};

/**
 * The part of a query key that keeps the media types apart. The default adds
 * nothing, so its key is that of an operation with one media type. The others
 * add an array with an object, since a string can equal a path parameter in a
 * split key, and an object can equal the query parameters.
 */
export const getAcceptQueryKeyPart = (
  { defaultContentType }: ResponseAccept,
  acceptExpression: string,
) =>
  `...(${acceptExpression} && ${acceptExpression} !== ${quote(defaultContentType)} ? [[{ $accept: ${acceptExpression} }]] : [])`;
