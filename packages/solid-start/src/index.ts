import {
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientFooterBuilder,
  type ClientGeneratorsBuilder,
  type ClientHeaderBuilder,
  type ClientTitleBuilder,
  encodeDateRouteParameters,
  generateBodyOptions,
  generateFormDataAndUrlEncodedFunction,
  generateVerbImports,
  type GeneratorDependency,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getDateFormats,
  getDateOnlyPropertiesDeclaration,
  getDateOnlyQueryProperties,
  getDelimitedParameters,
  getFormObjectParameters,
  getFormObjectParametersDeclaration,
  getGlobalTypeNames,
  getJsonParameters,
  getJsonReplacerArgument,
  getFormObjectQueryImplementation,
  getIsBodyVerb,
  getDeepObjectQueryValue,
  getQueryDelimiter,
  getQueryParamsEncoding,
  getQueryValue,
  getRawBodyCheck,
  getStandardSchemaLibrary,
  GetterPropType,
  holdsDateArray,
  isDateFormatType,
  isDateTimeParam,
  isFormDataContentType,
  isObject,
  isOperationInTagBucket,
  jsStringLiteralEscape,
  type OpenApiParameterObject,
  type OpenApiParameterWithSchemaObject,
  type OpenApiPathItemObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  pascal,
  resolveRef,
  toObjectSchema,
  sanitize,
  toObjectString,
  Verbs,
} from '@orval/core';

import { logger } from './logger';

const SOLID_START_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      { name: 'query', values: true },
      { name: 'action', values: true },
      { name: 'cache', values: true },
      { name: 'revalidate', values: true },
    ],
    dependency: '@solidjs/router',
  },
];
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

const isSchemaParameter = (
  parameter: OpenApiParameterObject,
): parameter is OpenApiParameterWithSchemaObject => 'schema' in parameter;

export const getSolidStartDependencies: ClientDependenciesBuilder = () =>
  SOLID_START_DEPENDENCIES;

export const generateSolidStartTitle: ClientTitleBuilder = (title) => {
  const sanTitle = sanitize(title);
  return pascal(sanTitle);
};

// TypeScript rejects a file that both imports a type named `Pets` and exports a
// value named `Pets` with TS2395, because one declaration is imported and the
// other exported. Suffixing only on an actual collision keeps the plain tag name
// for every spec that does not hit it; renaming unconditionally would change a
// public export for everyone.
//
// `verbOptions` is the whole spec's operation map at every call site, so it must
// be narrowed to the bucket this file is being written for. Without that, a
// schema imported by another tag's file renames this file's export.
const resolveNamespaceName = (
  title: string,
  verbOptions: Record<string, GeneratorVerbOptions>,
  tag?: string,
) => {
  const importedNames = new Set(
    Object.values(verbOptions)
      .filter((verbOption) => isOperationInTagBucket(verbOption, tag))
      .flatMap((verbOption) =>
        generateVerbImports(verbOption).map(
          (verbImport) => verbImport.alias ?? verbImport.name,
        ),
      ),
  );

  if (!importedNames.has(title)) {
    return title;
  }

  let candidate = `${title}Api`;
  for (let suffix = 2; importedNames.has(candidate); suffix++) {
    candidate = `${title}Api${suffix}`;
  }

  logger.warn(
    `solid-start: exporting the namespace as \`${candidate}\` instead of \`${title}\`, because this file also imports a schema named \`${title}\`. Import \`${candidate}\` from this file, or rename the schema to keep \`${title}\`.`,
  );

  return candidate;
};

export const generateSolidStartHeader: ClientHeaderBuilder = ({
  title,
  verbOptions,
  tag,
}) => {
  const namespace = resolveNamespaceName(title, verbOptions, tag);

  return `
/**
 * Cache Invalidation:
 *
 * Each query provides .key and .keyFor() for cache invalidation.
 *
 * Examples:
 *   // Invalidate all calls to a query
 *   revalidate(${namespace}.listPets.key);
 *
 *   // Invalidate a specific call with arguments
 *   revalidate(${namespace}.showPetById.keyFor("pet-123", 1));
 *
 *   // Invalidate multiple queries
 *   revalidate([${namespace}.listPets.key, ${namespace}.showPetById.keyFor("pet-123", 1)]);
 */
export const ${namespace} = {
`;
};

export const generateSolidStartFooter: ClientFooterBuilder = () => {
  return '};\n';
};

const generateImplementation = (
  {
    headers,
    queryParams,
    operationName,
    response,
    mutator,
    body,
    props,
    verb,
    override,
    formData,
    formUrlEncoded,
    params,
  }: GeneratorVerbOptions,
  { route: _route, context, pathRoute }: GeneratorOptions,
) => {
  const route = encodeDateRouteParameters(_route, params, context);
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;
  const bodyForm = generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    body,
    isFormData,
    isFormUrlEncoded,
  });

  const dataType = response.definition.success || 'unknown';
  const isGetVerb = verb === Verbs.GET;
  const isBodyVerb = getIsBodyVerb(verb);

  if (mutator) {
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

    // Build config object for mutator
    const configParts: string[] = [
      `url: \`${route}\``,
      `method: '${verb.toUpperCase()}'`,
    ];

    // Add params for query parameters
    if (queryParams) {
      configParts.push('params');
    }

    // Add headers
    const overrideHeaders =
      isObject(override.requestOptions) && override.requestOptions.headers
        ? Object.entries(override.requestOptions.headers).map(
            ([key, value]) => `'${key}': \`${value}\``,
          )
        : [];

    const headersToAdd: string[] = [
      ...(body.contentType && !isFormDataContentType(body.contentType)
        ? [`'Content-Type': '${jsStringLiteralEscape(body.contentType)}'`]
        : []),
      ...overrideHeaders,
      ...(headers ? ['...headers'] : []),
    ];

    if (headersToAdd.length > 0) {
      configParts.push(`headers: { ${headersToAdd.join(',')} }`);
    }

    // Add body/data for mutations
    const requestBodyParams = generateBodyOptions(
      body,
      isFormData,
      isFormUrlEncoded,
    );
    if (requestBodyParams) {
      if (
        (isFormData && body.formData) ||
        (isFormUrlEncoded && body.formUrlEncoded)
      ) {
        configParts.push(`data: ${requestBodyParams}`);
      } else {
        configParts.push(`data: ${requestBodyParams}`);
      }
    }

    const axiosConfig = `{
      ${configParts.join(',\n      ')}
    }`;

    const functionName = isGetVerb ? 'query' : 'action';

    return `  ${operationName}: ${functionName}(async (${propsImplementation}) => {${bodyForm}
    return ${mutator.name}<${dataType}>(${axiosConfig});
  }, "${operationName}"),
`;
  }

  const propsImplementation = toObjectString(props, 'implementation');

  // Detect explode parameters from the OpenAPI spec
  // Merge path-item and operation-level parameters per the OpenAPI spec:
  // operation-level parameters override path-level ones with the same (in, name).
  const pathItem: OpenApiPathItemObject | undefined =
    context.spec.paths?.[pathRoute];
  const operation = pathItem?.[verb];
  const mergedParameters = [
    ...(pathItem?.parameters ?? []),
    ...(operation?.parameters ?? []),
  ] as (OpenApiParameterObject | OpenApiReferenceObject)[];
  const byKey = new Map<
    string,
    OpenApiParameterObject | OpenApiReferenceObject
  >();
  for (const parameter of mergedParameters) {
    const { schema } = resolveRef(parameter, context);
    const parameterObject = schema as OpenApiParameterObject;
    byKey.set(`${parameterObject.in}:${parameterObject.name}`, parameter);
  }
  const parameters = [...byKey.values()];
  const parameterObjects = parameters.map((parameter) => {
    const { schema } = resolveRef(parameter, context);
    return schema as OpenApiParameterObject;
  });

  const explodeParameters = parameterObjects.filter(
    (parameterObject): parameterObject is OpenApiParameterWithSchemaObject => {
      if (!isSchemaParameter(parameterObject)) {
        return false;
      }

      const { schema: schemaObject } = resolveSchemaRef(
        parameterObject.schema,
        context,
      );

      const compositionIncludesArray = (
        members: readonly (OpenApiSchemaObject | OpenApiReferenceObject)[] = [],
      ) =>
        members.some(
          (member) => resolveSchemaRef(member, context).schema.type === 'array',
        );

      const isArrayLike =
        schemaObject.type === 'array' ||
        compositionIncludesArray(schemaObject.oneOf) ||
        compositionIncludesArray(schemaObject.anyOf) ||
        compositionIncludesArray(schemaObject.allOf);

      // Per OpenAPI spec: query params use 'form' style by default, and 'form'
      // style defaults explode to true when omitted.
      const isExploded =
        parameterObject.explode === true ||
        (parameterObject.explode === undefined &&
          (parameterObject.style === undefined ||
            parameterObject.style === 'form'));

      return parameterObject.in === 'query' && isArrayLike && isExploded;
    },
  );

  const explodeParametersNames = explodeParameters.map(
    (parameter) => parameter.name,
  );

  // Valibot and Effect schemas keep date params as strings, the schema
  // converts them.
  const holdsInstants =
    isDateFormatType('date-time', context.output.override) &&
    !getStandardSchemaLibrary(context.output);
  const dateOnlyParameterNames = (queryParams?.dateOnlyParams ?? []).map(
    ({ name }) => name,
  );

  // Which dates the parameters hold, for `getQueryValue`.
  const getDates = (group: OpenApiParameterObject[]) => ({
    hasDates:
      holdsInstants &&
      group.some((parameter) => isDateTimeParam(parameter, context)),
    isDay: group.some(({ name }) => dateOnlyParameterNames.includes(name))
      ? `${JSON.stringify(dateOnlyParameterNames)}.includes(key)`
      : undefined,
  });

  // The generated expression that stringifies one query array item. TypeScript
  // rejects `instanceof` on the items of a `string[]`.
  const stringifyItem = (group: OpenApiParameterObject[]) =>
    `v === null ? 'null' : ${getQueryValue(
      'v',
      getDates(
        group.filter(
          (parameter) =>
            isSchemaParameter(parameter) &&
            holdsDateArray(parameter.schema, context),
        ),
      ),
    )}`;

  // `pipeDelimited` / `spaceDelimited` arrays join their percent-encoded
  // items with `%7C` / `%20`, bypassing URLSearchParams (which writes a
  // space as `+`). `explode: true` ones are in `explodeParameters`.
  const delimitedParameters = getDelimitedParameters(parameterObjects, context);
  const delimitedParametersEntries = delimitedParameters.map((parameter) => [
    parameter.name,
    getQueryDelimiter(parameter.style),
  ]);

  const deepObjectParameters = parameterObjects.filter(
    (parameterObject): parameterObject is OpenApiParameterWithSchemaObject =>
      isSchemaParameter(parameterObject) &&
      parameterObject.in === 'query' &&
      parameterObject.style === 'deepObject',
  );

  const deepObjectParameterNames = deepObjectParameters.map(
    (parameter) => parameter.name,
  );

  const formObjectParameters = getFormObjectParameters(
    queryParams,
    parameterObjects,
    context,
    operationName,
  );
  const dateOnlyProperties = getDateOnlyQueryProperties(
    parameterObjects,
    formObjectParameters,
    context,
  );
  const isDayProperty =
    dateOnlyProperties.length > 0
      ? 'dateOnlyProperties.get(key)?.includes(subKey)'
      : undefined;
  const deepObjectValue = getDeepObjectQueryValue(
    deepObjectParameters,
    isDayProperty,
    context,
  );

  const isExplodeParametersOnly =
    explodeParameters.length + deepObjectParameters.length ===
      parameters.length &&
    explodeParameters.every(
      (parameter) =>
        resolveSchemaRef(parameter.schema, context).schema.type === 'array',
    );

  const explodeArrayImplementation =
    explodeParameters.length > 0
      ? `const explodeParameters = ${JSON.stringify(explodeParametersNames)};

      if (Array.isArray(value) && explodeParameters.includes(key)) {
        value.forEach((v) => {
          normalizedParams.append(key, ${stringifyItem(explodeParameters)});
        });
        return;
      }
        `
      : '';

  const delimitedArrayImplementation =
    delimitedParameters.length > 0
      ? `if (Array.isArray(value) && delimitedParameters.has(key)) {
        delimitedEntries.push(encodeURIComponent(key) + '=' + value.map((v) => encodeURIComponent(${stringifyItem(delimitedParameters)})).join(delimitedParameters.get(key)));
        return;
      }
        `
      : '';

  const encodedEntries = [
    ...(delimitedParameters.length > 0 ? ['delimitedEntries'] : []),
    ...(deepObjectParameters.length > 0 ? ['deepObjectEntries'] : []),
  ];

  const deepObjectImplementation =
    deepObjectParameters.length > 0
      ? `const deepObjectParameters = ${JSON.stringify(deepObjectParameterNames)};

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

  const queryParameters = parameterObjects.filter(
    (parameter) => parameter.in === 'query',
  );
  // Likewise for what `Array.isArray` leaves of a value that is an array.
  const scalarDates = queryParameters.some(
    (parameter) =>
      isSchemaParameter(parameter) &&
      getDateFormats(parameter.schema, context).size > 0,
  )
    ? getDates(queryParameters)
    : { hasDates: false };
  const normalParamsImplementation = `if (value !== undefined) {
        normalizedParams.append(key, Array.isArray(value) ? value.map(v => ${stringifyItem(queryParameters)}).join(',') : value === null ? 'null' : ${getQueryValue('value', scalarDates)})
      }`;

  const { useBigInt } = context.output.override;
  const formObjectImplementation =
    formObjectParameters.length > 0
      ? getFormObjectQueryImplementation(useBigInt, isDayProperty)
      : '';

  const jsonParameterNames = getJsonParameters(parameterObjects).map(
    (parameter) => parameter.name,
  );
  const jsonImplementation =
    jsonParameterNames.length > 0
      ? `const jsonParameters = ${JSON.stringify(jsonParameterNames)};

      if (typeof value === 'object' && jsonParameters.includes(key)) {
        normalizedParams.append(key, JSON.stringify(value${getJsonReplacerArgument(useBigInt)}));
        return;
      }
        `
      : '';

  const paramsEncoding = getQueryParamsEncoding(queryParams, 'params');

  const queryParamsCode = queryParams
    ? `${paramsEncoding ? `${paramsEncoding}\n    ` : ''}const normalizedParams = new URLSearchParams();
${delimitedParameters.length > 0 ? `    const delimitedParameters = new Map<string, string>(${JSON.stringify(delimitedParametersEntries)});\n    const delimitedEntries: string[] = [];\n` : ''}${deepObjectParameters.length > 0 ? '    const deepObjectEntries: string[] = [];\n' : ''}${getFormObjectParametersDeclaration(formObjectParameters, '    ')}
    Object.entries(${paramsEncoding ? 'encodedParams' : 'params || {}'}).forEach(([key, value]) => {
      ${getDateOnlyPropertiesDeclaration(dateOnlyProperties, '')}${jsonImplementation}${delimitedArrayImplementation}${explodeArrayImplementation}${deepObjectImplementation}${formObjectImplementation}
      ${
        // When every parameter is declared as an exploded array, scalar values
        // are a type error at the call site (orval generates array-only types),
        // so the scalar fallback is intentionally omitted for this case.
        isExplodeParametersOnly ? '' : normalParamsImplementation
      }
    });

    const queryString = ${encodedEntries.length > 0 ? `[normalizedParams.toString(), ${encodedEntries.map((entries) => `${entries}.join('&')`).join(', ')}].filter(Boolean).join('&')` : `normalizedParams.toString()`};
    const url = queryString ? \`${route}?\${queryString}\` : \`${route}\`;`
    : `const url = \`${route}\`;`;

  const isFormDataBody = isFormData && !!body.formData;
  const isFormUrlEncodedBody = isFormUrlEncoded && !!body.formUrlEncoded;

  // Build headers object. A form body fixes its Content-Type, so a caller's one
  // is dropped: the browser sets the multipart one, because only it knows the
  // boundary, and a url-encoded body sends the declared media type. For JSON,
  // the default is only added when the caller sets no Content-Type in any
  // casing, since fetch would combine both into one header. Header parameters
  // can be numbers, booleans or arrays and optional ones can be undefined,
  // which fetch would send as "undefined", so they are stringified first.
  const { promise, record } = getGlobalTypeNames(context);
  const requestHeadersCode = headers
    ? `const requestHeaders: ${record}<string, string> = Object.fromEntries(Object.entries(headers ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));\n    `
    : '';
  const headersWithoutContentType = `Object.fromEntries(Object.entries(requestHeaders).filter(([key]) => key.toLowerCase() !== 'content-type'))`;
  // A JSON body is encoded and a binary or string body is sent as it is. A
  // body of another media type with a named schema (which may be a string,
  // such as an XML payload, or an object) is encoded only when it isn't a string
  const { nonBlobBody } = body;
  const { contentType, definition } = nonBlobBody ?? body;
  const isBlobBody = body.isBlob && !nonBlobBody;
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  const bodyEncoding =
    !isBlobBody && (!mediaType || mediaType.includes('json'))
      ? 'json'
      : isBlobBody || definition === 'string'
        ? 'raw'
        : 'stringOrJson';
  const defaultContentType = jsStringLiteralEscape(
    bodyEncoding === 'json' && !nonBlobBody?.contentType
      ? 'application/json'
      : contentType,
  );
  // In a body that is only sometimes binary, a `Blob` brings its own type
  const blobCheck = nonBlobBody
    ? `${getRawBodyCheck(body.implementation, nonBlobBody, context)} ? `
    : '';
  const defaultHeaders = `${blobCheck && `${blobCheck}{} : `}{ 'Content-Type': '${defaultContentType}' }`;
  const headersCode = isFormDataBody
    ? `headers: ${headers ? headersWithoutContentType : '{}'}`
    : isFormUrlEncodedBody
      ? `headers: { 'Content-Type': '${jsStringLiteralEscape(body.contentType)}'${headers ? `, ...${headersWithoutContentType}` : ''} }`
      : headers
        ? `headers: Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-type') ? requestHeaders : { ${blobCheck ? `...(${defaultHeaders})` : `'Content-Type': '${defaultContentType}'`}, ...requestHeaders }`
        : `headers: ${defaultHeaders}`;

  // Build body code
  const jsonBody = `JSON.stringify(${body.implementation}${getJsonReplacerArgument(useBigInt)})`;
  const bodyCode =
    isBodyVerb && body.implementation
      ? `,
      body: ${isFormDataBody || isFormUrlEncodedBody ? generateBodyOptions(body, isFormData, isFormUrlEncoded) : bodyEncoding === 'raw' ? body.implementation : `${blobCheck && `${blobCheck}${body.implementation} : `}${bodyEncoding === 'stringOrJson' ? `typeof ${body.implementation} === 'string' ? ${body.implementation} : ${jsonBody}` : jsonBody}`}`
      : '';

  const functionName = isGetVerb ? 'query' : 'action';
  const fetchBodyPart = isGetVerb ? '' : bodyCode;

  // An empty body (such as a 204) can't be parsed as JSON, and a text body isn't JSON
  const successContentTypes = response.types.success
    .map(({ contentType }) => contentType.toLowerCase())
    .filter(Boolean);
  const hasJsonContent = successContentTypes.some((type) =>
    type.includes('json'),
  );
  // With a binary response declared too, only text/* responses are read as text
  const hasTextContent = successContentTypes.some(
    (type) =>
      !type.includes('json') && (!response.isBlob || type.startsWith('text/')),
  );
  const responseContentType = `response.headers.get('content-type')?.toLowerCase()`;
  const isJsonResponse = `${responseContentType}.includes('json')`;
  const parsedBody = hasTextContent
    ? hasJsonContent
      ? `${isJsonResponse} ? JSON.parse(responseBody) : responseBody`
      : 'responseBody'
    : 'JSON.parse(responseBody)';
  // Unparsed text can't be asserted to a type other than `string` directly
  // (TS2352), such as an event stream's item type. `JSON.parse` returns `any`.
  const textCast =
    hasTextContent && !hasJsonContent && dataType !== 'string'
      ? 'as unknown as'
      : 'as';
  const readBody = `const responseBody = [204, 205, 304].includes(response.status) ? null : await response.text();
    return (responseBody ? ${parsedBody} : undefined) ${textCast} ${dataType};`;
  const isTextResponse = [
    ...(hasJsonContent ? [isJsonResponse] : []),
    ...(hasTextContent ? [`${responseContentType}.startsWith('text/')`] : []),
  ].join(' || ');
  // A binary response can also be declared next to a JSON or text one
  const returnCode = response.isBlob
    ? `if ([204, 205, 304].includes(response.status)) {
      return undefined as unknown as ${dataType};
    }
    ${
      isTextResponse
        ? `if (!(${isTextResponse})) {
      return response.blob() as ${promise}<${dataType}>;
    }
    ${readBody}`
        : `return response.blob() as ${promise}<${dataType}>;`
    }`
    : readBody;

  return `  ${operationName}: ${functionName}(async (${propsImplementation}) => {${bodyForm}
    ${queryParamsCode}
    ${requestHeadersCode}const response = await fetch(url, {
      method: '${verb.toUpperCase()}',
      ${headersCode}${fetchBodyPart}
    });
    if (!response.ok) {
      throw new Error(\`HTTP error! status: \${response.status}\`);
    }
    ${returnCode}
  }, "${operationName}"),
`;
};

export const generateSolidStart: ClientBuilder = (verbOptions, options) => {
  const imports = generateVerbImports(verbOptions);
  const implementation = generateImplementation(verbOptions, options);

  return { implementation, imports };
};

const solidStartClientBuilder: ClientGeneratorsBuilder = {
  client: generateSolidStart,
  header: generateSolidStartHeader,
  dependencies: getSolidStartDependencies,
  footer: generateSolidStartFooter,
  title: generateSolidStartTitle,
};

export const builder = () => () => solidStartClientBuilder;

export default builder;
