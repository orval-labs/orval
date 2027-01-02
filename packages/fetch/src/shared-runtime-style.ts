import path from 'node:path';

import {
  assertSafeResponseStatusKey,
  camel,
  type ClientExtraFilesBuilder,
  type ClientFileBuilder,
  type ContextSpec,
  emitResponseValidation,
  encodeDateRouteParameters,
  type ErrorResponseSchema,
  generateFormDataAndUrlEncodedFunction,
  generateRequestDateSerializer,
  generateVerbImports,
  type GeneratorClient,
  type GeneratorImport,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getFileInfo,
  getGlobalTypeNames,
  getModuleImportExtension,
  getImport,
  getOperationTagKey,
  getArrayFormatParameters,
  getDeepObjectParameters,
  getDelimitedParameters,
  getArrayResponseSchema,
  getErrorResponseSchemas,
  getDateOnlyQueryProperties,
  getFormObjectParameters,
  getJsonParameters,
  getExplodeParameters,
  getOperationParameters,
  getRawBodyCheck,
  getJsonReplacerArgument,
  getQueryParamsEncoding,
  getSchemaOutputTypeRef,
  getSchemaValueRef,
  resolveErrorSchemaAlias,
  getSchemaLibrary,
  getSchemaNamespaceImport,
  getStandardSchemaLibrary,
  resolveStandardSchema,
  GetterPropType,
  hasSchemaImport,
  isFormDataContentType,
  isInlineSchema,
  isPrimitiveResponseType,
  jsDoc,
  jsStringLiteralEscape,
  type NormalizedOutputOptions,
  type OpenApiInfoObject,
  type OpenApiResponseObject,
  OutputClient,
  OutputHttpClient,
  OutputMode,
  resolveRef,
  rewriteImportsForResponseValidation,
  toJsLiteral,
  toObjectString,
  upath,
  type GetterBody,
  getDateHeaderMembers,
} from '@orval/core';

import pkg from '../package.json' with { type: 'json' };
import {
  FACTORY_EXECUTE_OPTIONS,
  isFetchFactoryMode,
  markFactoryOperation,
} from './http-client-injection-factory';
import {
  getBodylessTextResponseCondition,
  getMixedBinaryJsonCondition,
  getIsDatesTransformEnabled,
  getIsRequestDatesTransformEnabled,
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
  isNdJsonErrorTextEntry,
  isNdJsonStreamEntry,
  isSuccessResponseEntry,
  splitNdJsonEntries,
  isContentTypeEventStream,
  isContentTypeJson,
  isContentTypeNdJson,
  isStreamingEventStream,
  parsesJsonBody,
  passesZodSchemaToMutator,
  validatesSuccessBody,
  withValidatedEventType,
  wrapSchemaWithDateDeserializer,
} from './response-helpers';
import {
  clientConfigTemplate,
  clientFetchConfigTemplate,
  RUNTIME_TEMPLATE,
} from './runtime';
import {
  getRequestParameters,
  type PlainRequestFunctionsOptions,
  withPlainRequestFunctions,
} from './single-argument';

/**
 * Whether the request functions use the shared runtime: the fetch client, and
 * the clients built on it with `httpClient: 'fetch'`. mcp is left out, as it
 * embeds the request functions in its own `http-client.ts`.
 */
export const isSharedRuntimeStyle = (
  output: NormalizedOutputOptions | undefined,
) =>
  output?.override.fetch.runtimeImplementationStyle === 'shared' &&
  output.client !== OutputClient.MCP &&
  (output.client === OutputClient.FETCH ||
    output.httpClient === OutputHttpClient.FETCH);

const usesClientConfig = (
  output: NormalizedOutputOptions,
  mutator: GeneratorVerbOptions['mutator'],
) => !!output.override.mutator && !!mutator && !mutator.isHook;

/**
 * For a client built on fetch, before it generates its hooks. Turns off what
 * changes how a request function is called or what it returns, and drops a
 * mutator the shared runtime cannot route (a hook mutator, or one set only per
 * operation or tag), which the hooks would otherwise reference. The fetch
 * client ignores such a mutator the same way.
 */
export const normalizeSharedRuntimeVerbOptions = (
  verbOptions: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
  options?: PlainRequestFunctionsOptions,
): GeneratorVerbOptions =>
  withPlainRequestFunctions(
    isSharedRuntimeStyle(output) &&
      verbOptions.mutator &&
      !usesClientConfig(output, verbOptions.mutator)
      ? { ...verbOptions, mutator: undefined }
      : verbOptions,
    options,
  );

/**
 * Applies `returnErrors`: the operation takes the shape whose failed responses
 * throw and whose body is returned bare, which `executeResult` turns into
 * `{ data, error }`. A stream or a call with a mutator keeps its own shape.
 */
const withReturnedErrors = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): GeneratorVerbOptions => {
  const { mutator, override, response } = verbOptions;
  if (!override.fetch.returnErrors) return verbOptions;
  const returnErrors =
    !usesClientConfig(context.output, mutator) &&
    !getNdJsonMode(response) &&
    !isStreamingEventStream(
      { response, mutator: undefined, override },
      context,
    );
  return {
    ...verbOptions,
    override: {
      ...override,
      fetch: {
        ...override.fetch,
        returnErrors,
        ...(returnErrors
          ? { forceSuccessResponse: true, includeHttpResponseReturnType: false }
          : {}),
      },
    },
  };
};

/**
 * Keeps default-export callbacks stable across operations and distinct from the
 * operation-local names that trigger the writer's direct mutator imports.
 */
const getSharedMutatorAlias = (output: NormalizedOutputOptions) =>
  `${output.override.mutator?.name ?? 'orval'}Fetcher`;

/** A configured output path can have another extension than `fileExtension`. */
const getRuntimeImportPath = (
  importer: string,
  output: NormalizedOutputOptions,
  target: string,
) =>
  upath.getRelativeImportPath(importer, target) +
  getModuleImportExtension(path.extname(target), output.tsconfig);

/** Imports the inferred mutator itself so endpoints can specialize its generics. */
export const getSharedRuntimeImports = (
  { mutator, override, paramsSerializer, response }: GeneratorVerbOptions,
  { context }: GeneratorOptions,
): GeneratorImport[] => {
  const { output } = context;
  const targetFile = getFileInfo(output.target, {
    extension: output.fileExtension,
  }).path;
  const runtimePath = getRuntimeImportPath(
    targetFile,
    output,
    output.override.fetch.runtimeOutputPath,
  );
  const executePath =
    output.override.fetch.clientFetch || usesClientConfig(output, mutator)
      ? getRuntimeImportPath(
          targetFile,
          output,
          output.override.fetch.clientConfigOutputPath,
        )
      : runtimePath;
  const hasEnvelope = override.fetch.includeHttpResponseReturnType;
  const hasClientMutator = usesClientConfig(output, mutator);
  const effectiveMutator = hasClientMutator ? mutator : undefined;
  const hasEventStream = isStreamingEventStream(
    { response, mutator: effectiveMutator, override },
    context,
  );
  const isIterableNdJson =
    getNdJsonEntryType({ response, mutator: effectiveMutator }) !== undefined;
  const ndJsonOptions = { response, mutator: effectiveMutator };
  const hasPlainNdJson = splitNdJsonEntries([
    ...response.types.success,
    ...response.types.errors,
  ]).some(
    (entry) =>
      isNdJsonStreamEntry(ndJsonOptions, entry) &&
      !(isIterableNdJson && isSuccessResponseEntry(response, entry)),
  );
  const inferredMutator = mutator?.inferred && hasClientMutator;

  const { returnErrors } = override.fetch;

  return [
    {
      name: returnErrors ? 'executeResult' : 'execute',
      values: true,
      importPath: executePath,
    },
    ...(inferredMutator
      ? [
          {
            name: getSharedMutatorAlias(output),
            values: true,
            importPath: executePath,
          },
        ]
      : []),
    // A custom `paramsSerializer` replaces the runtime one, and may share its
    // name (#4748).
    ...(paramsSerializer
      ? []
      : [{ name: 'serializeQuery', values: true, importPath: runtimePath }]),
    {
      name: returnErrors
        ? 'ResultCallOptions'
        : hasEventStream
          ? 'SseCallOptions'
          : 'CallOptions',
      importPath: inferredMutator ? executePath : runtimePath,
    },
    ...(hasEnvelope ? [{ name: 'ResponseOf', importPath: runtimePath }] : []),
    ...(hasEnvelope && hasPlainNdJson && !hasEventStream
      ? [{ name: 'Stream', importPath: runtimePath }]
      : []),
    ...(hasEnvelope && isIterableNdJson
      ? [{ name: 'NdJsonStream', importPath: runtimePath }]
      : []),
    ...(hasEnvelope && hasEventStream
      ? [{ name: 'EventStream', importPath: runtimePath }]
      : []),
  ];
};

/**
 * The zod schema a verb's response is validated with, under the same rules as
 * the inline style: generated code parses it in `validateResponse`, while a
 * client-config mutator receives it as `schema:` (#4344) and keeps the input
 * type names. `imports` are the response imports rewritten so the schema is a
 * value import. `errorSchemas` are the error bodies validated under
 * `runtimeValidation.errorResponses`, whose schemas are value imports too, with
 * their `Output` aliases.
 */
const getResponseValidation = (
  verbOptions: GeneratorVerbOptions,
  { context }: GeneratorOptions,
) => {
  const { mutator, override, response } = verbOptions;
  const responseType = response.definition.success;
  const hasClientMutator = usesClientConfig(context.output, mutator);
  const effectiveMutator = hasClientMutator ? mutator : undefined;
  const streamEvents = getStreamEventValidation(
    { response, mutator: effectiveMutator, override },
    context,
  );
  if (streamEvents) {
    return {
      schemaRef: streamEvents.schemaRef,
      // The events are typed through `streamEvents`, not the whole response.
      outputTypeRef: undefined,
      errorSchemas: [],
      imports: rewriteImportsForResponseValidation(
        response.imports,
        streamEvents.schemaImportNames,
      ),
      composesZod: streamEvents.composesZod,
      streamEvents,
    };
  }
  if (
    !override.fetch.runtimeValidation.enabled ||
    !getSchemaLibrary(context.output) ||
    (hasClientMutator && !passesZodSchemaToMutator(mutator, context)) ||
    isPrimitiveResponseType(responseType) ||
    getNdJsonMode(response) === 'stream' ||
    // Without `streamEvents`, an SSE stream's events are not validated against
    // the schema, and a mutator streaming them receives none.
    isStreamingEventStream(
      { response, mutator: effectiveMutator, override },
      context,
    )
  ) {
    return undefined;
  }

  const errorAlias = resolveErrorSchemaAlias(context);
  const toValueRef = (name: string) => getSchemaValueRef(name, errorAlias);
  const arraySchema = hasSchemaImport(response.imports, responseType)
    ? undefined
    : getArrayResponseSchema(
        response.imports,
        responseType,
        toValueRef,
        context.output,
      );
  if (!hasSchemaImport(response.imports, responseType) && !arraySchema) {
    return undefined;
  }

  // The runtime returns a body without a JSON content type as is, before
  // validation runs, so generated code has no use for a validation callback or
  // the schema value there. A client-config mutator issues the request itself
  // and receives the schema either way.
  if (
    !hasClientMutator &&
    (getResponseType(verbOptions) === 'text' ||
      !parsesJsonBody(getParseTimeContentTypes(verbOptions)))
  ) {
    return undefined;
  }

  // A success response without a JSON content type is returned as the raw text,
  // so its declared type keeps the schema (input) name like a client mutator's.
  const hasOutputType = !hasClientMutator && validatesSuccessBody(verbOptions);
  const schemaImportNames = arraySchema?.elementNames ?? [responseType];

  // Skipped where error bodies are never parsed here or cannot pass, as inline.
  const errorSchemas =
    override.fetch.runtimeValidation.errorResponses &&
    !hasClientMutator &&
    !override.fetch.forceSuccessResponse &&
    override.fetch.includeHttpResponseReturnType &&
    !getIsDatesTransformEnabled(override, context) &&
    !response.isBlob &&
    getMixedBinaryJsonCondition(verbOptions) === undefined
      ? getErrorResponseSchemas(response.types.errors, response.imports)
      : [];
  const errorSchemaNames = new Set(errorSchemas.map(({ name }) => name));

  return {
    schemaRef: arraySchema?.schemaRef ?? toValueRef(responseType),
    outputTypeRef: hasOutputType
      ? (arraySchema?.outputTypeRef ?? getSchemaOutputTypeRef(responseType))
      : undefined,
    errorSchemas,
    imports: [
      ...rewriteImportsForResponseValidation(
        response.imports,
        schemaImportNames,
        { includeOutputType: hasOutputType },
      ).map((imp) =>
        errorSchemaNames.has(imp.name) ? { ...imp, values: true } : imp,
      ),
      ...[...errorSchemaNames]
        .filter((name) => !(hasOutputType && schemaImportNames.includes(name)))
        .map((name) => ({
          name: getSchemaOutputTypeRef(name),
          zodBaseName: name,
        })),
    ],
    composesZod: arraySchema !== undefined,
    streamEvents: undefined,
  };
};

// Exact codes stay numeric keys so `ResponseOf` can narrow on them; a
// wildcard is a quoted `WildcardKey` ('2XX').
const statusKeyLiteral = (key: string) => {
  if (key === 'default') return key;
  assertSafeResponseStatusKey(key);
  return /^\d+$/.test(key) ? key : `'${key.toUpperCase()}'`;
};

/**
 * Maps the error statuses to the types of `info`, which follow how the runtime
 * decodes the body: always as text, or by the media type of the response. A
 * wildcard can stand for JSON, so it has the declared type.
 */
const getErrorResponseMap = (
  { types, originalSchema }: GeneratorVerbOptions['response'],
  responseType: string | undefined,
  context: ContextSpec,
) => {
  const byStatus = Map.groupBy(types.errors, ({ key }) => key);
  const members: string[] = [];
  const bodyless = responseType === 'auto' ? "'' | undefined" : 'undefined';
  const canBeJson = (type: string) =>
    isContentTypeJson(type) || /^(\*|application)\/\*/.test(type);

  for (const key of Object.keys(originalSchema ?? {})) {
    const response = originalSchema?.[key];
    if (!response || key.startsWith('2') || key.startsWith('x-')) continue;
    const status = statusKeyLiteral(key);
    if (responseType === 'text') {
      members.push(`${status}: string`);
      continue;
    }

    const entries = byStatus.get(key);
    if (!entries) {
      const { content } = isInlineSchema(response)
        ? response
        : resolveRef<OpenApiResponseObject>(response, context).schema;
      const mediaTypes = Object.keys(content ?? {});
      let info = 'unknown';
      if (mediaTypes.length === 0) info = bodyless;
      else if (responseType === 'auto' && !mediaTypes.some(canBeJson))
        info = 'string';
      members.push(`${status}: ${info}`);
      continue;
    }

    const infoTypes = new Set(
      entries.flatMap((entry) => {
        if (entry.value === 'void' || entry.contentType === '')
          return [bodyless];
        const untyped = entry.untypedMediaTypes ?? [];
        if (
          untyped.some((type) => responseType !== 'auto' || canBeJson(type))
        ) {
          return ['unknown'];
        }
        return [...getResponseContentTypes([entry]), ...untyped].map((type) =>
          canBeJson(type) ? entry.value || 'unknown' : 'string',
        );
      }),
    );
    const info = infoTypes.has('unknown')
      ? 'unknown'
      : [...infoTypes].join(' | ');
    members.push(`${status}: ${info}`);
  }

  return members.length ? `{ ${members.join('; ')} }` : '{ default: unknown }';
};

/**
 * The declared response type of a verb: a `ResponseOf` envelope alias, or
 * with `includeHttpResponseReturnType: false` the bare success type.
 */
const getResponseTypes = (
  { override, response, typeName }: GeneratorVerbOptions,
  outputTypeRef: string | undefined,
  errorSchemas: readonly ErrorResponseSchema[] = [],
  isEventStream = false,
  mutator: GeneratorVerbOptions['mutator'],
  context: ContextSpec,
) => {
  const recordTypeName = getGlobalTypeNames(context).record;
  const getYieldType = (dataType: string, status?: string) =>
    getSseYieldType(dataType, { response, override }, context, status);
  const ndJsonEntryType = getNdJsonEntryType({ response, mutator });
  const validatedError = new Map(
    errorSchemas.map(({ status, name }) => [String(status), name]),
  );
  if (!override.fetch.includeHttpResponseReturnType) {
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
    return {
      declarations: '',
      resultType:
        outputTypeRef ??
        (isEventStream
          ? sseBareResultType
          : getNdJsonMode(response)
            ? getNdJsonBareType({ response, mutator }, context)
            : response.definition.success),
    };
  }

  const allResponses = splitNdJsonEntries([
    ...response.types.success,
    ...response.types.errors,
  ]);
  const entries = new Map<string, string[]>();
  for (const entry of allResponses) {
    const { key, value, contentType } = entry;
    const isSuccessEntry = response.types.success.some(
      (success) => success.key === key,
    );
    // A validated body is parsed, so it is typed as the schema's output.
    const isValidated =
      outputTypeRef !== undefined &&
      isSuccessEntry &&
      value === response.definition.success &&
      parsesJsonBody(getResponseContentTypes([entry]));
    const isValidatedError =
      validatedError.get(key) === value && isContentTypeJson(contentType);
    const dataType =
      !isEventStream && isContentTypeNdJson(contentType)
        ? isNdJsonStreamEntry({ response, mutator }, entry)
          ? `${ndJsonEntryType && isSuccessResponseEntry(response, entry) ? 'NdJsonStream' : 'Stream'}<${value || 'unknown'}>`
          : 'string'
        : isEventStream &&
            isSuccessEntry &&
            isContentTypeEventStream(contentType)
          ? `EventStream<${getYieldType(value || 'unknown', key)}>`
          : isValidated
            ? outputTypeRef
            : isValidatedError
              ? getSchemaOutputTypeRef(value)
              : value || 'unknown';
    const dataTypes = entries.get(key) ?? [];
    if (!dataTypes.includes(dataType)) dataTypes.push(dataType);
    if (
      !isEventStream &&
      isNdJsonErrorTextEntry({ response, mutator }, entry) &&
      !dataTypes.includes('string')
    ) {
      dataTypes.push('string');
    }
    entries.set(key, dataTypes);
  }
  if (entries.size === 0) entries.set('default', ['unknown']);

  const members = [...entries.entries()].map(
    ([key, dataTypes]) => `${statusKeyLiteral(key)}: ${dataTypes.join(' | ')}`,
  );
  const map = `{ ${members.join('; ')} }`;
  const headersType = override.fetch.serializeResponseHeaders
    ? override.useReadonly
      ? `globalThis.Readonly<${recordTypeName}<string, string>>`
      : `${recordTypeName}<string, string>`
    : undefined;
  const responseOf = (keys?: string[]) => {
    const args = keys
      ? `${map}, ${headersType ?? 'Headers'}, ${keys.map(statusKeyLiteral).join(' | ')}`
      : `${map}${headersType ? `, ${headersType}` : ''}`;
    const type = `ResponseOf<${args}>`;
    return override.useReadonly ? `globalThis.Readonly<${type}>` : type;
  };

  const successKeys = [
    ...new Set(response.types.success.map(({ key }) => key)),
  ];
  if (override.fetch.forceSuccessResponse && successKeys.length > 0) {
    const resultType = `${typeName}ResponseSuccess`;
    // The query clients type a mutator's error with it (`ErrorType<…>`).
    const errorKeys = [...new Set(response.types.errors.map(({ key }) => key))];
    const errorDeclaration =
      override.fetch.includeHttpErrorResponse && errorKeys.length > 0
        ? `export type ${typeName}ResponseError = ${responseOf(errorKeys)};\n`
        : '';
    return {
      declarations: `export type ${resultType} = ${responseOf(successKeys)};\n${errorDeclaration}`,
      resultType,
    };
  }

  const resultType = `${typeName}Response`;
  return {
    declarations: `export type ${resultType} = ${responseOf()};\n`,
    resultType,
  };
};

const getResponseType = (
  { response }: GeneratorVerbOptions,
  isEventStream = false,
  successOnly = false,
): string | undefined => {
  if (isEventStream) return 'sse';
  if (getNdJsonMode(response) === 'stream') return 'stream';
  if (response.isBlob) return 'blob';
  if (response.definition.success === 'void') return 'void';

  const successContentTypes = getResponseContentTypes(response.types.success);
  // Thrown error bodies are decoded separately (`errorResponseType`), so with
  // `forceSuccessResponse` only success representations choose the strategy.
  const contentTypes =
    successOnly && successContentTypes.length > 0
      ? successContentTypes
      : [
          ...successContentTypes,
          ...getResponseContentTypes(response.types.errors),
        ];
  const hasJson = contentTypes.some(isContentTypeJson);
  const hasNonJson = contentTypes.some((type) => !isContentTypeJson(type));
  if (hasJson && hasNonJson) return 'auto';
  if (hasNonJson) return 'text';
  return undefined;
};

// A JSON body is encoded, a text/plain or string body is sent as it is, and a
// body of another media type with a named schema (which may be a string, such
// as an XML payload, or an object) is encoded only when it isn't a string
export const getRequestBodyEncoding = ({
  contentType,
  definition,
}: Pick<GetterBody, 'contentType' | 'definition'>) => {
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  if (!mediaType || mediaType.includes('json')) return 'json';
  if (mediaType === 'text/plain' || definition === 'string') return 'raw';
  return 'stringOrJson';
};

// The runtime encodes only JSON, and a `Blob` brings its own type
const getMixedBodyOptions = (
  implementation: string,
  nonBlobBody: NonNullable<GetterBody['nonBlobBody']>,
  jsonReplacer: string,
  context: ContextSpec,
) => {
  const { blob } = getGlobalTypeNames(context);
  const { contentType, definition, rawString } = nonBlobBody;
  const options = [
    ...(contentType
      ? [`contentType: '${jsStringLiteralEscape(contentType)}'`]
      : []),
    ...(getRequestBodyEncoding(nonBlobBody) === 'stringOrJson'
      ? [
          `encodeBody: (body: ${definition}) => typeof body === 'string' ? body : JSON.stringify(body${jsonReplacer})`,
        ]
      : []),
  ];
  return `...(${getRawBodyCheck(implementation, nonBlobBody, context)} ? { encodeBody: (body: ${blob}${rawString ? ' | string' : ''}) => body } : {${options.length > 0 ? ` ${options.join(', ')} ` : ''}})`;
};

/**
 * Emits an operation using shared request preparation. Inferred mutators receive
 * a concrete response type here rather than an unconstrained executor generic.
 */
export const generateSharedRequestFunction = (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
) => {
  const {
    body,
    doc,
    fetchReviver,
    formData,
    formUrlEncoded,
    headers,
    mutator,
    operationName,
    override,
    params,
    paramsSerializer,
    props,
    queryParams,
    response,
    verb,
  } = verbOptions;
  const { context, pathRoute } = options;

  const route = encodeDateRouteParameters(options.route, params, context);

  const getUrlFnName = camel(`get-${operationName}-url`);
  const urlProps = props.filter(
    (prop) =>
      prop.type === GetterPropType.PARAM ||
      prop.type === GetterPropType.NAMED_PATH_PARAMS ||
      prop.type === GetterPropType.QUERY_PARAM,
  );
  const getUrlFnProps = toObjectString(urlProps, 'implementation');
  const getUrlFnProperties = urlProps
    .map((prop) =>
      prop.type === GetterPropType.NAMED_PATH_PARAMS
        ? prop.destructured
        : prop.name,
    )
    .join(',');

  const arrayFormat = override.fetch.arrayFormat;
  const parameters = getOperationParameters({ pathRoute, verb }, context);
  const dateHeaderMembers = getDateHeaderMembers(parameters, context);
  const headersExpression =
    dateHeaderMembers.length > 0
      ? `headers && { ${['...headers', ...dateHeaderMembers].join(', ')} }`
      : 'headers';
  const names = (group: { name: string }[]) =>
    group.map((parameter) => parameter.name);
  const delimited = getDelimitedParameters(parameters, context);
  // A custom `paramsSerializer` owns the whole query string.
  const formObject = paramsSerializer
    ? []
    : getFormObjectParameters(queryParams, parameters, context, operationName);
  const meta = Object.entries({
    explode: names(getExplodeParameters(parameters, context, arrayFormat)),
    ...(arrayFormat
      ? {
          [arrayFormat]: names(
            getArrayFormatParameters(parameters, context, arrayFormat),
          ),
        }
      : {}),
    pipeDelimited: names(delimited.filter((p) => p.style === 'pipeDelimited')),
    spaceDelimited: names(
      delimited.filter((p) => p.style === 'spaceDelimited'),
    ),
    deepObject: names(getDeepObjectParameters(parameters)),
    flattenObject: formObject
      .filter(({ strategy }) => strategy === 'flatten')
      .map(({ key }) => key),
    commaObject: formObject
      .filter(({ strategy }) => strategy === 'comma')
      .map(({ key }) => key),
    json: getJsonParameters(parameters).map(({ name }) => name),
    dateOnly: names(queryParams?.dateOnlyParams ?? []),
    dateOnlyProperties: getDateOnlyQueryProperties(
      parameters,
      formObject,
      context,
    ),
  })
    .filter(([, entries]) => entries.length > 0)
    .map(([key, entries]) => `${key}: ${JSON.stringify(entries)}`);
  const paramsEncoding = paramsSerializer
    ? undefined
    : getQueryParamsEncoding(queryParams, 'params');
  const serializeCall = paramsSerializer
    ? `${paramsSerializer.name}(params)`
    : `serializeQuery(${paramsEncoding ? 'encodedParams' : 'params'}${meta.length > 0 ? `, { ${meta.join(', ')} }` : ''})`;

  // Same slot layout as the inline builder: a path-only builder stays byte-identical.
  const getUrlFnImplementation = `export const ${getUrlFnName} = (${getUrlFnProps}) => {\n

  ${paramsEncoding ? `${paramsEncoding}\n` : ''}${queryParams ? `const stringifiedParams = ${serializeCall};` : ''}

  ${
    queryParams
      ? `return stringifiedParams.length > 0 ? \`${route}?\${stringifiedParams}\` : \`${route}\``
      : `return \`${route}\``
  }
}\n`;

  const isFormData = !override.formData.disabled && !!body.formData;
  const isFormUrlEncoded =
    override.formUrlEncoded !== false && !!body.formUrlEncoded;
  const encodeBodyName =
    isFormData || isFormUrlEncoded ? `${operationName}EncodeBody` : undefined;
  const encodeBodyImplementation = encodeBodyName
    ? `const ${encodeBodyName} = (${body.implementation}: ${body.definition}) => {
  ${generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    // The runtime calls this only for a body that is present.
    body: { ...body, isOptional: false },
    isFormData,
    isFormUrlEncoded,
  })}
  return ${isFormData ? 'formData' : 'formUrlEncoded'};
};\n\n`
    : '';

  const hasClientMutator = usesClientConfig(context.output, mutator);
  const effectiveMutator = hasClientMutator ? mutator : undefined;
  // A client-config mutator streams SSE by resolving to the raw `Response`,
  // which the runtime parses as it does its own.
  const isEventStream = isStreamingEventStream(
    { response, mutator: effectiveMutator, override },
    context,
  );
  const ndJsonMode = getNdJsonMode(response);
  const isNdJson = ndJsonMode === 'stream';
  const hasStream = isNdJson || isEventStream;
  const accept = isEventStream
    ? (response.types.success.find(({ contentType }) =>
        isContentTypeEventStream(contentType),
      )?.contentType ?? 'text/event-stream')
    : isNdJson && response.contentTypes.length === 1
      ? response.contentTypes[0]
      : undefined;
  const blobJsonCondition = hasStream
    ? undefined
    : getMixedBinaryJsonCondition(verbOptions);
  const responseType = blobJsonCondition
    ? 'blob'
    : getResponseType(
        verbOptions,
        isEventStream,
        override.fetch.forceSuccessResponse,
      );

  // The runtime leaves multipart's Content-Type, boundary included, to the
  // browser, but recognizes only the lowercase spelling.
  const runtimeContentType = isFormDataContentType(body.contentType)
    ? 'multipart/form-data'
    : body.contentType;
  const validation = getResponseValidation(verbOptions, options);
  const { declarations, resultType } = getResponseTypes(
    {
      ...verbOptions,
      response: withValidatedEventType(response, validation?.streamEvents),
    },
    validation?.outputTypeRef,
    validation?.errorSchemas,
    isEventStream,
    effectiveMutator,
    context,
  );
  const successType = response.definition.success;

  // Dates are converted before the response is validated, as inline does.
  const dateDeserializer = getResponseDateDeserializer(
    { operationName, response, mutator: effectiveMutator, override },
    context,
  );
  const requestSerializer = getIsRequestDatesTransformEnabled(override, context)
    ? generateRequestDateSerializer({ operationName, body, context })
    : undefined;

  // Like inline, dates are converted in a non-empty JSON body, before the
  // body is validated, and validation runs whenever the response is JSON. An
  // SSE stream converts each event; only its stream's status yields events.
  const deserializeResponseDates =
    !dateDeserializer || validation?.streamEvents
      ? undefined
      : isEventStream
        ? `(data) => ${dateDeserializer.name}(data as Parameters<typeof ${dateDeserializer.name}>[0])`
        : !hasClientMutator
          ? `(data, status${dateDeserializer.takesContentType ? ', contentType' : ''}) => ${getSuccessBodyCondition(response, 'status')} ? ${dateDeserializer.name}(data as ${successType}${dateDeserializer.takesContentType ? ', contentType' : ''}) : data`
          : undefined;
  const validateResponse = (() => {
    if (!validation || (hasClientMutator && !validation.streamEvents)) {
      return undefined;
    }
    const parse = (schemaRef: string) =>
      emitResponseValidation({
        schemaRef,
        operationName,
        strategy: override.fetch.runtimeValidation.strategy,
        context: 'fetch-assign',
        // The runtime validates each event, so its dates are converted here.
        inputExpression:
          validation.streamEvents && dateDeserializer
            ? `${dateDeserializer.name}(data as ${validation.streamEvents.eventType})`
            : 'data',
        standardSchema: resolveStandardSchema(
          context.output,
          override.fetch.runtimeValidation,
        ),
      });
    // The success schema rejects a declared error body, whatever its shape,
    // so only a 2xx one is validated with it, as inline does (#4609).
    // Statuses sharing a schema share one branch.
    const statusesBySchema = new Map<string, number[]>();
    for (const { status, name } of validation.errorSchemas) {
      statusesBySchema.set(name, [
        ...(statusesBySchema.get(name) ?? []),
        status,
      ]);
    }
    const errorAlias = resolveErrorSchemaAlias(context);
    const errorBranches = [...statusesBySchema]
      .map(
        ([name, statuses]) =>
          `${statuses.map((status) => `status === ${status}`).join(' || ')} ? ${parse(getSchemaValueRef(name, errorAlias))} : `,
      )
      .join('');
    return `(data, status) => status >= 200 && status < 300 ? ${parse(validation.schemaRef)} : ${errorBranches}data`;
  })();

  const mutatorSchemaRef =
    hasClientMutator && validation
      ? dateDeserializer
        ? wrapSchemaWithDateDeserializer(
            validation.schemaRef,
            dateDeserializer,
            successType,
            context,
          )
        : validation.schemaRef
      : undefined;
  const errorResponses = getMutatorErrorResponses(verbOptions, context);
  const security = getMutatorSecurity(verbOptions, context);
  // Inline reads a download's error body as text: JSON-parsed when every
  // declared error type is JSON (or none is declared), by the Content-Type when
  // they are mixed, and raw otherwise.
  const errorContentTypes = getResponseContentTypes(response.types.errors);
  const errorHasJson = errorContentTypes.some(isContentTypeJson);
  const errorHasNonJson = errorContentTypes.some(
    (contentType) => !isContentTypeJson(contentType),
  );
  // A non-download error body keeps the strategy that covers both success and
  // error representations; it is emitted only when it differs from the
  // success-only strategy.
  const combinedResponseType = getResponseType(verbOptions, isEventStream);
  const errorResponseType = !override.fetch.forceSuccessResponse
    ? undefined
    : responseType === 'blob'
      ? errorHasJson && errorHasNonJson
        ? 'auto'
        : errorHasNonJson
          ? 'text'
          : undefined
      : combinedResponseType !== responseType &&
          (combinedResponseType === 'auto' || combinedResponseType === 'text')
        ? combinedResponseType
        : undefined;
  const sseNoContentMatch =
    responseType === 'sse'
      ? getSseNoContentMatch(response, context, override)
      : { statuses: [], fallback2xx: false, sseStatuses: [] };
  const sseDataParseMode =
    responseType === 'sse' ? getSseDataParseMode(response, context) : 'json';
  const noContentStatuses =
    responseType === 'sse'
      ? sseNoContentMatch.statuses
      : responseType === 'blob'
        ? getNoContentSuccessStatuses(response)
        : [];
  const noContentStatusCondition = sseNoContentMatch.fallback2xx
    ? sseNoContentMatch.sseStatuses.length > 0
      ? `(status) => status >= 200 && status < 300 && !${JSON.stringify(sseNoContentMatch.sseStatuses)}.includes(status)`
      : '(status) => status >= 200 && status < 300'
    : undefined;
  const bodylessTextCondition =
    responseType === 'auto' || errorResponseType === 'auto'
      ? getBodylessTextResponseCondition(response, 'status')
      : '';
  const { includeHttpResponseReturnType, forceSuccessResponse } =
    override.fetch;
  const isFactoryMode = isFetchFactoryMode(context.output);
  const ndJsonErrorDataCondition =
    includeHttpResponseReturnType && !forceSuccessResponse && !isEventStream
      ? getNdJsonErrorDataCondition({ response }, 'status')
      : undefined;
  const ndJsonErrorBlobCondition = ndJsonErrorDataCondition
    ? getNdJsonErrorBlobCondition({ response }, 'res')
    : undefined;

  const bodyArgument = requestSerializer
    ? `${requestSerializer.name}(${body.implementation})`
    : body.implementation;
  const executeArgs = [
    `url: ${getUrlFnName}(${getUrlFnProperties})`,
    `method: '${verb.toUpperCase()}'`,
    ...(body.implementation ? [`body: ${bodyArgument}`] : []),
    ...(body.implementation && body.contentType
      ? [`contentType: '${jsStringLiteralEscape(runtimeContentType)}'`]
      : []),
    ...(body.nonBlobBody
      ? [
          getMixedBodyOptions(
            body.implementation,
            body.nonBlobBody,
            getJsonReplacerArgument(override.useBigInt),
            context,
          ),
        ]
      : []),
    ...(accept ? [`accept: '${jsStringLiteralEscape(accept)}'`] : []),
    ...(headers
      ? [
          headersExpression === 'headers'
            ? 'headers'
            : `headers: ${headersExpression}`,
        ]
      : []),
    ...(responseType ? [`responseType: '${responseType}'`] : []),
    ...(encodeBodyName ? [`encodeBody: ${encodeBodyName}`] : []),
    // A client-config mutator issues the request itself, so it only gets the
    // schema and the error metadata. An SSE stream is parsed by the runtime
    // whichever issues the request.
    ...(hasClientMutator && !isEventStream
      ? [
          ...(mutatorSchemaRef ? [`schema: ${mutatorSchemaRef}`] : []),
          ...(errorResponses
            ? [`errorResponses: ${JSON.stringify(errorResponses)}`]
            : []),
          // `toJsLiteral` keeps a `__proto__` scheme name an own key.
          ...(security ? [`security: ${toJsLiteral(security)}`] : []),
        ]
      : [
          ...(blobJsonCondition
            ? [`isJsonResponse: (res) => ${blobJsonCondition}`]
            : []),
          ...(noContentStatuses.length
            ? [`noContentStatuses: ${JSON.stringify(noContentStatuses)}`]
            : []),
          ...(ndJsonMode === 'mixed' ? ['streamsNdJson: true'] : []),
          ...(ndJsonErrorDataCondition
            ? [`isErrorData: (status) => ${ndJsonErrorDataCondition}`]
            : []),
          ...(ndJsonErrorBlobCondition
            ? [`isBlobError: (res) => ${ndJsonErrorBlobCondition}`]
            : []),
          ...(noContentStatusCondition
            ? [`isNoContentStatus: ${noContentStatusCondition}`]
            : []),
          ...(sseDataParseMode !== 'json'
            ? [`sseDataParseMode: ${formatSseDataParseMode(sseDataParseMode)}`]
            : []),
          ...(isEventStream && override.fetch.sseEvent === 'full'
            ? ['isFullSseEvent: true']
            : []),
          ...(bodylessTextCondition
            ? [`isBodylessTextResponse: (status) => ${bodylessTextCondition}`]
            : []),
          ...(fetchReviver ? [`reviver: ${fetchReviver.name}`] : []),
          ...(deserializeResponseDates
            ? [`deserializeResponseDates: ${deserializeResponseDates}`]
            : []),
          ...(validateResponse
            ? [`validateResponse: ${validateResponse}`]
            : []),
          ...(forceSuccessResponse ? ['throwOnError: true'] : []),
          ...(errorResponseType
            ? [`errorResponseType: '${errorResponseType}'`]
            : []),
          ...(includeHttpResponseReturnType ? [] : ['returnData: true']),
          ...(includeHttpResponseReturnType &&
          override.fetch.serializeResponseHeaders
            ? ['serializeResponseHeaders: true']
            : []),
          ...(hasClientMutator && errorResponses
            ? [`errorResponses: ${JSON.stringify(errorResponses)}`]
            : []),
          ...(hasClientMutator && security
            ? [`security: ${toJsLiteral(security)}`]
            : []),
        ]),
    // A client-config mutator issues the request itself, so it receives no
    // `fetch` from the factory.
    isFactoryMode && !hasClientMutator
      ? FACTORY_EXECUTE_OPTIONS
      : '...(options !== undefined ? { options } : {})',
  ];

  // A client-config mutator returns the raw response, so its dates are
  // converted after it resolves, as inline does.
  const mutatorDateTransform =
    hasClientMutator && !isEventStream && dateDeserializer
      ? includeHttpResponseReturnType
        ? `.then((res) => {
    if (${getEnvelopeDataCondition(response)}) {
      ${getEnvelopeDataTarget(response)} = ${dateDeserializer.name}(res.data as ${successType}${getEnvelopeContentTypeArgument(dateDeserializer, override)});
    }
    return res;
  })`
        : getBareMutatorDateTransform(response, dateDeserializer)
      : '';

  // An inferred mutator is specialized per operation through the adapter's
  // fetcher argument instead of `execute`'s type argument.
  const inferredMutator = hasClientMutator && !!mutator?.inferred;
  const optionsType = isEventStream ? 'SseCallOptions' : 'CallOptions';
  const requestParameters = getRequestParameters(
    verbOptions,
    { specProps: props, props, params },
    context,
  );
  const declaration = `${isFactoryMode ? 'const' : 'export const'} ${operationName} =`;
  const executeOptions = `{
    ${executeArgs.join(',\n    ')},
  }`;
  const fetchImplementation = override.fetch.returnErrors
    ? `${declaration} <ThrowOnError extends boolean = false>(${requestParameters.implementation} options?: ResultCallOptions<ThrowOnError>) =>
  executeResult<${resultType}, ${getErrorResponseMap(response, errorResponseType ?? responseType, context)}, ThrowOnError>(() => (${executeOptions}), options?.throwOnError);
`
    : `${declaration} ${inferredMutator && override.fetch.asyncInferredMutator ? 'async ' : ''}(${requestParameters.implementation} options?: ${optionsType}) =>
  execute${inferredMutator ? '' : `<${resultType}>`}(${executeOptions}${inferredMutator ? `, ${getSharedMutatorAlias(context.output)}<${resultType}>` : ''})${mutatorDateTransform};
`;

  const dateTransformImplementations = [dateDeserializer, requestSerializer]
    .filter((helper) => helper !== undefined)
    .map(({ implementation }) => `\n${implementation}`)
    .join('');

  const operationImplementation = isFactoryMode
    ? markFactoryOperation(`${doc}${fetchImplementation}`)
    : `${doc}${fetchImplementation}`;

  return `${declarations}${requestParameters.declaration}\n${getUrlFnImplementation}\n${encodeBodyImplementation}${operationImplementation}\n${dateTransformImplementations}`;
};

export const generateSharedClient = (
  declaredVerbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
): GeneratorClient => {
  const verbOptions = withReturnedErrors(declaredVerbOptions, options.context);
  const validation = getResponseValidation(verbOptions, options);
  const importVerbOptions = validation
    ? {
        ...verbOptions,
        response: { ...verbOptions.response, imports: validation.imports },
      }
    : verbOptions;
  const composesZod =
    validation !== undefined &&
    (validation.composesZod ||
      (!validation.streamEvents &&
        usesClientConfig(options.context.output, verbOptions.mutator) &&
        getResponseDateDeserializer(verbOptions, options.context) !==
          undefined));
  // fetch, and pinia-colada on top of it, import zod through
  // `getFetchDependencies`.
  const { client } = options.context.output;
  const importsZodAsDependency =
    client === OutputClient.FETCH || client === OutputClient.PINIA_COLADA;
  const errorAlias = resolveErrorSchemaAlias(options.context);
  return {
    implementation: generateSharedRequestFunction(verbOptions, options),
    imports: [
      ...generateVerbImports(importVerbOptions, errorAlias),
      ...getSharedRuntimeImports(verbOptions, options),
      ...(composesZod &&
      (!importsZodAsDependency ||
        getStandardSchemaLibrary(options.context.output))
        ? [getSchemaNamespaceImport(options.context.output)]
        : []),
    ],
    docComment: '',
  };
};

/**
 * Rejects a generated file named like a tag. In `tags` mode it would overwrite
 * the operations of that tag. In `tags-split` mode the writer takes an import
 * without an extension for one of the tag's module, whatever its folder.
 */
const assertNoTagNamedLike = (
  option: 'runtimeOutputPath' | 'clientConfigOutputPath',
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
) => {
  const target = output.override.fetch[option];
  let name: string | undefined;
  if (output.mode === OutputMode.TAGS) {
    const file = getFileInfo(target, { extension: output.fileExtension });
    if (file.dirname === getFileInfo(output.target).dirname) {
      name = file.filename;
    }
  } else if (output.mode === OutputMode.TAGS_SPLIT) {
    name = path.basename(getRuntimeImportPath(output.target, output, target));
  }
  if (
    name !== undefined &&
    Object.values(verbOptions).some((verb) => getOperationTagKey(verb) === name)
  ) {
    throw new Error(
      `The tag "${name}" has the same file name as \`override.fetch.${option}\`. Set that option to a file name that no tag uses.`,
    );
  }
};

/**
 * Emits the shared runtime and global-mutator adapter, rejecting conflicting
 * inference settings before endpoints can reference incompatible adapter types.
 */
export const generateFetchExtraFiles: ClientExtraFilesBuilder = (
  verbOptions,
  output,
  context,
) => {
  if (!isSharedRuntimeStyle(output)) return Promise.resolve([]);

  const getHeader = (
    option: false | ((info: OpenApiInfoObject) => string | string[]),
    info: OpenApiInfoObject | undefined,
  ) => {
    if (!option || !info) return '';
    const header = option(info);
    return Array.isArray(header) ? jsDoc({ description: header }) : header;
  };
  const header = getHeader(output.override.header, context.spec.info);
  const { runtimeOutputPath, clientConfigOutputPath, clientFetch } =
    output.override.fetch;

  assertNoTagNamedLike('runtimeOutputPath', verbOptions, output);
  const files: ClientFileBuilder[] = [
    {
      path: runtimeOutputPath,
      content: `// Generated by orval v${pkg.version} – shared fetch runtime\n${header}${RUNTIME_TEMPLATE}`,
    },
  ];

  if (clientFetch) {
    const clientFetchPath = getImport(
      clientConfigOutputPath,
      clientFetch,
      output.tsconfig,
    );
    const specifier = clientFetch.default
      ? 'clientFetch'
      : `{ ${clientFetch.name} as clientFetch }`;
    files.push({
      path: clientConfigOutputPath,
      content:
        header +
        clientFetchConfigTemplate(
          getRuntimeImportPath(
            clientConfigOutputPath,
            output,
            runtimeOutputPath,
          ),
          `import ${specifier} from '${clientFetchPath}';`,
        ),
    });
  }

  const mutator = Object.values(verbOptions).find((verb) =>
    usesClientConfig(output, verb.mutator),
  )?.mutator;
  if (output.override.mutator && mutator && !mutator.isHook) {
    if (
      Object.values(verbOptions).some(
        ({ mutator: operationMutator }) =>
          usesClientConfig(output, operationMutator) &&
          !!operationMutator?.inferred !== !!mutator.inferred,
      )
    ) {
      throw new Error(
        'Shared fetch runtime requires consistent mutator inferred settings across operations.',
      );
    }
    const mutatorPath = getImport(
      clientConfigOutputPath,
      output.override.mutator,
      output.tsconfig,
    );
    const mutatorImportSpecifier = mutator.default
      ? mutator.name
      : mutator.exportName
        ? `{ ${mutator.exportName} as ${mutator.name} }`
        : `{ ${mutator.name} }`;
    files.push({
      path: clientConfigOutputPath,
      content:
        header +
        clientConfigTemplate({
          runtimeImportPath: getRuntimeImportPath(
            clientConfigOutputPath,
            output,
            runtimeOutputPath,
          ),
          mutatorImport: `import ${mutatorImportSpecifier} from '${mutatorPath}';\n`,
          mutatorName: mutator.name,
          inferred: mutator.inferred,
          hasSecondArg: mutator.hasSecondArg,
          hasThirdArg: mutator.hasThirdArg,
          mutatorAlias: getSharedMutatorAlias(output),
        }),
    });
  }

  const hasClientConfig = files.length > 1;
  if (hasClientConfig) {
    if (clientConfigOutputPath === runtimeOutputPath) {
      throw new Error(
        '`override.fetch.clientConfigOutputPath` is the same file as `override.fetch.runtimeOutputPath`. Use another path for one of them.',
      );
    }
    assertNoTagNamedLike('clientConfigOutputPath', verbOptions, output);
  }

  return Promise.resolve(files);
};
