import {
  type ContextSpec,
  type GeneratorVerbOptions,
  getComponentBaseNameSet,
  getComponentModelName,
  getDefaultContentType,
  getUniqueName,
  isBinaryResponseType,
  isTextContentType,
  jsStringLiteralEscape,
  OutputHttpClient,
  pascal,
  type ResReqTypesValue,
} from '@orval/core';

type HttpResponseType = 'json' | 'text' | 'blob';

/** How an operation with several success media types picks one of them. */
export interface ResponseAccept {
  /** The name of the union of media types, `ReportAccept`. */
  typeName: string;
  /** The media type to ask for when the caller names none. */
  defaultContentType: string;
  /**
   * The `HttpClient` `responseType` that reads each declared media type, which
   * is spelled as in the spec.
   */
  responseTypes: ReadonlyMap<string, HttpResponseType>;
}

const isNdjsonContentType = (contentType: string) =>
  /nd-?json/i.test(contentType);

const isJsonContentType = (contentType: string) =>
  /json/i.test(contentType) && !isNdjsonContentType(contentType);

const getHttpResponseType = (
  representation: Pick<ResReqTypesValue, 'contentType' | 'originalSchema'>,
): HttpResponseType => {
  const { contentType, originalSchema } = representation;
  if (isBinaryResponseType(representation)) return 'blob';
  if (isJsonContentType(contentType)) return 'json';
  return isTextContentType(contentType) ||
    isNdjsonContentType(contentType) ||
    (typeof originalSchema === 'object' && originalSchema.type === 'string')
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
 * The media types that a caller of an angular-query operation can choose from,
 * or `undefined` when the operation declares only one, or when a custom mutator
 * sends the request.
 */
export const getResponseAccept = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): ResponseAccept | undefined => {
  if (
    verbOptions.mutator ||
    context.output.httpClient !== OutputHttpClient.ANGULAR
  ) {
    return;
  }

  const responseTypes = new Map<string, HttpResponseType>();
  for (const type of verbOptions.response.types.success) {
    // A `$ref` response lists its further media types on the first one.
    for (const representation of [
      type,
      ...(type.additionalRepresentations ?? []),
    ]) {
      const { contentType } = representation;
      if (contentType && !responseTypes.has(contentType)) {
        responseTypes.set(contentType, getHttpResponseType(representation));
      }
    }
  }
  const contentTypes = [...responseTypes.keys()];
  if (contentTypes.length <= 1) return;

  return {
    typeName: getAcceptTypeName(verbOptions, context),
    defaultContentType:
      contentTypes.find(isJsonContentType) ??
      getDefaultContentType(contentTypes),
    responseTypes,
  };
};

const quote = (contentType: string) =>
  `'${jsStringLiteralEscape(contentType)}'`;

export const getAcceptTypeDefinition = ({
  typeName,
  responseTypes,
}: ResponseAccept) =>
  `export type ${typeName} = ${[...responseTypes.keys()].map(quote).join(' | ')};`;

/** The value of `$accept`: what the caller asks for, or the default. */
export const getAcceptExpression = (
  { defaultContentType }: ResponseAccept,
  headers: GeneratorVerbOptions['headers'],
) => {
  // A caller can already ask for a media type through a declared `Accept`
  // header parameter.
  const headerName = headers?.paramNames?.find(
    (name) => name.toLowerCase() === 'accept',
  );
  return `options?.accept ?? ${
    headerName === undefined
      ? ''
      : `headers?.['${jsStringLiteralEscape(headerName)}']?.toString() ?? `
  }${quote(defaultContentType)}`;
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
    const checks = [...responseTypes]
      .filter(([, type]) => type === responseType)
      .map(([contentType]) => `$accept === ${quote(contentType)}`);
    return `${checks.join(' || ')} ? '${responseType}' : `;
  });
  return {
    expression: `${conditions.join('')}'${defaultResponseType}'`,
    ...(others.length === 0 ? { constant: defaultResponseType } : {}),
  };
};

/**
 * The part of a query key that keeps the media types apart. The default adds
 * nothing, so its key is that of an operation with one media type.
 */
export const getAcceptQueryKeyPart = (
  { defaultContentType }: ResponseAccept,
  acceptExpression: string,
) =>
  `...(${acceptExpression} && ${acceptExpression} !== ${quote(defaultContentType)} ? [${acceptExpression}] : [])`;
