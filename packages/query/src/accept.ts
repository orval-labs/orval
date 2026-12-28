import {
  type ContextSpec,
  dedupeUnionType,
  type GeneratorVerbOptions,
  getComponentBaseNameSet,
  getComponentModelName,
  getUniqueName,
  isBinaryResponseType,
  isInlineSchema,
  isTextContentType,
  jsStringLiteralEscape,
  type OpenApiSchemaObject,
  OutputHttpClient,
  pascal,
  resolveObject,
  resolveRef,
  type ResReqTypesValue,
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
}

/** How an operation with several success media types picks one of them. */
export interface ResponseAccept extends MediaTypes {
  /** The name of the union of media types, `ReportAccept`. */
  typeName: string;
}

type Representation = Pick<ResReqTypesValue, 'contentType' | 'originalSchema'>;

const isNdjsonContentType = (contentType: string) =>
  /nd-?json/i.test(contentType);

const isJsonContentType = (contentType: string) =>
  /json/i.test(contentType) && !isNdjsonContentType(contentType);

const resolveSchema = (
  schema: ResReqTypesValue['originalSchema'],
  context: ContextSpec,
) =>
  !schema || isInlineSchema(schema)
    ? schema
    : resolveRef<OpenApiSchemaObject>(schema, context).schema;

/** Whether orval types the schema as a string or as a union of strings. */
const isStringSchema = (
  schema: ResReqTypesValue['originalSchema'],
  context: ContextSpec,
) => {
  if (typeof schema !== 'object') return false;
  const types = [schema.type].flat().filter((type) => type !== 'null');
  if (types.length !== 1 || types[0] !== 'string') return false;
  // `useDates` and `formatType` give some formats another type.
  const { value } = resolveObject({
    schema: { type: 'string', format: schema.format },
    context,
  });
  return value === 'string';
};

const getHttpResponseType = (
  representation: Representation,
  isString: boolean,
): HttpResponseType => {
  const { contentType } = representation;
  if (isBinaryResponseType(representation)) return 'blob';
  if (isJsonContentType(contentType)) return 'json';
  return isString ||
    isTextContentType(contentType) ||
    isNdjsonContentType(contentType)
    ? 'text'
    : 'blob';
};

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

  const responseTypes = new Map<string, HttpResponseType>();
  const mistyped = new Set<string>();
  for (const type of response.types.success) {
    // A `$ref` response lists its further media types on the first one.
    for (const { contentType, originalSchema } of [
      type,
      ...(type.additionalRepresentations ?? []),
    ]) {
      if (!contentType) continue;
      const schema = resolveSchema(originalSchema, context);
      const representation = { contentType, originalSchema: schema };
      const isString = isStringSchema(schema, context);
      const responseType = getHttpResponseType(representation, isString);
      const known = responseTypes.get(contentType) ?? responseType;
      responseTypes.set(contentType, known);
      if (
        known !== responseType ||
        (responseType === 'text' && !isString) ||
        (responseType === 'blob' && !isBinaryResponseType(representation))
      ) {
        mistyped.add(contentType);
      }
    }
  }
  if (responseTypes.size <= 1) return;

  // Next to JSON, the request keeps the types of the schemas. An XML body with
  // an object schema arrives as a string, which contradicts its type, so a
  // caller cannot ask for it. Without JSON, the request has the types that
  // `HttpClient` returns.
  if ([...responseTypes.values()].includes('json')) {
    for (const contentType of mistyped) responseTypes.delete(contentType);
  }

  const contentTypes = [...responseTypes.keys()];
  return {
    defaultContentType: contentTypes.find(isJsonContentType) ?? contentTypes[0],
    responseTypes,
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

/** The JSON responses of an operation that have the same schemas. */
export interface JsonResponse {
  contentTypes: string[];
  /** The response as if it declared only `contentTypes`. */
  response: GeneratorVerbOptions['response'];
}

/**
 * The JSON part of a response that declares several media types. `undefined`
 * when the operation declares one media type, or when a `$ref` response names
 * one type for all of them.
 */
export const getJsonResponses = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): JsonResponse[] | undefined => {
  const { response } = verbOptions;
  const { success } = response.types;
  const mediaTypes = getMediaTypes(verbOptions, context);
  if (
    !mediaTypes ||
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
  return [...groups.values()];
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
 * parameter, or the default. A value that is not one of the media types counts
 * as none, since the request could not tell how to read its response.
 */
export const getHeaderAcceptExpression = (
  accept: ResponseAccept,
  headers: GeneratorVerbOptions['headers'],
) => {
  const name = getAcceptHeaderName(headers);
  return name === undefined
    ? undefined
    : `${getAcceptValuesExpression(accept)}.find((type) => type === headers?.${name}?.toString()) ?? ${quote(accept.defaultContentType)}`;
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
