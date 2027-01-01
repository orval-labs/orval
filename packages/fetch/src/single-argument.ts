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

/**
 * For a client that calls the request functions itself: it passes the arguments
 * one after another and needs a failed call to throw, so `useSingleArgument` and
 * `returnErrors` are turned off.
 */
export const withPlainRequestFunctions = (
  verbOptions: GeneratorVerbOptions,
): GeneratorVerbOptions => {
  const { override } = verbOptions;
  if (!override.fetch.useSingleArgument && !override.fetch.returnErrors) {
    return verbOptions;
  }
  return {
    ...verbOptions,
    override: {
      ...override,
      fetch: {
        ...override.fetch,
        useSingleArgument: false,
        returnErrors: false,
      },
    },
  };
};

/**
 * The parameters of a request function: one after another, or as one object
 * with `override.fetch.useSingleArgument`.
 */
export const getRequestParameters = (
  { override, typeName }: Pick<GeneratorVerbOptions, 'override' | 'typeName'>,
  { specProps, props, params }: RequestParametersOptions,
  { reservedSchemaNames }: ContextSpec,
): RequestParameters => {
  if (!override.fetch.useSingleArgument || props.length === 0) {
    const implementation = toObjectString(props, 'implementation');
    return { implementation, definition: implementation, declaration: '' };
  }

  const hasBody = props.some(({ type }) => type === GetterPropType.BODY);
  const members = props.map((prop, index) => {
    const key = getKey(specProps[index], hasBody);
    const type = prop.definition.slice(prop.name.length);
    const isOptional = type.startsWith('?') || hasDefaults(prop, params);
    return {
      isOptional,
      binding: getBinding(key, prop, params),
      definition: `${key}${isOptional ? '?' : ''}${type.replace(/^\?/, '')}`,
    };
  });
  const isOptional = members.every((member) => member.isOptional);
  const name = getUniqueName(
    `${pascal(typeName)}Variables`,
    reservedSchemaNames ?? new Set(),
  );
  const readonly = override.useReadonly ? 'readonly ' : '';

  return {
    implementation: `{ ${members.map(({ binding }) => binding).join(', ')} }: ${name}${isOptional ? ' = {}' : ''},`,
    definition: `variables${isOptional ? '?' : ''}: ${name},`,
    declaration: `export type ${name} = {\n${members
      .map(({ definition }) => `  ${readonly}${definition};\n`)
      .join('')}};\n\n`,
  };
};
