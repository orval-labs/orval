import {
  callFormatTypeFunction,
  type ContextSpec,
  type GeneratorVerbOptions,
  type GetterParams,
  type GetterProp,
  GetterPropType,
  type GetterProps,
  getUniqueName,
  pascal,
  stringify,
  toObjectString,
} from '@orval/core';

/** The parameters of a request function that come before its options. */
interface RequestParameters {
  /** For the signature of the function. */
  implementation: string;
  /**
   * For the type of a hook mutator's function. A type can neither rename nor
   * default the keys of the object.
   */
  definition: string;
  /** The exported type of the object with `useSingleArgument`. */
  declaration: string;
}

interface RequestParametersOptions {
  /** The parameters as callers know them. */
  specProps: GetterProps;
  /** The same parameters with the names they have inside the function. */
  props: GetterProps;
  params: GetterParams;
}

/** A parameter as a member of the object. */
export interface SingleArgumentMember {
  key: string;
  prop: GetterProp;
  /** The key and the local name, for a destructuring pattern. */
  binding: string;
  type: string;
  isOptional: boolean;
}

/** The key of a parameter in the object. */
const getKey = ({ name, type }: GetterProp, hasBody: boolean) => {
  if (type === GetterPropType.BODY) return 'data';
  // The body takes `data`, so a path parameter of that name gives way.
  return hasBody && name === 'data' ? 'data_' : name;
};

const getDefault = (params: GetterParams, name: string) => {
  const param = params.find((param) => param.name === name);
  if (param?.default === undefined) return '';
  const value = `${stringify(param.default)}`;
  return ` = ${param.defaultDecode ? callFormatTypeFunction(param.defaultDecode, value) : value}`;
};

const hasDefaults = (prop: GetterProp, params: GetterParams) =>
  prop.type === GetterPropType.NAMED_PATH_PARAMS &&
  params.every((param) => param.default !== undefined);

const getBinding = (key: string, prop: GetterProp, params: GetterParams) => {
  if (prop.type === GetterPropType.NAMED_PATH_PARAMS) {
    // The annotation comes last, after any default that contains the same text.
    const pattern = prop.implementation.slice(
      0,
      prop.implementation.lastIndexOf(`: ${prop.schema.name}`),
    );
    return `${key}: ${pattern}${hasDefaults(prop, params) ? ' = {}' : ''}`;
  }
  const binding = key === prop.name ? key : `${key}: ${prop.name}`;
  return `${binding}${getDefault(params, prop.name)}`;
};

export interface PlainRequestFunctionsOptions {
  /** For a client that passes one object itself. */
  keepsSingleArgument?: boolean;
}

/**
 * For a client that calls the request functions itself: it needs a failed call
 * to throw, and passes the arguments one after another unless it keeps the
 * single argument, so `returnErrors` and `useSingleArgument` are turned off.
 */
export const withPlainRequestFunctions = (
  verbOptions: GeneratorVerbOptions,
  { keepsSingleArgument = false }: PlainRequestFunctionsOptions = {},
): GeneratorVerbOptions => {
  const { override } = verbOptions;
  const useSingleArgument =
    keepsSingleArgument && !!override.fetch.useSingleArgument;
  if (
    !!override.fetch.useSingleArgument === useSingleArgument &&
    !override.fetch.returnErrors
  ) {
    return verbOptions;
  }
  return {
    ...verbOptions,
    override: {
      ...override,
      fetch: {
        ...override.fetch,
        useSingleArgument,
        returnErrors: false,
      },
    },
  };
};

/** The members of the object, in the order of the separate parameters. */
export const getSingleArgumentMembers = ({
  specProps,
  props,
  params,
}: RequestParametersOptions): SingleArgumentMember[] => {
  const hasBody = props.some(({ type }) => type === GetterPropType.BODY);
  return props.map((prop, index) => {
    const key = getKey(specProps[index], hasBody);
    const type = prop.definition.slice(prop.name.length);
    return {
      key,
      prop,
      binding: getBinding(key, prop, params),
      type: type.replace(/^\??:\s*/, ''),
      isOptional: type.startsWith('?') || hasDefaults(prop, params),
    };
  });
};

/** The name of the exported type of the object. */
export const getSingleArgumentTypeName = (
  typeName: string,
  { reservedSchemaNames }: Pick<ContextSpec, 'reservedSchemaNames'>,
) =>
  getUniqueName(
    `${pascal(typeName)}Variables`,
    reservedSchemaNames ?? new Set(),
  );

/**
 * The parameters of a request function: one after another, or as one object
 * with `override.fetch.useSingleArgument`.
 */
export const getRequestParameters = (
  { override, typeName }: Pick<GeneratorVerbOptions, 'override' | 'typeName'>,
  { specProps, props, params }: RequestParametersOptions,
  context: ContextSpec,
): RequestParameters => {
  if (!override.fetch.useSingleArgument || props.length === 0) {
    const implementation = toObjectString(props, 'implementation');
    return { implementation, definition: implementation, declaration: '' };
  }

  const members = getSingleArgumentMembers({ specProps, props, params });
  const isOptional = members.every((member) => member.isOptional);
  const name = getSingleArgumentTypeName(typeName, context);
  const readonly = override.useReadonly ? 'readonly ' : '';

  return {
    implementation: `{ ${members.map(({ binding }) => binding).join(', ')} }: ${name}${isOptional ? ' = {}' : ''},`,
    definition: `variables${isOptional ? '?' : ''}: ${name},`,
    declaration: `export type ${name} = {\n${members
      .map(
        ({ key, isOptional, type }) =>
          `  ${readonly}${key}${isOptional ? '?' : ''}: ${type};\n`,
      )
      .join('')}};\n\n`,
  };
};
