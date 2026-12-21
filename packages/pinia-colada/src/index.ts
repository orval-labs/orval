import axios from '@orval/axios';
import {
  type ClientBuilder,
  type ClientGeneratorsBuilder,
  type GeneratorDependency,
  type GetterProp,
  type NormalizedOutputOptions,
  OutputHttpClient,
  pascal,
} from '@orval/core';
import fetch, { isSharedRuntimeStyle } from '@orval/fetch';

const dependencies: GeneratorDependency[] = [
  {
    dependency: '@pinia/colada',
    exports: [
      { name: 'useQuery', values: true, alias: 'useColadaQuery' },
      { name: 'useMutation', values: true, alias: 'useColadaMutation' },
      { name: 'DefineQueryOptions' },
      { name: 'UseMutationOptions' },
    ],
  },
  {
    dependency: 'vue',
    exports: [
      { name: 'toValue', values: true, alias: 'toColadaValue' },
      { name: 'MaybeRefOrGetter' },
    ],
  },
];

/** Generate native Colada options/composables around the existing HTTP clients. */
export const builder =
  ({ output }: { output: NormalizedOutputOptions }) =>
  () => {
    const isFetch = output.httpClient === OutputHttpClient.FETCH;
    const transport = isFetch ? fetch()() : axios()();

    const client: ClientBuilder = async (
      verb,
      options,
      outputClient,
      normalized,
    ) => {
      if (!isFetch && output.httpClient !== OutputHttpClient.AXIOS) {
        throw new Error(
          'pinia-colada supports the fetch and axios HTTP clients.',
        );
      }
      const hookMutator = verb.mutator?.isHook ? verb.mutator : undefined;
      if (hookMutator && !isFetch) {
        throw new Error(
          'pinia-colada supports hook mutators only with the fetch HTTP client.',
        );
      }
      if (hookMutator && isSharedRuntimeStyle(output)) {
        throw new Error(
          "pinia-colada does not support hook mutators with `runtimeImplementationStyle: 'shared'`.",
        );
      }
      const requestVerb = isFetch
        ? {
            ...verb,
            override: {
              ...verb.override,
              fetch: { ...verb.override.fetch, forceSuccessResponse: true },
            },
          }
        : verb;
      const generated = await transport.client(
        requestVerb,
        options,
        outputClient,
        normalized,
      );
      const name = verb.operationName;
      const title = pascal(name);
      // With a hook mutator, the fetch client emits `use<Operation>Hook`, which
      // returns the request function and must be called in setup.
      const requestSource = hookMutator ? `use${title}Hook()` : name;
      const requestType = hookMutator
        ? `ReturnType<typeof use${title}Hook>`
        : `typeof ${name}`;
      const data = `Awaited<ReturnType<${requestType}>>`;
      const error = hookMutator?.hasErrorType
        ? `${hookMutator.errorTypeName}<${verb.response.definition.errors || 'unknown'}>`
        : 'globalThis.Error';
      const names = new Set([name, ...verb.props.map((prop) => prop.name)]);
      const local = (candidate: string) => {
        while (names.has(candidate)) candidate += '_';
        names.add(candidate);
        return candidate;
      };
      const config = local('coladaOptions');
      const signal = local('coladaSignal');
      const variables = local('coladaVariables');
      const request = local('coladaRequest');
      const hasRequestOptions =
        verb.override.requestOptions !== false &&
        (!verb.mutator || verb.mutator.hasSecondArg || isFetch);
      const requiredRequest = hasRequestOptions && output.optionsParamRequired;
      const optionalConfig = requiredRequest ? '' : '?';
      const requestOption = hasRequestOptions
        ? `request${optionalConfig}: Parameters<${requestType}>[${verb.props.length}];`
        : '';
      const args = verb.props.map((prop) => prop.name);
      const typeAt = (index: number) => `Parameters<${requestType}>[${index}]`;
      // A path parameter with a schema default is required but can be omitted.
      const optional = (prop: GetterProp) =>
        prop.required && prop.default === undefined ? '' : '?';
      const plain = verb.props.map(
        (prop, index) => `${prop.name}${optional(prop)}: ${typeAt(index)}`,
      );
      const reactive = verb.props.map(
        (prop, index) =>
          `${prop.name}${optional(prop)}: MaybeRefOrGetter<${typeAt(index)}>`,
      );
      const withRequiredConfig = (parameters: string[]) =>
        requiredRequest
          ? parameters.map((parameter) => parameter.replace('?:', ':'))
          : parameters;
      const optionsPrefix = hookMutator ? 'use' : 'get';
      const query = verb.verb === 'get' || verb.verb === 'head';
      let wrapper: string;

      if (query) {
        const key = `get${title}QueryKey`;
        const getOptions = `${optionsPrefix}${title}QueryOptions`;
        const generic = `<TError = ${error}, TInitial extends ${data} | undefined = undefined>`;
        const optionType = `DefineQueryOptions<${data}, TError, TInitial>`;
        const configType = `{ query?: Partial<Omit<${optionType}, 'query'>>; ${requestOption} }`;
        const requestArgs = [
          ...args,
          ...(hasRequestOptions
            ? [`{ ...${config}?.request, signal: ${signal} }`]
            : []),
        ];
        const queryParameters = [
          ...withRequiredConfig(plain),
          `${config}${optionalConfig}: ${configType}`,
        ].join(', ');
        const queryOptions = `{
    key: ${key}(${args.join(', ')}),
    ...${config}?.query,
    query: (${hasRequestOptions ? `{ signal: ${signal} }` : ''}) => ${request}(${requestArgs.join(', ')}),
  }`;
        // The composable's options getter re-runs outside setup, so the hook is
        // called once, before it.
        const optionsFactory = hookMutator
          ? `export function ${getOptions}() {
  const ${request} = ${requestSource};
  return ${generic}(${queryParameters}): ${optionType} => (${queryOptions});
}`
          : `export function ${getOptions}${generic}(${queryParameters}): ${optionType} {
  const ${request} = ${requestSource};
  return ${queryOptions};
}`;
        const factory = hookMutator ? local('coladaQueryOptions') : getOptions;
        wrapper = `
export const ${key} = (${plain.join(', ')}) => [${[
          JSON.stringify(verb.verb),
          JSON.stringify(options.route),
          ...args.map((arg) => `${arg} ?? null`),
        ].join(', ')}] as const;

${optionsFactory}

export function use${title}${generic}(${[...withRequiredConfig(reactive), `${config}${optionalConfig}: MaybeRefOrGetter<${configType}>`].join(', ')}) {
${hookMutator ? `  const ${factory} = ${getOptions}();\n` : ''}  return useColadaQuery(() => ${factory}(${[
          ...args.map((arg) => `toColadaValue(${arg})`),
          `toColadaValue(${config})`,
        ].join(', ')}));
}
`;
      } else {
        const varsType = `${title}MutationVariables`;
        const props = verb.props.map(
          (prop, index) => `${prop.name}${optional(prop)}: ${typeAt(index)}`,
        );
        const generic = `<TError = ${error}, TContext extends Record<string, unknown> = Record<string, never>>`;
        const optionType = `UseMutationOptions<${data}, ${varsType}, TError, TContext>`;
        const configType = `{ mutation?: Omit<${optionType}, 'mutation'>; ${requestOption} }`;
        const requestArgs = [
          ...args.map((arg) => `${variables}.${arg}`),
          ...(hasRequestOptions
            ? [`${config}${requiredRequest ? '.' : '?.'}request`]
            : []),
        ];
        wrapper = `
export type ${varsType} = ${props.length ? `{ ${props.join('; ')} }` : 'void'};

export function ${optionsPrefix}${title}MutationOptions${generic}(${config}${optionalConfig}: ${configType}): ${optionType} {
  const ${request} = ${requestSource};
  return {
    ...${config}?.mutation,
    mutation: (${props.length ? `${variables}: ${varsType}` : ''}) => ${request}(${requestArgs.join(', ')}),
  };
}

export function use${title}${generic}(${config}${optionalConfig}: ${configType}) {
  return useColadaMutation(${optionsPrefix}${title}MutationOptions(${config}));
}
`;
      }
      return {
        ...generated,
        implementation: generated.implementation + wrapper,
      };
    };

    return {
      ...transport,
      client,
      dependencies: (...args) => [
        ...(transport.dependencies?.(...args) ?? []),
        ...dependencies,
      ],
    } satisfies ClientGeneratorsBuilder;
  };

export default builder;
