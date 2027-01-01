import {
  camelPathParamName,
  type ClientMockGeneratorBuilder,
  type ContextSpec,
  escapeRegExp,
  generateDependencyImports,
  type GenerateMockImports,
  type GeneratorDependency,
  type GeneratorImport,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getGlobalTypeNames,
  type GetterBody,
  type GlobalMockOptions,
  hasZodSchemaTypes,
  isBinaryContentType,
  isBodylessResponse,
  isEmptySchemaObject,
  isFunction,
  isInlineSchema,
  isMswMock,
  isObject,
  jsStringLiteralEscape,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiSchemaObject,
  parseRoutePath,
  pascal,
  resolveRef,
  type ResReqTypesValue,
  type StrictMockSchemaKind,
  isOctetStreamContentType,
  toObjectSchema,
  withoutOuterAnnotations,
} from '@orval/core';

import { getDelay } from '../delay';
import { getRouteMSW, overrideVarName } from '../faker/getters';
import {
  applyStrictMockReturnType,
  collectStrictMockSchemaTypeNamesFromImplementation,
  formatMockFactoryDeclaration,
  getMockFactorySignatureParts,
  getSchemaTypeNamesFromResponses,
  getSimpleSchemaReturnType,
  getStrictMockSchemaKindsFromResponses,
  isStrictMock,
  mergeStrictMockSchemaKinds,
  mergeStrictMockSchemaTypeNames,
} from '../mock-types';
import {
  getMockDefinition,
  getMockOptionsDataOverride,
  isStructuredResponse,
  isTypedBlobResponse,
} from './mocks';

/** The methods of MSW's `http` object. `query` is not one of them. */
const MSW_HTTP_METHODS: ReadonlySet<string> = new Set([
  'all',
  'head',
  'get',
  'post',
  'put',
  'delete',
  'patch',
  'options',
]);

/**
 * Resolves an OpenAPI response key to the numeric status the generated handler
 * emits.
 *
 * The key comes straight from the document and lands in an unquoted expression
 * position (`{ status: 200 }`), so there is no quote to escape and no way to
 * make a non-numeric value safe there — a key like
 * `2,x:(<expression>)` would splice live code into the handler. Parse it, and
 * refuse the document rather than emitting whatever it says.
 *
 * `default` maps to 200 and a `NXX` wildcard to `N00`, matching what the
 * handler previously emitted for those keys.
 */
function assertSafeStatusCode(status: string): number {
  // Map only the two forms the spec actually defines — `default` and a
  // single-digit `NXX` wildcard — and leave everything else to fail the check
  // below as-is. Rewriting a trailing `XX` before validating would work out
  // the same (`20XX` becomes the four-digit `2000` and is still rejected), but
  // this way the accepted shapes are stated rather than inferred.
  const normalized =
    status === 'default'
      ? '200'
      : /^\dXX$/.test(status)
        ? `${status[0]}00`
        : status;

  if (!/^\d{3}$/.test(normalized)) {
    throw new Error(
      `orval: refusing to generate a mock handler for an OpenAPI response key that is not a status code (got "${status}"). This value would otherwise be emitted verbatim into generated source.`,
    );
  }

  return Number(normalized);
}

function getMSWDependencies(
  implementation: string,
  options?: GlobalMockOptions,
): GeneratorDependency[] {
  const locale = options?.locale;

  const fakerDependency: GeneratorDependency = {
    exports: [{ name: 'faker', values: true }],
    dependency: locale ? `@faker-js/faker/locale/${locale}` : '@faker-js/faker',
  };

  const hasDelay =
    options && isMswMock(options) ? options.delay !== false : true;

  const exports = [
    { name: 'HttpResponse', values: true },
    { name: 'RequestHandlerOptions', values: false },
    { name: 'HttpResponseResolver', values: false },
    { name: 'PathParams', values: false },
  ];

  // The import builder keeps every name it finds in the text, so a route such
  // as `http://localhost` would keep `http`. Look for the handler calls instead.
  if (/\breturn http\./.test(implementation)) {
    exports.push({ name: 'http', values: true });
  }
  if (/\breturn new HttpHandler\(/.test(implementation)) {
    exports.push({ name: 'HttpHandler', values: true });
  }

  if (hasDelay) {
    exports.push({ name: 'delay', values: true });
  }

  return [{ exports, dependency: 'msw' }, fakerDependency];
}

export const generateMSWImports: GenerateMockImports = ({
  implementation,
  imports,
  projectName,
  hasSchemaDir,
  isAllowSyntheticDefaultImports,
  options,
}) => {
  return generateDependencyImports(
    implementation,
    [...getMSWDependencies(implementation, options), ...imports],
    projectName,
    hasSchemaDir,
    isAllowSyntheticDefaultImports,
  );
};

// An untyped request component exports `unknown`, which does not satisfy
// MSW's DefaultBodyType. A missing schema contributes no union member, but
// an explicit unconstrained schema makes the entire union unknown.
function getMSWBodyType(
  { definition, originalSchema }: GetterBody,
  context: ContextSpec,
): string {
  if (!definition || isInlineSchema(originalSchema)) return definition;

  const { content } = resolveRef<Partial<OpenApiRequestBodyObject>>(
    originalSchema,
    context,
  ).schema;
  let hasType = false;
  for (const [contentType, { schema }] of Object.entries(content ?? {})) {
    // Binary media contribute Blob even without a schema.
    if (isBinaryContentType(contentType)) {
      hasType = true;
      continue;
    }
    if (schema === undefined) continue;
    const inline = isInlineSchema(schema);
    const resolved = inline
      ? schema
      : resolveRef<OpenApiSchemaObject>(schema, context).schema;
    // TypeScript keeps a referenced empty object as a named interface.
    if (
      resolved === true ||
      ((inline || hasZodSchemaTypes(context)) &&
        isEmptySchemaObject(withoutOuterAnnotations(toObjectSchema(resolved))))
    ) {
      return '';
    }
    hasType = true;
  }
  return hasType ? definition : '';
}

/**
 * Builds the type arguments passed to `http.<verb>` and `HttpResponseResolver`
 * so the resolver `info` (and the `overrideResponse` callback) sees the
 * operation's path params and request body instead of MSW's untyped defaults
 * (#4349). Param keys go through `camelPathParamName`, the same mapping
 * `getRouteMSW` applies, so they match the `:param` names MSW parses.
 */
function getMSWTypeArguments(pathRoute: string, bodyType: string): string {
  const paramNames = [
    ...new Set(
      parseRoutePath(pathRoute)
        .filter((token) => token.kind === 'param')
        .map((token) => camelPathParamName(token.name)),
    ),
  ];
  const paramsType =
    paramNames.length > 0
      ? `{ ${paramNames.map((name) => `${name}: string`).join('; ')} }`
      : undefined;

  // A body with readOnly props is emitted as `NonReadonly<T>`, but that helper
  // is only declared in the client file, not in a split `.msw.ts`. The model
  // type describes the incoming JSON just as well, so unwrap it.
  const requestBodyType =
    /^NonReadonly<(.+)>$/s.exec(bodyType)?.[1] ?? bodyType;

  if (requestBodyType) {
    return `<${paramsType ?? 'PathParams'}, ${requestBodyType}>`;
  }

  return paramsType ? `<${paramsType}>` : '';
}

/**
 * Whether a success response body is a plain (non-nullable) array schema,
 * directly or through a `$ref`. Only those get a full-array `overrideResponse`.
 */
function isTopLevelArrayResponse(
  response: ResReqTypesValue | undefined,
  context: ContextSpec,
): boolean {
  const schema = response?.originalSchema;
  if (!schema || typeof schema !== 'object') {
    return false;
  }

  const resolved = toObjectSchema(
    resolveRef<OpenApiSchemaObject>(schema as OpenApiReferenceObject, context)
      .schema,
  );

  return resolved.type === 'array';
}

function generateDefinition(
  name: string,
  route: string,
  getResponseMockFunctionNameBase: string,
  handlerNameBase: string,
  { operationId, response, verb, tags, body }: GeneratorVerbOptions,
  { override, context, mock, pathRoute }: GeneratorOptions,
  returnType: string,
  status: string,
  responseImports: GeneratorImport[],
  responses: ResReqTypesValue[],
  contentTypes: string[],
  splitMockImplementations: string[],
) {
  const preferredContentType = isFunction(mock)
    ? undefined
    : (
        mock as { preferredContentType?: string } | undefined
      )?.preferredContentType?.toLowerCase();
  // match preferredContentType against `responses` (not the wider `contentTypes` which mixes success and error MIMEs).
  const preferredContentTypeMatch = preferredContentType
    ? responses.find(
        (r) => r.contentType.toLowerCase() === preferredContentType,
      )?.contentType
    : undefined;
  const contentTypesByPreference = preferredContentTypeMatch
    ? [preferredContentTypeMatch]
    : contentTypes;
  const responsesByPreference = preferredContentTypeMatch
    ? responses.filter((r) => r.contentType === preferredContentTypeMatch)
    : responses;

  const oldSplitMockImplementations = [...splitMockImplementations];
  const { definitions, definition, imports } = getMockDefinition({
    operationId,
    tags,
    returnType,
    // The handler serves the preferred media type, so the factory must not
    // return the body of another one.
    responses: responsesByPreference,
    imports: responseImports,
    override,
    context,
    mockOptions: isFunction(mock) ? undefined : mock,
    splitMockImplementations,
  });

  const mockData = getMockOptionsDataOverride(tags, operationId, override);

  let value = '';

  if (mockData) {
    value = mockData;
  } else if (definitions.length > 1) {
    value = `faker.helpers.arrayElement(${definition})`;
  } else if (definitions[0]) {
    value = definitions[0];
  }

  const isResponseOverridable = value.includes(overrideVarName);
  // Media type names are case-insensitive (RFC 9110 §8.3.1).
  const isTextLikeContentType = (ct: string) => {
    const lowerCt = ct.toLowerCase();
    return (
      lowerCt.startsWith('text/') ||
      lowerCt === 'application/xml' ||
      lowerCt.endsWith('+xml')
    );
  };
  const isTypeExactlyString = (typeExpr: string) =>
    typeExpr.trim().replaceAll(/^\(+|\)+$/g, '') === 'string';
  const isUnionContainingString = (typeExpr: string) =>
    typeExpr
      .split('|')
      .map((part) => part.trim().replaceAll(/^\(+|\)+$/g, ''))
      .includes('string');

  const hasTextLikeContentType = contentTypes.some((ct) =>
    isTextLikeContentType(ct),
  );
  const isExactlyStringReturnType = isTypeExactlyString(returnType);

  // Keep text helpers for exact string success return types whenever a text-like
  // media type is available in the declared content types. This prevents a
  // preferredContentType that matches an error media type from forcing
  // HttpResponse.json() for text/plain success responses.
  const isTextResponse =
    (isExactlyStringReturnType && hasTextLikeContentType) ||
    contentTypesByPreference.some((ct) => isTextLikeContentType(ct));
  const isSchemaBinary = (r: ResReqTypesValue) => {
    const schema = r.originalSchema;
    if (!schema || typeof schema !== 'object') {
      return false;
    }

    return (
      schema.format === 'binary' ||
      (isOctetStreamContentType(schema.contentMediaType) &&
        !schema.contentEncoding)
    );
  };
  // `contentTypes` mixes success and error media types, so an error-only binary
  // type must not decide how this handler's own responses are served. Without
  // responses (only `default` is declared) it is all there is to go by.
  const responseContentTypes =
    responses.length > 0 ? responses.map((r) => r.contentType) : contentTypes;
  // Decide the binary path from each response's schema and core's Blob type, not
  // from the content-type name alone (issue #2962): a structured schema (e.g.
  // Pet) under application/octet-stream is serialized as JSON, not sent as a raw
  // body.
  const isRawBinaryResponse = (r: ResReqTypesValue) =>
    isSchemaBinary(r) || isTypedBlobResponse(r, context);
  const isBinaryResponse =
    responses.length > 0
      ? responsesByPreference.some((r) => isRawBinaryResponse(r))
      : contentTypes.some((ct) => isBinaryContentType(ct));
  // A response served as JSON next to a binary one. Either can be the body, so
  // the handler has to pick the helper at runtime.
  const jsonResponseBesideBinary = isBinaryResponse
    ? responsesByPreference.find(
        (r) =>
          !isRawBinaryResponse(r) &&
          // Core records a bodyless response as `application/json`.
          !isBodylessResponse(r) &&
          (r.contentType.toLowerCase().includes('json') ||
            isStructuredResponse(r, context)),
      )
    : undefined;
  // A string next to a `Blob` is the body of the text response and keeps that
  // response's media type.
  const textResponseBesideBinary = isBinaryResponse
    ? responsesByPreference.find(
        (r) => !isRawBinaryResponse(r) && isTextLikeContentType(r.contentType),
      )
    : undefined;
  // The media type of a structured schema that only has binary ones, so an
  // error-only JSON or text type must not replace it.
  const structuredBinaryContentType =
    isBinaryResponse ||
    preferredContentTypeMatch ||
    !responseContentTypes.every((ct) => ct === '' || isBinaryContentType(ct))
      ? undefined
      : responseContentTypes.find((ct) => isBinaryContentType(ct));
  const isReturnHttpResponse = value && value !== 'undefined';

  const getResponseMockFunctionName = `${getResponseMockFunctionNameBase}${pascal(
    name,
  )}`;
  const handlerName = `${handlerNameBase}${pascal(name)}`;

  const addedSplitMockImplementations = splitMockImplementations.slice(
    oldSplitMockImplementations.length,
  );
  splitMockImplementations.push(...addedSplitMockImplementations);
  const mockImplementations =
    addedSplitMockImplementations.length > 0
      ? `${addedSplitMockImplementations.join('\n\n')}\n\n`
      : '';

  // A referenced empty response keeps its alias and has no media type.
  const noContentResponses = responses.filter(
    (response) =>
      response.value === 'void' ||
      (response.isRef && response.contentType === ''),
  );
  const noContentTypes = new Set([
    'void',
    ...noContentResponses.map(({ value }) => value),
  ]);
  const returnTypes = returnType.split('|').map((part) => part.trim());
  const bodyTypes = returnTypes.filter((part) => !noContentTypes.has(part));
  const isVoidUnionType =
    bodyTypes.length > 0 && bodyTypes.length < returnTypes.length;
  // Also a raw response key, emitted unquoted in the void-union branch below.
  const noContentStatusCode = isVoidUnionType
    ? assertSafeStatusCode(noContentResponses[0]?.key ?? '204')
    : undefined;
  const nonVoidMockReturnType = isVoidUnionType
    ? bodyTypes.join(' | ')
    : returnType;

  const hasJsonContentType = contentTypesByPreference.some((ct) =>
    ct.toLowerCase().includes('json'),
  );
  const hasStringReturnType =
    isTypeExactlyString(returnType) || isUnionContainingString(returnType);
  const overrideResponseType = `${getGlobalTypeNames(context).partial}<Extract<${nonVoidMockReturnType}, object>>`;
  const shouldPreferJsonResponse =
    !!structuredBinaryContentType ||
    (hasJsonContentType && !hasStringReturnType);

  // When the return type is a union containing both string and structured types
  // (e.g. `string | Pet`) AND both text-like and JSON content types are available,
  // we need runtime branching to pick the correct HttpResponse helper based on
  // the actual resolved value type. Without this, objects could be JSON.stringify'd
  // and served under a text-like Content-Type (e.g. xml/html/plain), which is
  // semantically incorrect for structured JSON data.
  const needsRuntimeContentTypeSwitch =
    isTextResponse &&
    hasJsonContentType &&
    hasStringReturnType &&
    returnType !== 'string';

  const mockOptionsFromOverride = override.mock;
  const strictMock = isStrictMock(mockOptionsFromOverride);
  const schemaTypeNames = strictMock
    ? getSchemaTypeNamesFromResponses(
        responses,
        context.output.override.useReadonlyArrays,
      )
    : [];
  const strictMockReturnType = strictMock
    ? applyStrictMockReturnType(nonVoidMockReturnType, schemaTypeNames)
    : nonVoidMockReturnType;
  const simpleSchemaReturnType = strictMock
    ? getSimpleSchemaReturnType(nonVoidMockReturnType, schemaTypeNames)
    : undefined;

  let mockFactoryParam = '';
  let mockFactoryReturnType = nonVoidMockReturnType;
  let mockFactoryReturnCast = '';

  // A top-level array response has no object to spread an override into, so
  // the factory accepts a full replacement array instead and falls back to the
  // generated one when it is omitted. Eligibility comes from the schema, not
  // from `isResponseOverridable`, which only scans the generated text and would
  // be tripped by an example that happens to contain "overrideResponse".
  const isArrayResponseOverridable =
    !mockData &&
    definitions.length === 1 &&
    responses.length === 1 &&
    isTopLevelArrayResponse(responses[0], context);

  if (isArrayResponseOverridable) {
    mockFactoryReturnType = strictMock
      ? strictMockReturnType
      : nonVoidMockReturnType;
    mockFactoryParam = `overrideResponse?: ${mockFactoryReturnType}`;
    value = `overrideResponse ?? ${value}`;
  } else if (isResponseOverridable) {
    if (strictMock && simpleSchemaReturnType) {
      const signature = getMockFactorySignatureParts(
        simpleSchemaReturnType,
        mockOptionsFromOverride,
        {
          isOverridable: true,
          overrideType: overrideResponseType,
        },
      );
      mockFactoryParam = signature.param;
      mockFactoryReturnType = signature.returnType;
      mockFactoryReturnCast = signature.returnCast;
    } else {
      mockFactoryParam = `overrideResponse: ${overrideResponseType} = {}`;
      mockFactoryReturnType = strictMock
        ? strictMockReturnType
        : nonVoidMockReturnType;
    }
  } else if (strictMock) {
    mockFactoryReturnType = strictMockReturnType;
  }

  const mockImplementation = isReturnHttpResponse
    ? `${mockImplementations}${formatMockFactoryDeclaration(
        getResponseMockFunctionName,
        mockFactoryParam,
        mockFactoryReturnType,
        value,
        mockFactoryReturnCast,
        { omitReturnType: Boolean(mockData) },
      )}\n\n`
    : mockImplementations;

  const delay = getDelay(override, isFunction(mock) ? undefined : mock);
  const infoParam = 'info';
  const resolvedResponseExpr = `overrideResponse !== undefined
    ? (typeof overrideResponse === "function" ? await overrideResponse(${infoParam}) : overrideResponse)
    : ${getResponseMockFunctionName}()`;

  const bodyStatus =
    isVoidUnionType &&
    noContentResponses.some((response) => response.key === status)
      ? responses.find(({ value }) => !noContentTypes.has(value))?.key
      : undefined;
  const statusCode = assertSafeStatusCode(bodyStatus ?? status);

  // Determine the preferred non-JSON content type for binary responses
  const binaryContentType =
    (preferredContentTypeMatch && isBinaryContentType(preferredContentTypeMatch)
      ? preferredContentTypeMatch
      : responseContentTypes.find((ct) => isBinaryContentType(ct))) ??
    'application/octet-stream';

  // Pick the most specific MSW response helper based on the first
  // text-like content type so the correct Content-Type header is set.
  // MSW provides HttpResponse.xml() for application/xml and +xml,
  // HttpResponse.html() for text/html, and HttpResponse.text() for
  // all other text/* types.
  const shouldIgnorePreferredForTextHelper =
    isExactlyStringReturnType &&
    !!preferredContentTypeMatch &&
    !isTextLikeContentType(preferredContentTypeMatch) &&
    hasTextLikeContentType;
  const firstTextCt = shouldIgnorePreferredForTextHelper
    ? contentTypes.find((ct) => isTextLikeContentType(ct))
    : contentTypesByPreference.find((ct) => isTextLikeContentType(ct));
  const lowerFirstTextCt = firstTextCt?.toLowerCase();
  const textHelper =
    lowerFirstTextCt === 'application/xml' || lowerFirstTextCt?.endsWith('+xml')
      ? 'xml'
      : lowerFirstTextCt === 'text/html'
        ? 'html'
        : 'text';

  // MSW's HttpResponse helpers set a default Content-Type that may differ
  // from the OpenAPI-declared media type (e.g. application/problem+json is
  // served as application/json by HttpResponse.json(), application/xml is
  // served as text/xml by HttpResponse.xml()). Emit an explicit
  // Content-Type header whenever the resolved media type diverges from the
  // helper default so vendor/problem-details contracts survive the mock.
  const firstJsonCt = contentTypesByPreference.find((ct) =>
    ct.toLowerCase().includes('json'),
  );
  const textHelperDefaultContentType =
    textHelper === 'xml'
      ? 'text/xml'
      : textHelper === 'html'
        ? 'text/html'
        : 'text/plain';
  // When a structured schema under a non-JSON type (e.g. application/octet-stream)
  // falls through to HttpResponse.json(), emit that media type as the
  // Content-Type so the contract survives.
  const jsonCt =
    structuredBinaryContentType ?? firstJsonCt ?? preferredContentTypeMatch;
  const jsonCtHeaderSuffix =
    jsonCt && jsonCt !== 'application/json'
      ? `, headers: { 'Content-Type': '${jsStringLiteralEscape(jsonCt)}' }`
      : '';
  const textCtHeaderSuffix =
    firstTextCt && firstTextCt !== textHelperDefaultContentType
      ? `, headers: { 'Content-Type': '${jsStringLiteralEscape(firstTextCt)}' }`
      : '';

  let responseBody: string;
  // Use a prelude to evaluate the override expression once into a temp variable
  // (the expression contains `await` so must not be duplicated). Only emit it
  // when we actually generate a `*ResponseMock()` helper — otherwise the
  // prelude would reference a function that doesn't exist (issue #3270).
  let responsePrelude = '';
  if (isReturnHttpResponse) {
    if (isBinaryResponse) {
      responsePrelude = `const binaryBody = ${resolvedResponseExpr};`;
    } else if (isVoidUnionType || needsRuntimeContentTypeSwitch) {
      responsePrelude = `const resolvedBody = ${resolvedResponseExpr};`;
    } else if (isTextResponse && !shouldPreferJsonResponse) {
      responsePrelude = `const resolvedBody = ${resolvedResponseExpr};
    const textBody = typeof resolvedBody === 'string' ? resolvedBody : JSON.stringify(resolvedBody ?? null);`;
    }
  }
  if (!isReturnHttpResponse) {
    responseBody = `new HttpResponse(null,
      { status: ${statusCode}
      })`;
  } else if (isBinaryResponse) {
    const getRawResponse = (
      contentType: string,
    ) => `new HttpResponse(binaryBody,
      { status: ${statusCode},
        headers: { 'Content-Type': '${jsStringLiteralEscape(contentType)}' }
      })`;
    const rawResponse = getRawResponse(binaryContentType);
    let binaryResponse = rawResponse;
    if (jsonResponseBesideBinary) {
      const { contentType } = jsonResponseBesideBinary;
      const headers =
        contentType === 'application/json'
          ? ''
          : `, headers: { 'Content-Type': '${jsStringLiteralEscape(contentType)}' }`;
      binaryResponse = `binaryBody instanceof ${getGlobalTypeNames(context).blob}
      ? ${rawResponse}
      : HttpResponse.json(binaryBody, { status: ${statusCode}${headers} })`;
    }
    if (textResponseBesideBinary) {
      binaryResponse = `typeof binaryBody === 'string'
      ? ${getRawResponse(textResponseBesideBinary.contentType)}
      : ${binaryResponse}`;
    }
    // A binary success next to a 204 No Content (e.g. `Blob | void`) must
    // branch at runtime: `new HttpResponse()` does not accept void.
    responseBody = isVoidUnionType
      ? `binaryBody === undefined
      ? new HttpResponse(null, { status: ${noContentStatusCode} })
      : ${binaryResponse === rawResponse ? binaryResponse : `(${binaryResponse})`}`
      : binaryResponse;
  } else if (isVoidUnionType) {
    // Runtime branching for void union types (e.g. 200 JSON + 204 No Content).
    // When the resolved body is undefined, return an empty response with the
    // no-content status code; otherwise use the appropriate response helper.
    let nonVoidBody: string;
    if (needsRuntimeContentTypeSwitch) {
      nonVoidBody = `typeof resolvedBody === 'string'
        ? HttpResponse.${textHelper}(resolvedBody, { status: ${statusCode}${textCtHeaderSuffix} })
        : HttpResponse.json(resolvedBody, { status: ${statusCode}${jsonCtHeaderSuffix} })`;
    } else if (isTextResponse && !shouldPreferJsonResponse) {
      nonVoidBody = `HttpResponse.${textHelper}(
        typeof resolvedBody === 'string' ? resolvedBody : JSON.stringify(resolvedBody ?? null),
        { status: ${statusCode}${textCtHeaderSuffix} })`;
    } else {
      nonVoidBody = `HttpResponse.json(resolvedBody, { status: ${statusCode}${jsonCtHeaderSuffix} })`;
    }
    responseBody = `resolvedBody === undefined
      ? new HttpResponse(null, { status: ${noContentStatusCode} })
      : ${nonVoidBody}`;
  } else if (needsRuntimeContentTypeSwitch) {
    // Runtime branching: when the resolved value is a string, use the
    // appropriate text helper; otherwise fall back to HttpResponse.json()
    // so objects are never JSON.stringify'd under a text/xml Content-Type.
    responseBody = `typeof resolvedBody === 'string'
      ? HttpResponse.${textHelper}(resolvedBody, { status: ${statusCode}${textCtHeaderSuffix} })
      : HttpResponse.json(resolvedBody, { status: ${statusCode}${jsonCtHeaderSuffix} })`;
  } else if (isTextResponse && !shouldPreferJsonResponse) {
    responseBody = `HttpResponse.${textHelper}(textBody,
      { status: ${statusCode}${textCtHeaderSuffix}
      })`;
  } else {
    responseBody = `HttpResponse.json(${resolvedResponseExpr},
      { status: ${statusCode}${jsonCtHeaderSuffix}
      })`;
  }

  const typeArguments = getMSWTypeArguments(
    pathRoute,
    getMSWBodyType(body, context),
  );
  const infoType = `Parameters<HttpResponseResolver${typeArguments}>[0]`;
  // The `HttpHandler` constructor takes no type arguments, so only the
  // annotation on `info` types those resolvers.
  const handlerCall = MSW_HTTP_METHODS.has(verb)
    ? `http.${verb}${typeArguments}(`
    : `new HttpHandler('${verb.toUpperCase()}', `;

  const handlerImplementation = `
export const ${handlerName} = (overrideResponse?: ${returnType} | ((${infoParam}: ${infoType}) => ${getGlobalTypeNames(context).promise}<${returnType}> | ${returnType}), options?: RequestHandlerOptions) => {
  return ${handlerCall}'${route}', async (${infoParam}: ${infoType}) => {${
    delay === false
      ? ''
      : `await delay(${isFunction(delay) ? `(${String(delay)})()` : String(delay)});`
  }
  ${isReturnHttpResponse ? '' : `if (typeof overrideResponse === 'function') {await overrideResponse(info); }`}
  ${responsePrelude}
    return ${responseBody}
  }, options)
}\n`;

  const includeResponseImports = [
    ...imports,
    ...[...response.imports, ...body.imports].filter((r) => {
      // Only keep imports referenced in the mock. Aliased imports
      // (`Foo as __Foo`) reference the alias rather than the bare name, so
      // match against either. Mirrors `addDependency` in core/generators/imports.ts (#3269).
      const searchWords = [r.alias, r.name]
        .filter((p): p is string => Boolean(p?.length))
        .map((part) => escapeRegExp(part))
        .join('|');
      if (!searchWords) {
        return false;
      }
      const reg = new RegExp(
        String.raw`(?<![$\p{ID_Continue}])(${searchWords})(?![$\p{ID_Continue}])`,
        'u',
      );
      return reg.test(handlerImplementation) || reg.test(mockImplementation);
    }),
  ];

  return {
    implementation: {
      function: mockImplementation,
      handlerName: handlerName,
      handler: handlerImplementation,
    },
    imports: includeResponseImports,
    strictMockSchemaTypeNames: strictMock
      ? mergeStrictMockSchemaTypeNames(
          schemaTypeNames,
          // Nested split factories: see collectStrictMockSchemaTypeNamesFromImplementation
          // re regex-coupling note — prefer threading names from getters long-term.
          collectStrictMockSchemaTypeNamesFromImplementation(
            mockImplementation,
          ),
        )
      : undefined,
    strictMockSchemaKinds: strictMock
      ? mergeStrictMockSchemaKinds(
          getStrictMockSchemaKindsFromResponses(responses, context),
          Object.fromEntries(
            /* oxlint-disable typescript/no-unnecessary-condition */
            (
              collectStrictMockSchemaTypeNamesFromImplementation(
                mockImplementation,
              ) ?? []
            ).map((name) => [name, 'object' satisfies StrictMockSchemaKind]),
            /* oxlint-enable typescript/no-unnecessary-condition */
          ),
        )
      : undefined,
  };
}

export function generateMSW(
  generatorVerbOptions: GeneratorVerbOptions,
  generatorOptions: GeneratorOptions,
): ClientMockGeneratorBuilder {
  const { pathRoute, override, mock } = generatorOptions;
  const { operationName, response } = generatorVerbOptions;

  const overrideBaseUrl =
    override.mock && 'baseUrl' in override.mock
      ? (override.mock as { baseUrl?: string }).baseUrl
      : undefined;
  const mockBaseUrl = mock && isMswMock(mock) ? mock.baseUrl : undefined;
  const route = getRouteMSW(pathRoute, overrideBaseUrl ?? mockBaseUrl);

  // Derive names from operationName (not operationId): splitByContentType keeps
  // one operationId across variants but suffixes operationName (e.g. *WithJson /
  // *WithFormData), and the client side already names functions from it. Using
  // operationId here would emit duplicate handler names and break tsc. See #3342.
  const handlerName = `get${pascal(operationName)}MockHandler`;
  const getResponseMockFunctionName = `get${pascal(operationName)}ResponseMock`;

  const splitMockImplementations: string[] = [];

  const baseDefinition = generateDefinition(
    '',
    route,
    getResponseMockFunctionName,
    handlerName,
    generatorVerbOptions,
    generatorOptions,
    response.definition.success,
    response.types.success[0]?.key ?? '200',
    response.imports,
    response.types.success,
    response.contentTypes,
    splitMockImplementations,
  );

  const mockImplementations = [baseDefinition.implementation.function];
  const handlerImplementations = [baseDefinition.implementation.handler];
  const imports = [...baseDefinition.imports];
  const strictMockSchemaTypeNames = new Set(
    baseDefinition.strictMockSchemaTypeNames,
  );
  const strictMockSchemaKinds: Record<string, StrictMockSchemaKind> = {
    ...baseDefinition.strictMockSchemaKinds,
  };

  if (
    generatorOptions.mock &&
    isObject(generatorOptions.mock) &&
    generatorOptions.mock.generateEachHttpStatus
  ) {
    for (const statusResponse of [
      ...response.types.success,
      ...response.types.errors,
    ]) {
      const definition = generateDefinition(
        statusResponse.key,
        route,
        getResponseMockFunctionName,
        handlerName,
        generatorVerbOptions,
        generatorOptions,
        statusResponse.value,
        statusResponse.key,
        response.imports,
        [statusResponse],
        [statusResponse.contentType],
        splitMockImplementations,
      );
      mockImplementations.push(definition.implementation.function);
      handlerImplementations.push(definition.implementation.handler);
      imports.push(...definition.imports);
      for (const name of definition.strictMockSchemaTypeNames ?? []) {
        strictMockSchemaTypeNames.add(name);
      }
      if (definition.strictMockSchemaKinds) {
        for (const [name, kind] of Object.entries(
          definition.strictMockSchemaKinds,
        )) {
          strictMockSchemaKinds[name] ??= kind;
        }
      }
    }
  }

  const aggregatedStrictNames = [...strictMockSchemaTypeNames];

  return {
    implementation: {
      function: mockImplementations.join('\n'),
      handlerName,
      handler: handlerImplementations.join('\n'),
    },
    imports: imports,
    strictMockSchemaTypeNames:
      aggregatedStrictNames.length > 0 ? aggregatedStrictNames : undefined,
    strictMockSchemaKinds: mergeStrictMockSchemaKinds(strictMockSchemaKinds),
  };
}
