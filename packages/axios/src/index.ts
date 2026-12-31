import {
  camel,
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientFooterBuilder,
  type ClientGeneratorsBuilder,
  type ClientHeaderBuilder,
  type ClientTitleBuilder,
  encodeDateRouteParameters,
  generateFormDataAndUrlEncodedFunction,
  generateJsonScalarBody,
  generateMutatorConfig,
  generateMutatorRequestOptions,
  getGlobalTypeNames,
  getMutatorConfigHeaders,
  omitLockedRequestOptions,
  generateOptions,
  generateVerbImports,
  type GeneratorDependency,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  generateAxiosUrl,
  getResponseStatusCondition,
  getStatusCodeType,
  HTTP_STATUS_CODE_SHARED_TYPES,
  isOperationInTagBucket,
  isSyntheticDefaultImportsAllow,
  GetterPropType,
  needsHttpStatusCodeTypes,
  type NormalizedOverrideOutput,
  pascal,
  sanitize,
  toObjectString,
  Verbs,
} from '@orval/core';

const AXIOS_DEPENDENCIES: GeneratorDependency[] = [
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
    ],
    dependency: 'axios',
  },
];

const PARAMS_SERIALIZER_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      {
        name: 'qs',
        default: true,
        values: true,
        syntheticDefaultImport: true,
      },
    ],
    dependency: 'qs',
  },
];

const hasHttpResponseReturnType = (override?: NormalizedOverrideOutput) =>
  !!override &&
  [
    override,
    ...Object.values(override.operations),
    ...Object.values(override.tags),
  ].some((entry) => entry?.axios?.includeHttpResponseReturnType);

export const getAxiosDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator,
  hasParamsSerializerOptions: boolean,
  _packageJson,
  _httpClient,
  _hasTagsMutator,
  override,
) => [
  ...(hasGlobalMutator
    ? hasHttpResponseReturnType(override)
      ? [
          {
            exports: [{ name: 'AxiosResponse' }],
            dependency: 'axios',
          },
        ]
      : []
    : AXIOS_DEPENDENCIES),
  ...(hasParamsSerializerOptions ? PARAMS_SERIALIZER_DEPENDENCIES : []),
];

// Factory mode needs axios default import (for optional parameter default value)
// plus AxiosInstance type for the parameter type
// When using mutator, AxiosInstance is not needed as the mutator handles the axios instance
export const getAxiosFactoryDependencies: ClientDependenciesBuilder = (
  hasGlobalMutator,
  hasParamsSerializerOptions: boolean,
  _packageJson,
  _httpClient,
  _hasTagsMutator,
  override,
) => [
  {
    exports: [
      {
        name: 'axios',
        default: true,
        values: true,
        syntheticDefaultImport: true,
      },
      ...(!hasGlobalMutator ? [{ name: 'AxiosInstance' }] : []),
      ...(hasGlobalMutator
        ? hasHttpResponseReturnType(override)
          ? [{ name: 'AxiosResponse' }]
          : []
        : [{ name: 'AxiosRequestConfig' }, { name: 'AxiosResponse' }]),
    ],
    dependency: 'axios',
  },
  ...(hasParamsSerializerOptions ? PARAMS_SERIALIZER_DEPENDENCIES : []),
];

const getAxiosResponseTypes = (
  response: GeneratorVerbOptions['response'],
  typeName: string,
) => {
  const responseTypeName = `${typeName}Response`;
  const responses = response.types.success.length
    ? response.types.success
    : [
        {
          key: 'default',
          contentType: '',
          value: response.definition.success || 'unknown',
        },
      ];
  const responseKeys = responses.map(({ key }) => key);
  const nonDefaultStatuses = responses
    .filter(({ key }) => key !== 'default')
    .map(({ key }) => getStatusCodeType(key, responseKeys));
  const uniqueNonDefaultStatuses = [...new Set(nonDefaultStatuses)];
  const types = responses.map((entry) => {
    const hasDuplicateStatus =
      responses.filter(({ key }) => key === entry.key).length > 1;
    const name = `${responseTypeName}${pascal(entry.key)}${
      hasDuplicateStatus ? pascal(entry.contentType) : ''
    }`;
    const status =
      entry.key === 'default'
        ? uniqueNonDefaultStatuses.length
          ? `Exclude<HTTPStatusCodes, ${uniqueNonDefaultStatuses.join(' | ')}>`
          : 'number'
        : getStatusCodeType(entry.key, responseKeys);

    return {
      name,
      value: `export type ${name} = AxiosResponse<${entry.value || 'unknown'}> & {
  status: ${status}
}`,
    };
  });

  return {
    name: responseTypeName,
    value: `${types.map(({ value }) => value).join('\n\n')}

export type ${responseTypeName} = ${types.map(({ name }) => name).join(' | ')}`,
  };
};

const getEmptyResponseStatusCondition = (
  response: GeneratorVerbOptions['response'],
) => {
  const statuses = [...new Set(response.types.success.map(({ key }) => key))];

  return statuses
    .filter((key) =>
      response.types.success
        .filter((entry) => entry.key === key)
        .every(({ value }) => value === 'void'),
    )
    .map((key) => {
      const condition = getResponseStatusCondition({
        key,
        declaredKeys: statuses,
        accessor: 'response.status',
      });
      return key === 'default' ? condition : `(${condition})`;
    })
    .join(' || ');
};

const normalizeEmptyAxiosResponse = (condition: string) =>
  condition
    ? `.then((response) =>
      ${condition}
        ? { ...response, data: undefined }
        : response,
    )`
    : '';

const generateAxiosImplementation = (
  {
    headers,
    queryParams,
    operationName,
    urlHelperName,
    typeName,
    response,
    mutator,
    body,
    props,
    verb,
    override,
    formData,
    formUrlEncoded,
    paramsSerializer,
    params,
  }: GeneratorVerbOptions,
  { route: _route, context }: GeneratorOptions,
  isFactoryMode = false,
) => {
  const route = encodeDateRouteParameters(_route, params, context);

  const isRequestOptions = override.requestOptions !== false;
  const includeHttpResponseReturnType =
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    override.axios?.includeHttpResponseReturnType;
  const axiosResponse = getAxiosResponseTypes(response, typeName);
  const emptyResponseNormalization = normalizeEmptyAxiosResponse(
    getEmptyResponseStatusCondition(response),
  );
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;
  const isExactOptionalPropertyTypes =
    !!context.output.tsconfig?.compilerOptions?.exactOptionalPropertyTypes;

  const isSyntheticDefaultImportsAllowed = isSyntheticDefaultImportsAllow(
    context.output.tsconfig,
  );

  const { promise } = getGlobalTypeNames(context);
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

    const requestOptions = isRequestOptions
      ? generateMutatorRequestOptions(
          override.requestOptions,
          mutator.hasSecondArg,
          override.lockedRequestOptions,
          getMutatorConfigHeaders({ body: body, headers }),
        )
      : '';

    const returnType = (title?: string) =>
      includeHttpResponseReturnType
        ? `${axiosResponse.value}

export type ${pascal(typeName)}Result = ${axiosResponse.name}`
        : `export type ${pascal(typeName)}Result = NonNullable<Awaited<ReturnType<${
            title
              ? `ReturnType<typeof ${title}>['${operationName}']`
              : `typeof ${operationName}`
          }>>>`;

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

    return {
      implementation: `const ${operationName} = (\n    ${propsImplementation}\n ${
        isRequestOptions && mutator.hasSecondArg
          ? `options${context.output.optionsParamRequired ? '' : '?'}: ${omitLockedRequestOptions(`SecondParameter<typeof ${mutator.name}<${response.definition.success || 'unknown'}>>`, override.lockedRequestOptions, context.output.optionsParamRequired)},`
          : ''
      }) => {${bodyForm}
      return ${mutator.name}<${response.definition.success || 'unknown'}>(
      ${mutatorConfig},
      ${requestOptions})${includeHttpResponseReturnType ? ` as ${promise}<${axiosResponse.name}>` : ''};
    }
  `,
      returnType,
    };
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
    lockedRequestOptions: override.lockedRequestOptions,
    isFormData,
    isFormUrlEncoded,
    paramsSerializer,
    paramsSerializerOptions: override.paramsSerializerOptions,
    isExactOptionalPropertyTypes,
    hasSignal: false,
  });

  const returnType = () =>
    includeHttpResponseReturnType
      ? `${axiosResponse.value}

export type ${pascal(typeName)}Result = ${axiosResponse.name}`
      : `export type ${pascal(typeName)}Result = AxiosResponse<${
          response.definition.success || 'unknown'
        }>`;

  // In factory mode, use the axiosInstance parameter
  // In functions mode with global import, .default may be needed based on tsconfig
  const axiosRef = isFactoryMode
    ? 'axiosInstance'
    : `axios${isSyntheticDefaultImportsAllowed ? '' : '.default'}`;

  const urlProps = props.filter(
    (prop) =>
      prop.type === GetterPropType.PARAM ||
      prop.type === GetterPropType.NAMED_PATH_PARAMS ||
      prop.type === GetterPropType.QUERY_PARAM,
  );
  const urlImplementation = generateAxiosUrl({
    functionName: urlHelperName ?? camel(`get-${operationName}-url`),
    propsImplementation: toObjectString(urlProps, 'implementation'),
    route,
    axiosRef,
    hasQueryParams: !!queryParams,
    dateOnlyParams: queryParams?.dateOnlyParams,
    paramsSerializer: paramsSerializer?.name,
    paramsSerializerOptions: override.paramsSerializerOptions,
  });

  return {
    implementation: `const ${operationName} = (\n    ${toObjectString(props, 'implementation')} ${
      isRequestOptions
        ? `options${context.output.optionsParamRequired ? '' : '?'}: ${omitLockedRequestOptions('AxiosRequestConfig', override.lockedRequestOptions)}\n`
        : ''
    } ): ${promise}<${includeHttpResponseReturnType ? axiosResponse.name : `AxiosResponse<${response.definition.success || 'unknown'}>`}> => {${bodyForm}${jsonScalarBody.statements}
    return ${axiosRef}.${verb === Verbs.QUERY ? 'request' : verb}(${options})${includeHttpResponseReturnType ? emptyResponseNormalization + ` as ${promise}<${axiosResponse.name}>` : ''};
  }
${isFactoryMode ? urlImplementation.replace(/^export /, '') : urlImplementation}`,
    returnType,
  };
};

export const generateAxiosTitle: ClientTitleBuilder = (title) => {
  const sanTitle = sanitize(title);
  return `get${pascal(sanTitle)}`;
};

export const generateAxiosHeader: ClientHeaderBuilder = ({
  title,
  isRequestOptions,
  isMutator,
  isGlobalMutator,
  noFunction,
  output,
  verbOptions,
  tag,
  clientImplementation,
}) => {
  const isSyntheticDefaultImportsAllowed = isSyntheticDefaultImportsAllow(
    output.tsconfig,
  );
  const axiosDefault = isSyntheticDefaultImportsAllowed
    ? 'axios'
    : 'axios.default';

  const operations = Object.values(verbOptions).filter((operation) =>
    isOperationInTagBucket(operation, tag),
  );
  const usesOnlyMutators =
    isGlobalMutator ||
    (operations.length > 0 &&
      operations.every((operation) => operation.mutator));

  const implementation = `
${
  // An operation-level `requestOptions` override can reference the helper
  // even when the global default is `false` (#4388).
  (isRequestOptions && isMutator) ||
  clientImplementation.includes('SecondParameter<')
    ? `type SecondParameter<T extends (...args: never) => unknown> = Parameters<T>[1];\n\n`
    : ''
}
  ${noFunction ? '' : usesOnlyMutators ? `export const ${title} = () => {\n` : `export const ${title} = (axiosInstance: AxiosInstance = ${axiosDefault}) => {\n`}`;
  const hasStatusCodeTypes = Object.values(verbOptions).some(
    (verbOption) =>
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      verbOption.override?.axios?.includeHttpResponseReturnType &&
      needsHttpStatusCodeTypes(
        getAxiosResponseTypes(verbOption.response, verbOption.typeName).value,
      ),
  );

  return hasStatusCodeTypes
    ? {
        implementation,
        sharedTypes: HTTP_STATUS_CODE_SHARED_TYPES,
      }
    : implementation;
};

export const generateAxiosFooter: ClientFooterBuilder = ({
  operationNames,
  operations,
  title,
  noFunction,
  hasMutator,
  hasAwaitedType,
}) => {
  let footer = '';

  if (!noFunction) {
    const urlOperationNames = (operations ?? [])
      .filter((operation) => !operation.mutator)
      .map(
        (operation) =>
          operation.urlHelperName ??
          camel(`get-${operation.operationName}-url`),
      );
    footer += `return {${[...operationNames, ...urlOperationNames].join(',')}}};\n`;
  }

  if (hasMutator && !hasAwaitedType) {
    footer += `\ntype AwaitedInput<T> = PromiseLike<T> | T;\n
    type Awaited<O> = O extends AwaitedInput<infer T> ? T : never;
\n`;
  }

  if (operations) {
    for (const operation of operations) {
      if (operation.types?.result) {
        footer += operation.types.result(noFunction ? undefined : title) + '\n';
      }
    }
  }

  return footer;
};

export const generateAxios = (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
  isFactoryMode = false,
) => {
  const imports = generateVerbImports(verbOptions);
  const { implementation, returnType } = generateAxiosImplementation(
    verbOptions,
    options,
    isFactoryMode,
  );

  return { implementation, imports, returnType };
};

// Factory mode generator - axios is optional parameter
export const generateAxiosFactory: ClientBuilder = (verbOptions, options) => {
  const { implementation, imports, returnType } = generateAxios(
    verbOptions,
    options,
    true,
  );
  return { implementation, imports, returnType };
};

export const generateAxiosFunctions: ClientBuilder = (verbOptions, options) => {
  const { implementation, imports, returnType } = generateAxios(
    verbOptions,
    options,
  );

  return {
    implementation: 'export ' + implementation,
    imports,
    returnType,
  };
};

// axios client with factory pattern (axios as optional parameter)
const axiosClientBuilder: ClientGeneratorsBuilder = {
  client: generateAxiosFactory,
  header: generateAxiosHeader,
  dependencies: getAxiosFactoryDependencies,
  footer: generateAxiosFooter,
  title: generateAxiosTitle,
};

const axiosFunctionsClientBuilder: ClientGeneratorsBuilder = {
  client: generateAxiosFunctions,
  header: (options) => generateAxiosHeader({ ...options, noFunction: true }),
  dependencies: getAxiosDependencies,
  footer: (options) => generateAxiosFooter({ ...options, noFunction: true }),
  title: generateAxiosTitle,
};

export interface AxiosBuilderOptions {
  type?: 'axios' | 'axios-functions';
}

export const builder =
  ({ type = 'axios-functions' }: AxiosBuilderOptions = {}) =>
  () => {
    if (type === 'axios-functions') {
      return axiosFunctionsClientBuilder;
    }
    return axiosClientBuilder;
  };

export default builder;
