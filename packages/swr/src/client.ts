import {
  type ClientHeaderBuilder,
  encodeRouteParameters,
  generateFormDataAndUrlEncodedFunction,
  generateJsonScalarBody,
  generateMutatorConfig,
  generateMutatorRequestOptions,
  generateOptions,
  type GeneratorDependency,
  type GeneratorMutator,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getGlobalTypeNames,
  getHttpClientOptions,
  type GetterResponse,
  GetterPropType,
  isFetchBasedHttpClient,
  isSyntheticDefaultImportsAllow,
  OutputHttpClient,
  toObjectString,
  Verbs,
} from '@orval/core';
import {
  fetchResponseTypeName,
  generateFetchHeader,
  generateRequestFunction as generateFetchRequestFunction,
} from '@orval/fetch';

export const AXIOS_DEPENDENCIES: GeneratorDependency[] = [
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
];

export const generateSwrRequestFunction = (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
) => {
  return options.context.output.httpClient === OutputHttpClient.AXIOS
    ? generateAxiosRequestFunction(verbOptions, options)
    : generateFetchRequestFunction(verbOptions, options, {
        hoistHeadersHelper: true,
      });
};

const generateAxiosRequestFunction = (
  {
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
    paramsSerializer,
    params,
  }: GeneratorVerbOptions,
  { route: _route, context }: GeneratorOptions,
) => {
  const route = encodeRouteParameters(
    _route,
    params,
    context.output.urlEncodeParameters,
  );

  const isRequestOptions = override.requestOptions !== false;
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;
  const isExactOptionalPropertyTypes =
    !!context.output.tsconfig?.compilerOptions?.exactOptionalPropertyTypes;
  const isSyntheticDefaultImportsAllowed = isSyntheticDefaultImportsAllow(
    context.output.tsconfig,
  );

  const bodyForm = generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    body,
    isFormData,
    isFormUrlEncoded,
  });

  if (mutator) {
    const mutatorConfig = generateMutatorConfig({
      route,
      body,
      headers,
      queryParams,
      response,
      verb,
      isFormData,
      isFormUrlEncoded,
      hasSignal: false,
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
        )
      : '';

    const requestImplementation = `export const ${operationName} = (\n    ${propsImplementation}\n ${
      isRequestOptions && mutator.hasSecondArg
        ? `options${context.output.optionsParamRequired ? '' : '?'}: SecondParameter<typeof ${mutator.name}>`
        : ''
    }) => {${bodyForm}
    return ${mutator.name}<${response.definition.success || 'unknown'}>(
    ${mutatorConfig},
    ${requestOptions});
  }
`;

    return requestImplementation;
  }

  const jsonScalarBody = generateJsonScalarBody({ body, props, verb });
  const options = generateOptions({
    route,
    body: jsonScalarBody.body,
    headers,
    queryParams,
    response,
    verb,
    requestOptions: override.requestOptions,
    isFormData,
    isFormUrlEncoded,
    paramsSerializer,
    paramsSerializerOptions: override.paramsSerializerOptions,
    isExactOptionalPropertyTypes,
    hasSignal: false,
  });

  return `export const ${operationName} = (\n    ${toObjectString(
    props,
    'implementation',
  )} ${
    isRequestOptions ? `options?: AxiosRequestConfig\n` : ''
  } ): ${getGlobalTypeNames(context).promise}<AxiosResponse<${
    response.definition.success || 'unknown'
  }>> => {${bodyForm}${jsonScalarBody.statements}
    return axios${
      isSyntheticDefaultImportsAllowed ? '' : '.default'
    }.${verb === Verbs.QUERY ? 'request' : verb}(${options});
  }
`;
};

export const getSwrRequestOptions = (
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
) => {
  if (!mutator) {
    const { name, type } = getHttpClientOptions(httpClient);
    return `${name}?: ${type}`;
  } else if (mutator.hasSecondArg) {
    return `request?: SecondParameter<typeof ${mutator.name}>`;
  } else {
    return '';
  }
};

export const getSwrErrorType = (
  response: GetterResponse,
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
) => {
  if (mutator) {
    return mutator.hasErrorType
      ? `ErrorType<${response.definition.errors || 'unknown'}>`
      : response.definition.errors || 'unknown';
  } else if (httpClient === OutputHttpClient.AXIOS) {
    return `AxiosError<${response.definition.errors || 'unknown'}>`;
  } else if (httpClient === OutputHttpClient.KY) {
    return `KyRequestError<${response.definition.errors || 'unknown'}>`;
  } else {
    return response.definition.errors || 'unknown';
  }
};

export const getSwrRequestSecondArg = (
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
) => {
  if (!mutator) {
    const { name } = getHttpClientOptions(httpClient);
    return `${name}: ${name}Options`;
  } else if (mutator.hasSecondArg) {
    return 'request: requestOptions';
  } else {
    return '';
  }
};

export const getHttpRequestSecondArg = (
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
) => {
  if (!mutator) {
    return `${getHttpClientOptions(httpClient).name}Options`;
  } else if (mutator.hasSecondArg) {
    return 'requestOptions';
  } else {
    return '';
  }
};

export const getSwrMutationFetcherOptionType = (
  httpClient: OutputHttpClient,
  mutator?: GeneratorMutator,
) => {
  if (!mutator) {
    return getHttpClientOptions(httpClient).type;
  } else if (mutator.hasSecondArg) {
    return `SecondParameter<typeof ${mutator.name}>`;
  } else {
    return '';
  }
};

export const getSwrMutationFetcherType = (
  response: GetterResponse,
  httpClient: OutputHttpClient,
  includeHttpResponseReturnType: boolean | undefined,
  typeName: string,
  mutator?: GeneratorMutator,
  promiseTypeName = 'Promise',
) => {
  if (isFetchBasedHttpClient(httpClient)) {
    const responseType = fetchResponseTypeName(
      includeHttpResponseReturnType,
      response.definition.success,
      typeName,
    );
    // ky throws on an error response, so only the success envelope is exported.
    const isSuccessOnly =
      httpClient === OutputHttpClient.KY &&
      includeHttpResponseReturnType &&
      response.types.success.length > 0;

    return `${promiseTypeName}<${responseType}${isSuccessOnly ? 'Success' : ''}>`;
  } else if (mutator) {
    return `${promiseTypeName}<${response.definition.success || 'unknown'}>`;
  } else {
    return `${promiseTypeName}<AxiosResponse<${response.definition.success || 'unknown'}>>`;
  }
};

export const getSwrHeader: ClientHeaderBuilder = (params) => {
  return isFetchBasedHttpClient(params.output.httpClient)
    ? generateFetchHeader(params)
    : '';
};
