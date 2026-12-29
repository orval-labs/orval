import {
  type GeneratorVerbOptions,
  type GetterProp,
  GetterPropType,
  mapTemplateExpressions,
  renameBody,
  stringify,
} from '@orval/core';

/** Bindings the generated request function declares next to its parameters. */
const FETCH_LOCAL_NAMES: ReadonlySet<string> = new Set([
  'body',
  'contentType',
  'data',
  'fetchFn',
  'parsedBody',
  'res',
  'stream',
]);

type NamedOptions = Pick<GeneratorVerbOptions, 'body' | 'params' | 'props'>;

/**
 * Prefixes the parameters named like a local of the request function with `_`
 * (#4855). Only the bindings of the function change: callers pass parameters
 * by position, and named path parameters keep their keys. A function that calls
 * ky also keeps the import free.
 */
export const renameFetchLocals = (
  { body, params, props }: NamedOptions,
  route: string,
  usesKy = false,
): NamedOptions & { route: string } => {
  const takenNames = new Set([
    ...params.map(({ name }) => name),
    ...props.map(({ name }) => name),
  ]);
  const getName = (name: string) => {
    if (!FETCH_LOCAL_NAMES.has(name) && !(usesKy && name === 'ky')) return name;
    let renamed = `_${name}`;
    while (takenNames.has(renamed)) renamed = `_${renamed}`;
    takenNames.add(renamed);
    return renamed;
  };
  const paramNames = new Map(params.map(({ name }) => [name, getName(name)]));
  const bodyName = getName(body.implementation);
  if (
    bodyName === body.implementation &&
    [...paramNames].every(([name, renamed]) => name === renamed)
  ) {
    return { body, params, props, route };
  }

  // A definition and an implementation both start with the name.
  const rename = <
    T extends { name: string; definition: string; implementation: string },
  >(
    param: T,
    name: string,
  ): T => ({
    ...param,
    name,
    definition: `${name}${param.definition.slice(param.name.length)}`,
    implementation: `${name}${param.implementation.slice(param.name.length)}`,
  });
  const getBinding = (name: string) => {
    const renamed = paramNames.get(name) ?? name;
    return renamed === name ? name : `${name}: ${renamed}`;
  };

  return {
    body: bodyName === body.implementation ? body : renameBody(body, bodyName),
    params: params.map((param) =>
      rename(param, paramNames.get(param.name) ?? param.name),
    ),
    props: props.map((prop): GetterProp => {
      switch (prop.type) {
        case GetterPropType.PARAM: {
          return rename(prop, paramNames.get(prop.name) ?? prop.name);
        }
        case GetterPropType.BODY: {
          return prop.name === body.implementation
            ? rename(prop, bodyName)
            : prop;
        }
        case GetterPropType.NAMED_PATH_PARAMS: {
          const bindings = params.map(({ name, default: defaultValue }) =>
            defaultValue === undefined
              ? getBinding(name)
              : `${getBinding(name)} = ${stringify(defaultValue)}`,
          );
          const type = prop.implementation.slice(
            prop.implementation.lastIndexOf(' }: '),
          );
          return {
            ...prop,
            implementation: `{ ${bindings.join(', ')}${type}`,
            destructured: `{ ${params.map(({ name }) => getBinding(name)).join(', ')} }`,
          };
        }
        default: {
          return prop;
        }
      }
    }),
    route: mapTemplateExpressions(
      route,
      (expression) => paramNames.get(expression) ?? expression,
    ),
  };
};
