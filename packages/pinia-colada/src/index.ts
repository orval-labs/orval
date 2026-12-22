import axios from '@orval/axios';
import {
  type ClientBuilder,
  type ClientGeneratorsBuilder,
  type GeneratorDependency,
  type GeneratorVerbOptions,
  type GetterProp,
  GetterPropType,
  getRouteAsArray,
  mapTemplateExpressions,
  type NormalizedOutputOptions,
  OutputHttpClient,
  parseTemplateLiteral,
  pascal,
  stringify,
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

/** An array expression of `args` without its trailing missing values. */
const withoutTrailingMissing = (args: string[]): string => {
  const last = args.at(-1);
  if (last === undefined) return '[]';
  const rest = args.slice(0, -1);
  // An earlier missing value stays as `null`, so that `headers` alone does not
  // produce the same key as `params` alone.
  const present = [...rest.map((arg) => `${arg} ?? null`), last].join(', ');
  return `(${last} == null ? ${withoutTrailingMissing(rest)} : [${present}])`;
};

/**
 * One array entry per path segment. Unlike `getRouteAsArray` alone, a segment
 * that mixes text and parameters stays whole, so that `/v{version}` and
 * `/v/{version}` get different keys.
 */
const getRouteSegments = (route: string): string[] => {
  const segments: string[][] = [[]];
  for (const part of parseTemplateLiteral(route)) {
    if (part.kind === 'expression') {
      segments.at(-1)?.push(`\${${part.source}}`);
      continue;
    }
    const [first, ...others] = part.source.split('/');
    if (first) segments.at(-1)?.push(first);
    segments.push(...others.map((text) => (text ? [text] : [])));
  }
  return segments
    .filter((parts) => parts.length > 0)
    .map((parts) =>
      parts.length > 1 ? `\`${parts.join('')}\`` : getRouteAsArray(parts[0]),
    );
};

/**
 * The key of a query under `shouldSplitQueryKey`: one entry per path segment,
 * so that a key is a prefix of the keys of the routes below it.
 */
const getSplitQueryKey = (
  { verb, params, props }: GeneratorVerbOptions,
  route: string,
): string => {
  const isNamed = props.some(
    (prop) => prop.type === GetterPropType.NAMED_PATH_PARAMS,
  );
  const segments = getRouteSegments(
    mapTemplateExpressions(route, (expression) => {
      const param = params.find(({ name }) => name === expression);
      // Not a path parameter, e.g. a runtime `baseUrl`.
      if (!param) return expression;
      // A missing path parameter keeps its position: `['pets']` would be the
      // entry of the list.
      const value = isNamed ? `pathParams?.${param.name}` : param.name;
      // The request falls back to the schema default for `undefined` only.
      return param.default === undefined
        ? `${value} ?? null`
        : `${value} === undefined ? ${stringify(param.default)} : ${value}`;
    }),
  );
  const args = props
    .filter(
      ({ type }) =>
        type !== GetterPropType.PARAM &&
        type !== GetterPropType.NAMED_PATH_PARAMS,
    )
    .map(({ name }) => name);
  return [
    // HEAD would otherwise share the entry of GET. An object, since a string
    // could also be the first path segment of a GET.
    verb === 'get' ? '' : `{ method: '${verb}' }`,
    ...segments,
    args.length > 0 ? `...${withoutTrailingMissing(args)}` : '',
  ]
    .filter(Boolean)
    .join(', ');
};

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
        const keyEntries = verb.override.query.shouldSplitQueryKey
          ? getSplitQueryKey(verb, options.route)
          : [
              JSON.stringify(verb.verb),
              JSON.stringify(options.route),
              ...args.map((arg) => `${arg} ?? null`),
            ].join(', ');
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
export const ${key} = (${plain.join(', ')}) => [${keyEntries}] as const;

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
