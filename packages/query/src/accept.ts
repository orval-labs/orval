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
  isObject,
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
  /** `override.lockedRequestOptions` leaves the caller no other media type. */
  isLocked?: true;
}

/** How an operation with several success media types picks one of them. */
export interface ResponseAccept extends MediaTypes {
  /** The name of the union of media types, `ReportAccept`. */
  typeName: string;
}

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
    .flatMap((type) => [type, ...(type.additionalRepresentations ?? [])])
    .filter(({ contentType }) => contentType);

const countContentTypes = (types: { contentType: string }[]) =>
  new Set(types.map(({ contentType }) => contentType)).size;

/**
 * The media types of the success responses. Core records a response without
 * `content` as `application/json`. That counts only next to declared JSON, or
 * next to a single media type that core doesn't read as text or binary, such as
 * text with an `enum`.
 */
const getSuccessRepresentations = (
  response: GeneratorVerbOptions['response'],
) => {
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

/** The `Accept` header in `override.requestOptions` or `lockedRequestOptions`. */
const getConfiguredAccept = (options: unknown): string | undefined => {
  const headers = isObject(options) ? options.headers : undefined;
  const value = Object.entries(isObject(headers) ? headers : {}).find(
    ([name]) => name.toLowerCase() === 'accept',
  )?.[1] as string | string[] | undefined;
  return Array.isArray(value) ? value.join(', ') : value;
};

/**
 * `undefined` when the operation declares one success media type, or when a
 * custom mutator or another `httpClient` sends the request.
 */
const getMediaTypes = (
  { mutator, response, override }: GeneratorVerbOptions,
  context: ContextSpec,
): MediaTypes | undefined => {
  if (mutator || context.output.httpClient !== OutputHttpClient.ANGULAR) {
    return;
  }

  const representations = getSuccessRepresentations(response);
  if (countContentTypes(representations) <= 1) {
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
  const locked = getConfiguredAccept(override.lockedRequestOptions);
  const lockedType = locked && responseTypes.get(locked);
  if (lockedType && contentTypes.length > 1) {
    return {
      defaultContentType: locked,
      responseTypes: new Map([[locked, lockedType]]),
      isLocked: true,
    };
  }
  const preferred = getConfiguredAccept(override.requestOptions);
  return {
    defaultContentType:
      contentTypes.find((contentType) => contentType === preferred) ??
      contentTypes.find(isJsonContentType) ??
      contentTypes[0],
    responseTypes,
  };
};

/**
 * The `Accept` headers of the configuration that an operation cannot ask for,
 * since it could not read the response. The request replaces them.
 */
export const getIgnoredAccepts = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): { option: string; value: string }[] => {
  const mediaTypes = getMediaTypes(verbOptions, context);
  if (!mediaTypes || mediaTypes.isLocked) return [];
  const { requestOptions, lockedRequestOptions } = verbOptions.override;
  return Object.entries({ requestOptions, lockedRequestOptions }).flatMap(
    ([option, options]) => {
      const value = getConfiguredAccept(options);
      return value === undefined || mediaTypes.responseTypes.has(value)
        ? []
        : [{ option, value }];
    },
  );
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
  const mediaTypes = getMediaTypes(verbOptions, context);
  const success = mediaTypes?.isLocked
    ? response.types.success.flatMap((type) => type.representations ?? [type])
    : response.types.success;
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
export const getAcceptCondition = (contentTypes: string[]) =>
  contentTypes
    .map((contentType) => `$accept === ${quote(contentType)}`)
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
  const { responseTypes, isLocked } = mediaTypes;
  const [[contentType, responseType]] = responseTypes;
  return {
    value: quote(contentType),
    responseType,
    lockedTypes: isLocked && responseTypes,
  };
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
