import {
  getHttpClientOptionsTemplate,
  getParamsToObjectTemplate,
  THIRD_PARAMETER_TEMPLATE,
} from '@orval/angular';
import {
  type ClientHeaderBuilder,
  type ContextSpec,
  type GeneratorMutator,
  type GeneratorVerbOptions,
  getUniqueName,
  isObject,
  type NormalizedOutputOptions,
  omitLockedRequestOptions,
  OutputHttpClient,
  qualifyTemplate,
  stringify,
  warnOncePerOutput,
} from '@orval/core';

import { getIgnoredAccepts } from './accept';
import type {
  MutationOptionsStatementContext,
  MutationRequestArgumentsContext,
  QueryHookOptionsContext,
  QueryRequestArgumentsContext,
} from './framework-adapter';
import { renderMutationOptionsStatement } from './utils';

/** The names of the spec and the config that generated names must not repeat. */
type ReservedNames = ReadonlySet<string> | undefined;

/** The file-level names of the types and helpers that this module declares. */
export const getAngularRequestOptionNames = (
  reservedNames: ReservedNames = new Set(),
) => ({
  httpClientOptions: getUniqueName('HttpClientOptions', reservedNames),
  thirdParameter: getUniqueName('ThirdParameter', reservedNames),
  paramsToObject: getUniqueName('paramsToObject', reservedNames),
  mergeHeaders: getUniqueName('mergeHeaders', reservedNames),
});

/** The per-call request options of an `angular-query` hook. */
interface AngularRequestOption {
  /** The member of the hook's `options`. */
  option: string;
  type: string;
  isRequired: boolean;
}

const getAngularRequestOption = (
  mutator: GeneratorMutator | undefined,
  reservedNames?: ReservedNames,
): AngularRequestOption | undefined => {
  const names = getAngularRequestOptionNames(reservedNames);
  if (mutator) {
    // The second argument of an Angular mutator is the `HttpClient`.
    return mutator.hasThirdArg
      ? {
          option: 'request',
          type: `${names.thirdParameter}<typeof ${mutator.name}>`,
          isRequired: !!mutator.requiresThirdArg,
        }
      : undefined;
  }
  return { option: 'http', type: names.httpClientOptions, isRequired: false };
};

/**
 * The variable into which a hook reads the request options, next to the
 * parameters of the operation.
 */
const getAngularRequestVariable = (
  { option }: AngularRequestOption,
  propNames: readonly string[] = [],
) => getUniqueName(`${option}Options`, new Set(propNames));

/** Whether a hook needs its `options`, because they hold a required member. */
export const requiresAngularRequestOptions = (
  mutator: GeneratorMutator | undefined,
  isRequestOptions: boolean,
): boolean =>
  isRequestOptions && !!getAngularRequestOption(mutator)?.isRequired;

/** The member that an `angular-query` hook adds to its `options` type. */
export const getAngularRequestType = (
  mutator: GeneratorMutator | undefined,
  lockedRequestOptions: Record<string, unknown> | undefined,
  reservedNames?: ReservedNames,
): string => {
  const request = getAngularRequestOption(mutator, reservedNames);
  return request
    ? `${request.option}${request.isRequired ? '' : '?'}: ${omitLockedRequestOptions(request.type, lockedRequestOptions)}`
    : '';
};

const NO_THIRD_ARGUMENT =
  'has no effect on an angular-query mutator without a third argument. Ignoring.';

/**
 * Checks the request options of each operation against its mutator and its
 * responses, once the mutators are known.
 */
export const resolveAngularRequestOptions = (
  verbOptions: GeneratorVerbOptions[],
  output: NormalizedOutputOptions,
  context: ContextSpec,
): void => {
  if (output.httpClient !== OutputHttpClient.ANGULAR) return;
  const ignoredAccepts = new Map<string, string[]>();

  for (const verbOption of verbOptions) {
    const { mutator, operationName, override } = verbOption;
    const { requestOptions, lockedRequestOptions } = override;

    if (mutator?.requiresThirdArg && requestOptions === false) {
      throw new Error(
        `${operationName}: the mutator ${mutator.name} from '${mutator.path}' requires a third argument, but \`override.requestOptions\` is \`false\`, so the hooks have no \`request\` option to pass. Allow request options, or make the third parameter optional.`,
      );
    }
    if (
      mutator?.hasThirdArg &&
      verbOption.queryParams &&
      isObject(requestOptions) &&
      requestOptions.params
    ) {
      warnOncePerOutput(
        output,
        'Angular Query passes operation params in the mutator config and requestOptions.params in the third argument. Merge both in the mutator to keep the operation params.',
      );
    }
    if (mutator && !mutator.hasThirdArg) {
      if (isObject(requestOptions) && Object.keys(requestOptions).length > 0) {
        warnOncePerOutput(
          output,
          `\`override.requestOptions\` ${NO_THIRD_ARGUMENT}`,
        );
      }
      if (lockedRequestOptions) {
        warnOncePerOutput(
          output,
          `\`override.lockedRequestOptions\` ${NO_THIRD_ARGUMENT}`,
        );
        delete override.lockedRequestOptions;
      }
    }

    for (const { option, value } of getIgnoredAccepts(verbOption, context)) {
      const source = `\`override.${option}\` sets the \`Accept\` header to '${value}'`;
      ignoredAccepts.set(source, [
        ...(ignoredAccepts.get(source) ?? []),
        operationName,
      ]);
    }
  }

  for (const [source, operationNames] of ignoredAccepts) {
    warnOncePerOutput(
      output,
      `${source}, which is not a media type that these operations can ask for: ${operationNames.join(', ')}. Ignoring it for them.`,
    );
  }
};

// `HttpContext` is a class instance, which a config cannot hold. The generated
// request sets the other keys itself.
const UNSUPPORTED_STATIC_KEYS: ReadonlySet<string> = new Set([
  'context',
  'observe',
  'responseType',
  'signal',
]);

const toMembers = (options: Record<string, unknown>): string[] =>
  Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .map(
      ([key, value]) =>
        stringify({ [key]: value })?.replaceAll(/^\{ |, \}$/g, '') ?? '',
    );

/**
 * `override.requestOptions` and `override.lockedRequestOptions` as code for the
 * `HttpClient` options of a request.
 */
export const getAngularConfiguredOptions = ({
  requestOptions,
  lockedRequestOptions,
  takesStaticBody,
  takesAccept,
}: {
  requestOptions: boolean | object | undefined;
  lockedRequestOptions: Record<string, unknown> | undefined;
  takesStaticBody: boolean;
  /** Whether the configured headers can hold an `Accept` header. */
  takesAccept: boolean;
}) => {
  const { headers: lockedHeaders, ...locked } = lockedRequestOptions ?? {};
  const { headers, params, ...options } = Object.fromEntries(
    Object.entries(isObject(requestOptions) ? requestOptions : {}).filter(
      ([key]) =>
        !UNSUPPORTED_STATIC_KEYS.has(key) &&
        !(key in locked) &&
        (key !== 'body' || takesStaticBody),
    ),
  );

  const withoutAccept = (value: unknown) => {
    if (!isObject(value)) return;
    const entries = Object.entries(value).filter(
      ([name]) => takesAccept || name.toLowerCase() !== 'accept',
    );
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  };

  return {
    /** Members that go before the caller's options. */
    staticMembers: toMembers(options),
    staticHeaders: stringify(withoutAccept(headers)),
    staticParams: stringify(params),
    /** Members that go after the caller's options. */
    lockedMembers: toMembers(locked),
    /** Calls on the `HttpHeaders` that replace a header in any case. */
    setLockedHeaders: Object.entries(withoutAccept(lockedHeaders) ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `.set(${stringify(name)}, ${stringify(value)})`)
      .join(''),
  };
};

/** Reads the query and the request options at the top of a query factory. */
export const getAngularHookOptions = ({
  isRequestOptions,
  mutator,
  propNames,
}: QueryHookOptionsContext): string => {
  if (!isRequestOptions) return '';
  const request = getAngularRequestOption(mutator);
  return `const {query: queryOptions${
    request
      ? `, ${request.option}: ${getAngularRequestVariable(request, propNames)}`
      : ''
  }} = options${request?.isRequired ? '' : ' ?? {}'};`;
};

/** Reads the mutation and the request options at the top of a mutation factory. */
export const getAngularMutationOptionsStatement = ({
  isRequestOptions,
  mutationKeyFnName,
  mutator,
  propNames,
}: MutationOptionsStatementContext): string => {
  if (!isRequestOptions) return '';
  const request = getAngularRequestOption(mutator);
  return renderMutationOptionsStatement(
    mutationKeyFnName,
    request
      ? `, ${request.option}: ${getAngularRequestVariable(request, propNames)}`
      : '',
    // Required options always reach the first branch.
    request && !request.isRequired ? `, ${request.option}: undefined` : '',
    request?.isRequired,
  );
};

/** The last arguments with which `queryFn` calls the request function. */
export const getAngularQueryRequestArguments = ({
  isRequestOptions,
  mutator,
  isExactOptionalPropertyTypes,
  hasSignal,
  hasSignalParam = false,
  acceptExpression,
  propNames,
}: QueryRequestArgumentsContext): string => {
  const signalName = hasSignalParam ? 'querySignal' : 'signal';
  const request = isRequestOptions
    ? getAngularRequestOption(mutator)
    : undefined;
  const variable = request && getAngularRequestVariable(request, propNames);

  if (mutator) {
    return [
      ...(mutator.hasSecondArg ? ['http'] : []),
      ...(variable ? [variable] : []),
      ...(hasSignal ? [signalName] : []),
    ].join(', ');
  }

  const signalMember = hasSignalParam ? `signal: ${signalName}` : 'signal';
  const members = [
    // The signal goes last, so the caller cannot switch off cancellation.
    ...(hasSignal
      ? [
          isExactOptionalPropertyTypes
            ? `...(${signalName} ? { ${signalMember} } : {})`
            : signalMember,
        ]
      : []),
    ...(acceptExpression ? [`accept: ${acceptExpression}`] : []),
  ];
  if (members.length === 0) return variable ?? '';
  return `{ ${[...(variable ? [`...${variable}`] : []), ...members].join(', ')} }`;
};

/** The last arguments with which `mutationFn` calls the request function. */
export const getAngularMutationRequestArguments = ({
  isRequestOptions,
  mutator,
  hasAccept,
  propNames,
}: MutationRequestArgumentsContext): string => {
  const request = isRequestOptions
    ? getAngularRequestOption(mutator)
    : undefined;
  const variable = request && getAngularRequestVariable(request, propNames);
  return [
    ...(mutator?.hasSecondArg ? ['http'] : []),
    ...(variable
      ? [hasAccept ? `{ ...${variable}, accept: options?.accept }` : variable]
      : []),
  ].join(', ');
};

/**
 * The third argument with which the request function calls the mutator: the
 * static options, those of the call and the locked ones.
 */
const getMutatorOptionsExpression = ({
  mutator,
  override: { requestOptions, lockedRequestOptions },
  configHeaders,
  reservedSchemaNames,
}: AngularMutatorArgumentsContext): string => {
  const { headers: lockedHeaders, ...locked } = lockedRequestOptions ?? {};
  const { headers: staticHeaders, ...statics } = Object.fromEntries(
    Object.entries(isObject(requestOptions) ? requestOptions : {}).filter(
      ([key]) => !(key in locked),
    ),
  );
  // A parameter typed as `HttpHeaders` takes no plain object.
  const takesHttpHeaders = mutator.thirdArgHeadersType === 'HttpHeaders';
  const staticHeadersObject = stringify(staticHeaders);

  const members = [...toMembers(statics), '...options', ...toMembers(locked)];
  if (staticHeadersObject || isObject(lockedHeaders)) {
    // The mutator typically spreads its third argument over the config, which
    // would lose the headers of the config.
    const defaults = [
      ...(staticHeadersObject ? [`...${staticHeadersObject}`] : []),
      ...(configHeaders ? [`...${configHeaders}`] : []),
    ].join(', ');
    const { mergeHeaders } = getAngularRequestOptionNames(reservedSchemaNames);
    members.push(
      `headers: ${mergeHeaders}(options?.headers${takesHttpHeaders ? ' ?? new HttpHeaders()' : ''}, {${defaults}}, ${stringify(lockedHeaders) ?? '{}'})`,
    );
  }
  return members.length === 1 ? 'options' : `{ ${members.join(', ')} }`;
};

interface AngularMutatorArgumentsContext {
  mutator: GeneratorMutator;
  override: Pick<
    GeneratorVerbOptions['override'],
    'requestOptions' | 'lockedRequestOptions'
  >;
  /** See `getMutatorConfigHeaders`. */
  configHeaders: string;
  reservedSchemaNames?: ReadonlySet<string>;
}

/**
 * The parameters after those of the operation in the request function of a
 * mutator, and the arguments after the config in the call of that mutator.
 */
export const getAngularMutatorArguments = (
  context: AngularMutatorArgumentsContext & {
    /** `output.optionsParamRequired` */
    isRequired: boolean;
  },
): {
  parameters: string;
  callArguments: string;
  /** Whether one of the parameters is required. */
  hasRequiredParameter: boolean;
} => {
  const {
    mutator,
    override: { requestOptions, lockedRequestOptions },
    reservedSchemaNames,
  } = context;
  const request =
    requestOptions === false
      ? undefined
      : getAngularRequestOption(mutator, reservedSchemaNames);
  const isRequestRequired = context.isRequired || !!request?.isRequired;
  return {
    parameters: [
      ...(mutator.hasSecondArg
        ? [`http: SecondParameter<typeof ${mutator.name}>, `]
        : []),
      ...(request
        ? [
            `options${isRequestRequired ? '' : '?'}: ${omitLockedRequestOptions(request.type, lockedRequestOptions, isRequestRequired && !request.isRequired)}, `,
          ]
        : []),
    ].join(''),
    callArguments: [
      ...(mutator.hasSecondArg ? ['http'] : []),
      ...(request
        ? [getMutatorOptionsExpression(context)]
        : mutator.hasThirdArg
          ? ['undefined']
          : []),
    ].join(', '),
    hasRequiredParameter:
      mutator.hasSecondArg || (!!request && isRequestRequired),
  };
};

// Merges into what the caller passes: an `HttpHeaders` stays one. `defaults` are
// the headers of the operation and the static ones.
const getMergeHeadersTemplate = (
  name: string,
) => `function ${name}<T, D extends object, L extends Record<string, string | string[]>>(
  headers: T,
  defaults: D,
  locked: L,
): T extends HttpHeaders ? HttpHeaders : T extends object ? T & D & L : D & L;
function ${name}(
  headers: unknown,
  defaults: object,
  locked: Record<string, string | string[]>,
): unknown {
  if (headers instanceof HttpHeaders) {
    let merged: HttpHeaders = headers;
    for (const [name, value] of Object.entries(defaults).reverse()) {
      if (value != null && !merged.has(name)) {
        merged = merged.set(name, Array.isArray(value) ? value.map(String) : String(value));
      }
    }
    for (const [name, value] of Object.entries(locked)) {
      merged = merged.set(name, value);
    }
    return merged;
  }
  const byName = new Map<string, [string, unknown]>();
  for (const source of [defaults, headers as object | undefined, locked]) {
    for (const [name, value] of Object.entries(source ?? {})) {
      if (value != null) byName.set(name.toLowerCase(), [name, value]);
    }
  }
  return Object.fromEntries(byName.values());
}`;

/** The file-level types and helpers that the generated request options use. */
export const getAngularRequestOptionsHeader = (
  params: Parameters<ClientHeaderBuilder>[0],
  code: string,
): string => {
  const names = getAngularRequestOptionNames(
    Object.values(params.verbOptions).at(0)?.reservedSchemaNames,
  );
  return [
    ...(new RegExp(String.raw`\b${names.httpClientOptions}\b`).test(code)
      ? [
          getHttpClientOptionsTemplate(params.output.packageJson, params, {
            isExact: true,
          }).replace(/\bHttpClientOptions\b/, names.httpClientOptions),
        ]
      : []),
    ...(code.includes(`${names.thirdParameter}<`)
      ? [
          THIRD_PARAMETER_TEMPLATE.replace(
            'ThirdParameter',
            names.thirdParameter,
          ),
        ]
      : []),
    ...(code.includes(`${names.paramsToObject}(`)
      ? [getParamsToObjectTemplate(names.paramsToObject)]
      : []),
    ...(code.includes(`${names.mergeHeaders}(`)
      ? [qualifyTemplate(getMergeHeadersTemplate(names.mergeHeaders), params)]
      : []),
  ]
    .map((template) => `${template}\n\n`)
    .join('');
};
