import {
  buildAngularParamsFilterExpression,
  camel,
  type ClientHeaderBuilder,
  type ContextSpec,
  emitResponseValidation,
  type EmitResponseValidationOptions,
  encodeDateRouteParameters,
  generateFormDataAndUrlEncodedFunction,
  generateJsonScalarBody,
  generateMutatorConfig,
  generateMutatorRequestOptions,
  getGlobalTypeNames,
  getMutatorConfigHeaders,
  omitLockedRequestOptions,
  generateAxiosUrl,
  generateOptions,
  generateRequestDateSerializer,
  generateResponseDateDeserializer,
  type GeneratedDateDeserializer,
  type GeneratorDependency,
  type GeneratorMutator,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getAngularFilteredParamsHelperBody,
  getAngularContentTypeMember,
  getAngularJsonBody,
  getAngularJsonParamsExpression,
  getAngularArrayQueryParamDelimiters,
  getAngularObjectParamStrategies,
  hasAngularArrayQueryParamDelimiters,
  getAngularHeadersExpression,
  getArrayResponseSchema,
  getContentTypeExpression,
  getDateHelperNames,
  getHttpClientOptions,
  getIsBodyVerb,
  getQueryParamsEncoding,
  getSchemaOutputTypeRef,
  getSchemaValueRef,
  resolveErrorSchemaAlias,
  getSuccessResponseType,
  getUniqueName,
  hasSchemaImport,
  isBodylessResponse,
  isPrimitiveResponseType,
  isStringNextToBodyless,
  getBaseMediaType,
  isJsonOrNdjsonContentType,
  type GetterResponse,
  GetterPropType,
  getSchemaLibrary,
  getStandardSchemaLibrary,
  qualifyTemplate,
  resolveStandardSchema,
  isFetchBasedHttpClient,
  isOperationInTagBucket,
  isSyntheticDefaultImportsAllow,
  OutputHttpClient,
  pascal,
  toObjectString,
  Verbs,
} from '@orval/core';
import { generateFetchHeader } from '@orval/fetch';

import {
  getAcceptCondition,
  getAcceptExpression,
  getAcceptResponseType,
  getAcceptTypeDefinition,
  getBodyType,
  getJsonResponses,
  getOnlyAccept,
  getResponseAccept,
  getSchemaCondition,
  getRequestedJson,
  hasCustomDefinition,
  type ResponseAccept,
} from './accept';
import type { FrameworkAdapter } from './framework-adapter';
import { logger } from './logger';
import { getHasSignal } from './utils';

export const AXIOS_DEPENDENCIES = [
  {
    exports: [
      {
        name: 'axios',
        default: true,
        values: true,
        syntheticDefaultImport: true,
      },
      { name: 'AxiosRequestConfig' },
      { name: 'AxiosResponse' },
      { name: 'AxiosError' },
    ],
    dependency: 'axios',
  },
] as const satisfies readonly GeneratorDependency[];

export const ANGULAR_HTTP_DEPENDENCIES = [
  {
    exports: [
      { name: 'HttpClient', values: true },
      { name: 'HttpHeaders', values: true },
      { name: 'HttpParams', values: true },
      { name: 'HttpContext' },
    ],
    dependency: '@angular/common/http',
  },
  // Note: 'inject' from @angular/core is already in ANGULAR_QUERY_DEPENDENCIES
  {
    exports: [
      { name: 'lastValueFrom', values: true },
      { name: 'fromEvent', values: true },
    ],
    dependency: 'rxjs',
  },
  {
    exports: [
      { name: 'takeUntil', values: true },
      { name: 'map', values: true },
    ],
    dependency: 'rxjs/operators',
  },
] as const satisfies readonly GeneratorDependency[];

const getSuccessMediaTypes = (response: GetterResponse) =>
  response.types.success
    // A `$ref` response lists its further media types on the first one.
    .flatMap((type) => [type, ...(type.additionalRepresentations ?? [])])
    .map(({ contentType }) => getBaseMediaType(contentType));

/**
 * The type of a success body that `HttpClient` returns unparsed, or `undefined`
 * when the body keeps its schema type. A response that also declares JSON keeps
 * its union. A string that is the only media type next to a response without a
 * body keeps its name, except with `useBrandedTypes`, where the type is
 * `string | void`.
 */
const getRawResponseType = (
  { response }: GeneratorVerbOptions,
  accept: ResponseAccept | undefined,
  useBrandedTypes = false,
): string | undefined => {
  const { blobTypeName = 'Blob' } = response;
  if (accept) {
    const responseTypes = new Set(accept.responseTypes.values());
    if (responseTypes.has('json')) return;
    return [
      ...[...responseTypes].map((type) =>
        type === 'text' ? 'string' : blobTypeName,
      ),
      ...(response.types.success.some(isBodylessResponse) ? ['void'] : []),
    ].join(' | ');
  }
  if (isStringNextToBodyless(response)) {
    // `formatType` can type a binary body as a string.
    if (response.isBlob) return `${blobTypeName} | void`;
    // The string that `HttpClient` returns is not assignable to a branded type.
    return useBrandedTypes ? 'string | void' : response.definition.success;
  }
  const responseType = getSuccessResponseType(response);
  if (
    !responseType ||
    getSuccessMediaTypes(response).some((type) =>
      isJsonOrNdjsonContentType(type),
    )
  ) {
    return;
  }
  return [
    responseType === 'text' ? 'string' : blobTypeName,
    ...(response.declaredSuccess?.bodylessStatuses.length ? ['void'] : []),
  ].join(' | ');
};

/** How a success body of some JSON media types is parsed. */
interface BodyParser {
  contentTypes: string[];
  schema: BodySchema;
  /** The `status` condition of a body with a schema, or `true` for any. */
  condition: string | true;
}

/** How an angular-query request function types and checks a success body. */
interface AngularResponse {
  /** What the request function returns. */
  dataType: string;
  /** Set when the body is validated. */
  validation?: {
    parsers: BodyParser[];
    /** The schemas whose output type `dataType` names. */
    outputNames: string[];
  };
  /** An offered JSON media type has no schema on some status. */
  hasUntypedJson?: boolean;
}

export const getAngularResponse = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): AngularResponse => {
  const { response, override } = verbOptions;
  const requestedJson = getRequestedJson(verbOptions, context);
  const hasUntypedJson = !!requestedJson?.hasUntypedJson;
  // `HttpClient` returns a text or blob body unparsed, so it has no schema to
  // go through.
  const rawResponseType = hasUntypedJson
    ? undefined
    : getRawResponseType(
        verbOptions,
        getResponseAccept(verbOptions, context),
        context.output.override.useBrandedTypes,
      );
  if (rawResponseType) return { dataType: rawResponseType };

  const bodyType = getBodyType(response);
  const schema =
    override.query.runtimeValidation?.enabled &&
    getSchemaLibrary(context.output) !== undefined
      ? getBodySchema(response, bodyType, context)
      : undefined;
  const parsers = schema
    ? getBodyParsers(response, schema, requestedJson, context)
    : [];
  if (!schema || parsers.length === 0) {
    return {
      dataType: hasUntypedJson
        ? 'unknown'
        : response.definition.success || 'unknown',
      hasUntypedJson,
    };
  }

  // The generated parse returns the schema's zod output type, so the declared
  // type (HttpClient generic and Promise return) references the `XOutput`
  // alias — the bare schema name aliases `zod.input`, which diverges under
  // `coerce`, `useDates`, defaults and transforms (#3941).
  return {
    dataType: hasUntypedJson
      ? 'unknown'
      : bodyType === response.definition.success
        ? schema.outputType
        : `${schema.outputType} | void`,
    validation: { parsers, outputNames: hasUntypedJson ? [] : schema.names },
    hasUntypedJson,
  };
};

const getBodyParsers = (
  response: GetterResponse,
  /** The schema of every body. */
  schema: BodySchema,
  requestedJson: ReturnType<typeof getRequestedJson>,
  context: ContextSpec,
): BodyParser[] => {
  // A transformer that sets the type sets it for every status.
  const needsStatus =
    !hasCustomDefinition(response) &&
    (!!requestedJson?.hasUntypedJson ||
      !!response.declaredSuccess?.bodylessStatuses.length);
  const { success } = response.types;
  const contentTypes = requestedJson?.jsonContentTypes ?? [
    success.find((type) => !isBodylessResponse(type))?.contentType ?? '',
  ];
  // The alias of a `$ref` response joins the types of all its media types. A
  // request that names none of them can get any.
  const representations = requestedJson
    ? success.flatMap((type) => type.representations ?? [])
    : [];

  const parsers: BodyParser[] = [];
  for (const contentType of contentTypes) {
    const condition = needsStatus
      ? getSchemaCondition(response, contentType)
      : true;
    if (condition === false) continue;
    const representation = representations.find(
      (type) => type.contentType === contentType,
    );
    const own =
      (representation &&
        getBodySchema(response, representation.value, context)) ??
      schema;
    const same = parsers.find(
      (parser) =>
        parser.schema.schemaRef === own.schemaRef &&
        parser.condition === condition,
    );
    if (same) {
      same.contentTypes.push(contentType);
    } else {
      parsers.push({ contentTypes: [contentType], schema: own, condition });
    }
  }
  return parsers;
};

interface BodySchema {
  schemaRef: string;
  outputType: string;
  names: string[];
  isArray: boolean;
}

/** The generated schema of a body type, or `undefined` when it has none. */
const getBodySchema = (
  { imports }: GetterResponse,
  bodyType: string,
  context: ContextSpec,
): BodySchema | undefined => {
  if (isPrimitiveResponseType(bodyType)) return;
  const errorAlias = resolveErrorSchemaAlias(context);
  const toValueRef = (name: string) => getSchemaValueRef(name, errorAlias);
  // An inline array response (`Item[]`) is validated through its element
  // schema, since the exact-name check never matches it (#3718, #4106).
  const array = getArrayResponseSchema(
    imports,
    bodyType,
    toValueRef,
    context.output,
  );
  if (array) {
    return {
      schemaRef: array.schemaRef,
      outputType: array.outputTypeRef,
      names: array.elementNames,
      isArray: true,
    };
  }
  return hasSchemaImport(imports, bodyType)
    ? {
        schemaRef: toValueRef(bodyType),
        outputType: getSchemaOutputTypeRef(bodyType),
        names: [bodyType],
        isArray: false,
      }
    : undefined;
};

const ANGULAR_HTTP_CLIENT_REQUIRED =
  "`client: 'angular-query'` needs `httpClient: 'angular'`, so set it or omit `httpClient`. Current Angular versions already send `HttpClient` requests with the Fetch API, and older versions enable it with `provideHttpClient(withFetch())`. For a transport other than `HttpClient`, set an `override.mutator` that takes one argument.";

export const generateAngularHttpRequestFunction = (
  verbOptions: GeneratorVerbOptions,
  { route: _route, context }: GeneratorOptions,
) => {
  const {
    headers,
    queryParams,
    operationName,
    response,
    mutator,
    body,
    props,
    verb,
    formData,
    formUrlEncoded,
    override,
    params,
    paramsSerializer,
    paramsFilter,
  } = verbOptions;
  const route = encodeDateRouteParameters(_route, params, context);

  const isRequestOptions = override.requestOptions !== false;
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;
  const hasSignal = getHasSignal({
    overrideQuerySignal: override.query.signal,
  });
  // Check if API has a param named "signal" to avoid conflict with AbortSignal
  const hasSignalParam = props.some((prop) => prop.name === 'signal');

  const bodyForm = generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    body,
    isFormData,
    isFormUrlEncoded,
  });

  const { deserializers, serializer } = getAngularDateHelpers(
    verbOptions,
    context,
  );
  const hasDeserializer = deserializers.some(({ helper }) => helper);
  // Emitted after the operation so its doc comment stays attached to it; the
  // helpers are only referenced at call time, so there is no TDZ issue.
  const dateHelpersImplementation = [
    ...deserializers.map(({ helper }) => helper),
    serializer,
  ]
    .filter((helper) => helper !== undefined)
    .map(({ implementation }) => `\n${implementation}`)
    .join('');
  const serializedBody = serializer
    ? { ...body, implementation: `${serializer.name}(${body.implementation})` }
    : body;

  const isExactOptionalPropertyTypes =
    !!context.output.tsconfig?.compilerOptions?.exactOptionalPropertyTypes;

  // Handle mutator case
  if (mutator) {
    const isAngular = context.output.httpClient === OutputHttpClient.ANGULAR;
    // The built-in Angular params filter would drop a mapped value. A
    // `paramsFilter` takes the values as they are.
    const paramsEncoding =
      isAngular && !paramsFilter
        ? getQueryParamsEncoding(queryParams, 'params')
        : undefined;

    const mutatorConfig = generateMutatorConfig({
      route,
      body: serializedBody,
      headers,
      queryParams,
      response,
      verb,
      isFormData,
      isFormUrlEncoded,
      hasSignal,
      hasSignalParam,
      isExactOptionalPropertyTypes,
      isAngular,
      paramsFilter,
      paramsExpression: paramsEncoding ? 'encodedParams' : undefined,
      arrayTypeName: getGlobalTypeNames(context).array,
    });

    const requestOptions = isRequestOptions
      ? generateMutatorRequestOptions(
          override.requestOptions,
          mutator.hasSecondArg,
        )
      : '';

    const propsImplementation = toObjectString(props, 'implementation');

    return `${override.query.shouldExportHttpClient ? 'export ' : ''}const ${operationName} = (\n    ${propsImplementation}\n ${
      isRequestOptions && mutator.hasSecondArg
        ? `options${context.output.optionsParamRequired ? '' : '?'}: SecondParameter<typeof ${mutator.name}>,`
        : ''
    } ${getSignalDefinition({ hasSignal, hasSignalParam })}) => {
      ${bodyForm}${paramsEncoding ? `\n      ${paramsEncoding}` : ''}
      return ${mutator.name}<${response.definition.success || 'unknown'}>(
      ${mutatorConfig},
      ${requestOptions})${deserializers[0]?.helper ? `.then(${deserializers[0].helper.name})` : ''};
    }
  ${dateHelpersImplementation}`;
  }

  // Generate native Angular HttpClient implementation. Its `HttpClient` and
  // RxJS imports are added only for `httpClient: 'angular'`.
  if (context.output.httpClient !== OutputHttpClient.ANGULAR) {
    throw new Error(ANGULAR_HTTP_CLIENT_REQUIRED);
  }

  const queryProps = toObjectString(props, 'implementation').replace(
    /,\s*$/,
    '',
  );
  const accept = getResponseAccept(verbOptions, context);
  const { dataType, validation, hasUntypedJson } = getAngularResponse(
    verbOptions,
    context,
  );

  if (getSuccessMediaTypes(response).includes('text/event-stream')) {
    logger.warn(
      `${operationName}: \`lastValueFrom\` does not resolve until the server closes the \`text/event-stream\` response. Use \`client: 'fetch'\` to read the events as they arrive.`,
    );
  }

  // Build URL with query params - use httpParams to avoid shadowing the 'params' variable
  const hasQueryParams = queryParams?.schema.name;
  const hasParamsHook = !!(paramsFilter ?? paramsSerializer);
  // The queryParams variable from function props is always named 'params'
  const paramsEncoding =
    hasQueryParams && !hasParamsHook
      ? getQueryParamsEncoding(queryParams, 'params')
      : undefined;
  // Either hook gets the values as they are. A `paramsFilter` gets all of
  // them. A `paramsSerializer` gets what the filter returns or, without one,
  // all but the missing values.
  const filteredParamsExpression =
    paramsSerializer && !paramsFilter
      ? getPresentParamsExpression(queryParams?.requiredNullableKeys)
      : buildAngularParamsFilterExpression({
          recordTypeName: getGlobalTypeNames(context).record,
          arrayTypeName: getGlobalTypeNames(context).array,
          paramsExpression: hasParamsHook
            ? 'params ?? {}'
            : getAngularJsonParamsExpression({
                paramsExpression: paramsEncoding ? 'encodedParams' : 'params',
                queryParams,
                queryObjectSerialization:
                  override.angular.queryObjectSerialization,
                useBigInt: override.useBigInt,
              }),
          requiredNullableParamKeys: queryParams?.requiredNullableKeys,
          objectParamStrategies: getAngularObjectParamStrategies({
            queryParams,
            paramsSerializer,
            paramsFilter,
            queryObjectSerialization: override.angular.queryObjectSerialization,
          }),
          arrayDelimiters: getAngularArrayQueryParamDelimiters({
            queryParams,
            paramsSerializer,
            paramsFilter,
          }),
          paramsFilter,
          useSharedHelper: true,
        });
  // As in the `angular` client, the hooks also run when the caller passes no
  // params, and `HttpClient` gets what they return.
  const httpParamsExpression = paramsSerializer
    ? `${paramsSerializer.name}(${filteredParamsExpression})`
    : paramsFilter
      ? filteredParamsExpression
      : `params ? new HttpParams({ fromObject: ${filteredParamsExpression} }) : undefined`;
  const urlConstruction = hasQueryParams
    ? `${paramsEncoding ? `${paramsEncoding}\n    ` : ''}const httpParams = ${httpParamsExpression};
    const url = \`${route}\`;`
    : `const url = \`${route}\`;`;

  // Build request options
  const httpOptions: string[] = [];
  if (hasQueryParams) {
    httpOptions.push(
      isExactOptionalPropertyTypes
        ? '...(httpParams ? { params: httpParams } : {})'
        : 'params: httpParams',
    );
  }
  // A declared `Accept` header parameter cannot replace this value, because
  // `responseType` reads the response as that media type.
  const onlyAccept = accept ? undefined : getOnlyAccept(verbOptions, context);
  const acceptValue = accept ? '$accept' : onlyAccept?.value;
  const jsonBody = getIsBodyVerb(verb)
    ? getAngularJsonBody({
        body,
        implementation: serializedBody.implementation,
        useBigInt: override.useBigInt,
      })
    : undefined;
  const declaredHeaders = headers
    ? getAngularHeadersExpression(
        'headers ?? {}',
        headers.requiredNullableKeys,
        getGlobalTypeNames(context).array,
      )
    : undefined;
  const requestHeaders = jsonBody
    ? `{ ${getAngularContentTypeMember(jsonBody)}${declaredHeaders ? `, ...${declaredHeaders}` : ''} }`
    : declaredHeaders;
  if (requestHeaders) {
    httpOptions.push(
      `headers: new HttpHeaders(${requestHeaders})${acceptValue ? `.set('Accept', ${acceptValue})` : ''}`,
    );
  } else if (acceptValue) {
    httpOptions.push(`headers: { Accept: ${acceptValue} }`);
  }

  // Use only success response content types to determine responseType
  // (response.contentTypes includes error responses which may be JSON and would
  // incorrectly prevent text/blob responseType from being set)
  const acceptResponseType = accept && getAcceptResponseType(accept);
  const dependsOnAccept = !!acceptResponseType && !acceptResponseType.constant;
  const constantResponseType = acceptResponseType
    ? acceptResponseType.constant
    : (onlyAccept?.responseType ?? getSuccessResponseType(response));
  const responseTypeOption = dependsOnAccept
    ? '$responseType'
    : constantResponseType && constantResponseType !== 'json'
      ? `'${constantResponseType}'`
      : undefined;
  if (responseTypeOption) {
    httpOptions.push(`responseType: ${responseTypeOption}`);
  }

  const readsStatus = !!validation?.parsers.some(
    ({ condition }) => condition !== true,
  );
  const readsContentType =
    !!accept &&
    !validation &&
    hasDeserializer &&
    (deserializers.length > 1 ||
      deserializers.some(({ helper }) => helper?.takesContentType));
  if (readsStatus || readsContentType) httpOptions.push(`observe: 'response'`);

  const acceptDeclarations = acceptResponseType
    ? `const $accept = ${getAcceptExpression(accept, headers)};
    ${dependsOnAccept ? `const $responseType = ${acceptResponseType.expression};\n    ` : ''}`
    : '';

  const optionsStr =
    httpOptions.length > 0 ? `, { ${httpOptions.join(', ')} }` : '';

  // Build the HTTP method call
  let httpCall: string;
  const httpGeneric = responseTypeOption ? '' : `<${dataType}>`;
  const bodyArg =
    isFormData && body.formData
      ? 'formData'
      : isFormUrlEncoded && body.formUrlEncoded
        ? 'formUrlEncoded'
        : body.definition
          ? (jsonBody?.implementation ?? serializedBody.implementation)
          : '';

  // The overloads of `http.get()` and the like take one literal `responseType`.
  // `request()` also takes one that is only known at run time.
  const requestVerb = dependsOnAccept ? 'query' : verb;
  switch (requestVerb) {
    case 'get':
    case 'head': {
      httpCall = `http.${verb}${httpGeneric}(url${optionsStr})`;
      break;
    }
    case 'delete': {
      httpCall = bodyArg
        ? `http.${verb}${httpGeneric}(url, { ${httpOptions.length > 0 ? httpOptions.join(', ') + ', ' : ''}body: ${bodyArg} })`
        : `http.${verb}${httpGeneric}(url${optionsStr})`;
      break;
    }
    case 'query': {
      // `HttpClient.query()` exists from Angular 22.3 on; `request()` sends the
      // same request on every version.
      const queryOptions = [
        ...httpOptions,
        ...(bodyArg && verb !== 'get' && verb !== 'head'
          ? [`body: ${bodyArg}`]
          : []),
      ];
      httpCall = `http.request${httpGeneric}('${verb.toUpperCase()}', url${queryOptions.length > 0 ? `, { ${queryOptions.join(', ')} }` : ''})`;
      break;
    }
    default: {
      // post, put, patch
      httpCall = `http.${verb}${httpGeneric}(url, ${bodyArg || 'undefined'}${optionsStr})`;
      break;
    }
  }

  const mediaType = readsContentType ? '$contentType' : '$accept';
  // Dates are converted before the validation runs, since `zod.date()` rejects
  // the wire string. A validated call is typed as the schema output, which need
  // not overlap the type the deserializer takes.
  // The deserializer exists only for a JSON success body, which never sets a
  // `responseType` option, so the call keeps its `HttpClient` generic here.
  const convertDates = (jsonContentTypes?: string[]) => {
    let used = deserializers;
    if (jsonContentTypes) {
      // JSON without a schema has no deserializer, but a server can ignore
      // `Accept` and send the JSON that has one.
      const helpers = deserializers.filter(({ helper }) => helper);
      const own = helpers.filter(({ contentTypes }) =>
        contentTypes.some((type) => jsonContentTypes.includes(type)),
      );
      used = own.length > 0 ? own : helpers;
    }
    return used
      .map(({ helper, contentTypes, dataType: jsonType }, index) => {
        const value = helper
          ? `${helper.name}(data${
              validation ? ' as unknown' : ''
            } as ${jsonType}${accept && helper.takesContentType ? `, ${mediaType}` : ''})`
          : 'data';
        return index === used.length - 1
          ? value
          : `${getAcceptCondition(contentTypes, mediaType)} ? ${value} : `;
      })
      .join('');
  };
  const validate = (
    schemaRef: string,
    options: Pick<EmitResponseValidationOptions, 'context' | 'inputExpression'>,
  ) =>
    emitResponseValidation({
      ...options,
      schemaRef,
      operationName,
      strategy: override.query.runtimeValidation?.strategy ?? 'throw',
      standardSchema: resolveStandardSchema(
        context.output,
        override.query.runtimeValidation,
      ),
    });

  let responseDeclaration = '';
  if (validation && (readsStatus || validation.parsers.length > 1)) {
    let parsed = dataType === 'unknown' ? 'data' : `data as ${dataType}`;
    for (const [index, parser] of [...validation.parsers.entries()].reverse()) {
      const { contentTypes, schema, condition } = parser;
      const isHandled = (type: string) =>
        contentTypes.includes(type) ||
        validation.parsers
          .slice(0, index)
          .some(
            (it) => it.condition === true && it.contentTypes.includes(type),
          );
      const isLast =
        !accept || [...accept.responseTypes.keys()].every(isHandled);
      const acceptCondition = getAcceptCondition(contentTypes);
      const conditions = [
        ...(isLast
          ? []
          : [
              contentTypes.length > 1
                ? `(${acceptCondition})`
                : acceptCondition,
            ]),
        ...(condition === true ? [] : [condition]),
      ].join(' && ');
      const value = validate(schema.schemaRef, {
        context: 'clone-expression',
        inputExpression: hasDeserializer ? convertDates(contentTypes) : 'data',
      });
      parsed = conditions ? `${conditions} ? ${value} : ${parsed}` : value;
    }
    httpCall += `.pipe(map((${readsStatus ? '{ status, body: data }' : 'data'}) => ${parsed}))`;
  } else if (readsContentType) {
    // A referenced response has its own dispatcher, including profile parameters.
    const offered = JSON.stringify([...accept.responseTypes.keys()]);
    const selectType =
      deserializers.length === 1
        ? "headers.get('Content-Type') ?? $accept"
        : `${offered}.find(type => type.split(';')[0]?.trim().toLowerCase() === received) ?? $accept`;
    httpCall += `.pipe(map(({ headers, body: data }) => {
      ${dependsOnAccept ? "if ($responseType !== 'json') return data;\n      " : ''}${deserializers.length > 1 ? "const received = headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();\n      " : ''}const $contentType = ${selectType};
      return ${convertDates()};
    }))`;
  } else {
    // The pipes take JSON with a schema, so another body bypasses them.
    const pipedContentTypes =
      accept && hasUntypedJson
        ? validation?.parsers[0].contentTypes
        : undefined;
    const pipeCondition = pipedContentTypes
      ? getAcceptCondition(pipedContentTypes)
      : dependsOnAccept && (hasDeserializer || validation)
        ? `$responseType === 'json'`
        : undefined;
    if (pipeCondition) {
      responseDeclaration = `const $response = ${httpCall};\n    `;
      httpCall = '$response';
    }
    if (hasDeserializer) {
      httpCall += `.pipe(map((data) => ${convertDates(pipedContentTypes)}))`;
    }
    if (validation) {
      httpCall += validate(validation.parsers[0].schema.schemaRef, {
        context: 'rxjs-map',
      });
    }
    if (pipeCondition) {
      httpCall = `${pipeCondition} ? ${httpCall} : $response`;
    }
  }

  // For Angular, we use takeUntil with fromEvent to handle AbortSignal cancellation
  // This follows the pattern from TanStack Query Angular documentation
  // Note: signal can be null (from RequestInit), so we accept null | undefined
  const optionTypes = [
    ...(hasSignal ? ['signal?: AbortSignal | null'] : []),
    ...(accept
      ? [
          `accept?: ${accept.typeName}${isExactOptionalPropertyTypes ? ' | undefined' : ''}`,
        ]
      : []),
  ];
  const optionsParam =
    optionTypes.length > 0 ? `options?: { ${optionTypes.join('; ')} }` : '';

  // Build additional params after http, handling empty queryProps properly
  const additionalParams = [queryProps, optionsParam]
    .filter(Boolean)
    .join(', ');

  // Note: http parameter is passed from the inject* function which has injection context
  return `${override.query.shouldExportHttpClient ? 'export ' : ''}const ${operationName} = (
    http: HttpClient${additionalParams ? `,\n    ${additionalParams}` : ''}
  ): ${getGlobalTypeNames(context).promise}<${dataType}> => {
    ${bodyForm}
    ${urlConstruction}
    ${acceptDeclarations}${responseDeclaration}const request$ = ${httpCall};
${
  hasSignal
    ? `    if (options?.signal) {
      return lastValueFrom(request$.pipe(takeUntil(fromEvent(options.signal, 'abort'))));
    }
`
    : ''
}    return lastValueFrom(request$);
  }
${accept ? `\n${getAcceptTypeDefinition(accept)}\n` : ''}${dateHelpersImplementation}`;
};

/**
 * The query params without `undefined` and `null` values. A required nullable
 * param keeps its `null`.
 */
const getPresentParamsExpression = (requiredNullableKeys: string[] = []) => {
  const keepsNull =
    requiredNullableKeys.length > 0
      ? ` || (value === null && ${JSON.stringify(requiredNullableKeys)}.includes(key))`
      : '';
  return `Object.fromEntries(Object.entries(params ?? {}).filter(([${keepsNull ? 'key' : ''}, value]) => value != null${keepsNull}))`;
};

/** The conversion of the JSON bodies that have the same schemas. */
interface ResponseDeserializer {
  contentTypes: string[];
  dataType: string;
  /** `undefined` when the bodies hold no dates. */
  helper?: GeneratedDateDeserializer;
}

// The request and the query cache must agree on which bodies contain dates.
export const getAngularDateResponses = (
  verbOptions: GeneratorVerbOptions,
  context: GeneratorOptions['context'],
) => {
  const { response, mutator, override } = verbOptions;
  const groups = getJsonResponses(verbOptions, context) ?? [
    { contentTypes: [], response },
  ];
  if (
    mutator ||
    !response.hasUntypedJson ||
    !override.query.runtimeValidation?.enabled
  )
    return groups;
  const result = getAngularResponse(verbOptions, context);
  // Only a status or media-type guard keeps untyped bodies out of the converter.
  if (
    !result.validation ||
    !(
      result.hasUntypedJson ||
      result.validation.parsers.some(({ condition }) => condition !== true)
    )
  )
    return groups;
  return groups.map((group) => ({
    ...group,
    response: { ...group.response, hasUntypedJson: false },
  }));
};

/**
 * The `useDatesTransform` helpers of an angular-query operation:
 * `deserialize{Op}Response` for its JSON success body and
 * `serialize{Op}Request` for its JSON request body, each only when there is
 * something to convert. JSON media types with different schemas each get a
 * deserializer. A Valibot or Effect schema converts the date strings itself
 * and rejects a `Date`, and a body typed through a mutator's `BodyType` need
 * not have the schema's shape.
 */
const getAngularDateHelpers = (
  verbOptions: GeneratorVerbOptions,
  context: GeneratorOptions['context'],
): {
  deserializers: ResponseDeserializer[];
  serializer?: ReturnType<typeof generateRequestDateSerializer>;
} => {
  const { operationName, body, props, verb, mutator, override } = verbOptions;
  if (!override.useDatesTransform || getStandardSchemaLibrary(context.output)) {
    return { deserializers: [] };
  }

  const takenNames = new Set(props.map(({ name }) => name));
  const deserializers = getAngularDateResponses(verbOptions, context).map(
    ({ contentTypes, response: jsonResponse }) => {
      const name = getUniqueName(
        getDateHelperNames(operationName).deserializer,
        takenNames,
      );
      const helper = generateResponseDateDeserializer({
        operationName,
        response: jsonResponse,
        context,
        name,
        // A mutator gets no `Accept` value to choose the JSON with.
        parsesJsonBranch: !mutator,
      });
      if (helper) takenNames.add(name);
      return {
        contentTypes,
        dataType: jsonResponse.definition.success || 'unknown',
        helper,
      };
    },
  );
  const serializer =
    getIsBodyVerb(verb) && !mutator?.bodyTypeName
      ? generateRequestDateSerializer({
          operationName,
          body,
          context,
          props,
          // `HttpClient` sends a string body as it is, not as JSON.
          wrapValueBody: true,
        })
      : undefined;

  return { deserializers, serializer };
};
export const generateAxiosRequestFunction = (
  {
    headers,
    queryParams,
    operationName,
    urlHelperName,
    response,
    mutator,
    body,
    props: _props,
    verb,
    formData,
    formUrlEncoded,
    override,
    paramsSerializer,
    params,
  }: GeneratorVerbOptions,
  { route: _route, context }: GeneratorOptions,
  adapter: FrameworkAdapter,
) => {
  const props = adapter.transformProps(_props);
  const route = encodeDateRouteParameters(_route, params, context);

  const unrefStatements = adapter.getRequestUnrefStatements(props);

  const isRequestOptions = override.requestOptions !== false;
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;
  const hasSignal = getHasSignal({
    overrideQuerySignal: override.query.signal,
  });
  // Check if API has a param named "signal" to avoid conflict with AbortSignal
  const hasSignalParam = _props.some((prop) => prop.name === 'signal');

  const isExactOptionalPropertyTypes =
    !!context.output.tsconfig?.compilerOptions?.exactOptionalPropertyTypes;

  const bodyForm = generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    body,
    isFormData,
    isFormUrlEncoded,
  });

  // A Valibot or Effect schema type keeps date strings typed as strings here.
  const useDatesTransform =
    override.useDatesTransform && !getStandardSchemaLibrary(context.output);
  const dateDeserializer = useDatesTransform
    ? generateResponseDateDeserializer({ operationName, response, context })
    : undefined;
  // Emitted AFTER the operation block: the orval writer prepends the
  // operation's doc comment to this implementation string, so the operation
  // const must come first to keep the JSDoc attached to it. The deserializer
  // is only referenced inside the operation body (executed at call time), so
  // the later declaration has no TDZ issue.
  const dateDeserializerImplementation = dateDeserializer
    ? `\n${dateDeserializer.implementation}`
    : '';
  const thenDateDeserializer = dateDeserializer
    ? `.then(${dateDeserializer.name})`
    : '';

  // A body-less verb (GET/HEAD) never wires `body.implementation` into
  // `data:` (see `bodyForRequest` below), so a serializer generated for one
  // would be an unreferenced `const` — a consumer building with
  // `noUnusedLocals`/`no-unused-vars` would fail on it.
  const requestSerializer =
    useDatesTransform && getIsBodyVerb(verb)
      ? generateRequestDateSerializer({ operationName, body, context })
      : undefined;
  const requestSerializerImplementation = requestSerializer
    ? `\n${requestSerializer.implementation}`
    : '';
  // Only `implementation` is swapped: it is the identifier both
  // generateBodyOptions and generateBodyMutatorConfig drop into `data:`.
  // `body` itself stays intact for `definition`, the form-data path, and the
  // mutator bodyTypeName rewrite.
  const bodyForRequest = requestSerializer
    ? {
        ...body,
        implementation: `${requestSerializer.name}(${body.implementation})`,
      }
    : body;

  if (mutator) {
    const mutatorConfig = generateMutatorConfig({
      route,
      body: bodyForRequest,
      headers,
      queryParams,
      response,
      verb,
      isFormData,
      isFormUrlEncoded,
      hasSignal,
      hasSignalParam,
      isExactOptionalPropertyTypes,
    });

    const propsImplementation = toObjectString(
      props.map((prop) =>
        mutator.bodyTypeName &&
        body.definition &&
        prop.type === GetterPropType.BODY &&
        prop.implementation.endsWith(`: ${body.definition}`)
          ? {
              ...prop,
              implementation: `${prop.implementation.slice(
                0,
                -body.definition.length,
              )}${mutator.bodyTypeName}<${body.definition}>`,
            }
          : prop,
      ),
      'implementation',
    );

    const requestOptions = isRequestOptions
      ? generateMutatorRequestOptions(
          override.requestOptions,
          mutator.hasSecondArg,
          override.lockedRequestOptions,
          getMutatorConfigHeaders({ body: bodyForRequest, headers }),
        )
      : '';

    if (mutator.isHook) {
      const hookSecondArg =
        isRequestOptions && mutator.hasSecondArg
          ? `options${context.output.optionsParamRequired ? '' : '?'}: ${omitLockedRequestOptions(`SecondParameter<ReturnType<typeof ${mutator.name}>>`, override.lockedRequestOptions, context.output.optionsParamRequired)},`
          : '';

      const callback = `(\n    ${propsImplementation}\n ${hookSecondArg}${getSignalDefinition({ hasSignal, hasSignalParam })}) => {
        ${unrefStatements}
        ${bodyForm}
        return ${operationName}(
          ${mutatorConfig},
          ${requestOptions})${thenDateDeserializer};
        }`;

      return `${
        override.query.shouldExportMutatorHooks ? 'export ' : ''
      }const use${pascal(operationName)}Hook = () => {
        const ${operationName} = ${mutator.name}<${
          response.definition.success || 'unknown'
        }>();

        return ${adapter.wrapHookMutatorCallback(callback, operationName)}
      }
    ${dateDeserializerImplementation}${requestSerializerImplementation}`;
    }

    return `${override.query.shouldExportHttpClient ? 'export ' : ''}const ${operationName} = (\n    ${propsImplementation}\n ${
      isRequestOptions && mutator.hasSecondArg
        ? `options${context.output.optionsParamRequired ? '' : '?'}: ${omitLockedRequestOptions(`SecondParameter<typeof ${mutator.name}>`, override.lockedRequestOptions, context.output.optionsParamRequired)},`
        : ''
    }${getSignalDefinition({ hasSignal, hasSignalParam })}) => {
      ${unrefStatements}
      ${bodyForm}
      return ${mutator.name}<${response.definition.success || 'unknown'}>(
      ${mutatorConfig},
      ${requestOptions})${thenDateDeserializer};
    }
  ${dateDeserializerImplementation}${requestSerializerImplementation}`;
  }

  const isSyntheticDefaultImportsAllowed = isSyntheticDefaultImportsAllow(
    context.output.tsconfig,
  );

  const jsonScalarBody = generateJsonScalarBody({
    body,
    source: bodyForRequest.implementation,
    props,
    verb,
  });
  const options = generateOptions({
    route,
    body: jsonScalarBody.body,
    headers,
    queryParams,
    response,
    verb,
    requestOptions: override.requestOptions,
    lockedRequestOptions: override.lockedRequestOptions,
    isFormData,
    isFormUrlEncoded,
    paramsSerializer,
    paramsSerializerOptions: override.paramsSerializerOptions,
    isExactOptionalPropertyTypes,
    hasSignal,
    hasSignalParam,
  });

  const optionsArgs = generateRequestOptionsArguments({
    isRequestOptions,
    lockedRequestOptions: override.lockedRequestOptions,
    hasSignal,
    hasSignalParam,
  });

  const queryProps = toObjectString(props, 'implementation');

  const urlProps = props.filter(
    (prop) =>
      prop.type === GetterPropType.PARAM ||
      prop.type === GetterPropType.NAMED_PATH_PARAMS ||
      prop.type === GetterPropType.QUERY_PARAM,
  );
  const axiosRef = `axios${isSyntheticDefaultImportsAllowed ? '' : '.default'}`;
  const urlImplementation = generateAxiosUrl({
    functionName: urlHelperName ?? camel(`get-${operationName}-url`),
    propsImplementation: toObjectString(urlProps, 'implementation'),
    route,
    axiosRef,
    hasQueryParams: !!queryParams,
    dateOnlyParams: queryParams?.dateOnlyParams,
    beforeReturn: adapter.getRequestUnrefStatements(urlProps),
    paramsSerializer: paramsSerializer?.name,
    paramsSerializerOptions: override.paramsSerializerOptions,
  });

  const httpRequestFunctionImplementation = `${override.query.shouldExportHttpClient ? 'export ' : ''}const ${operationName} = (\n    ${queryProps} ${optionsArgs} ): ${getGlobalTypeNames(context).promise}<AxiosResponse<${
    response.definition.success || 'unknown'
  }>> => {
    ${unrefStatements}
    ${bodyForm}${jsonScalarBody.statements}
    return axios${
      isSyntheticDefaultImportsAllowed ? '' : '.default'
    }.${verb === Verbs.QUERY ? 'request' : verb}(${options})${
      dateDeserializer
        ? // An adapter can leave out the headers or spell them in any casing.
          `.then((res) => { res.data = ${dateDeserializer.name}(res.data${dateDeserializer.takesContentType ? `, ${getContentTypeExpression('res.headers')}` : ''}); return res; })`
        : ''
    };
  }
${dateDeserializerImplementation}${requestSerializerImplementation}
${urlImplementation}`;

  return httpRequestFunctionImplementation;
};

export const generateRequestOptionsArguments = ({
  isRequestOptions,
  lockedRequestOptions,
  hasSignal,
  hasSignalParam = false,
}: {
  isRequestOptions: boolean;
  lockedRequestOptions?: Record<string, unknown>;
  hasSignal: boolean;
  hasSignalParam?: boolean;
}) => {
  if (isRequestOptions) {
    return `options?: ${omitLockedRequestOptions('AxiosRequestConfig', lockedRequestOptions)}\n`;
  }

  return getSignalDefinition({ hasSignal, hasSignalParam });
};

export const getSignalDefinition = ({
  hasSignal,
  hasSignalParam = false,
}: {
  hasSignal: boolean;
  hasSignalParam?: boolean;
}): string => {
  if (!hasSignal) {
    return '';
  }
  const signalVar = hasSignalParam ? 'querySignal' : 'signal';
  return `${signalVar}?: AbortSignal\n`;
};

export const getQueryArgumentsRequestType = (
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
  useRuntimeFetcher?: boolean,
  lockedRequestOptions?: Record<string, unknown>,
) => {
  const omitLocked = (type: string) =>
    omitLockedRequestOptions(type, lockedRequestOptions);

  if (!mutator) {
    const { name, type } = getHttpClientOptions(httpClient);
    const requestType = `${name}?: ${omitLocked(type)}`;
    return httpClient === OutputHttpClient.FETCH && useRuntimeFetcher
      ? `${requestType}, fetcher?: typeof globalThis.fetch`
      : requestType;
  }

  if (mutator.hasSecondArg && !mutator.isHook) {
    return `request?: ${omitLocked(`SecondParameter<typeof ${mutator.name}>`)}`;
  }

  if (mutator.hasSecondArg && mutator.isHook) {
    return `request?: ${omitLocked(`SecondParameter<ReturnType<typeof ${mutator.name}>>`)}`;
  }

  return '';
};

// The hook's `fetcher` option, folded into the request options for the shared
// runtime, whose request functions read a per-call fetch from `options.fetch`.
const FETCHER_OPTION = ', ...(fetcherFn ? { fetch: fetcherFn } : {})';

export const getQueryOptions = ({
  isRequestOptions,
  mutator,
  isExactOptionalPropertyTypes,
  hasSignal,
  httpClient,
  hasSignalParam = false,
  useRuntimeFetcher = false,
  fetcherInOptions = false,
  acceptExpression,
}: {
  isRequestOptions: boolean;
  mutator?: GeneratorMutator;
  isExactOptionalPropertyTypes: boolean;
  hasSignal: boolean;
  httpClient: OutputHttpClient;
  hasSignalParam?: boolean;
  useRuntimeFetcher?: boolean;
  /** The shared runtime takes the fetcher as `options.fetch`, not a third argument. */
  fetcherInOptions?: boolean;
  /** The media type for an operation that can pick one of several. */
  acceptExpression?: string;
}) => {
  // Use querySignal if API has a param named "signal" to avoid conflict
  const signalVar = hasSignalParam ? 'querySignal' : 'signal';
  // Only use explicit `signal: querySignal` when there's a naming conflict
  const signalProp = hasSignalParam ? `signal: ${signalVar}` : 'signal';

  if (!mutator && isRequestOptions) {
    const options = `${getHttpClientOptions(httpClient).name}Options`;
    const passesFetcher =
      httpClient === OutputHttpClient.FETCH && useRuntimeFetcher;
    const fetcherArg = passesFetcher && !fetcherInOptions ? ', fetcherFn' : '';
    const extraOptions = acceptExpression
      ? `, accept: ${acceptExpression}`
      : passesFetcher && fetcherInOptions
        ? FETCHER_OPTION
        : '';

    if (!hasSignal) {
      // Angular's generated HttpClient function only accepts an options object
      // for AbortSignal and `accept`.
      if (httpClient === OutputHttpClient.ANGULAR) {
        return acceptExpression ? `{ accept: ${acceptExpression} }` : '';
      }
      return extraOptions
        ? `{ ...${options}${extraOptions} }`
        : `${options}${fetcherArg}`;
    }

    return `{ ${
      isExactOptionalPropertyTypes
        ? `...(${signalVar} ? { ${signalProp} } : {})`
        : signalProp
    }, ...${options}${extraOptions} }${fetcherArg}`;
  }

  // For Angular mutators with hasSecondArg, pass http through options parameter
  // http is injected in the queryOptionsFn and passed here as the second arg to the mutator
  if (mutator?.hasSecondArg && httpClient === OutputHttpClient.ANGULAR) {
    if (!hasSignal) {
      return 'http';
    }
    return `http, ${signalVar}`;
  }

  if (mutator?.hasSecondArg && isRequestOptions) {
    if (!hasSignal) {
      return 'requestOptions';
    }

    // Axios and Angular mutators: signal is a separate argument
    // Fetch mutators: signal is wrapped in options object
    return httpClient === OutputHttpClient.AXIOS ||
      httpClient === OutputHttpClient.ANGULAR
      ? `requestOptions, ${signalVar}`
      : `{ ${signalProp}, ...requestOptions }`;
  }

  if (hasSignal) {
    // Axios: signal is always separate
    // Angular with mutator: signal is separate (mutator pattern)
    // Angular without mutator: signal is wrapped (native pattern)
    // Fetch/other: signal is wrapped
    if (httpClient === OutputHttpClient.AXIOS) {
      return signalVar;
    }
    if (httpClient === OutputHttpClient.ANGULAR && mutator) {
      return signalVar;
    }
    return `{ ${signalProp}${acceptExpression ? `, accept: ${acceptExpression}` : ''} }`;
  }

  return acceptExpression ? `{ accept: ${acceptExpression} }` : '';
};

// Angular passes `http` as the mutator's second argument, so its output never
// reads the `request` option.
const usesMutatorRequestOptions = (
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
) => !!mutator?.hasSecondArg && httpClient !== OutputHttpClient.ANGULAR;

export const getHookOptions = ({
  isRequestOptions,
  httpClient,
  mutator,
  useRuntimeFetcher = false,
  hasSignal = true,
}: {
  isRequestOptions: boolean;
  httpClient: OutputHttpClient;
  mutator?: GeneratorMutator;
  useRuntimeFetcher?: boolean;
  hasSignal?: boolean;
}) => {
  if (!isRequestOptions) {
    return '';
  }

  let value = 'const {query: queryOptions';

  if (!mutator && !(httpClient === OutputHttpClient.ANGULAR && !hasSignal)) {
    const { name } = getHttpClientOptions(httpClient);
    value += `, ${name}: ${name}Options`;
    if (httpClient === OutputHttpClient.FETCH && useRuntimeFetcher) {
      value += ', fetcher: fetcherFn';
    }
  }

  if (usesMutatorRequestOptions(httpClient, mutator)) {
    value += ', request: requestOptions';
  }

  value += '} = options ?? {};';

  return value;
};

// Helper to deduplicate union type string: "A | B | B" -> "A | B"
const dedupeUnionTypes = (types: string): string => {
  if (!types) return types;
  // Split by '|', trim spaces, filter out empty, and dedupe using a Set
  const unique = [
    ...new Set(
      types
        .split('|')
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
  return unique.join(' | ');
};

export const getQueryErrorType = (
  operationName: string,
  response: GetterResponse,
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
  forceSuccessResponse?: boolean,
  includeHttpErrorResponse?: boolean,
) => {
  const errorsType = dedupeUnionTypes(response.definition.errors || 'unknown');

  if (mutator) {
    const errorTypeArgument =
      isFetchBasedHttpClient(httpClient) && includeHttpErrorResponse
        ? response.types.errors.length > 0
          ? `${operationName}ResponseError`
          : 'never'
        : errorsType;
    return mutator.hasErrorType
      ? `${mutator.default ? pascal(operationName) : ''}ErrorType<${errorTypeArgument}>`
      : errorsType;
  }

  if (httpClient === OutputHttpClient.AXIOS) {
    return `AxiosError<${errorsType}>`;
  }

  if (httpClient === OutputHttpClient.KY) {
    return `KyRequestError<${errorsType}>`;
  }

  // With `forceSuccessResponse`, the fetch client narrows its return type to
  // the success body and throws `globalThis.Error & { info?, status? }` on
  // non-2xx responses instead of returning the error body. TError must match
  // that thrown shape rather than the raw OpenAPI error type. See #3300.
  if (forceSuccessResponse) {
    return `globalThis.Error & { info?: ${errorsType}; status?: number }`;
  }

  return errorsType;
};

/**
 * Options destructuring at the top of `get/useXxxMutationOptions`. The mutation
 * key is read from the hoisted `getXxxMutationKey()` getter emitted by the
 * mutation generator.
 */
export const getHooksOptionImplementation = (
  isRequestOptions: boolean,
  httpClient: OutputHttpClient,
  mutationKeyFnName: string,
  mutator?: GeneratorMutator,
  useRuntimeFetcher?: boolean,
  omitsOptions = false,
) => {
  const fetcherOption =
    httpClient === OutputHttpClient.FETCH && useRuntimeFetcher
      ? ', fetcher: fetcherFn'
      : '';
  const { name } = getHttpClientOptions(httpClient);
  const options = omitsOptions
    ? ''
    : `, ${name}: ${name}Options${fetcherOption}`;

  return isRequestOptions
    ? `const mutationKey = ${mutationKeyFnName}();
const {mutation: mutationOptions${
        mutator
          ? usesMutatorRequestOptions(httpClient, mutator)
            ? ', request: requestOptions'
            : ''
          : options
      }} = options ?
      options.mutation && 'mutationKey' in options.mutation && options.mutation.mutationKey ?
      options
      : {...options, mutation: {...options.mutation, mutationKey}}
      : {mutation: { mutationKey, }${usesMutatorRequestOptions(httpClient, mutator) ? ', request: undefined' : ''}${mutator || omitsOptions ? '' : `, ${name}: undefined`}};`
    : '';
};

export const getMutationRequestArgs = (
  isRequestOptions: boolean,
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
  useRuntimeFetcher?: boolean,
  fetcherInOptions = false,
  hasAccept = false,
  omitsOptions = false,
) => {
  const passesFetcher =
    httpClient === OutputHttpClient.FETCH && useRuntimeFetcher;
  const options =
    passesFetcher && fetcherInOptions
      ? `{ ...fetchOptions${FETCHER_OPTION} }`
      : hasAccept
        ? `{ ...${getHttpClientOptions(httpClient).name}Options, accept: options?.accept }`
        : `${getHttpClientOptions(httpClient).name}Options`;
  const fetcherArg = passesFetcher && !fetcherInOptions ? ', fetcherFn' : '';

  // For Angular mutators with hasSecondArg, pass http (which is injected in inject* fn)
  // http is required as first param so no assertion needed
  if (mutator?.hasSecondArg && httpClient === OutputHttpClient.ANGULAR) {
    return 'http';
  }

  return isRequestOptions
    ? mutator
      ? mutator.hasSecondArg
        ? 'requestOptions'
        : ''
      : omitsOptions
        ? ''
        : `${options}${fetcherArg}`
    : '';
};

export const getQueryHeader: ClientHeaderBuilder = (params) => {
  if (isFetchBasedHttpClient(params.output.httpClient)) {
    return generateFetchHeader(params);
  }

  if (params.output.httpClient === OutputHttpClient.ANGULAR) {
    const relevantVerbs = Object.values(params.verbOptions).filter(
      (verbOption) => isOperationInTagBucket(verbOption, params.tag),
    );
    // A `paramsFilter` replaces the helper, and so does a `paramsSerializer`
    // unless a mutator sends the request.
    const usesFilterParams = relevantVerbs.some(
      (v) =>
        v.queryParams &&
        !v.paramsFilter &&
        (!v.paramsSerializer || !!v.mutator),
    );
    // Object query params (deepObject, exploded form) need the helper's
    // object-serialization overload, as in the Angular client.
    const hasObjectParams = relevantVerbs.some(
      (v) =>
        !!v.queryParams?.objectQueryParams?.length &&
        Object.keys(
          getAngularObjectParamStrategies({
            queryParams: v.queryParams,
            paramsSerializer: v.paramsSerializer,
            paramsFilter: v.paramsFilter,
            queryObjectSerialization:
              v.override.angular.queryObjectSerialization,
          }),
        ).length > 0,
    );

    return usesFilterParams
      ? qualifyTemplate(
          getAngularFilteredParamsHelperBody({
            hasObjectParams,
            hasArrayDelimiters: relevantVerbs.some(
              hasAngularArrayQueryParamDelimiters,
            ),
            useBigInt: params.output.override.useBigInt,
          }),
          params,
        )
      : '';
  }

  return '';
};
