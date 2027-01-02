import path from 'node:path';

import {
  camel,
  type ClientBuilder,
  type ClientExtraFilesBuilder,
  type ClientGeneratorsBuilder,
  type ClientHeaderBuilder,
  type ContextSpec,
  conventionName,
  generateImports,
  generateMutatorImports,
  type GeneratorImport,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getFileInfo,
  getContentMapperSchemasImportPath,
  getGlobalTypeNames,
  getImportExtension,
  getFullRoute,
  getOperationServers,
  getOrvalGeneratedTypes,
  getTypedResponse,
  getParamsInPath,
  GetterPropType,
  isObject,
  isString,
  jsDoc,
  jsStringEscape,
  jsStringLiteralEscape,
  type NormalizedMcpServerOptions,
  type NormalizedMcpSkillsOptions,
  type NormalizedOutputOptions,
  type OpenApiInfoObject,
  OutputHttpClient,
  getKey,
  getPropertyAccessor,
  pascal,
  qualifyTemplate,
  upath,
  type Verbs,
  allocateConstName,
} from '@orval/core';
import {
  builder as fetchBuilder,
  canStreamSuccess,
  generateFetchHeader,
  getStreamFormat,
  withPlainRequestFunctions,
} from '@orval/fetch';
import {
  generateZodSections,
  getDecodeAllOfHelper,
  getMixedResponseMediaType,
  getZodImportSource,
  hasResponseSchema,
  isObjectResponseSchema,
  type RequestSchemaNames,
} from '@orval/zod';

import { generateSkillsFileContent } from './skills-generator';

// Always a namespace import: `import { z as zod }` pulls in zod's assembled `z` object,
// which transitively references every locale table and cannot be tree-shaken. Matches
// what `@orval/zod` and `@orval/effect` already emit via `namespaceImport`.
const getZodSchemaImportStatement = (
  variant: NormalizedOutputOptions['override']['zod']['variant'],
) => `import * as zod from '${getZodImportSource(variant)}';`;

const getHeader = (
  option: false | ((info: OpenApiInfoObject) => string | string[]),
  info: OpenApiInfoObject,
): string => {
  if (!option) {
    return '';
  }

  const header = option(info);

  return Array.isArray(header) ? jsDoc({ description: header }) : header;
};

const getAnnotations = (verb: Verbs): string => {
  switch (verb) {
    case 'get':
    case 'head':
    case 'options': {
      return '{ readOnlyHint: true }';
    }
    case 'query': {
      return '{ readOnlyHint: true, idempotentHint: true }';
    }
    case 'post':
    case 'patch': {
      // POST and PATCH mutate state, so they must not claim to be additive-only.
      // destructiveHint defaults to true, but stating it explicitly keeps the
      // generated server self-documenting.
      return '{ destructiveHint: true }';
    }
    case 'put':
    case 'delete': {
      return '{ destructiveHint: true, idempotentHint: true }';
    }
    default: {
      return '';
    }
  }
};

const MCP_SERVER_PACKAGE = '@modelcontextprotocol/server';
const MCP_SKILLS_PACKAGE = '@modelcontextprotocol/server/ext/skills';

const getCustomModuleImport = (
  module: { path: string; name?: string; default: boolean },
  fallbackName: string,
  fromPath: string,
) => {
  const name = module.name ?? fallbackName;
  const specifier = module.default ? name : `{ ${name} }`;
  const relativePath = upath.getRelativeImportPath(fromPath, module.path);

  return `import ${specifier} from '${relativePath}';`;
};

const renderCacheHint = (hint: object) =>
  `{ ${Object.entries(hint)
    .map(([key, value]) => `${key}: ${isString(value) ? `'${value}'` : value}`)
    .join(', ')} }`;

const getSkillsLoadOptions = (skills: NormalizedMcpSkillsOptions) =>
  [
    skills.prefix ? `prefix: '${jsStringLiteralEscape(skills.prefix)}'` : '',
    skills.cacheHint ? `cacheHint: ${renderCacheHint(skills.cacheHint)}` : '',
    // Skills are embedded at generation time, so a problem cannot be fixed
    // at runtime: fail instead of serving a catalog with the skill skipped.
    'strict: true',
  ]
    .filter(Boolean)
    .join(',\n  ');

const getSpecInfo = (context: ContextSpec): OpenApiInfoObject =>
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  context.spec.info ?? {
    title: 'API',
    version: '1.0.0',
  };

// Mirrors the `headers?` prop of the generated client (see `getProps`).
const isOptionalHeaders = (
  verbOption: GeneratorVerbOptions,
  context: ContextSpec,
) => !!verbOption.headers?.isOptional && !context.output.optionsParamRequired;

// The keys of the per-tool `XInput` object schema, for the request parts that
// the operation has.
const getInputParts = ({
  params,
  queryParams,
  headers,
  body,
}: GeneratorVerbOptions) => [
  ...(params.length > 0 ? (['pathParams'] as const) : []),
  ...(queryParams ? (['queryParams'] as const) : []),
  ...(headers ? (['headerParams'] as const) : []),
  ...(body.definition ? (['bodyParams'] as const) : []),
];

// Without input the tool takes no arguments and its callback receives only
// `ctx`.
const hasInput = (verbOption: GeneratorVerbOptions) =>
  getInputParts(verbOption).length > 0;

// The schema describes a JSON body, which the collected items of a stream do not
// match. The SDK rejects a success without the content that a tool declares, so a
// tool whose success can be a stream declares none. A custom handler decides
// itself what to return.
const hasOutputSchema = (
  verbOption: GeneratorVerbOptions,
  context: ContextSpec,
) =>
  (!!context.output.override.mcp.handler ||
    !canStreamSuccess(verbOption, context)) &&
  hasResponseSchema(verbOption, context);

/**
 * `outputSchema` describes one media type, so a success response that declares
 * others needs an `Accept` header, or the server may answer with one of those.
 * As a header of `override.requestOptions` it is the default that the header
 * parameters and the options of the caller replace. A custom handler of an
 * operation that can stream chooses the media type itself.
 */
const withAcceptHeader = (
  verbOption: GeneratorVerbOptions,
  context: ContextSpec,
): GeneratorVerbOptions => {
  const { override } = verbOption;
  const mediaType =
    hasOutputSchema(verbOption, context) &&
    !canStreamSuccess(verbOption, context)
      ? getMixedResponseMediaType(verbOption, context)
      : undefined;
  const requestOptions = isObject(override.requestOptions)
    ? override.requestOptions
    : {};
  const headers = isObject(requestOptions.headers)
    ? requestOptions.headers
    : {};
  if (
    !mediaType ||
    Object.keys(headers).some((name) => name.toLowerCase() === 'accept')
  ) {
    return verbOption;
  }

  // The client writes these values into a template literal.
  const accept = jsStringLiteralEscape(mediaType).replaceAll(
    /`|\$\{/g,
    String.raw`\$&`,
  );
  return {
    ...verbOption,
    override: {
      ...override,
      requestOptions: {
        ...requestOptions,
        headers: { Accept: accept, ...headers },
      },
    },
  };
};

/**
 * How a handler calls the client and reads the response `res`: the text of a
 * failed one, and the `data` of any other. A tool result cannot stream, so a
 * stream is read to its end and its items are collected.
 */
const getResponseReader = (
  verbOption: GeneratorVerbOptions,
  context: ContextSpec,
) => {
  const format = getStreamFormat(verbOption, context);
  if (!format) {
    return {
      isEventStream: false,
      errorText: 'JSON.stringify(res.data ?? null)',
      readData: '',
      data: 'res.data',
      requestOptions: 'options',
    };
  }

  const collectItems = (stream: string) => `const items: unknown[] = [];
    for await (const item of ${stream}) items.push(item);`;
  const readStream =
    format === 'sse'
      ? `${collectItems('res.stream')}
    // An aborted event stream ends without an error.
    options.signal?.throwIfAborted();`
      : verbOption.mutator
        ? `const lines = (await res.stream.text()).split('\\n');
    const items: unknown[] = lines.filter((line) => line.trim()).map((line) => JSON.parse(line));`
        : // The type of a failed response is not iterable.
          collectItems('res.stream as AsyncIterable<unknown>');

  return {
    isEventStream: format === 'sse',
    // The client reads a failed event stream itself, and returns its `data`.
    errorText:
      format === 'sse'
        ? "JSON.stringify('data' in res ? (res.data ?? null) : null)"
        : "'data' in res ? JSON.stringify(res.data ?? null) : await res.stream.text()",
    readData: `
  let data: unknown;
  if ('data' in res) {
    data = res.data;
  } else {
    ${readStream}
    data = items;
  }
`,
    data: 'data',
    // The client reconnects when the server closes an event stream, so without
    // this the stream would have no end.
    requestOptions:
      format === 'sse' ? '{ ...options, reconnect: false }' : 'options',
  };
};

const getInputShape = (
  verbOption: GeneratorVerbOptions,
  isHeadersOptional: boolean,
  requestSchemas: RequestSchemaNames,
  variant: NormalizedOutputOptions['override']['zod']['variant'],
) => {
  const { body } = verbOption;
  const optional = (schema: string) =>
    variant === 'mini' ? `zod.optional(${schema})` : `${schema}.optional()`;
  // Without a Zod schema, such as for a binary body, any value is accepted.
  const headerSchema = requestSchemas.headers ?? 'zod.any()';
  const bodySchema =
    requestSchemas.body ??
    (body.definition === 'string' ? 'zod.string()' : 'zod.any()');
  const schemas = {
    pathParams: requestSchemas.params ?? 'zod.any()',
    queryParams: requestSchemas.queryParams ?? 'zod.any()',
    headerParams: isHeadersOptional ? optional(headerSchema) : headerSchema,
    bodyParams: body.isOptional ? optional(bodySchema) : bodySchema,
  };

  return getInputParts(verbOption).map((part) => `${part}: ${schemas[part]}`);
};

const getMcpTargetInfo = (
  output: NormalizedOutputOptions,
  info: OpenApiInfoObject,
) =>
  getFileInfo(output.target, {
    backupFilename: conventionName(
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      info.title ?? 'filename',
      output.namingConvention,
    ),
    extension: output.fileExtension,
  });

export const getMcpHeader: ClientHeaderBuilder = (params) => {
  const { verbOptions, output } = params;
  // The client functions are in the same module, so it needs their helpers
  // rather than an import of them.
  if (output.override.mcp.singleModule) {
    const fetchHeader = generateFetchHeader(params);
    const decodeHelper = getDecodeAllOfHelper(
      params.clientImplementation,
      output.override.zod.variant,
    );
    return isString(fetchHeader)
      ? decodeHelper + fetchHeader
      : {
          ...fetchHeader,
          implementation: decodeHelper + fetchHeader.implementation,
        };
  }

  const targetInfo = getFileInfo(output.target);
  const schemasPath = (
    isObject(output.schemas)
      ? output.schemas.path
      : isString(output.schemas)
        ? output.schemas
        : undefined
  ) as string | undefined;
  const schemaInfo = schemasPath ? getFileInfo(schemasPath) : undefined;

  const isZodSchemaOutput =
    isObject(output.schemas) && output.schemas.type === 'zod';
  const basePath = schemaInfo?.dirname;
  const relativeSchemaImportPath = basePath
    ? isZodSchemaOutput && output.indexFiles
      ? upath.getRelativeImportPath(targetInfo.path, basePath, true)
      : upath.getRelativeImportPath(targetInfo.path, basePath)
    : (getContentMapperSchemasImportPath(output, targetInfo.path) ??
      './' +
        targetInfo.filename +
        '.schemas' +
        // Custom part of `schemaFileExtension` only (`.types.ts` → `.types`).
        getImportExtension(output.schemaFileExtension));

  const importSchemaNames = new Set(
    Object.values(verbOptions).flatMap((verbOption) => {
      const imports = [];
      const pascalOperationName = pascal(verbOption.typeName);

      if (verbOption.queryParams) {
        imports.push(`${pascalOperationName}Params`);
      }

      if (verbOption.headers) {
        imports.push(verbOption.headers.schema.name);
      }

      imports.push(
        ...[
          ...verbOption.params.flatMap((param) => param.imports),
          ...verbOption.body.imports,
        ].map(({ name }) => name),
      );

      return imports;
    }),
  )
    .values()
    .toArray();

  // Without either, the models are written into this file.
  const importSchemasImplementation =
    schemasPath || output.contentMapper?.schemas
      ? `import type {\n  ${importSchemaNames.join(
          ',\n  ',
        )}\n} from '${relativeSchemaImportPath}';
`
      : '';

  const httpClientPath = path.join(
    targetInfo.dirname,
    `http-client${output.fileExtension}`,
  );
  const relativeFetchClientPath = upath.getRelativeImportPath(
    targetInfo.path,
    httpClientPath,
  );
  const importFetchClientNames = new Set(
    Object.values(verbOptions).flatMap(
      (verbOption) => verbOption.operationName,
    ),
  )
    .values()
    .toArray();

  const importFetchClientImplementation = `import {\n  ${importFetchClientNames.join(
    ',\n  ',
  )}\n} from '${relativeFetchClientPath}';
  `;

  const handlerOptions = output.override.mcp.handler;
  const importCustomHandlerImplementation = handlerOptions
    ? `${getCustomModuleImport(handlerOptions, 'customHandler', targetInfo.path)}
import type { ServerContext } from '@modelcontextprotocol/server';
`
    : '';

  const content = [
    importSchemasImplementation,
    importFetchClientImplementation,
    importCustomHandlerImplementation,
  ].join('\n');

  return content + '\n';
};

const generateHandler = (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
): string => {
  const handlerArgsTypes = [];
  const originalParamNames = getParamsInPath(verbOptions.pathRoute);
  const pathParamsType = verbOptions.params
    .map((param, index) => {
      const paramName = originalParamNames[index];
      const { definition } = param;
      const paramType = definition.slice(definition.indexOf(':') + 1).trim();
      return `    ${getKey(paramName)}: ${paramType}`;
    })
    .join(',\n');
  if (pathParamsType) {
    handlerArgsTypes.push(`  pathParams: {\n${pathParamsType}\n  };`);
  }
  if (verbOptions.queryParams) {
    handlerArgsTypes.push(
      `  queryParams: ${verbOptions.queryParams.schema.name};`,
    );
  }
  if (verbOptions.headers) {
    handlerArgsTypes.push(
      `  headerParams${isOptionalHeaders(verbOptions, options.context) ? '?' : ''}: ${verbOptions.headers.schema.name};`,
    );
  }
  if (verbOptions.body.definition) {
    handlerArgsTypes.push(
      `  bodyParams${verbOptions.body.isOptional ? '?' : ''}: ${verbOptions.body.definition};`,
    );
  }

  const handlerArgsName = `${verbOptions.operationName}Args`;
  const handlerArgsImplementation =
    handlerArgsTypes.length > 0
      ? `
export type ${handlerArgsName} = {
${handlerArgsTypes.join('\n')}
}
`
      : '';

  const fetchParams = [];
  // Args must follow the same order as the generated client function
  // signature, which sorts required params before optional ones and params
  // with a default last (see `getProps`/`sortByPriority`). Emitting a fixed
  // order would swap arguments, e.g. a required query param with an optional
  // body, or a defaulted path param with a required header.
  for (const prop of verbOptions.props) {
    switch (prop.type) {
      case GetterPropType.PARAM: {
        const index = verbOptions.params.findIndex(
          (param) => param.name === prop.name,
        );
        fetchParams.push(
          `args.pathParams${getPropertyAccessor(originalParamNames[index])}`,
        );
        break;
      }
      case GetterPropType.NAMED_PATH_PARAMS: {
        const pathParams = verbOptions.params.map(
          (param, index) =>
            `${param.name}: args.pathParams${getPropertyAccessor(originalParamNames[index])}`,
        );
        fetchParams.push(`{ ${pathParams.join(', ')} }`);
        break;
      }
      case GetterPropType.BODY: {
        fetchParams.push('args.bodyParams');
        break;
      }
      case GetterPropType.QUERY_PARAM: {
        fetchParams.push('args.queryParams');
        break;
      }
      case GetterPropType.HEADER: {
        fetchParams.push('args.headerParams');
        break;
      }
    }
  }

  const handlerName = `${verbOptions.operationName}Handler`;
  const handlerArgsSignature =
    handlerArgsTypes.length > 0 ? `args: ${handlerArgsName}, ` : '';
  const fetchArgs = fetchParams.length > 0 ? `${fetchParams.join(', ')}, ` : '';

  const { record } = getGlobalTypeNames(options.context);
  const { isEventStream, errorText, readData, data, requestOptions } =
    getResponseReader(verbOptions, options.context);

  const customHandler = options.override.mcp.handler;
  // Use the operation's merged override, matching `packages/fetch`.
  if (verbOptions.override.requestOptions === false) {
    throw new Error(
      `[orval/mcp] \`override.requestOptions: false\` is not supported for \`${verbOptions.operationName}\`: the generated MCP handler passes request options to the client function. Remove \`override.requestOptions: false\` or set \`override.requestOptions: true\`.`,
    );
  }
  // Only a mutator with an inferred return type can add the envelope itself.
  if (
    !customHandler &&
    !verbOptions.mutator?.inferred &&
    !verbOptions.override.fetch.includeHttpResponseReturnType
  ) {
    throw new Error(
      `[orval/mcp] \`override.fetch.includeHttpResponseReturnType: false\` is not supported for \`${verbOptions.operationName}\` without a custom handler: the default MCP handler reads \`status\` and \`data\` from the response envelope. Set \`override.fetch.includeHttpResponseReturnType: true\` or configure \`override.mcp.handler\`.`,
    );
  }

  const usesKy =
    options.context.output.httpClient === OutputHttpClient.KY &&
    !verbOptions.mutator;
  // `packages/fetch` throws `{ status, info }` for non-ky built-in calls and
  // non-hook SSE mutators; other mutators and ky own error handling.
  const clientThrowsOnError =
    verbOptions.override.fetch.forceSuccessResponse &&
    !usesKy &&
    (!verbOptions.mutator || (isEventStream && !verbOptions.mutator.isHook));

  const callAndHandleError = clientThrowsOnError
    ? `let res;
  try {
    res = await ${verbOptions.operationName}(${fetchArgs}${requestOptions});
  } catch (error) {
    if (
      error instanceof globalThis.Error &&
      'status' in error &&
      typeof error.status === 'number' &&
      'info' in error
    ) {
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(error.info ?? null),
          },
        ],
        isError: true,
      };
    }
    throw error;
  }`
    : `const res = await ${verbOptions.operationName}(${fetchArgs}${requestOptions});

  if (res.status >= 400) {
    return {
      content: [
        {
          type: 'text' as const,
          text: ${errorText},
        },
      ],
      isError: true,
    };
  }`;

  // The client takes `reconnect` out before it calls a mutator, whose own type
  // for the options may forbid it, so that type must not see it.
  const reconnectDefault = isEventStream
    ? verbOptions.mutator
      ? '\n    ...({ reconnect: false } as object),'
      : '\n    reconnect: false,'
    : '';

  const handlerImplementation = customHandler
    ? `
export const ${handlerName} = async (${handlerArgsSignature}options: RequestInit, ctx: ServerContext, toStructuredContent: (data: unknown) => { success: true; data: ${record}<string, unknown> | undefined } | { success: false; error: { message: string } }) => {
  const fetcher = (overrides?: RequestInit) => ${verbOptions.operationName}(${fetchArgs}{${reconnectDefault}
    ...options,
    ...overrides,
    headers: {
      ...Object.fromEntries(new Headers(options.headers)),
      ...Object.fromEntries(new Headers(overrides?.headers)),
    },
  });

  return ${customHandler.name ?? 'customHandler'}(fetcher, ctx, toStructuredContent);
};`
    : `
export const ${handlerName} = async (${handlerArgsSignature}options: RequestInit, toStructuredContent: (data: unknown) => { success: true; data: ${record}<string, unknown> | undefined } | { success: false; error: { message: string } }) => {
  ${callAndHandleError}
${readData}
  const text = JSON.stringify(${data} ?? null);
  const result = toStructuredContent(${data});

  return result.success
    ? { content: [{ type: 'text' as const, text }], structuredContent: result.data }
    : {
        content: [
          { type: 'text' as const, text },
          { type: 'text' as const, text: result.error.message },
        ],
        isError: true,
      };
};`;

  return `${handlerArgsImplementation}${handlerImplementation}\n`;
};

/** The schemas of one tool: request schemas, Input, response schemas, Output. */
const generateToolSchemas = async (
  verbOption: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
  context: ContextSpec,
  /** The namespace the models are imported under, if they are in another file. */
  modelsNamespace?: string,
) => {
  const {
    request,
    response,
    requestSchemas,
    recursiveModels,
    mutators,
    imports,
  } = await generateZodSections(
    verbOption,
    {
      route: verbOption.route,
      pathRoute: verbOption.pathRoute,
      override: output.override,
      context,
      output: output.target,
    },
    (name, isBody) => {
      const model = modelsNamespace ? `${modelsNamespace}.${name}` : name;
      // As the client declares the body, without its readonly properties.
      return isBody && verbOption.body.definition.startsWith('NonReadonly<')
        ? `NonReadonly<${model}>`
        : model;
    },
  );
  const name = pascal(verbOption.typeName);
  const shape = getInputShape(
    verbOption,
    isOptionalHeaders(verbOption, context),
    requestSchemas,
    output.override.zod.variant,
  );
  const inputSchema = hasInput(verbOption)
    ? `export const ${name}Input = zod.object({\n  ${shape.join(',\n  ')},\n});`
    : undefined;
  // Non-object responses are exposed to MCP wrapped as `{ result }`; the
  // wrapping schema is emitted here so mcp-server.ts can use it for both
  // `outputSchema` and `structuredContent` validation.
  const outputSchema =
    hasOutputSchema(verbOption, context) &&
    !isObjectResponseSchema(verbOption, context)
      ? `export const ${name}Output = zod.object({ result: ${name}Response });`
      : undefined;

  return {
    implementation: [request, inputSchema, response, outputSchema]
      .filter(Boolean)
      .join('\n\n'),
    recursiveModels,
    mutators,
    imports,
  };
};

const { client: generateFetchClient } = fetchBuilder()();

/** The client function, the schemas and the handler of one operation. */
const generateSingleModuleOperation: ClientBuilder = async (
  verbOptions,
  options,
  outputClient,
) => {
  const { context, override } = options;
  const { output } = context;
  const [client, schemas] = await Promise.all([
    generateFetchClient(
      withPlainRequestFunctions(withAcceptHeader(verbOptions, context)),
      options,
      outputClient,
      output,
    ),
    generateToolSchemas(verbOptions, output, context),
  ]);

  const { handler } = override.mcp;
  const handlerImports: GeneratorImport[] = handler
    ? [
        {
          name: handler.name ?? 'customHandler',
          default: handler.default,
          values: true,
          importPath: upath.getRelativeImportPath(output.target, handler.path),
        },
        { name: 'ServerContext', importPath: MCP_SERVER_PACKAGE },
      ]
    : [];

  return {
    implementation: [
      client.implementation,
      schemas.implementation,
      generateHandler(verbOptions, options),
    ].join('\n'),
    imports: [
      ...client.imports,
      ...schemas.imports,
      ...schemas.recursiveModels.map((name) => ({ name })),
      {
        name: 'zod',
        namespaceImport: true,
        values: true,
        importPath: getZodImportSource(override.zod.variant),
      },
      ...handlerImports,
    ],
    mutators: schemas.mutators,
    docComment: client.docComment,
  };
};

export const generateMcp: ClientBuilder = (verbOptions, options, ...rest) =>
  options.override.mcp.singleModule
    ? generateSingleModuleOperation(verbOptions, options, ...rest)
    : { implementation: generateHandler(verbOptions, options), imports: [] };

/** `server.ts`: only starts the server that `mcp-server.ts` defines. */
const getServerEntryImplementation = (
  customServer: NormalizedMcpServerOptions | undefined,
  serverPath: string,
  mcpServerPath: string,
) => {
  const importTransport = customServer
    ? getCustomModuleImport(customServer, 'customServer', serverPath)
    : `import { serveStdio } from '@modelcontextprotocol/server/stdio';`;

  // `serveStdio` calls the factory per connection (and per `server/discover`
  // probe) and pins one instance to the connection, so a pre-built server
  // cannot be shared across openings.
  const connectImplementation = customServer
    ? `${customServer.name ?? 'customServer'}(createMcpServer);`
    : `serveStdio(() => createMcpServer().server);`;

  return `${importTransport}
import { createMcpServer } from '${upath.getRelativeImportPath(serverPath, mcpServerPath)}';

${connectImplementation}
`;
};

/**
 * The tool registrations and `createMcpServer`, preceded by the loading of the
 * skills. What it uses, such as the handlers, is left to the caller to import.
 */
const generateServerImplementation = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const info = getSpecInfo(context);

  const toolImplementations = Object.values(verbOptions)
    .map((verbOption) => {
      const pascalOperationName = pascal(verbOption.typeName);
      const hasInputSchema = hasInput(verbOption);
      const inputSchemaImplementation = hasInputSchema
        ? `\n    inputSchema: ${pascalOperationName}Input,`
        : '';

      // `outputSchema` and `toStructuredContent` use the same schema so the
      // structured content always matches the declared schema. Parsing drops
      // fields that are not in the spec, which the SDK's JSON Schema rejects.
      const outputSchema = hasOutputSchema(verbOption, context)
        ? isObjectResponseSchema(verbOption, context)
          ? `${pascalOperationName}Response`
          : `${pascalOperationName}Output`
        : undefined;
      const outputSchemaImplementation = outputSchema
        ? `\n    outputSchema: ${outputSchema},`
        : '';
      const toStructuredContent = !outputSchema
        ? '() => ({ success: true as const, data: undefined })'
        : isObjectResponseSchema(verbOption, context)
          ? `(data: unknown) => ${outputSchema}.safeParse(data)`
          : `(data: unknown) => ${outputSchema}.safeParse({ result: data })`;

      const annotationsValue = getAnnotations(verbOption.verb);
      const annotationsImplementation = annotationsValue
        ? `\n    annotations: ${annotationsValue},`
        : '';

      const titleImplementation = verbOption.summary
        ? `\n    title: '${jsStringEscape(verbOption.summary)}',`
        : '';
      const operationDescription = verbOption.originalOperation.description;
      const descriptionValue =
        (operationDescription && operationDescription.length > 0
          ? operationDescription
          : verbOption.summary) ?? '';
      const descriptionImplementation = descriptionValue
        ? `\n    description: '${jsStringEscape(descriptionValue)}',`
        : '';

      const requestInitWithSignal = `{
    ...options,
    signal: options?.signal ? AbortSignal.any([options.signal, ctx.mcpReq.signal]) : ctx.mcpReq.signal,
  }`;
      const ctxArgument = output.override.mcp.handler ? ', ctx' : '';
      const handlerCallImplementation = hasInputSchema
        ? `(args, ctx) => ${verbOption.operationName}Handler(args, ${requestInitWithSignal}${ctxArgument}, ${toStructuredContent})`
        : `(ctx) => ${verbOption.operationName}Handler(${requestInitWithSignal}${ctxArgument}, ${toStructuredContent})`;

      const toolImplementation = `
tools.${verbOption.operationName} = server.registerTool(
  '${jsStringEscape(verbOption.operationName)}',
  {${titleImplementation}${descriptionImplementation}${inputSchemaImplementation}${outputSchemaImplementation}${annotationsImplementation}
  },
  ${handlerCallImplementation}
);`;

      return toolImplementation;
    })
    .join('\n');

  // The spec description is the only server-wide context an agent gets
  // beyond the per-tool descriptions.
  const instructions = info.description?.trim() ?? '';
  // `ttlMs` is validated by the SDK (`RangeError`), so the hints are passed
  // through verbatim.
  const cacheHints = Object.entries(output.override.mcp.cacheHints ?? {})
    .map(([method, hint]) => `'${method}': ${renderCacheHint(hint)}`)
    .join(', ');
  const skillsOptions = output.override.mcp.skills;
  const serverOptions = [
    instructions
      ? `instructions: '${jsStringLiteralEscape(instructions)}'`
      : '',
    cacheHints ? `cacheHints: { ${cacheHints} }` : '',
    // After the options above, so what the caller passes takes precedence over
    // them.
    '...serverOptions',
    // After the spread, and merged with it: otherwise the `extensions` of the
    // caller would replace the skills without an error.
    skillsOptions
      ? 'extensions: [skills, ...(serverOptions?.extensions ?? [])]'
      : '',
  ].filter(Boolean);
  const serverName = `${camel(info.title)}Server`;
  const serverVersion = jsStringEscape(info.version);

  // `serveStdio` calls the factory without arguments. The type is not
  // `McpServerOptions`: the SDK exports that name only from 2.3.0.
  const { record } = getGlobalTypeNames(context);
  const createMcpServerImplementation = `
export const createMcpServer = (options?: RequestInit, serverOptions?: ConstructorParameters<typeof McpServer>[1]): { server: McpServer; tools: ${record}<string, RegisteredTool> } => {
  const server = new McpServer(
    {
      name: '${serverName}',
      version: '${serverVersion}',
    },
    {
      ${serverOptions.join(',\n      ')},
    },
  );
  const tools: ${record}<string, RegisteredTool> = {};
${toolImplementations}

  return { server, tools };
};
`;

  // The catalog is loaded once and shared: as an extension it only registers
  // handlers that read from it, so every server built per connection serves
  // the same skills. Loading is asynchronous (it digests every file), and the
  // top-level `await` keeps `createMcpServer` synchronous. It needs ES modules,
  // so it is emitted only with skills. A rejection is left unhandled on
  // purpose: the import fails with the `SkillCatalogError` before anything is
  // served.
  const loadSkillsImplementation = skillsOptions
    ? `
const skills = await SkillsExtension.load(memorySkillFiles(skillFiles), {
  ${getSkillsLoadOptions(skillsOptions)},
});
`
    : '';

  return {
    toolImplementations,
    implementation: `${loadSkillsImplementation}${createMcpServerImplementation}`,
  };
};

/**
 * What `mcp-server.ts` and `skills.ts` hold, for the module that already has
 * the operations of `singleModule`.
 */
export const generateMcpServerDefinition = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
): { implementation: string; imports: GeneratorImport[] } => {
  const { skills } = output.override.mcp;
  const { implementation } = generateServerImplementation(
    verbOptions,
    output,
    context,
  );

  return {
    implementation: `${skills ? generateSkillsFileContent(skills.path) : ''}${implementation}`,
    imports: [
      { name: 'McpServer', values: true, importPath: MCP_SERVER_PACKAGE },
      { name: 'RegisteredTool', importPath: MCP_SERVER_PACKAGE },
      ...(skills
        ? ['memorySkillFiles', 'SkillsExtension'].map((name) => ({
            name,
            values: true,
            importPath: MCP_SKILLS_PACKAGE,
          }))
        : []),
    ],
  };
};

export const generateServer = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const info = getSpecInfo(context);
  const {
    path: targetPath,
    extension,
    dirname,
  } = getMcpTargetInfo(output, info);
  const serverPath = path.join(dirname, `server${extension}`);
  // The definition of the server, without starting it, so that it can be
  // imported.
  const mcpServerPath = path.join(dirname, `mcp-server${extension}`);
  const header = getHeader(output.override.header, info);

  // The definition would silently replace the handlers, or a file the user wrote.
  const { server, handler } = output.override.mcp;
  const conflict = Object.entries({
    target: targetPath,
    'override.mcp.server': server?.path,
    'override.mcp.handler': handler?.path,
  }).find(
    ([, file]) =>
      file !== undefined &&
      [file, `${file}${extension}`].some(
        (candidate) => path.resolve(candidate) === path.resolve(mcpServerPath),
      ),
  );
  if (conflict) {
    throw new Error(
      `[orval/mcp] ${conflict[0]}: ${mcpServerPath} is where the generated MCP server is written. Use another file name.`,
    );
  }

  const { toolImplementations, implementation } = generateServerImplementation(
    verbOptions,
    output,
    context,
  );

  const importToolSchemas = Object.values(verbOptions)
    .flatMap((verbOption) => {
      const imports = [];

      const pascalOperationName = pascal(verbOption.typeName);

      if (hasInput(verbOption)) imports.push(`  ${pascalOperationName}Input`);
      if (hasOutputSchema(verbOption, context))
        imports.push(
          `  ${pascalOperationName}${isObjectResponseSchema(verbOption, context) ? 'Response' : 'Output'}`,
        );

      return imports;
    })
    .join(',\n');
  const toolSchemasPath = path.join(dirname, `tool-schemas.zod${extension}`);
  const relativeToolSchemasPath = upath.getRelativeImportPath(
    mcpServerPath,
    toolSchemasPath,
  );
  const importToolSchemasImplementation = `import {\n${importToolSchemas}\n} from '${relativeToolSchemasPath}';`;

  const importHandlers = Object.values(verbOptions)
    .filter((verbOption) =>
      toolImplementations.includes(`${verbOption.operationName}Handler`),
    )
    .map((verbOption) => `  ${verbOption.operationName}Handler`)
    .join(`,\n`);
  const relativeHandlersPath = upath.getRelativeImportPath(
    mcpServerPath,
    targetPath,
  );
  const importHandlersImplementation = `import {\n${importHandlers}\n} from '${relativeHandlersPath}';`;

  const skillsOptions = output.override.mcp.skills;
  const importMcpServer = `import { McpServer, type RegisteredTool } from '${MCP_SERVER_PACKAGE}';
`;

  const skillsPath = path.join(dirname, `skills${extension}`);
  const importSkills = skillsOptions
    ? `import { memorySkillFiles, SkillsExtension } from '${MCP_SKILLS_PACKAGE}';
import { skillFiles } from '${upath.getRelativeImportPath(mcpServerPath, skillsPath)}';
`
    : '';

  const mcpServerContent = [
    header,
    `${importMcpServer}${importSkills}`,
    importHandlersImplementation,
    importToolSchemasImplementation,
    implementation,
  ].join('\n');

  const skillsFile = skillsOptions
    ? [
        {
          content: `${header}${generateSkillsFileContent(skillsOptions.path)}`,
          path: skillsPath,
        },
      ]
    : [];

  return [
    {
      content: mcpServerContent,
      path: mcpServerPath,
    },
    ...(output.override.mcp.generateServer
      ? [
          {
            content: `${header}\n${getServerEntryImplementation(server, serverPath, mcpServerPath)}`,
            path: serverPath,
          },
        ]
      : []),
    ...skillsFile,
  ];
};

/** Where a generated file next to the handlers imports the models from. */
const getModelsImportPath = (
  output: NormalizedOutputOptions,
  targetPath: string,
  outputPath: string,
) => {
  const { schemas } = output;
  const schemasPath = (isObject(schemas) ? schemas.path : schemas) as
    | string
    | undefined;
  if (!schemasPath) {
    return (
      getContentMapperSchemasImportPath(output, outputPath) ??
      upath.getRelativeImportPath(outputPath, targetPath)
    );
  }
  const isZodSchemaOutput = isObject(schemas) && schemas.type === 'zod';
  return upath.getRelativeImportPath(
    targetPath,
    getFileInfo(schemasPath).dirname,
    isZodSchemaOutput && output.indexFiles,
  );
};

const generateZodFiles = async (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const info = getSpecInfo(context);
  const {
    path: targetPath,
    extension,
    dirname,
  } = getMcpTargetInfo(output, info);
  const outputPath = path.join(dirname, `tool-schemas.zod${extension}`);

  const header = getHeader(output.override.header, info);

  const generateTools = (modelsNamespace: string) =>
    Promise.all(
      Object.values(verbOptions).map((verbOption) =>
        generateToolSchemas(verbOption, output, context, modelsNamespace),
      ),
    );
  let modelsNamespace = 'models';
  let tools = await generateTools(modelsNamespace);
  const importedNames = new Set(
    tools
      .flatMap((tool) => [...tool.mutators, ...tool.imports])
      .map(({ name }) => name),
  );
  if (importedNames.has(modelsNamespace)) {
    modelsNamespace = allocateConstName(modelsNamespace, importedNames);
    tools = await generateTools(modelsNamespace);
  }

  const allMutators = new Map(
    tools.flatMap((tool) => tool.mutators).map((m) => [m.name, m]),
  )
    .values()
    .toArray();

  const mutatorsImports = generateMutatorImports({
    mutators: allMutators,
  });

  const formatTypeImports = generateImports({
    imports: tools.flatMap((tool) => tool.imports),
  });

  const modelsImport = tools.some((tool) => tool.recursiveModels.length > 0)
    ? `import type * as ${modelsNamespace} from '${getModelsImportPath(output, targetPath, outputPath)}';\n`
    : '';
  const implementation = tools
    .map((tool) => tool.implementation)
    .filter(Boolean)
    .join('\n\n');
  const helperTypes = implementation.includes('NonReadonly<')
    ? `${getOrvalGeneratedTypes(output.override.useReadonlyArrays)}\n`
    : '';

  const decodeHelper = getDecodeAllOfHelper(
    implementation,
    output.override.zod.variant,
  );

  const content = `${header}${getZodSchemaImportStatement(output.override.zod.variant)}\n${modelsImport}${mutatorsImports}${formatTypeImports ? `${formatTypeImports}\n` : ''}\n${helperTypes}${decodeHelper}${implementation}\n`;

  return [
    {
      content,
      path: outputPath,
    },
  ];
};

const generateHttpClientFiles = async (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const info = getSpecInfo(context);
  const {
    path: targetPath,
    extension,
    dirname,
  } = getMcpTargetInfo(output, info);
  const outputPath = path.join(dirname, `http-client${extension}`);

  const header = getHeader(output.override.header, info);

  const clients = await Promise.all(
    Object.values(verbOptions).map(async (verbOption) => {
      const fullRoute = getFullRoute(
        verbOption.route,
        getOperationServers(verbOption, context),
        output.baseUrl,
      );

      const options = {
        route: fullRoute,
        pathRoute: verbOption.pathRoute,
        override: output.override,
        context,
        output: output.target,
      };

      return generateFetchClient(
        withPlainRequestFunctions(withAcceptHeader(verbOption, context)),
        options,
        output.client,
        output,
      );
    }),
  );

  const clientImplementation = clients
    .map((client) => client.implementation)
    .join('\n');

  const importNames = clients
    .flatMap((client) => client.imports)
    .map((imp) => imp.name);
  const uniqueImportNames = new Set(importNames).values().toArray();

  // Type-only schemas — the http-client references them in type positions
  // (response/params/body type aliases and function signatures), so the
  // import is type-only.
  const importImplementation = `import type { ${uniqueImportNames.join(
    ',\n',
  )} } from '${getModelsImportPath(output, targetPath, outputPath)}';`;

  // Mutator paths are resolved against the target directory, which is also
  // where http-client lives.
  const mutatorImports = generateMutatorImports({
    mutators: Object.values(verbOptions).flatMap((verbOption) =>
      [
        verbOption.mutator,
        verbOption.formData,
        verbOption.formUrlEncoded,
        verbOption.paramsSerializer,
        verbOption.fetchReviver,
      ].filter((mutator) => mutator !== undefined),
    ),
    implementation: clientImplementation,
  });

  const rawFetchHeader = generateFetchHeader({
    title: '',
    isRequestOptions: false,
    isMutator: false,
    noFunction: false,
    isGlobalMutator: false,
    provideIn: false,
    hasAwaitedType: false,
    output,
    spec: context.spec,
    verbOptions,
    clientImplementation,
  });

  const fetchHeader =
    typeof rawFetchHeader === 'string'
      ? rawFetchHeader
      : [
          rawFetchHeader.implementation,
          ...(rawFetchHeader.sharedTypes ?? []).map(
            (t) => `${t.exported ? 'export ' : ''}${t.code}`,
          ),
        ].join('\n');

  const content = [
    header,
    importImplementation,
    mutatorImports,
    ...(clientImplementation.includes('NonReadonly<')
      ? [
          qualifyTemplate(
            getOrvalGeneratedTypes(
              output.override.useReadonlyArrays,
              getGlobalTypeNames(context).blob,
            ),
            context,
          ),
        ]
      : []),
    ...(clientImplementation.includes('TypedResponse<')
      ? [qualifyTemplate(getTypedResponse(), context)]
      : []),
    fetchHeader,
    typeof rawFetchHeader === 'string'
      ? clientImplementation
      : (rawFetchHeader.transformClientImplementation?.(clientImplementation) ??
        clientImplementation),
  ].join('\n');
  return [
    {
      content,
      path: outputPath,
    },
  ];
};

export const generateExtraFiles: ClientExtraFilesBuilder = async (
  verbOptions,
  output,
  context,
) => {
  if (output.override.mcp.singleModule) return [];

  const server = generateServer(verbOptions, output, context);
  const [zods, httpClients] = await Promise.all([
    generateZodFiles(verbOptions, output, context),
    generateHttpClientFiles(verbOptions, output, context),
  ]);

  return [...server, ...zods, ...httpClients];
};

const mcpClientBuilder: ClientGeneratorsBuilder = {
  client: generateMcp,
  header: getMcpHeader,
  extraFiles: generateExtraFiles,
};

export const builder = () => () => mcpClientBuilder;

export default builder;
