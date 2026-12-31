import {
  camel,
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientGeneratorsBuilder,
  type ClientHeaderBuilder,
  emitResponseValidation,
  encodeDateRouteParameters,
  generateBodyOptions,
  generateFormDataAndUrlEncodedFunction,
  generateRequestDateSerializer,
  generateLockedRequestOptions,
  getGlobalTypeNames,
  qualifyTemplate,
  splitLockedRequestOptions,
  generateVerbImports,
  type GeneratorDependency,
  type GeneratorImport,
  getArrayResponseSchema,
  getArrayFormatParameters,
  getArrayQueryParamDelimiters,
  getDateFormats,
  getDeepObjectParameters,
  getDelimitedParameters,
  getFormObjectParameters,
  getFormObjectParametersDeclaration,
  getOperationTagKey,
  getFormObjectQueryImplementation,
  getJsonParameters,
  getJsonReplacerArgument,
  getQueryParamsEncoding,
  getRawBodyCheck,
  getExplodeParameters,
  getOperationParameters,
  getQueryDelimiter,
  isExplodeOnly,
  isFormDataContentType,
  getSchemaOutputTypeRef,
  getErrorResponseSchemas,
  getFormatTypeConfig,
  getSchemaValueRef,
  resolveErrorSchemaAlias,
  getStatusCodeType,
  getSchemaLibrary,
  getSchemaNamespaceImport,
  getStandardSchemaLibrary,
  getUniqueName,
  getZodNamespaceImportSource,
  resolveStandardSchema,
  hasSchemaImport,
  HTTP_STATUS_CODE_SHARED_TYPES,
  isPrimitiveResponseType,
  jsStringLiteralEscape,
  omitLockedRequestOptions,
  rewriteImportsForResponseValidation,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  type GeneratorMutator,
  GetterPropType,
  isObject,
  isDateTimeParam,
  isSchemaParameter,
  needsHttpStatusCodeTypes,
  type NormalizedOverrideOutput,
  type OpenApiParameterObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  OutputClient,
  OutputHttpClient,
  OutputMode,
  toObjectSchema,
  pascal,
  resolveRef,
  sanitize,
  type ClientFooterBuilder,
  type ClientTitleBuilder,
  stringify,
  toJsLiteral,
  toObjectString,
  getDateHeaderMembers,
} from '@orval/core';

import {
  getFactoryClosing,
  getFactoryOpening,
  hoistFactoryOperations,
  isFetchFactoryMode,
} from './http-client-injection-factory';
import { renameFetchLocals } from './local-names';
import { createMarker } from './markers';
import {
  getBodylessTextResponseCondition,
  getMixedBinaryJsonCondition,
  getIsDatesTransformEnabled,
  getMutatorErrorResponses,
  getMutatorSecurity,
  getNoContentSuccessStatuses,
  formatSseDataParseMode,
  getSseDataParseMode,
  getSseNoContentMatch,
  getSseYieldType,
  getParseTimeContentTypes,
  getResponseContentTypes,
  getBareMutatorDateTransform,
  getEnvelopeContentTypeArgument,
  getEnvelopeDataCondition,
  getEnvelopeDataTarget,
  getResponseDateDeserializer,
  getStreamEventValidation,
  getSuccessBodyCondition,
  getNdJsonBareType,
  getNdJsonEntryType,
  getNdJsonErrorBlobCondition,
  getNdJsonErrorDataCondition,
  getNdJsonMode,
  NDJSON_CONTENT_TYPE_REGEX,
  isNdJsonErrorTextEntry,
  isNdJsonStreamEntry,
  returnsOnlySuccess,
  isSuccessResponseEntry,
  splitNdJsonEntries,
  isContentTypeEventStream,
  isContentTypeJson,
  isContentTypeNdJson,
  isStreamingEventStream,
  parsesJsonBody,
  passesZodSchemaToMutator,
  resolveIncludeSchemaInArguments,
  validatesSuccessBody,
  withValidatedEventType,
  wrapSchemaWithDateDeserializer,
} from './response-helpers';
import {
  GET_HEADERS_HELPER,
  NDJSON_STREAM_HELPER,
  getSseResponseContractCheck,
  SSE_STREAM_HELPER,
} from './runtime';
import {
  generateFetchExtraFiles,
  generateSharedClient,
  generateSharedRequestFunction,
  getRequestBodyEncoding,
  isSharedRuntimeStyle,
} from './shared-runtime-style';
import {
  getRequestParameters,
  withPlainRequestFunctions,
} from './single-argument';

const FETCH_HEADERS_REFERENCE = `${createMarker('fetch-headers')} getHeaders(`;
const FETCH_SSE_REFERENCE = `${createMarker('fetch-sse')} createEventStream`;
const FETCH_NDJSON_REFERENCE = `${createMarker('fetch-ndjson')} toNdJsonStream`;
const JSON_REQUEST_HEADERS = "{ 'Content-Type': 'application/json' }";
// Carry only the operands of an eligible initializer until its module is
// assembled. Match a standalone marker line so JSDoc text is left intact.
const FETCH_JSON_OPTIONS_REFERENCE = '\0orval:fetch-json-options:';
const FETCH_JSON_OPTIONS_CANDIDATE = new RegExp(
  `\n([ \t]*)${FETCH_JSON_OPTIONS_REFERENCE}([A-Z]+):([01]):([$\\w]+)\0(?=\n)`,
  'g',
);

export {
  canStreamSuccess,
  getStreamFormat,
  isEventStreamResponse,
  isIterableStream,
} from './response-helpers';
export {
  generateFetchExtraFiles,
  generateSharedClient,
  isSharedRuntimeStyle,
  normalizeSharedRuntimeVerbOptions,
} from './shared-runtime-style';
export { withPlainRequestFunctions } from './single-argument';

const resolveSchemaRef = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: GeneratorOptions['context'],
) => {
  if (typeof schema === 'boolean') {
    return { schema: toObjectSchema(schema) };
  }
  const resolved = resolveRef(schema as OpenApiReferenceObject, context) as {
    schema: OpenApiSchemaObject;
  };
  return { schema: toObjectSchema(resolved.schema) };
};

const getFetchZodDependency = (
  override?: NormalizedOverrideOutput,
): GeneratorDependency => ({
  exports: [
    {
      name: 'z',
      alias: 'zod',
      values: true,
    },
  ],
  dependency: getZodNamespaceImportSource(override),
});

export const KY_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [{ name: 'ky', default: true, values: true }],
    dependency: 'ky',
  },
];

// Both types refer to ky inline, as the `tags-operations` modes write them to a
// helpers file that has no imports.

// `json` would replace the generated body, and `throwHttpErrors: false` would
// return an error response typed as a success. `Omit` would still accept a
// variable that has them.
const KY_REQUEST_OPTIONS = `type KyRequestOptions = import('ky').Options & { json?: never; throwHttpErrors?: never };\n\n`;

// Any error of ky: only an `HTTPError` is sure to have these members. Not a
// union, as an `HTTPError` has every member of a `TimeoutError`, so checking
// `isTimeoutError` first would rule out both.
const KY_REQUEST_ERROR = `type KyRequestError<T> = import('ky').KyError &
  Partial<Pick<import('ky').HTTPError<T>, 'data' | 'request' | 'response'>>;\n\n`;

const getKyTypes = (clientImplementation: string) =>
  `${clientImplementation.includes('KyRequestOptions') ? KY_REQUEST_OPTIONS : ''}${
    clientImplementation.includes('KyRequestError<') ? KY_REQUEST_ERROR : ''
  }`;

/** Returns the list of generator dependencies required by the fetch client (e.g. zod). */
export const getFetchDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator,
  _hasParamsSerializerOptions,
  _packageJson,
  httpClient,
  _hasTagsMutator,
  override,
) => [
  ...(!hasGlobalMutator && httpClient === OutputHttpClient.KY
    ? KY_DEPENDENCIES
    : []),
  getFetchZodDependency(override),
];

const getRequestOptionsType = (
  mutator?: GeneratorMutator,
  lockedRequestOptions?: Record<string, unknown>,
  usesKy = false,
) => {
  if (!mutator || !mutator.hasSecondArg) {
    return omitLockedRequestOptions(
      usesKy ? 'KyRequestOptions' : 'RequestInit',
      lockedRequestOptions,
    );
  }

  return omitLockedRequestOptions(
    mutator.isHook
      ? `Parameters<ReturnType<typeof ${mutator.name}>>[1]`
      : `Parameters<typeof ${mutator.name}>[1]`,
    lockedRequestOptions,
  );
};

/**
 * Generates the URL helper function and the fetch request function for a single
 * OpenAPI operation. Handles query-param serialization (explode, arrayFormat,
 * paramsSerializer), request body encoding, response parsing, and optional
 * runtime Zod validation. For the clients that call the function themselves, so
 * it always takes separate arguments.
 */
export const generateRequestFunction = (
  declaredVerbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
  requestFunctionOptions: RequestFunctionOptions = {},
) => {
  const verbOptions = withPlainRequestFunctions(declaredVerbOptions);
  if (isSharedRuntimeStyle(options.context.output)) {
    return generateSharedRequestFunction(verbOptions, options);
  }
  const { responseTypes, implementation } = generateRequestFunctionParts(
    verbOptions,
    options,
    requestFunctionOptions,
  );
  return responseTypes + implementation;
};

interface RequestFunctionOptions {
  /**
   * With `requestOptions: false`, still accept `options?: { signal }` so a
   * caller such as a TanStack Query `queryFn` can pass its `AbortSignal`.
   */
  signalOnlyOptions?: boolean;
  /** The client header will provide the helper for the assembled module. */
  hoistHeadersHelper?: boolean;
}

/**
 * Like `generateRequestFunction`, but keeps the exported response types apart
 * from the functions so factory mode can emit them outside the closure.
 */
const generateRequestFunctionParts = (
  {
    queryParams,
    headers,
    operationName,
    typeName,
    response: declaredResponse,
    mutator,
    body: specBody,
    props: specProps,
    verb,
    fetchReviver,
    formData,
    formUrlEncoded,
    override,
    doc,
    paramsSerializer,
    params: specParams,
    originalOperation,
  }: GeneratorVerbOptions,
  { route: specRoute, context, pathRoute }: GeneratorOptions,
  {
    signalOnlyOptions = false,
    hoistHeadersHelper = false,
  }: RequestFunctionOptions = {},
) => {
  const streamEventValidation = getStreamEventValidation(
    { response: declaredResponse, mutator, override },
    context,
  );
  // Validated events are typed as the schema's output.
  const response = withValidatedEventType(
    declaredResponse,
    streamEventValidation,
  );
  const isEventStream = isStreamingEventStream(
    { response, mutator, override },
    context,
  );
  const isKyHttpClient = context.output.httpClient === OutputHttpClient.KY;
  // A mutator issues the request itself, usually with the user's ky instance.
  const usesKy = isKyHttpClient && !mutator;
  const specNames = { body: specBody, params: specParams, props: specProps };
  // A mutator issues the request itself, so the function declares no locals.
  const {
    body,
    params,
    props,
    route: renamedRoute,
  } = mutator && !isEventStream
    ? { ...specNames, route: specRoute }
    : renameFetchLocals(specNames, specRoute, usesKy);
  const route = encodeDateRouteParameters(renamedRoute, params, context);

  const isRequestOptions = override.requestOptions !== false;
  const isSignalOnlyOptions = !isRequestOptions && signalOnlyOptions;
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;
  const isFactoryMode = isFetchFactoryMode(context.output);
  if (usesKy && isEventStream) {
    throw new Error(
      `\`httpClient: 'ky'\` does not support the event stream of \`${operationName}\`. Set a mutator for this operation that calls ky with \`throwHttpErrors: false\` and returns the raw \`Response\` (see https://orval.dev/docs/guides/stream-sse#custom-mutator), or exclude it with \`input.filters\`.`,
    );
  }

  const getUrlFnName = camel(`get-${operationName}-url`);
  const getUrlFnProps = toObjectString(
    props.filter(
      (prop) =>
        prop.type === GetterPropType.PARAM ||
        prop.type === GetterPropType.NAMED_PATH_PARAMS ||
        prop.type === GetterPropType.QUERY_PARAM,
    ),
    'implementation',
  );

  const arrayFormat = override.fetch.arrayFormat;
  const parameterObjects = getOperationParameters({ pathRoute, verb }, context);
  const dateHeaderMembers = getDateHeaderMembers(parameterObjects, context);
  const headersExpression =
    dateHeaderMembers.length > 0
      ? `headers && { ${['...headers', ...dateHeaderMembers].join(', ')} }`
      : 'headers';
  const explodeParameters = getExplodeParameters(
    parameterObjects,
    context,
    arrayFormat,
  );
  const arrayFormatParameters = getArrayFormatParameters(
    parameterObjects,
    context,
    arrayFormat,
  );
  const deepObjectParameters = getDeepObjectParameters(parameterObjects);
  // An array param composed with a non-array member (`oneOf: [string, array]`)
  // can still hold a scalar, which only the plain fallback writes.
  const isExplodeParametersOnly =
    isExplodeOnly(
      parameterObjects,
      explodeParameters,
      arrayFormatParameters,
      deepObjectParameters,
    ) &&
    [...explodeParameters, ...arrayFormatParameters].every(
      (parameter) =>
        resolveSchemaRef(parameter.schema, context).schema.type === 'array',
    );

  const explodeParametersNames = explodeParameters.map(
    (parameter) => parameter.name,
  );
  const arrayFormatParametersNames = arrayFormatParameters.map(
    (parameter) => parameter.name,
  );

  // Valibot and Effect schemas type parameters as their wire strings: only the
  // schema turns them into `Date`, and it validates responses, not parameters.
  const paramsHoldDates =
    !!context.output.override.useDates &&
    !getStandardSchemaLibrary(context.output);
  // A `date` with its own `encode` is left to `getQueryParamsEncoding`.
  const paramsHoldDays =
    paramsHoldDates &&
    !getFormatTypeConfig('date', context.output.override)?.encode;
  const hasDateTimeParams = (group: OpenApiParameterObject[]) =>
    paramsHoldDates &&
    group.some((parameter) => isDateTimeParam(parameter, context));

  // Whether every date format the schema can hold is `date`.
  const isDateOnly = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject,
    items = false,
  ) => {
    const formats = getDateFormats(schema, context, { items });
    return formats.size === 1 && formats.has('date');
  };
  const dateOnlyParameterNames = paramsHoldDays
    ? parameterObjects
        .filter(
          (parameter) =>
            parameter.in === 'query' &&
            isSchemaParameter(parameter) &&
            isDateOnly(parameter.schema, true),
        )
        .map((parameter) => parameter.name)
    : [];

  // The generated expression that stringifies one value that may be a `Date`.
  // `isDay` is the generated condition for sending it as `YYYY-MM-DD`, given
  // when some of the values are sent that way.
  const stringifyDate = (name: string, hasDates: boolean, isDay?: string) =>
    // An invalid `Date` throws from `toISOString()`, day or date-time.
    isDay
      ? `${name} instanceof Date ? (${isDay} ? ${name}.toISOString().slice(0, 10) : ${name}.toISOString()) : String(${name})`
      : `${hasDates ? `${name} instanceof Date ? ${name}.toISOString() : ` : ''}String(${name})`;

  // The generated expression that stringifies one query value or array item.
  const stringifyItem = (name: string, group: OpenApiParameterObject[]) =>
    `${name} === null ? 'null' : ${stringifyDate(
      name,
      hasDateTimeParams(group),
      group.some((parameter) => dateOnlyParameterNames.includes(parameter.name))
        ? `${JSON.stringify(dateOnlyParameterNames)}.includes(key)`
        : undefined,
    )}`;

  // `pipeDelimited` / `spaceDelimited` arrays join their percent-encoded items
  // with `%7C` / `%20`. They bypass `URLSearchParams`, which would write the
  // space as `+`.
  const delimitedParameters = getDelimitedParameters(parameterObjects, context);
  const delimitedParametersEntries = delimitedParameters.map((parameter) => [
    parameter.name,
    getQueryDelimiter(parameter.style),
  ]);

  // Joining an empty array would write the key with an empty value.
  // The checks below do not see that `type: ['array', 'null']` is an array.
  const parametersWithoutNull = parameterObjects.map((parameter) => {
    if (!isSchemaParameter(parameter)) return parameter;
    const schema = toObjectSchema(
      resolveRef<OpenApiSchemaObject>(
        parameter.schema as OpenApiReferenceObject,
        context,
      ).schema,
    );
    return Array.isArray(schema.type) && schema.type.includes('array')
      ? { ...parameter, schema: { ...schema, type: 'array' as const } }
      : parameter;
  });
  const emptyArrayImplementation =
    getArrayQueryParamDelimiters(parametersWithoutNull, context).length > 0 ||
    (arrayFormat === 'comma' &&
      getArrayFormatParameters(parametersWithoutNull, context, arrayFormat)
        .length > 0)
      ? `if (Array.isArray(value) && value.length === 0) {
      return;
    }
      `
      : '';

  const delimitedArrayImplementation =
    delimitedParameters.length > 0
      ? `if (Array.isArray(value) && delimitedParameters.has(key)) {
      delimitedEntries.push(encodeURIComponent(key) + '=' + value.map((v) => encodeURIComponent(${stringifyItem('v', delimitedParameters)})).join(delimitedParameters.get(key)));
      return;
    }
      `
      : '';

  const explodeArrayImplementation =
    explodeParameters.length > 0
      ? `const explodeParameters = ${JSON.stringify(explodeParametersNames)};

    if (Array.isArray(value) && explodeParameters.includes(key)) {
      value.forEach((v) => {
        normalizedParams.append(key, ${stringifyItem('v', explodeParameters)});
      });
      return;
    }
      `
      : '';

  const arrayFormatImplementation =
    arrayFormatParameters.length > 0
      ? `const arrayFormatParameters = ${JSON.stringify(arrayFormatParametersNames)};

    if (Array.isArray(value) && arrayFormatParameters.includes(key)) {
      ${
        arrayFormat === 'repeat'
          ? `value.forEach((v) => { normalizedParams.append(key, ${stringifyItem('v', arrayFormatParameters)}); });`
          : arrayFormat === 'brackets'
            ? `value.forEach((v) => { normalizedParams.append(key + '[]', ${stringifyItem('v', arrayFormatParameters)}); });`
            : `normalizedParams.append(key, value.map((v) => ${stringifyItem('v', arrayFormatParameters)}).join(','));`
      }
      return;
    }
      `
      : '';

  const deepObjectParameterNames = deepObjectParameters.map(
    (parameter) => parameter.name,
  );

  const deepObjectProperties = paramsHoldDates
    ? deepObjectParameters.map((parameter) => {
        const { schema } = resolveSchemaRef(parameter.schema, context);
        return {
          name: parameter.name,
          properties: Object.entries(schema.properties ?? {}),
        };
      })
    : [];
  const hasDeepObjectDateParams = deepObjectProperties.some(({ properties }) =>
    properties.some(
      ([, property]) =>
        resolveSchemaRef(property, context).schema.format === 'date-time',
    ),
  );
  const dateOnlyProperties = paramsHoldDays
    ? deepObjectProperties.flatMap(({ name, properties }) => {
        const dateOnly = properties
          .filter(([, property]) => isDateOnly(property))
          .map(([property]) => property);
        return dateOnly.length > 0 ? [[name, dateOnly]] : [];
      })
    : [];
  const dateOnlyPropertiesDeclaration =
    dateOnlyProperties.length > 0
      ? `    const dateOnlyProperties = new Map<string, string[]>(${JSON.stringify(dateOnlyProperties)});\n`
      : '';
  const deepObjectValue = stringifyDate(
    'subValue',
    hasDeepObjectDateParams,
    dateOnlyProperties.length > 0
      ? 'dateOnlyProperties.get(key)?.includes(subKey)'
      : undefined,
  );

  const deepObjectImplementation =
    deepObjectParameters.length > 0
      ? `const deepObjectParameters = ${JSON.stringify(deepObjectParameterNames)};
${dateOnlyPropertiesDeclaration}
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && deepObjectParameters.includes(key)) {
      Object.entries(value).forEach(([subKey, subValue]) => {
        if (subValue !== undefined) {
          deepObjectEntries.push(encodeURIComponent(key) + '[' + encodeURIComponent(subKey) + ']=' + (subValue === null ? 'null' : encodeURIComponent(${deepObjectValue})));
        }
      });
      return;
    }
      `
      : '';

  const { useBigInt } = context.output.override;
  const jsonReplacer = getJsonReplacerArgument(useBigInt);

  const jsonParameterNames = getJsonParameters(parameterObjects).map(
    (parameter) => parameter.name,
  );
  const jsonImplementation =
    jsonParameterNames.length > 0
      ? `const jsonParameters = ${JSON.stringify(jsonParameterNames)};

    if (typeof value === 'object' && jsonParameters.includes(key)) {
      normalizedParams.append(key, JSON.stringify(value${jsonReplacer}));
      return;
    }
      `
      : '';

  // A custom `paramsSerializer` owns the whole query string.
  const formObjectParameters = paramsSerializer
    ? []
    : getFormObjectParameters(
        queryParams,
        parameterObjects,
        context,
        operationName,
      );
  const formObjectImplementation =
    formObjectParameters.length > 0
      ? getFormObjectQueryImplementation(useBigInt)
      : '';

  const paramsEncoding = paramsSerializer
    ? undefined
    : getQueryParamsEncoding(queryParams, 'params');

  const normalParamsImplementation = `if (value !== undefined) {
      normalizedParams.append(key, ${stringifyItem('value', parameterObjects)})
    }`;

  const encodedEntries = [
    ...(delimitedParameters.length > 0 ? ['delimitedEntries'] : []),
    ...(deepObjectParameters.length > 0 ? ['deepObjectEntries'] : []),
  ];

  const getUrlExportKeyword = isFactoryMode ? 'const' : 'export const';
  const getUrlFnImplementation = paramsSerializer
    ? `${getUrlExportKeyword} ${getUrlFnName} = (${getUrlFnProps}) => {\n${
        queryParams
          ? `  const stringifiedParams = ${paramsSerializer.name}(params);`
          : ''
      }

  ${
    queryParams
      ? `return stringifiedParams.length > 0 ? \`${route}?\${stringifiedParams}\` : \`${route}\``
      : `return \`${route}\``
  }
}\n`
    : `${getUrlExportKeyword} ${getUrlFnName} = (${getUrlFnProps}) => {\n${
        queryParams
          ? `${paramsEncoding ? `${paramsEncoding}\n` : ''}  const normalizedParams = new URLSearchParams();
${delimitedParameters.length > 0 ? `  const delimitedParameters = new Map<string, string>(${JSON.stringify(delimitedParametersEntries)});\n  const delimitedEntries: string[] = [];\n` : ''}${deepObjectParameters.length > 0 ? '  const deepObjectEntries: string[] = [];\n' : ''}${getFormObjectParametersDeclaration(formObjectParameters, '  ')}
  Object.entries(${paramsEncoding ? 'encodedParams' : 'params || {}'}).forEach(([key, value]) => {
    ${jsonImplementation}${emptyArrayImplementation}${delimitedArrayImplementation}${explodeArrayImplementation}${arrayFormatImplementation}${deepObjectImplementation}${formObjectImplementation}
    ${isExplodeParametersOnly ? '' : normalParamsImplementation}
  });`
          : ''
      }

  ${queryParams ? (encodedEntries.length > 0 ? `const stringifiedParams = [normalizedParams.toString(), ${encodedEntries.map((entries) => `${entries}.join('&')`).join(', ')}].filter(Boolean).join('&');` : `const stringifiedParams = normalizedParams.toString();`) : ``}

  ${
    queryParams
      ? `return stringifiedParams.length > 0 ? \`${route}?\${stringifiedParams}\` : \`${route}\``
      : `return \`${route}\``
  }
}\n`;

  const ndJsonMode = getNdJsonMode(response);
  const isNdJson = ndJsonMode === 'stream';
  const ndJsonEntryType = getNdJsonEntryType({ response, mutator });
  const blobJsonCondition =
    isNdJson || isEventStream
      ? undefined
      : getMixedBinaryJsonCondition({ override, response });
  const isBlob = isEventStream
    ? false
    : response.isBlob || blobJsonCondition !== undefined;

  const isDatesTransformEnabled = getIsDatesTransformEnabled(override, context);
  const dateDeserializer = getResponseDateDeserializer(
    { operationName, response: declaredResponse, mutator, override },
    context,
  );
  const successStatusCondition = dateDeserializer
    ? getSuccessBodyCondition(response, 'res.status')
    : undefined;
  const requestSerializer = isDatesTransformEnabled
    ? generateRequestDateSerializer({ operationName, body, context })
    : undefined;
  // Error responses are returned rather than thrown by default, so the parsed
  // body is converted only when the status is a declared success one.
  // `body` guards the `{}` fallback of an empty response, and the JSON check
  // skips a non-JSON body under mixed content types.
  //
  // The core deserializer both mutates in place and returns the value, and the
  // result is assigned back rather than discarded: a response whose root is
  // itself a date has no property, index or key to write `new Date(...)`
  // through, so the conversion escapes the deserializer only via its return
  // value. Discarding it handed the caller the raw string typed `Date`, which
  // still compiles. This mirrors the axios client's
  // `res.data = deserialize…(res.data)`.
  const convertParsedBody = (
    expression: string,
    {
      checkContentType,
      bodyVariable = 'body',
    }: { checkContentType: boolean; bodyVariable?: string },
  ) =>
    dateDeserializer
      ? `
  if (${bodyVariable} && ${checkContentType ? "contentType.includes('json') && " : ''}(${successStatusCondition})) {
    ${expression} = ${dateDeserializer.name}(${expression} as ${response.definition.success}${dateDeserializer.takesContentType ? ", res.headers?.get?.('content-type')" : ''});
  }`
      : '';

  // Reassigning the converted body needs a mutable binding, but only when a
  // deserializer is actually emitted — otherwise the `useDatesTransform`-off
  // output would change.
  const parsedBodyBinding = dateDeserializer ? 'let' : 'const';

  const errorContentTypes = getResponseContentTypes(response.types.errors);

  // Resolve parsing strategy at generation time based on spec-declared content types.
  // Only emit a runtime Content-Type check when responses have mixed types.
  //
  // The same parse block handles both 2xx and error status codes when
  // `forceSuccessResponse` is false, so its strategy must cover error content
  // types too (otherwise e.g. 200 application/json + 429 text/plain still
  // JSON.parses text).
  const parseTimeContentTypes = getParseTimeContentTypes({
    override,
    response,
  });
  const successHasJson = parseTimeContentTypes.some((ct) =>
    isContentTypeJson(ct),
  );
  const successHasNonJson = parseTimeContentTypes.some(
    (ct) => !isContentTypeJson(ct),
  );
  const hasMixedSuccessContentTypes = successHasJson && successHasNonJson;
  // No declared content types → fall back to JSON (preserve original behaviour)
  const successAlwaysJson =
    parseTimeContentTypes.length === 0 ||
    (successHasJson && !successHasNonJson);

  const errorHasJson = errorContentTypes.some((ct) => isContentTypeJson(ct));
  const errorHasNonJson = errorContentTypes.some(
    (ct) => !isContentTypeJson(ct),
  );
  const hasMixedErrorContentTypes = errorHasJson && errorHasNonJson;
  const errorAlwaysJson =
    errorContentTypes.length === 0 || (errorHasJson && !errorHasNonJson);
  const getYieldType = (dataType: string, status?: string) =>
    getSseYieldType(dataType, { response, override }, context, status);
  const sseBareResultType = (() => {
    if (!isEventStream) return '';
    const streamItemTypes = [
      ...new Set(
        response.types.success
          .filter(({ contentType }) => isContentTypeEventStream(contentType))
          .map(({ value }) => value || 'unknown'),
      ),
    ];
    const nonStreamTypes = [
      ...new Set(
        response.types.success
          .filter(({ contentType }) => !isContentTypeEventStream(contentType))
          .map(({ value }) => value || 'unknown'),
      ),
    ];
    const parts = [
      ...(streamItemTypes.length > 0
        ? [`AsyncIterable<${getYieldType(streamItemTypes.join(' | '))}>`]
        : []),
      ...nonStreamTypes,
    ];
    return parts.length > 0
      ? parts.join(' | ')
      : `AsyncIterable<${getYieldType(response.definition.success || 'unknown')}>`;
  })();
  const responseTypeName = fetchResponseTypeName(
    override.fetch.includeHttpResponseReturnType,
    isEventStream
      ? sseBareResultType
      : ndJsonMode
        ? getNdJsonBareType({ response, mutator })
        : response.definition.success,
    typeName,
  );

  const errorAlias = resolveErrorSchemaAlias(context);
  const toValueRef = (name: string) => getSchemaValueRef(name, errorAlias);
  const responseType = response.definition.success;
  const isVoidResponse = responseType === 'void';

  const isPrimitiveType = isPrimitiveResponseType(responseType);
  // A validated array response is parsed through its element schema. An inline
  // `type: array` resolves to the definition `Item[]`, which is not an import
  // name at all, so the exact-name check alone silently skips validation while
  // a `$ref` to a named array component validates normally (#4106).
  const responseArraySchema = getArrayResponseSchema(
    response.imports,
    responseType,
    toValueRef,
    context.output,
  );
  const hasSchema =
    hasSchemaImport(response.imports, responseType) ||
    responseArraySchema !== undefined;

  // TypeScript schemas are types, which have no `parse` to call.
  const isValidateResponse =
    override.fetch.runtimeValidation.enabled &&
    getSchemaLibrary(context.output) !== undefined &&
    !isPrimitiveType &&
    hasSchema &&
    !isNdJson &&
    !isEventStream;
  // The generated parse returns the schema's zod output type, so the declared
  // response type must reference the `XOutput` alias. A custom mutator issues
  // the request itself — the generated parse never runs there — so its
  // declared types keep the schema (input) name. So does a success response
  // without a JSON content type, which is returned as the raw text.
  const useValidatedOutputType =
    isValidateResponse &&
    validatesSuccessBody({ override, response }) &&
    !mutator;

  // Error bodies parsed by `runtimeValidation.errorResponses`, keyed by status.
  const errorResponseSchemas = getValidatedErrorResponses(
    { response, mutator, override },
    context,
    isValidateResponse,
  );
  const validatedErrorSchema = new Map(
    errorResponseSchemas.map(({ status, name }) => [String(status), name]),
  );

  const allResponses = splitNdJsonEntries([
    ...response.types.success,
    ...response.types.errors,
  ]);
  if (allResponses.length === 0) {
    allResponses.push({
      contentType: '',
      hasReadonlyProps: false,
      imports: [],
      isEnum: false,
      isRef: false,
      key: 'default',
      schemas: [],
      type: 'unknown',
      value: 'unknown',
      dependencies: [],
    });
  }
  const responseKeys = allResponses.map(({ key }) => key);
  const nonDefaultStatuses = allResponses
    .filter((r) => r.key !== 'default')
    .map((r) => getStatusCodeType(r.key, responseKeys));
  const uniqueNonDefaultStatuses = [...new Set(nonDefaultStatuses)];
  const readonly = override.useReadonly ? 'readonly ' : '';
  const responseDataTypes = allResponses
    .map((r) =>
      allResponses.filter((r2) => r2.key === r.key).length > 1
        ? { ...r, suffix: pascal(r.contentType) }
        : r,
    )
    .map((r) => {
      const name = `${responseTypeName}${pascal(r.key)}${'suffix' in r ? r.suffix : ''}`;
      const isSuccessEntry = response.types.success.some(
        (s) => s.key === r.key,
      );
      const rawDataType = r.value || 'unknown';
      // An empty contentType falls back to JSON parsing at runtime, so it is
      // validated too (matching `successAlwaysJson`).
      const dataType =
        useValidatedOutputType &&
        isSuccessEntry &&
        rawDataType === responseType &&
        !isContentTypeNdJson(r.contentType) &&
        parsesJsonBody(getResponseContentTypes([r]))
          ? (responseArraySchema?.outputTypeRef ??
            getSchemaOutputTypeRef(responseType))
          : !isSuccessEntry &&
              validatedErrorSchema.get(r.key) === rawDataType &&
              (r.contentType === '' || isContentTypeJson(r.contentType))
            ? getSchemaOutputTypeRef(rawDataType)
            : rawDataType;

      const statusType =
        r.key === 'default'
          ? uniqueNonDefaultStatuses.length > 0
            ? `Exclude<HTTPStatusCodes, ${uniqueNonDefaultStatuses.join(' | ')}>`
            : 'number'
          : getStatusCodeType(r.key, responseKeys);
      const errorTextType =
        !isEventStream && isNdJsonErrorTextEntry({ response, mutator }, r)
          ? ` | {
  ${readonly}data: string
  ${readonly}status: ${statusType}
}`
          : '';

      return {
        name,
        success: isSuccessEntry,
        value: `export type ${name} = {
  ${readonly}${
    !isEventStream && isNdJsonStreamEntry({ response, mutator }, r)
      ? `stream: TypedResponse<${dataType}>${ndJsonEntryType && isSuccessResponseEntry(response, r) ? ` & AsyncIterable<${dataType}>` : ''}`
      : isEventStream &&
          isSuccessEntry &&
          isContentTypeEventStream(r.contentType)
        ? `stream: AsyncIterable<${getYieldType(dataType, r.key)}>`
        : `data: ${!isEventStream && isContentTypeNdJson(r.contentType) ? 'string' : dataType}`
  }
  ${readonly}status: ${statusType}
}${errorTextType}`,
      };
    });

  const successName = `${responseTypeName}Success`;
  const errorName = `${responseTypeName}Error`;
  const hasSuccess = responseDataTypes.some((r) => r.success);
  const hasError = responseDataTypes.some((r) => !r.success);

  const { promise, record } = getGlobalTypeNames(context);
  const responseHeadersType = override.fetch.serializeResponseHeaders
    ? override.useReadonly
      ? `globalThis.Readonly<${record}<string, string>>`
      : `${record}<string, string>`
    : 'Headers';
  const responseTypeImplementation = override.fetch
    .includeHttpResponseReturnType
    ? `${responseDataTypes.map((r) => r.value).join('\n\n')}

${
  hasSuccess
    ? `export type ${successName} = (${responseDataTypes
        .filter((r) => r.success)
        .map((r) => r.name)
        .join(' | ')}) & {
  ${readonly}headers: ${responseHeadersType};
}`
    : ''
};
${
  hasError
    ? `export type ${errorName} = (${responseDataTypes
        .filter((r) => !r.success)
        .map((r) => r.name)
        .join(' | ')}) & {
  ${readonly}headers: ${responseHeadersType};
}`
    : ''
};

${override.fetch.forceSuccessResponse && hasSuccess ? '' : `export type ${responseTypeName} = (${hasError && hasSuccess ? `${successName} | ${errorName}` : hasSuccess ? successName : errorName})\n\n`}`
    : '';

  const getUrlFnProperties = props
    .filter(
      (prop) =>
        prop.type === GetterPropType.PARAM ||
        prop.type === GetterPropType.QUERY_PARAM ||
        prop.type === GetterPropType.NAMED_PATH_PARAMS,
    )
    .map((param) => {
      return param.type === GetterPropType.NAMED_PATH_PARAMS
        ? param.destructured
        : param.name;
    })
    .join(',');

  const useRuntimeFetcher = override.fetch.useRuntimeFetcher;
  const lockedRequestOptions = isRequestOptions
    ? override.lockedRequestOptions
    : undefined;
  const lockedFetchOptions = generateLockedRequestOptions(lockedRequestOptions);
  const lockedFetchHeaders =
    splitLockedRequestOptions(lockedRequestOptions).headers;
  const fetchFnParam =
    useRuntimeFetcher && isRequestOptions && !mutator && !isFactoryMode
      ? ', fetchFn?: typeof globalThis.fetch'
      : '';
  const optionsParam = isRequestOptions
    ? isEventStream
      ? `options?: ${getRequestOptionsType(mutator, lockedRequestOptions)} & { retryDelay?: number; maxRetryDelay?: number; reconnect?: boolean; retryInitial?: boolean; shouldRetry?: (response: Response, attempt: number) => boolean; onRetry?: (error: unknown, attempt: number) => void; onOpen?: (response: Response) => void; onDisconnect?: (error?: unknown) => void }`
      : `options?: ${getRequestOptionsType(mutator, lockedRequestOptions, usesKy)}`
    : isSignalOnlyOptions
      ? "options?: Pick<RequestInit, 'signal'>"
      : '';
  const requestParameters = getRequestParameters(
    { override, typeName },
    { specProps, props, params },
    context,
  );
  const args = `${requestParameters.implementation} ${optionsParam}${fetchFnParam}`;
  const innerType = returnsOnlySuccess({ response, override })
    ? successName
    : useValidatedOutputType && !override.fetch.includeHttpResponseReturnType
      ? (responseArraySchema?.outputTypeRef ??
        getSchemaOutputTypeRef(responseType))
      : responseTypeName;
  const returnType = mutator?.inferred ? innerType : `${promise}<${innerType}>`;

  const fetchMethodOption = `method: '${verb.toUpperCase()}'`;
  const overrideHeaders =
    isObject(override.requestOptions) && override.requestOptions.headers
      ? Object.entries(override.requestOptions.headers).map(
          ([key, value]) => `'${key}': \`${value}\``,
        )
      : [];

  const defaultContentType =
    body.contentType && !isFormDataContentType(body.contentType)
      ? body.isOptional
        ? `...(${body.implementation} === undefined ? {} : { 'Content-Type': '${jsStringLiteralEscape(body.contentType)}' })`
        : `'Content-Type': '${jsStringLiteralEscape(body.contentType)}'`
      : undefined;
  const defaultHeaders = [
    ...(defaultContentType ? [defaultContentType] : []),
    ...(isNdJson && response.contentTypes.length === 1
      ? [`Accept: '${jsStringLiteralEscape(response.contentTypes[0])}'`]
      : isEventStream
        ? [
            `Accept: '${jsStringLiteralEscape(
              response.types.success.find(({ contentType }) =>
                isContentTypeEventStream(contentType),
              )?.contentType ?? 'text/event-stream',
            )}'`,
          ]
        : []),
  ];
  const { nonBlobBody } = body;
  const headerSources = [
    ...(defaultHeaders.length > 0 ? [`{ ${defaultHeaders.join(',')} }`] : []),
    // A `Blob` brings its own type
    ...(nonBlobBody?.contentType
      ? [
          `${
            body.isOptional
              ? `(${body.implementation} === undefined || ${getRawBodyCheck(body.implementation, nonBlobBody, context)})`
              : getRawBodyCheck(body.implementation, nonBlobBody, context)
          } ? {} : { 'Content-Type': '${jsStringLiteralEscape(nonBlobBody.contentType)}' }`,
        ]
      : []),
    ...(overrideHeaders.length > 0 ? [`{ ${overrideHeaders.join(',')} }`] : []),
    ...(headers ? [headersExpression] : []),
  ];

  const isFormBody =
    (isFormData && body.formData) || (isFormUrlEncoded && body.formUrlEncoded);
  const isOptionalFormBody = isFormBody && body.isOptional;
  let globalFetchOptions;
  if (isObject(override.requestOptions)) {
    const globalFetchOptionsObject = { ...override.requestOptions };
    if (isOptionalFormBody) {
      delete globalFetchOptionsObject.body;
    }
    if (headerSources.length > 0 && override.requestOptions.headers) {
      delete globalFetchOptionsObject.headers;
    }
    // Locked keys win over static ones, and a repeated key is a type error.
    for (const key of Object.keys(
      splitLockedRequestOptions(override.lockedRequestOptions).rest,
    )) {
      delete globalFetchOptionsObject[key];
    }
    globalFetchOptions = stringify(globalFetchOptionsObject)
      ?.slice(1, -1)
      .trim();
  } else {
    globalFetchOptions = '';
  }
  const sseReservedNames = new Set(
    // The mutator, and a hook mutator's fetcher named in its path, are
    // reserved so no SSE local shadows or calls itself in their place.
    `${args} ${getUrlFnName} ${formData?.name} ${formUrlEncoded?.name} ${fetchReviver?.name} ${dateDeserializer?.name} ${mutator?.name} ${mutator?.path}`.match(
      /\b(?:_sseUrl|_sseRetryDelay|_sseMaxRetryDelay|_sseReconnect|_sseRetryInitial|_sseShouldRetry|_sseOnRetry|_sseOnOpen|_sseOnDisconnect|_sseRetryOptions|_sseFetchOptions|_sseFetch|_sseResponse|_sseInit|_sseStream|createEventStream)\d*\b/g,
    ),
  );
  const sseUrlName = getUniqueName('_sseUrl', sseReservedNames);
  const sseRetryDelayName = getUniqueName('_sseRetryDelay', sseReservedNames);
  const sseMaxRetryDelayName = getUniqueName(
    '_sseMaxRetryDelay',
    sseReservedNames,
  );
  const sseReconnectName = getUniqueName('_sseReconnect', sseReservedNames);
  const sseRetryInitialName = getUniqueName(
    '_sseRetryInitial',
    sseReservedNames,
  );
  const sseShouldRetryName = getUniqueName('_sseShouldRetry', sseReservedNames);
  const sseOnRetryName = getUniqueName('_sseOnRetry', sseReservedNames);
  const sseOnOpenName = getUniqueName('_sseOnOpen', sseReservedNames);
  const sseOnDisconnectName = getUniqueName(
    '_sseOnDisconnect',
    sseReservedNames,
  );
  const sseRetryOptionsName = getUniqueName(
    '_sseRetryOptions',
    sseReservedNames,
  );
  const sseFetchOptionsName = getUniqueName(
    '_sseFetchOptions',
    sseReservedNames,
  );
  const sseStreamName = getUniqueName('_sseStream', sseReservedNames);
  const sseFetchName = getUniqueName('_sseFetch', sseReservedNames);
  const sseResponseName = getUniqueName('_sseResponse', sseReservedNames);
  const sseInitName = getUniqueName('_sseInit', sseReservedNames);
  const sseOptionsVar =
    isEventStream && isRequestOptions ? sseFetchOptionsName : 'options';
  const usesHeadersHelper =
    (headerSources.length > 0 &&
      (isRequestOptions || headerSources.length > 1 || Boolean(headers))) ||
    Boolean(lockedFetchHeaders);
  const headersCall = hoistHeadersHelper
    ? FETCH_HEADERS_REFERENCE
    : 'getHeaders(';
  const inlineHeadersHelper =
    usesHeadersHelper && !hoistHeadersHelper
      ? qualifyTemplate(GET_HEADERS_HELPER, context)
      : '';
  const localSseHelperName = getUniqueName(
    'createEventStream',
    sseReservedNames,
  );
  const sseCall = hoistHeadersHelper ? FETCH_SSE_REFERENCE : localSseHelperName;
  const inlineSseHelper =
    isEventStream && !hoistHeadersHelper
      ? localSseHelperName === 'createEventStream'
        ? qualifyTemplate(SSE_STREAM_HELPER, context)
        : qualifyTemplate(SSE_STREAM_HELPER, context).replace(
            'const createEventStream =',
            `const ${localSseHelperName} =`,
          )
      : '';
  const localNdJsonHelperName = getUniqueName(
    'toNdJsonStream',
    new Set(
      `${args} ${getUrlFnName} ${formData?.name} ${formUrlEncoded?.name} ${fetchReviver?.name}`.match(
        /\btoNdJsonStream\d*\b/g,
      ),
    ),
  );
  const ndJsonCall = hoistHeadersHelper
    ? FETCH_NDJSON_REFERENCE
    : localNdJsonHelperName;
  const inlineNdJsonHelper =
    ndJsonEntryType && !hoistHeadersHelper
      ? qualifyTemplate(NDJSON_STREAM_HELPER, context).replace(
          'const toNdJsonStream',
          `const ${localNdJsonHelperName}`,
        )
      : '';
  const fetchHeadersOption = usesHeadersHelper
    ? `headers: ${headersCall}${[
        ...headerSources,
        ...(isRequestOptions
          ? [
              // ky's options, which a mutator may take too, also allow readonly
              // entries: the helper handles them, but its type does not.
              `${sseOptionsVar}?.headers${isKyHttpClient ? " as RequestInit['headers']" : ''}`,
            ]
          : []),
        ...(lockedFetchHeaders ? [lockedFetchHeaders] : []),
      ].join(', ')})`
    : headerSources.length > 0
      ? `headers: ${headerSources[0]}`
      : '';
  const requestBodyParams = generateBodyOptions(
    requestSerializer
      ? {
          ...body,
          implementation: `${requestSerializer.name}(${body.implementation})`,
        }
      : body,
    isFormData,
    isFormUrlEncoded,
  );
  const bodyEncoding =
    isFormBody || (body.isBlob && !nonBlobBody)
      ? 'raw'
      : getRequestBodyEncoding(nonBlobBody ?? body);
  const blobCheck =
    requestBodyParams && nonBlobBody && bodyEncoding !== 'raw'
      ? `${getRawBodyCheck(requestBodyParams, nonBlobBody, context)} ? ${requestBodyParams} : `
      : '';
  const fetchBodyOption =
    requestBodyParams && !isOptionalFormBody
      ? bodyEncoding === 'json'
        ? `body: ${blobCheck}JSON.stringify(${requestBodyParams}${jsonReplacer})`
        : bodyEncoding === 'stringOrJson'
          ? `body: ${blobCheck}typeof ${requestBodyParams} === 'string' ? ${requestBodyParams} : JSON.stringify(${requestBodyParams}${jsonReplacer})`
          : `body: ${requestBodyParams}`
      : '';
  const schemaValueRef =
    responseArraySchema?.schemaRef ?? toValueRef(responseType);
  const responseValidationExpression = emitResponseValidation({
    schemaRef: schemaValueRef,
    operationName,
    strategy: override.fetch.runtimeValidation.strategy,
    context: 'fetch-assign',
    inputExpression: 'parsedBody',
    standardSchema: resolveStandardSchema(
      context.output,
      override.fetch.runtimeValidation,
    ),
  });
  // Any other error status falls through unvalidated.
  const errorValidationBranches = errorResponseSchemas.map(
    ({ status, name }) =>
      `body && res.status === ${status} ? ${emitResponseValidation({
        schemaRef: toValueRef(name),
        operationName,
        strategy: override.fetch.runtimeValidation.strategy,
        context: 'fetch-assign',
        inputExpression: 'parsedBody',
        standardSchema: resolveStandardSchema(
          context.output,
          override.fetch.runtimeValidation,
        ),
      })} : `,
  );
  const hasErrorValidation = errorValidationBranches.length > 0;
  const errorValidationExpression = `${errorValidationBranches.join('')}parsedBody`;
  // A custom mutator issues the request itself, so it cannot benefit from the
  // generated `Schema.parse()` call. Handing it the zod schema lets it validate
  // the response on its own, but only when the user opted in and the schemas
  // are actually zod ones — the schema is imported as a value in that case.
  const includeZodSchema =
    isValidateResponse && passesZodSchemaToMutator(mutator, context);
  // The mutator validates the raw JSON before the conversion chained onto its
  // promise runs, so `zod.date()` rejects the date string (#4346). Converting
  // inside the schema it receives keeps the built-in path's order: convert,
  // then validate.
  const mutatorSchemaRef = dateDeserializer
    ? wrapSchemaWithDateDeserializer(
        schemaValueRef,
        dateDeserializer,
        response.definition.success,
        context,
      )
    : schemaValueRef;
  // Both operation modes assemble the header from a tag but write one request
  // per file. Only mark an initializer that can share a helper in its module.
  const optionalJsonHeaders =
    body.isOptional && body.contentType === 'application/json'
      ? `{ ...(${body.implementation} === undefined ? {} : ${JSON_REQUEST_HEADERS}) }`
      : undefined;
  const canShareJsonRequestOptions =
    hoistHeadersHelper &&
    !isKyHttpClient &&
    !isEventStream &&
    context.output.client === OutputClient.FETCH &&
    context.output.mode !== OutputMode.TAGS_OPERATIONS &&
    context.output.mode !== OutputMode.TAGS_OPERATIONS_SPLIT &&
    isRequestOptions &&
    !globalFetchOptions &&
    !lockedFetchOptions &&
    !lockedFetchHeaders &&
    headerSources.length === 1 &&
    (headerSources[0] === JSON_REQUEST_HEADERS ||
      headerSources[0] === optionalJsonHeaders) &&
    bodyEncoding === 'json' &&
    requestBodyParams &&
    /^[$\w]+$/.test(requestBodyParams) &&
    !requestSerializer &&
    !includeZodSchema;
  const getFetchRequestInit = ({ withSchema = false } = {}) => {
    const fetchSchemaOption =
      withSchema && includeZodSchema ? `schema: ${mutatorSchemaRef}` : '';

    const requestProperties = canShareJsonRequestOptions
      ? `${FETCH_JSON_OPTIONS_REFERENCE}${verb.toUpperCase()}:${body.isOptional ? '1' : '0'}:${requestBodyParams}\0`
      : `${fetchMethodOption}${fetchHeadersOption ? ',' : ''}
    ${fetchHeadersOption}${fetchBodyOption ? ',' : ''}
    ${fetchBodyOption}${fetchSchemaOption ? `,\n    ${fetchSchemaOption}` : ''}${lockedFetchOptions ? `,\n    ${lockedFetchOptions}` : ''}`;

    return `{${globalFetchOptions ? '\n' : ''}      ${globalFetchOptions}
    ${isRequestOptions || isSignalOnlyOptions ? `...${sseOptionsVar},` : ''}
    ${requestProperties}
  }`;
  };
  const localReservedNames = new Set(
    `${args} ${getUrlFnName} ${mutator?.name} ${mutator?.path} ${mutatorSchemaRef} ${formData?.name} ${formUrlEncoded?.name} ${fetchReviver?.name} ${dateDeserializer?.name}`.match(
      /\brequestInit\d*\b/g,
    ),
  );
  const requestInitName = getUniqueName('requestInit', localReservedNames);
  const sseOptionsDeclaration =
    isEventStream && isRequestOptions
      ? `const { retryDelay: ${sseRetryDelayName}, maxRetryDelay: ${sseMaxRetryDelayName}, reconnect: ${sseReconnectName}, retryInitial: ${sseRetryInitialName}, shouldRetry: ${sseShouldRetryName}, onRetry: ${sseOnRetryName}, onOpen: ${sseOnOpenName}, onDisconnect: ${sseOnDisconnectName}, ...${sseFetchOptionsName} } = options ?? {};\n  const ${sseRetryOptionsName} = { retryDelay: ${sseRetryDelayName}, maxRetryDelay: ${sseMaxRetryDelayName}, reconnect: ${sseReconnectName}, retryInitial: ${sseRetryInitialName}, shouldRetry: ${sseShouldRetryName}, onRetry: ${sseOnRetryName}, onOpen: ${sseOnOpenName}, onDisconnect: ${sseOnDisconnectName} };\n  `
      : '';
  const mutatorOptionsType = `NonNullable<${getRequestOptionsType(mutator)}>`;
  // Parameters erases generic schema types; infer the concrete schema at the call site.
  // Some mutators do not declare body in their options type.
  const requestInitType = mutator?.hasSecondArg
    ? `{ body?: unknown } & ${includeZodSchema ? `Omit<${mutatorOptionsType}, 'schema'>` : mutatorOptionsType}`
    : usesKy
      ? 'KyRequestOptions'
      : 'globalThis.RequestInit';
  const requestInitImplementation = isOptionalFormBody
    ? `const ${requestInitName}: ${requestInitType} = ${getFetchRequestInit()};
  if (${requestBodyParams} === undefined) {
    delete ${requestInitName}.body;
  } else {
    ${requestInitName}.body = ${requestBodyParams};
  }
  `
    : '';
  const getFetchFnOptions = ({ withSchema = false } = {}) => {
    const requestInit = isOptionalFormBody
      ? withSchema && includeZodSchema
        ? `{ ...${requestInitName}, schema: ${mutatorSchemaRef} }`
        : requestInitName
      : getFetchRequestInit({ withSchema });
    return `${getUrlFnName}(${getUrlFnProperties}),
  ${requestInit}
`;
  };
  const fetchFnOptions = getFetchFnOptions();
  const errorResponses = getMutatorErrorResponses(
    { response, override, mutator, operationName },
    context,
  );
  const security = getMutatorSecurity(
    { originalOperation, override, mutator },
    context,
  );
  // `toJsLiteral`, not `JSON.stringify`: a `__proto__` scheme name must stay
  // an own key instead of becoming the object literal's prototype setter.
  const mutatorMetaArgument =
    errorResponses || security
      ? toJsLiteral({
          ...(errorResponses ? { errorResponses } : {}),
          ...(security ? { security } : {}),
        })
      : '';
  const mutatorFetchFnOptions = `${getFetchFnOptions({ withSchema: true })}${mutatorMetaArgument ? `, ${mutatorMetaArgument}` : ''}`;
  const reviver = fetchReviver ? `, ${fetchReviver.name}` : '';
  const fetchResponseType = returnsOnlySuccess({ response, override })
    ? successName
    : responseTypeName;

  // The envelope of a streamed response has no `data`.
  const parsedDataType = !override.fetch.includeHttpResponseReturnType
    ? fetchResponseType
    : ndJsonMode === 'mixed'
      ? `Extract<${fetchResponseType}, { data: unknown }>['data']`
      : `${fetchResponseType}['data']`;

  // Keep a declared empty text response as a string, and the JSON fallback for
  // an empty body without a media type.
  const emptyMixedErrorBodyExpression = `errorContentType && !errorContentType.includes('json') ? '' : {}`;
  const errorBodyExpression = hasMixedErrorContentTypes
    ? `errorBody ? (errorContentType.includes('json') ? JSON.parse(errorBody${reviver}) : errorBody) : ${emptyMixedErrorBodyExpression}`
    : errorAlwaysJson
      ? `errorBody ? JSON.parse(errorBody${reviver}) : {}`
      : `errorBody !== null ? errorBody : {}`;

  // An empty body declared as non-JSON (e.g. text/plain) is a string.
  const bodylessTextCondition = getBodylessTextResponseCondition(
    response,
    'res.status',
  );
  const emptyMixedBodyExpression = bodylessTextCondition
    ? `(body !== null || ${bodylessTextCondition}) && contentType && !contentType.includes('json') ? (body ?? '') : {}`
    : `body !== null && contentType && !contentType.includes('json') ? body : {}`;

  const throwOnErrorBodyExpression = hasMixedErrorContentTypes
    ? `body ? (errorContentType.includes('json') ? JSON.parse(body${reviver}) : body) : ${emptyMixedErrorBodyExpression}`
    : errorAlwaysJson
      ? `body ? JSON.parse(body${reviver}) : {}`
      : `body !== null ? body : ''`;

  const throwOnErrorDataExpression = isNdJson
    ? `body ? JSON.parse(body${reviver}) : {}`
    : isBlob
      ? errorBodyExpression
      : throwOnErrorBodyExpression;

  // In the forceSuccessResponse path, throwOnErrorImplementation is emitted AFTER
  // `contentType` and `body` are already declared in the outer scope, so we must
  // NOT redeclare them here.
  const throwOnErrorInnerDeclarations = isNdJson
    ? 'const body = [204, 205, 304].includes(stream.status) ? null : await stream.text();'
    : isBlob
      ? `const errorBody = [204, 205, 304].includes(res.status) ? null : await res.text();
    ${hasMixedErrorContentTypes ? `const errorContentType = (res.headers.get('content-type') ?? '').toLowerCase();` : ''}`
      : override.fetch.forceSuccessResponse
        ? hasMixedErrorContentTypes
          ? `const errorContentType = (res.headers.get('content-type') ?? '').toLowerCase();`
          : ''
        : hasMixedErrorContentTypes
          ? `const errorContentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const body = [204, 205, 304].includes(res.status) ? null : await res.text();`
          : 'const body = [204, 205, 304].includes(res.status) ? null : await res.text();';

  // A streamed response's envelope has no `data` to take the type from.
  const errorEnvelopeInfoType = splitNdJsonEntries(response.types.errors).some(
    (entry) => isNdJsonStreamEntry({ response, mutator }, entry),
  )
    ? response.definition.errors
    : `${errorName}['data']`;
  const throwOnErrorImplementation = usesKy
    ? ''
    : `if (!${isNdJson ? 'stream' : 'res'}.ok) {
    ${throwOnErrorInnerDeclarations}
    const err: globalThis.Error & {info?: ${hasError ? `${override.fetch.includeHttpResponseReturnType ? errorEnvelopeInfoType : responseTypeName}` : 'any'}, status?: number} = new globalThis.Error();
    err.status = ${isNdJson ? 'stream' : 'res'}.status;
    try {
      err.info = ${throwOnErrorDataExpression};
    } catch (cause) {
      Object.defineProperty(err, 'cause', { value: cause, configurable: true, writable: true });
    }
    throw err;
  }`;
  const fetchFnCall = isFactoryMode
    ? 'fetchFn'
    : useRuntimeFetcher && isRequestOptions
      ? '(fetchFn ?? fetch)'
      : usesKy
        ? 'ky'
        : 'fetch';
  // Drop `set-cookie`: a dehydrated cache reaches the client. Names are lowercased.
  const responseHeadersValue = (responseVarName: string) =>
    override.fetch.serializeResponseHeaders
      ? `Object.fromEntries([...${responseVarName}.headers.entries()].filter(([name]) => name !== 'set-cookie'))`
      : `${responseVarName}.headers`;
  // Only a 2xx body is validated: the success schema rejects a declared error
  // body, whatever its shape (#4609).
  const validatedBlobJson = isValidateResponse
    ? `res.ok ? ${responseValidationExpression} : parsedBody`
    : 'parsedBody';
  const parsedBlobJson = `text ? JSON.parse(text${reviver}) : {}`;
  const blobJsonBody =
    dateDeserializer || isValidateResponse
      ? `${parsedBodyBinding} parsedBody = ${parsedBlobJson};${convertParsedBody('parsedBody', { checkContentType: false, bodyVariable: 'text' })}
      body = ${validatedBlobJson};`
      : `body = ${parsedBlobJson};`;
  const noContentStatuses = isBlob ? getNoContentSuccessStatuses(response) : [];
  const emptyBlobBody = noContentStatuses.length
    ? `(${JSON.stringify(noContentStatuses)}.includes(res.status) ? undefined : null)`
    : 'null';
  const blobResponseBody = blobJsonCondition
    ? `let body: unknown = ${emptyBlobBody};
  if (![204, 205, 304].includes(res.status)) {
    if (${blobJsonCondition}) {
      const text = await res.text();
      ${blobJsonBody}
    } else {
      body = await res.blob();
    }
  }`
    : `const body = [204, 205, 304].includes(res.status) ? ${emptyBlobBody} : await res.blob();`;
  const getBlobFetchResponseImplementation = (
    streamReturn: string,
  ) => `const res = await ${fetchFnCall}(${fetchFnOptions})

  ${streamReturn}${override.fetch.forceSuccessResponse ? throwOnErrorImplementation : ''}
  ${blobResponseBody}
  const data: ${parsedDataType} = body as ${parsedDataType}
  ${
    override.fetch.includeHttpResponseReturnType
      ? `return { data, status: res.status, headers: ${responseHeadersValue('res')} } as ${fetchResponseType}`
      : 'return data'
  }
`;
  // The event schema (`schema` or `itemSchema`) is read as the type of the
  // decoded `data:` payload, not as the `{ data, event, id, retry }` envelope.
  const sseEventTypes = [
    ...new Set(
      response.types.success
        .filter(({ contentType }) => isContentTypeEventStream(contentType))
        .map(({ value }) => value || 'unknown'),
    ),
  ];
  const sseEventType =
    sseEventTypes.length > 0
      ? sseEventTypes.join(' | ')
      : response.definition.success || 'unknown';
  const sseNoContentMatch = isEventStream
    ? getSseNoContentMatch(response, context, override)
    : { statuses: [], fallback2xx: false, sseStatuses: [] };
  const sseDataParseMode = isEventStream
    ? getSseDataParseMode(response, context)
    : 'json';
  // A mutator's request init keeps the mutator's options type, as its plain
  // call does. The SSE runtime and the reconnects read it as a `RequestInit`.
  const sseUsesMutatorInit = isEventStream && !!mutator?.hasSecondArg;
  const sseTransportInitName = sseUsesMutatorInit
    ? sseInitName
    : requestInitName;
  const sseRequestInitDecl = `${
    isOptionalFormBody
      ? ''
      : `const ${requestInitName}: ${sseUsesMutatorInit ? requestInitType : 'globalThis.RequestInit'} = ${getFetchRequestInit()};\n  `
  }${
    sseUsesMutatorInit
      ? `const ${sseInitName} = ${requestInitName} as unknown as globalThis.RequestInit;\n  `
      : ''
  }`;
  const sseErrorBodyDecodeBlock = `const errorBody = [204, 205, 304].includes(res.status) ? null : await res.text();
    const errorMediaType = res.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    const isJsonError = errorMediaType === 'application/json' || errorMediaType.endsWith('+json') || errorMediaType === 'application/x-ndjson' || errorMediaType === 'application/nd-json';
    let errorData: unknown = {};
    if (errorBody) {
      if (isJsonError) {
        try {
          errorData = JSON.parse(errorBody${reviver});
        } catch {
          errorData = errorBody;
        }
      } else {
        errorData = errorBody;
      }
    }`;
  const sseErrorInfoType =
    hasError && override.fetch.includeHttpResponseReturnType
      ? `${errorName}['data']`
      : 'unknown';
  const sseThrowOnError = `if (!res.ok) {
    ${sseErrorBodyDecodeBlock}
    const err: globalThis.Error & {info?: ${sseErrorInfoType}, status?: number} = new globalThis.Error();
    err.status = res.status;
    err.info = errorData${sseErrorInfoType === 'unknown' ? '' : ` as ${sseErrorInfoType}`};
    throw err;
  }\n  `;
  const sseErrorReturn = `if (!res.ok) {
    ${sseErrorBodyDecodeBlock}
    return { data: errorData, status: res.status, headers: ${responseHeadersValue('res')} } as ${hasError ? fetchResponseType : `unknown as ${fetchResponseType}`};
  }\n  `;
  const buildSseNoContentCondition = (statusExpr: string) =>
    [
      ...(sseNoContentMatch.statuses.length > 0
        ? [
            `${JSON.stringify(sseNoContentMatch.statuses)}.includes(${statusExpr})`,
          ]
        : []),
      ...(sseNoContentMatch.fallback2xx
        ? [
            sseNoContentMatch.sseStatuses.length > 0
              ? `(${statusExpr} >= 200 && ${statusExpr} < 300 && !${JSON.stringify(sseNoContentMatch.sseStatuses)}.includes(${statusExpr}))`
              : `(${statusExpr} >= 200 && ${statusExpr} < 300)`,
          ]
        : []),
    ].join(' || ');
  const sseNoContentCondition = buildSseNoContentCondition('res.status');
  const sseNoContentMatcher = sseNoContentCondition
    ? `(status: number) => ${buildSseNoContentCondition('status')}`
    : undefined;
  const sseNoContentReturn = sseNoContentCondition
    ? `if (${sseNoContentCondition}) {
    void (res as { body?: { cancel?(): ${promise}<unknown> } | null }).body?.cancel?.().catch(() => {});
    ${
      override.fetch.includeHttpResponseReturnType
        ? `return { data: undefined, status: res.status, headers: ${responseHeadersValue('res')} } as ${fetchResponseType};`
        : 'return undefined;'
    }
  }\n  `
    : '';
  // Dates are converted before an event is validated, as in a JSON body.
  const validateStreamEvent = streamEventValidation
    ? `(event: unknown) => ${emitResponseValidation({
        schemaRef: streamEventValidation.schemaRef,
        operationName,
        strategy: override.fetch.runtimeValidation.strategy,
        context: 'fetch-assign',
        inputExpression: dateDeserializer
          ? `${dateDeserializer.name}(event as ${streamEventValidation.eventType})`
          : 'event',
        standardSchema: resolveStandardSchema(
          context.output,
          override.fetch.runtimeValidation,
        ),
      })}`
    : undefined;
  const isFullSseEvent = override.fetch.sseEvent === 'full';
  // Positional arguments after the SSE options; trailing defaults are dropped.
  const sseExtraArgs = [
    fetchReviver ? fetchReviver.name : 'undefined',
    sseNoContentMatcher ?? 'undefined',
    sseDataParseMode === 'json'
      ? 'undefined'
      : formatSseDataParseMode(sseDataParseMode),
    // `useDatesTransform` / `formatType` decode each event's data.
    validateStreamEvent ??
      (isEventStream && dateDeserializer ? dateDeserializer.name : 'undefined'),
    isFullSseEvent ? 'true' : 'undefined',
  ];
  while (sseExtraArgs.at(-1) === 'undefined') sseExtraArgs.pop();
  const sseExtraArgsStr =
    sseExtraArgs.length > 0 ? `, ${sseExtraArgs.join(', ')}` : '';
  const sseErrorBranch =
    override.fetch.forceSuccessResponse ||
    !override.fetch.includeHttpResponseReturnType
      ? sseThrowOnError
      : sseErrorReturn;
  // A custom mutator streams SSE by resolving to the raw `Response` without
  // reading its body. It issues the reconnects too, so they get the same
  // headers, base URL and credentials as the first request.
  const sseMutatorFetcher = mutator?.isHook
    ? mutator.path.includes('#')
      ? mutator.path.split('#')[1]
      : 'customFetcher'
    : mutator?.name;
  const sseMutatorArgs = `url${mutator?.hasSecondArg ? `, (init ?? {}) as unknown as ${mutatorOptionsType}` : ', init ?? {}'}${mutatorMetaArgument ? `, ${mutatorMetaArgument}` : ''}`;
  const sseMutatorCall = mutator?.isHook
    ? `(await ${sseMutatorFetcher}(${sseMutatorArgs})) as unknown as Response`
    : `await ${sseMutatorFetcher}<Response>(${sseMutatorArgs})`;
  const sseMutatorFetchDeclaration = mutator
    ? `const ${sseFetchName} = async (url: string, init?: globalThis.RequestInit): ${promise}<Response> => {
    const ${sseResponseName} = ${sseMutatorCall};
    ${getSseResponseContractCheck(sseResponseName, sseMutatorFetcher ?? 'The mutator')}
    return ${sseResponseName};
  };
  `
    : '';
  const sseFetchCall = mutator ? sseFetchName : fetchFnCall;
  const sseFetchResponseImplementation = `${sseMutatorFetchDeclaration}const ${sseUrlName} = ${getUrlFnName}(${getUrlFnProperties});
  ${sseRequestInitDecl}const res = await ${isRequestOptions ? `${sseCall}.connect(${sseFetchCall}, ${sseUrlName}, ${sseTransportInitName}, ${sseRetryOptionsName})` : `${sseFetchCall}(${sseUrlName}, ${sseTransportInitName})`};
  ${sseErrorBranch}${sseNoContentReturn}const ${sseStreamName} = ${sseCall}<${sseEventType}${isFullSseEvent ? `, ${getYieldType(sseEventType)}` : ''}>(res, ${sseFetchCall}, ${sseUrlName}, ${sseTransportInitName}, ${isRequestOptions ? sseRetryOptionsName : 'undefined'}${sseExtraArgsStr});
  ${
    override.fetch.includeHttpResponseReturnType
      ? `return { status: res.status, stream: ${sseStreamName}, headers: ${responseHeadersValue('res')} } as ${fetchResponseType};`
      : `return ${sseStreamName};`
  }
`;
  const getNdJsonReturn = (responseVarName: string) => {
    const stream = ndJsonEntryType
      ? `${ndJsonCall}<${ndJsonEntryType}>(${responseVarName}${reviver || (validateStreamEvent ? ', undefined' : '')}${validateStreamEvent ? `, ${validateStreamEvent}` : ''})`
      : responseVarName;
    return override.fetch.includeHttpResponseReturnType
      ? `return { status: ${responseVarName}.status, stream${stream === 'stream' ? '' : `: ${stream}`}, headers: ${responseHeadersValue(responseVarName)} } as ${fetchResponseType}`
      : `return ${stream}`;
  };
  // An error declared with another media type is typed as `data`.
  const ndJsonErrorDataCondition =
    override.fetch.includeHttpResponseReturnType &&
    !override.fetch.forceSuccessResponse
      ? getNdJsonErrorDataCondition({ response }, 'stream.status')
      : undefined;
  const ndJsonErrorBlobCondition = ndJsonErrorDataCondition
    ? getNdJsonErrorBlobCondition({ response }, 'stream')
    : undefined;
  const getNdJsonErrorEnvelope = (data: string) =>
    `return { data: ${data}, status: stream.status, headers: ${responseHeadersValue('stream')} } as ${fetchResponseType};`;
  // The reviver runs outside the `try`, so an error it throws is not hidden.
  const ndJsonErrorParse = reviver
    ? `let isJsonError = true;
      try {
        JSON.parse(errorBody);
      } catch {
        isJsonError = false;
      }
      if (isJsonError) errorData = JSON.parse(errorBody${reviver});`
    : `try {
        errorData = JSON.parse(errorBody);
      } catch {
        errorData = errorBody;
      }`;
  const ndJsonErrorReturn = ndJsonErrorDataCondition
    ? `if (!stream.ok && (${ndJsonErrorDataCondition}) && !${NDJSON_CONTENT_TYPE_REGEX}.test(stream.headers.get('content-type') ?? '')) {
    ${
      ndJsonErrorBlobCondition
        ? `if (${ndJsonErrorBlobCondition}) {
      ${getNdJsonErrorEnvelope('await stream.blob()')}
    }
    `
        : ''
    }const errorContentType = (stream.headers.get('content-type') ?? '').toLowerCase();
    const errorBody = [204, 205, 304].includes(stream.status) ? null : await stream.text();
    let errorData: unknown = errorBody || (errorBody !== null && errorContentType && !errorContentType.includes('json') ? '' : {});
    if (errorBody && errorContentType.includes('json')) {
      ${ndJsonErrorParse}
    }
    ${getNdJsonErrorEnvelope('errorData')}
  }
  `
    : '';
  // Inserted right after the request, before anything reads the body.
  const mixedNdJsonReturn =
    ndJsonMode === 'mixed'
      ? `if (res.ok && ${NDJSON_CONTENT_TYPE_REGEX}.test(res.headers.get('content-type') ?? '')) {
    ${getNdJsonReturn('res')};
  }
`
      : '';
  // An ndjson body read as text must not reach `JSON.parse`, and its media
  // type contains `json` too.
  const readsNdJsonText =
    !isNdJson &&
    !isEventStream &&
    splitNdJsonEntries(response.types.errors).some(({ contentType }) =>
      isContentTypeNdJson(contentType),
    );
  const excludeNdJson = (implementation: string) =>
    readsNdJsonText
      ? implementation.replaceAll(
          /\b(contentType|errorContentType)\.includes\('json'\)/g,
          (check, name: string) =>
            `(${check} && !${NDJSON_CONTENT_TYPE_REGEX}.test(${name}))`,
        )
      : implementation;
  const fetchResponseImplementation = isEventStream
    ? sseFetchResponseImplementation
    : isNdJson
      ? `  const stream = await ${fetchFnCall}(${fetchFnOptions});
  ${override.fetch.forceSuccessResponse ? throwOnErrorImplementation : ''}
  ${ndJsonErrorReturn}${getNdJsonReturn('stream')}
  `
      : isBlob
        ? excludeNdJson(getBlobFetchResponseImplementation(mixedNdJsonReturn))
        : excludeNdJson(`const res = await ${fetchFnCall}(${fetchFnOptions})

  ${mixedNdJsonReturn}${hasMixedSuccessContentTypes || (isValidateResponse && successAlwaysJson) ? `const contentType = (res.headers.get('content-type') ?? '').toLowerCase();` : ''}
  const body = [204, 205, 304].includes(res.status) ? null : await res.text();
  ${override.fetch.forceSuccessResponse ? throwOnErrorImplementation : ''}
  ${
    isValidateResponse
      ? parsesJsonBody(parseTimeContentTypes)
        ? `${parsedBodyBinding} parsedBody = body ? (contentType.includes('json') ? JSON.parse(body${reviver}) : body) : ${hasMixedSuccessContentTypes ? emptyMixedBodyExpression : '{}'}${convertParsedBody('parsedBody', { checkContentType: true })}
  const data = ${
    hasErrorValidation
      ? `contentType.includes('json') ? (res.ok ? ${responseValidationExpression} : ${errorValidationExpression}) : parsedBody`
      : `res.ok && contentType.includes('json') ? ${responseValidationExpression} : parsedBody`
  }`
        : `const parsedBody = body !== null ? body : ''
  const data = parsedBody`
      : hasMixedSuccessContentTypes
        ? `${parsedBodyBinding} data: ${parsedDataType} = body ? (contentType.includes('json') ? JSON.parse(body${reviver}) : body) : ${isVoidResponse ? 'undefined' : emptyMixedBodyExpression}${convertParsedBody('data', { checkContentType: true })}`
        : successAlwaysJson
          ? `${parsedBodyBinding} data: ${parsedDataType} = body ? JSON.parse(body${reviver}) : ${isVoidResponse ? 'undefined' : '{}'}${convertParsedBody('data', { checkContentType: false })}`
          : `const data: ${parsedDataType} = body !== null ? body : ${isVoidResponse ? 'undefined' : "''"}`
  }
  ${
    override.fetch.includeHttpResponseReturnType
      ? `return { data, status: res.status, headers: ${responseHeadersValue('res')} } as ${fetchResponseType}`
      : 'return data'
  }
`);
  // A custom mutator issues the request itself, so the conversion is chained
  // onto its promise. `dateDeserializer` is already `undefined` for an
  // inferred mutator (see above), so this naturally emits nothing there. The
  // hook path calls the fetcher without a type argument, which loses the
  // return-type inference a bare `return customFetcher(…)` relies on, so its
  // value is cast once and the cast value is what gets returned.
  const mutatorResponseTransform = (isHook: boolean) => {
    if (!dateDeserializer) return '';
    if (!override.fetch.includeHttpResponseReturnType) {
      return getBareMutatorDateTransform(response, dateDeserializer, isHook);
    }
    const head = isHook
      ? `.then((value) => {\n    const res = value as ${fetchResponseType};`
      : '.then((res) => {';
    const dataTarget = getEnvelopeDataTarget(response, override.useReadonly);
    return `${head}
    if (${getEnvelopeDataCondition(response)}) {
      ${dataTarget} = ${dateDeserializer.name}(res.data as ${response.definition.success}${getEnvelopeContentTypeArgument(dateDeserializer, override)});
    }
    return res;
  })`;
  };

  let customFetchResponseImplementation = `return ${mutator?.name}<${fetchResponseType}>(${mutatorFetchFnOptions})${mutatorResponseTransform(false)};`;
  const asyncInferredMutator =
    mutator?.inferred && override.fetch.asyncInferredMutator;

  const bodyForm = generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    body,
    isFormData,
    isFormUrlEncoded,
  });

  if (mutator?.isHook && isEventStream) {
    customFetchResponseImplementation = `
      const ${mutator.path.includes('#') ? `{${sseMutatorFetcher}}` : 'customFetcher'} = ${mutator.name}();
      return async (${args}): ${returnType} => {
        ${bodyForm}
        ${inlineSseHelper}${sseOptionsDeclaration}${requestInitImplementation}${fetchResponseImplementation}}
  `;
  } else if (mutator?.isHook) {
    const hasDefaultName = !mutator.path.includes('#');
    const fetchExportName = hasDefaultName
      ? 'customFetcher'
      : mutator.path.split('#')[1];
    const formattedDeconstructor = hasDefaultName
      ? `customFetcher`
      : `{${fetchExportName}}`;
    customFetchResponseImplementation = `
      const ${formattedDeconstructor} = ${mutator.name}();
      return ${asyncInferredMutator ? 'async ' : ''}(${args}) => {
        ${bodyForm}
        ${requestInitImplementation}return ${fetchExportName}(${mutatorFetchFnOptions})${mutatorResponseTransform(true)};
      }
  `;
  }

  // A non-hook mutator streaming SSE is called from the SSE implementation.
  const fetchImplementationBody =
    mutator && !(isEventStream && !mutator.isHook)
      ? customFetchResponseImplementation
      : fetchResponseImplementation;

  const exportKeyword = isFactoryMode ? 'const' : 'export const';
  let fetchImplementation = `${exportKeyword} ${operationName} = ${!mutator?.inferred || asyncInferredMutator ? 'async ' : ''}(${args})${mutator?.inferred ? '' : `: ${returnType}`} => {
  ${bodyForm ? `  ${bodyForm}` : ''}
  ${inlineHeadersHelper}${inlineSseHelper}${inlineNdJsonHelper}${sseOptionsDeclaration}${requestInitImplementation}${fetchImplementationBody}}
  `;
  if (mutator?.isHook) {
    fetchImplementation = `${exportKeyword} use${pascal(operationName)}Hook = ${mutator.inferred ? '() => {' : `(): (${requestParameters.definition} ${optionsParam}${fetchFnParam}) => ${returnType} => {`}
    ${inlineHeadersHelper}${fetchImplementationBody}}
  `;
  }

  const dateTransformImplementations = [dateDeserializer, requestSerializer]
    .filter((helper) => helper !== undefined)
    .map(({ implementation }) => `\n${implementation}`)
    .join('');

  return {
    responseTypes: `${responseTypeImplementation}${requestParameters.declaration}`,
    implementation:
      `${getUrlFnImplementation}\n` +
      `${doc}${fetchImplementation}\n` +
      dateTransformImplementations,
  };
};

/**
 * Derives the TypeScript response type name for a fetch operation.
 * Returns the operation-scoped name when `includeHttpResponseReturnType` is
 * enabled, otherwise falls back to the success response definition name.
 */
export const fetchResponseTypeName = (
  includeHttpResponseReturnType: boolean | undefined,
  definitionSuccessResponse: string,
  typeName: string,
) => {
  return includeHttpResponseReturnType
    ? `${typeName}Response`
    : definitionSuccessResponse;
};

/**
 * The response-import rewrite a Zod-validated fetch response requires, together
 * with the flag telling the caller whether the emitted expression needs the
 * `zod` namespace in scope.
 */
export interface FetchResponseValidationImports {
  /** `response.imports` rewritten for the emitted `parse`/`schema:` reference. */
  imports: GeneratorImport[];
  /**
   * Set when the emitted expression calls the `zod` namespace: an inline array
   * (`zod.array(Item)`), or a mutator schema that converts dates first
   * (`zod.custom(...)`, or `zod.pipe(...)` for `zod/mini`).
   */
  composesZod: boolean;
}

/**
 * Error responses parsed under `runtimeValidation.errorResponses`. One gate for
 * the parse, the types and the imports, so they never disagree. Skipped where
 * the generated parse does not run on error bodies or cannot pass.
 */
const getValidatedErrorResponses = (
  {
    response,
    mutator,
    override,
  }: Pick<GeneratorVerbOptions, 'response' | 'mutator' | 'override'>,
  context: GeneratorOptions['context'],
  isValidateResponse: boolean,
) =>
  isValidateResponse &&
  override.fetch.runtimeValidation.errorResponses &&
  !mutator &&
  !override.fetch.forceSuccessResponse &&
  override.fetch.includeHttpResponseReturnType &&
  !getIsDatesTransformEnabled(override, context) &&
  !response.isBlob &&
  getMixedBinaryJsonCondition({ override, response }) === undefined &&
  parsesJsonBody(getParseTimeContentTypes({ override, response }))
    ? getErrorResponseSchemas(response.types.errors, response.imports)
    : [];

/**
 * Resolves how a verb's response imports have to change for what
 * {@link generateRequestFunction} emits for that verb, or `undefined` when it
 * emits no Zod reference at all and the imports stay type-only.
 *
 * Exported because the fetch request function is reused verbatim by generators
 * that assemble their own import list — `@orval/query` for every non-Angular
 * framework, and `@orval/swr`. Deriving those imports independently of what
 * this module emits is what left `User.parse()` sitting next to
 * `import type { User }`, with the `UserOutput` alias naming the declared
 * response type never imported at all (#4136, #4137).
 */
export const getFetchResponseValidationImports = (
  { operationName, response, mutator, override }: GeneratorVerbOptions,
  { context }: GeneratorOptions,
): FetchResponseValidationImports | undefined => {
  const library = getSchemaLibrary(context.output);
  if (!library || !override.fetch.runtimeValidation.enabled) {
    return undefined;
  }

  const streamEventValidation = getStreamEventValidation(
    { response, mutator, override },
    context,
  );
  if (streamEventValidation) {
    return {
      imports: rewriteImportsForResponseValidation(
        response.imports,
        streamEventValidation.schemaImportNames,
      ),
      composesZod: streamEventValidation.composesZod,
    };
  }

  const responseType = response.definition.success;
  if (isPrimitiveResponseType(responseType)) return undefined;

  // The generated parse only reads JSON, so a response without a JSON content
  // type keeps its type-only imports and the schema (input) name.
  if (
    !mutator &&
    !parsesJsonBody(getParseTimeContentTypes({ override, response }))
  ) {
    return undefined;
  }

  // ndjson and SSE streams without `streamEvents` skip the generated parse
  // entirely, so their schema import stays type-only and no Output alias is
  // needed. A mutator streaming SSE is given no schema either.
  if (
    getNdJsonMode(response) === 'stream' ||
    isStreamingEventStream({ response, mutator, override }, context)
  ) {
    return undefined;
  }

  // A custom mutator issues the request itself, so the generated parse never
  // runs there: the schema is referenced — and so has to be a value import —
  // only when `includeSchemaInArguments` hands it to the mutator, and the
  // declared types keep the schema (input) name in that case.
  if (mutator && !resolveIncludeSchemaInArguments(context.output.override)) {
    return undefined;
  }

  // An inline array response is validated through its element schema, so it is
  // the element that becomes a value import and contributes the `Output` alias
  // — `Item[]` is not an import name at all (#4106).
  const isNamedSchema = hasSchemaImport(response.imports, responseType);
  const schemaImportNames = isNamedSchema
    ? [responseType]
    : getArrayResponseSchema(
        response.imports,
        responseType,
        undefined,
        context.output,
      )?.elementNames;
  if (schemaImportNames === undefined) return undefined;

  const errorSchemaNames = new Set(
    getValidatedErrorResponses(
      { response, mutator, override },
      context,
      true,
    ).map(({ name }) => name),
  );
  const includeOutputType =
    !mutator && validatesSuccessBody({ override, response });

  return {
    imports: rewriteImportsForResponseValidation(
      response.imports,
      schemaImportNames,
      { includeOutputType },
    )
      .map((imp) =>
        errorSchemaNames.has(imp.name) ? { ...imp, values: true } : imp,
      )
      .concat(
        [...errorSchemaNames]
          .filter(
            (name) => !(includeOutputType && schemaImportNames.includes(name)),
          )
          .map((name) => ({
            name: getSchemaOutputTypeRef(name),
            zodBaseName: name,
          })),
      ),
    composesZod:
      !isNamedSchema ||
      (passesZodSchemaToMutator(mutator, context) &&
        getResponseDateDeserializer(
          { operationName, response, mutator, override },
          context,
        ) !== undefined),
  };
};

/** Builds the full fetch client output (imports + implementation) for one verb. */
const generateFetchOperation = (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
  hoistHeadersHelper: boolean,
) => {
  if (isSharedRuntimeStyle(options.context.output)) {
    return generateSharedClient(verbOptions, options);
  }
  const responseValidationImports = getFetchResponseValidationImports(
    verbOptions,
    options,
  );

  const normalizedVerbOptions = responseValidationImports
    ? {
        ...verbOptions,
        response: {
          ...verbOptions.response,
          imports: responseValidationImports.imports,
        },
      }
    : verbOptions;

  const imports = [
    ...generateVerbImports(
      normalizedVerbOptions,
      resolveErrorSchemaAlias(options.context),
    ),
    // Zod reaches a composed schema through `getFetchDependencies`.
    ...(responseValidationImports?.composesZod &&
    getStandardSchemaLibrary(options.context.output)
      ? [getSchemaNamespaceImport(options.context.output)]
      : []),
  ];
  const { responseTypes, implementation } = generateRequestFunctionParts(
    normalizedVerbOptions,
    options,
    { hoistHeadersHelper },
  );

  // Types declared inside the factory closure would be unreachable for
  // consumers, so factory mode hands them to the footer to emit after it.
  if (isFetchFactoryMode(options.context.output)) {
    return {
      implementation: `${implementation}\n`,
      imports,
      docComment: '',
      ...(responseTypes ? { returnType: () => responseTypes } : {}),
    };
  }

  return {
    implementation: `${responseTypes}${implementation}\n`,
    imports,
    docComment: '',
  };
};

export const generateClient: ClientBuilder = (verbOptions, options) =>
  generateFetchOperation(verbOptions, options, false);

export const generateFetchTitle: ClientTitleBuilder = (title) => {
  const sanTitle = sanitize(title);
  return `get${pascal(sanTitle)}`;
};

/**
 * Emits shared declarations before the operations and opens the factory
 * closure in `httpClientInjection: 'factory'` mode.
 */
export const generateFetchHeader: ClientHeaderBuilder = ({
  title,
  clientImplementation,
  output,
  spec,
  verbOptions,
  tag,
}) => {
  const isFactoryMode = isFetchFactoryMode(output);
  if (isSharedRuntimeStyle(output)) {
    if (!isFactoryMode) return '';
    // Types, URL helpers and body encoders stay at module level as with the
    // plain shared style; only the marked operations move into the closure.
    return {
      implementation: '',
      transformClientImplementation: (source) =>
        hoistFactoryOperations(source, title),
    };
  }
  const implementation = isFactoryMode
    ? getFactoryOpening(title)
    : output.httpClient === OutputHttpClient.KY
      ? getKyTypes(clientImplementation)
      : '';
  // Factory mode moves the response types to the footer, out of the
  // implementation scanned here, so they are assumed to need the status codes.
  const needsStatusCodeTypes = isFactoryMode
    ? output.override.fetch.includeHttpResponseReturnType
    : needsHttpStatusCodeTypes(clientImplementation);

  const jsonRequestCandidates = [
    ...clientImplementation.matchAll(FETCH_JSON_OPTIONS_CANDIDATE),
  ];
  const jsonRequestCount = jsonRequestCandidates.length;
  const usesHeadersHelper =
    jsonRequestCount > 0 ||
    clientImplementation.includes(FETCH_HEADERS_REFERENCE);
  const usesSseHelper = clientImplementation.includes(FETCH_SSE_REFERENCE);
  const usesNdJsonHelper = clientImplementation.includes(
    FETCH_NDJSON_REFERENCE,
  );
  if (!usesHeadersHelper && !usesSseHelper && !usesNdJsonHelper) {
    return needsStatusCodeTypes
      ? { implementation, sharedTypes: HTTP_STATUS_CODE_SHARED_TYPES }
      : implementation;
  }

  const withoutReferences = clientImplementation
    .replaceAll(FETCH_HEADERS_REFERENCE, '')
    .replaceAll(FETCH_SSE_REFERENCE, '')
    .replaceAll(FETCH_NDJSON_REFERENCE, '');
  const reservedNames = new Set(
    withoutReferences.match(
      /\b(?:getHeaders|jsonRequestOptions|createEventStream|toNdJsonStream)\d*\b/g,
    ),
  );
  // The writer selects mutator imports by name after the helpers are added.
  // Reusing even an unused mutator's name would pull its import into this file.
  for (const operation of Object.values(verbOptions)) {
    if (tag !== undefined && getOperationTagKey(operation) !== tag) continue;
    for (const mutator of [
      operation.mutator,
      operation.formData,
      operation.formUrlEncoded,
      operation.paramsSerializer,
      operation.paramsFilter,
      operation.fetchReviver,
    ]) {
      if (mutator) reservedNames.add(mutator.name);
    }
  }
  const context = { spec, output };
  const helperName = usesHeadersHelper
    ? getUniqueName('getHeaders', reservedNames)
    : undefined;
  const helper = helperName
    ? `${qualifyTemplate(GET_HEADERS_HELPER, context)
        .replace('const getHeaders', `const ${helperName}`)
        .replace(/^ {2}/gm, '')}\n`
    : '';
  const sseHelperName = usesSseHelper
    ? getUniqueName('createEventStream', reservedNames)
    : undefined;
  const sseHelper = sseHelperName
    ? `${qualifyTemplate(SSE_STREAM_HELPER, context)
        .replace('const createEventStream', `const ${sseHelperName}`)
        .replace(/^ {2}/gm, '')}\n`
    : '';
  const ndJsonHelperName = usesNdJsonHelper
    ? getUniqueName('toNdJsonStream', reservedNames)
    : undefined;
  const ndJsonHelper = ndJsonHelperName
    ? `${qualifyTemplate(NDJSON_STREAM_HELPER, context)
        .replace('const toNdJsonStream', `const ${ndJsonHelperName}`)
        .replace(/^ {2}/gm, '')}\n`
    : '';
  const jsonReplacer = getJsonReplacerArgument(output.override.useBigInt);
  const jsonRequestOptionsName =
    jsonRequestCount > 1 && helperName
      ? getUniqueName('jsonRequestOptions', reservedNames)
      : undefined;
  const hasOptionalJsonRequest = jsonRequestCandidates.some(
    (match) => match[3] === '1',
  );
  const jsonRequestOptionsHelper =
    jsonRequestOptionsName && helperName
      ? `const ${jsonRequestOptionsName} = <Method extends string>(method: Method, body: unknown, headers: globalThis.Parameters<typeof ${helperName}>[number]) => ({
  method,
  headers: ${helperName}(${hasOptionalJsonRequest ? 'body === undefined ? {} : ' : ''}${JSON_REQUEST_HEADERS}, headers),
  body: JSON.stringify(body${jsonReplacer}),
});\n\n`
      : '';

  return {
    implementation: `${helper}${sseHelper}${ndJsonHelper}${jsonRequestOptionsHelper}${implementation}`,
    transformClientImplementation: (source) => {
      let transformed = source;
      if (helperName) {
        transformed = transformed
          .replaceAll(
            FETCH_JSON_OPTIONS_CANDIDATE,
            (
              _reference,
              indent: string,
              method: string,
              optional: string,
              body: string,
            ) =>
              jsonRequestOptionsName
                ? `\n${indent}...${jsonRequestOptionsName}('${method}', ${body}, options?.headers)`
                : `\n${indent}method: '${method}',
${indent}headers: ${helperName}(${optional === '1' ? `${body} === undefined ? {} : ${JSON_REQUEST_HEADERS}` : JSON_REQUEST_HEADERS}, options?.headers),
${indent}body: JSON.stringify(${body}${jsonReplacer})`,
          )
          .replaceAll(FETCH_HEADERS_REFERENCE, `${helperName}(`);
      }
      if (sseHelperName) {
        transformed = transformed.replaceAll(
          FETCH_SSE_REFERENCE,
          sseHelperName,
        );
      }
      if (ndJsonHelperName) {
        transformed = transformed.replaceAll(
          FETCH_NDJSON_REFERENCE,
          ndJsonHelperName,
        );
      }
      return transformed;
    },
    ...(needsStatusCodeTypes
      ? { sharedTypes: HTTP_STATUS_CODE_SHARED_TYPES }
      : {}),
  };
};

/** Closes the factory closure in `httpClientInjection: 'factory'` mode. */
export const generateFetchFooter: ClientFooterBuilder = ({
  operationNames,
  operations,
  output,
}) => {
  if (!isFetchFactoryMode(output)) return '';

  return getFactoryClosing({
    operationNames,
    operations,
    isSharedRuntime: isSharedRuntimeStyle(output),
  });
};

const fetchClientBuilder: ClientGeneratorsBuilder = {
  client: (verbOptions, options) =>
    generateFetchOperation(verbOptions, options, true),
  header: generateFetchHeader,
  title: generateFetchTitle,
  footer: generateFetchFooter,
  dependencies: getFetchDependencies,
  extraFiles: generateFetchExtraFiles,
};

/** Returns the fetch client builder factory used by orval's plugin system. */
export const builder = () => () => fetchClientBuilder;

export default builder;
