import {
  type ContextSpec,
  type GeneratorVerbOptions,
  type GetterParams,
  GetterPropType,
  type GetterProps,
  getUniqueName,
  isFetchBasedHttpClient,
  isFunction,
  type NormalizedOutputOptions,
  OutputClient,
} from '@orval/core';
import {
  getSingleArgumentMembers,
  getSingleArgumentTypeName,
  type SingleArgumentMember,
} from '@orval/fetch';

import {
  getQueryKeyHeaderNames,
  getQueryKeyProps,
  sortQueryKeyProps,
} from './query-key-headers';

/** The request arguments of an operation as one object. */
export interface SingleArgument {
  /** The name of the object inside a generated function. */
  name: string;
  typeName: string;
  members: SingleArgumentMember[];
  /** Local names of the path parameters, which a named group destructures. */
  pathParamNames: string[];
}

/**
 * Whether the hooks and the request function of an operation take its arguments
 * as one object. A custom client function gets the React Query hooks.
 */
export const usesSingleArgument = (
  { override }: Pick<GeneratorVerbOptions, 'override'>,
  {
    client,
    httpClient,
  }: Pick<NormalizedOutputOptions, 'client' | 'httpClient'>,
): boolean =>
  !!override.fetch.useSingleArgument &&
  isFetchBasedHttpClient(httpClient) &&
  (isFunction(client) || client === OutputClient.REACT_QUERY);

export const getMembers = (props: GetterProps, params: GetterParams) =>
  getSingleArgumentMembers({ specProps: props, props, params });

/** Returns `undefined` when the arguments stay separate or there are none. */
export const getSingleArgument = (
  {
    override,
    typeName,
    props,
    params,
  }: Pick<GeneratorVerbOptions, 'override' | 'typeName' | 'props' | 'params'>,
  context: ContextSpec,
  reservedNames: readonly (string | undefined)[],
): SingleArgument | undefined => {
  if (!override.fetch.useSingleArgument || props.length === 0) return undefined;
  const pathParamNames = params.map(({ name }) => name);
  return {
    name: getUniqueName(
      'variables',
      new Set(
        [
          ...reservedNames,
          ...pathParamNames,
          ...props.map(({ name }) => name),
        ].filter((name) => name !== undefined),
      ),
    ),
    typeName: getSingleArgumentTypeName(typeName, context),
    members: getMembers(props, params),
    pathParamNames,
  };
};

const areOptional = (members: SingleArgumentMember[]) =>
  members.every(({ isOptional }) => isOptional);

const getMembersType = (members: SingleArgumentMember[]): string =>
  `{ ${members
    .map(
      ({ key, isOptional, type }) => `${key}${isOptional ? '?' : ''}: ${type}`,
    )
    .join('; ')} }`;

/** The parameter of a generated function. */
export const getArgumentParameter = (
  { name, typeName, members }: SingleArgument,
  /** Members of a function that takes only some of the arguments. */
  ownMembers?: SingleArgumentMember[],
) => {
  const taken = ownMembers ?? members;
  if (taken.length === 0) return '';
  return `${name}: ${ownMembers ? getMembersType(ownMembers) : typeName}${areOptional(taken) ? ' = {}' : ''},`;
};

/**
 * The parameter of the options function. The request runs later than the key is
 * built, so a copy keeps both the same when the caller changes the object.
 */
export const getCopiedArgumentParameter = ({
  name,
  typeName,
  members,
}: SingleArgument) =>
  `{ ...${name} }: ${typeName}${areOptional(members) ? ' = {}' : ''},`;

/**
 * Copies the named path parameters too, since the key holds their values. Each
 * one is read by name, because a spread leaves out inherited getters. The
 * assertion allows a missing one with `exactOptionalPropertyTypes`.
 */
export const getPathParamsCopy = ({
  name,
  members,
  pathParamNames,
}: SingleArgument) =>
  members
    .filter(({ prop }) => prop.type === GetterPropType.NAMED_PATH_PARAMS)
    .map(({ key, isOptional, type }) => {
      const source = `${name}.${key}${isOptional ? '?' : ''}`;
      const copies = pathParamNames.map(
        (param) => `${param}: ${source}.${param}`,
      );
      return `${name}.${key} = { ${copies.join(', ')} } as ${type};`;
    })
    .join('');

/**
 * The parameter of an overload, which cannot have a default value. Before a
 * required parameter it cannot be left out either (TS1016).
 */
export const getArgumentDefinition = (
  { name, typeName, members }: SingleArgument,
  isBeforeRequired: boolean,
) => {
  if (!areOptional(members)) return `${name}: ${typeName},`;
  return isBeforeRequired
    ? `${name}: ${typeName} | undefined,`
    : `${name}?: ${typeName},`;
};

/**
 * The destructured parameter of a query key function. With
 * `exactOptionalPropertyTypes`, an optional member has to allow `undefined`
 * explicitly, since a caller passes on values that can be missing.
 */
export const getKeyParameter = (
  keyMembers: SingleArgumentMember[],
  isExactOptionalPropertyTypes: boolean,
) => {
  const members = isExactOptionalPropertyTypes
    ? keyMembers.map((member) =>
        member.isOptional
          ? { ...member, type: `${member.type} | undefined` }
          : member,
      )
    : keyMembers;
  return members.length === 0
    ? ''
    : `{ ${members.map(({ binding }) => binding).join(', ')} }: ${getMembersType(members)}${areOptional(members) ? ' = {}' : ''},`;
};

/**
 * A name that is neither the key in `query: value` nor read from an object, as
 * in `page.query`. A spread reads the name after its dots.
 */
const LOCAL_NAME =
  /(?<![\p{ID_Continue}$]|(?<!\.)\.)[\p{ID_Continue}$]+(?![\p{ID_Continue}$:])/gu;

/** Declares the local names that `code` reads next to the object itself. */
export const getArgumentBindings = (
  { name, members, pathParamNames }: SingleArgument,
  code: string,
) => {
  const identifiers = new Set(code.match(LOCAL_NAME));
  const bindings = members
    .filter(({ prop }) =>
      prop.type === GetterPropType.NAMED_PATH_PARAMS
        ? pathParamNames.some((param) => identifiers.has(param))
        : identifiers.has(prop.name),
    )
    .map(({ binding }) => binding);
  return bindings.length > 0
    ? `const { ${bindings.join(', ')} } = ${name};`
    : '';
};

/**
 * The keys of the object that the query key function of an operation takes, in
 * the order of its separate arguments.
 */
export const getQueryKeyArgumentKeys = (
  verbOptions: Pick<
    GeneratorVerbOptions,
    'override' | 'props' | 'params' | 'headers'
  >,
  output: Pick<NormalizedOutputOptions, 'client' | 'httpClient'>,
): string[] | undefined => {
  if (!usesSingleArgument(verbOptions, output)) return undefined;
  const { override, props, params, headers } = verbOptions;
  const keyProps = override.query.queryKey
    ? props
    : sortQueryKeyProps(
        getQueryKeyProps(
          props,
          headers,
          getQueryKeyHeaderNames(headers, override.query.queryKeyHeaders),
        ),
      );
  return getMembers(keyProps, params).map(({ key }) => key);
};
