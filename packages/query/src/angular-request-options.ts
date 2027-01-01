import {
  getHttpClientOptionsTemplate,
  getParamsToObjectTemplate,
  THIRD_PARAMETER_TEMPLATE,
} from '@orval/angular';
import {
  type ClientHeaderBuilder,
  generateMutatorRequestOptions,
  type GeneratorMutator,
  type GeneratorVerbOptions,
  isObject,
  omitLockedRequestOptions,
  stringify,
  stripComments,
} from '@orval/core';

import type {
  MutationOptionsStatementContext,
  MutationRequestArgumentsContext,
  QueryHookOptionsContext,
  QueryRequestArgumentsContext,
} from './framework-adapter';
import { renderMutationOptionsStatement } from './utils';

/**
 * The per-call request options of an `angular-query` hook. The hooks read them
 * from `option` into `variable` and pass that to the request function.
 */
interface AngularRequestOption {
  option: string;
  variable: string;
  type: string;
}

const getAngularRequestOption = (
  mutator: GeneratorMutator | undefined,
): AngularRequestOption | undefined => {
  if (mutator) {
    // The second argument of an Angular mutator is the `HttpClient`.
    return mutator.hasThirdArg
      ? {
          option: 'request',
          variable: 'requestOptions',
          type: `ThirdParameter<typeof ${mutator.name}>`,
        }
      : undefined;
  }
  return { option: 'http', variable: 'httpOptions', type: 'HttpClientOptions' };
};

/** The member that an `angular-query` hook adds to its `options` type. */
export const getAngularRequestType = (
  mutator: GeneratorMutator | undefined,
  lockedRequestOptions: Record<string, unknown> | undefined,
): string => {
  const request = getAngularRequestOption(mutator);
  return request
    ? `${request.option}?: ${omitLockedRequestOptions(request.type, lockedRequestOptions)}`
    : '';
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
}: {
  requestOptions: boolean | object | undefined;
  lockedRequestOptions: Record<string, unknown> | undefined;
  takesStaticBody: boolean;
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

  return {
    /** Members that go before the caller's options. */
    staticMembers: toMembers(options),
    staticHeaders: stringify(headers),
    staticParams: stringify(params),
    /** Members that go after the caller's options. */
    lockedMembers: toMembers(locked),
    /** Calls on the `HttpHeaders` that replace a header in any case. */
    setLockedHeaders: Object.entries(
      isObject(lockedHeaders) ? lockedHeaders : {},
    )
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `.set(${stringify(name)}, ${stringify(value)})`)
      .join(''),
  };
};

/** Reads the query and the request options at the top of a query factory. */
export const getAngularHookOptions = ({
  isRequestOptions,
  mutator,
}: QueryHookOptionsContext): string => {
  if (!isRequestOptions) return '';
  const request = getAngularRequestOption(mutator);
  return `const {query: queryOptions${request ? `, ${request.option}: ${request.variable}` : ''}} = options ?? {};`;
};

/** Reads the mutation and the request options at the top of a mutation factory. */
export const getAngularMutationOptionsStatement = ({
  isRequestOptions,
  mutationKeyFnName,
  mutator,
}: MutationOptionsStatementContext): string => {
  if (!isRequestOptions) return '';
  const request = getAngularRequestOption(mutator);
  return renderMutationOptionsStatement(
    mutationKeyFnName,
    request ? `, ${request.option}: ${request.variable}` : '',
    request ? `, ${request.option}: undefined` : '',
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
}: QueryRequestArgumentsContext): string => {
  const signalName = hasSignalParam ? 'querySignal' : 'signal';
  const request = isRequestOptions
    ? getAngularRequestOption(mutator)
    : undefined;

  if (mutator) {
    return [
      ...(mutator.hasSecondArg ? ['http'] : []),
      ...(request ? [request.variable] : []),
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
  if (members.length === 0) return request?.variable ?? '';
  return `{ ${[...(request ? [`...${request.variable}`] : []), ...members].join(', ')} }`;
};

/** The last arguments with which `mutationFn` calls the request function. */
export const getAngularMutationRequestArguments = ({
  isRequestOptions,
  mutator,
  hasAccept,
}: MutationRequestArgumentsContext): string => {
  const request = isRequestOptions
    ? getAngularRequestOption(mutator)
    : undefined;
  return [
    ...(mutator?.hasSecondArg ? ['http'] : []),
    ...(request
      ? [
          hasAccept
            ? `{ ...${request.variable}, accept: options?.accept }`
            : request.variable,
        ]
      : []),
  ].join(', ');
};

/**
 * The parameters after those of the operation in the request function of a
 * mutator, and the arguments after the config in the call of that mutator.
 */
export const getAngularMutatorArguments = ({
  mutator,
  override: { requestOptions, lockedRequestOptions },
  configHeaders,
  isRequired,
}: {
  mutator: GeneratorMutator;
  override: Pick<
    GeneratorVerbOptions['override'],
    'requestOptions' | 'lockedRequestOptions'
  >;
  /** See `getMutatorConfigHeaders`. */
  configHeaders: string;
  /** `output.optionsParamRequired` */
  isRequired: boolean;
}): { parameters: string; callArguments: string } => {
  const optional = isRequired ? '' : '?';
  const request =
    requestOptions === false ? undefined : getAngularRequestOption(mutator);
  return {
    parameters: [
      ...(mutator.hasSecondArg
        ? [`http${optional}: SecondParameter<typeof ${mutator.name}>, `]
        : []),
      ...(request
        ? [
            `options${optional}: ${omitLockedRequestOptions(request.type, lockedRequestOptions, isRequired)}, `,
          ]
        : []),
    ].join(''),
    callArguments: [
      ...(mutator.hasSecondArg ? ['http'] : []),
      ...(request
        ? [
            generateMutatorRequestOptions(
              requestOptions,
              true,
              lockedRequestOptions,
              configHeaders,
              'headersToObject(options?.headers)',
            ),
          ]
        : []),
    ].join(', '),
  };
};

// A mutator can take the headers as an `HttpHeaders`, which a spread would lose.
const HEADERS_TO_OBJECT_TEMPLATE = `function headersToObject<T>(headers: T): T {
  return headers instanceof HttpHeaders
    ? (Object.fromEntries(
        headers.keys().map((name) => [name, headers.getAll(name)]),
      ) as T)
    : headers;
}`;

/** The file-level types and helpers that the generated request options use. */
export const getAngularRequestOptionsHeader = (
  params: Parameters<ClientHeaderBuilder>[0],
): string => {
  const code = stripComments(params.clientImplementation);
  return [
    ...(/\bHttpClientOptions\b/.test(code)
      ? [getHttpClientOptionsTemplate(params.output.packageJson, params)]
      : []),
    ...(code.includes('ThirdParameter<') ? [THIRD_PARAMETER_TEMPLATE] : []),
    ...(code.includes('paramsToObject(') ? [getParamsToObjectTemplate()] : []),
    ...(code.includes('headersToObject(') ? [HEADERS_TO_OBJECT_TEMPLATE] : []),
  ]
    .map((template) => `${template}\n\n`)
    .join('');
};
