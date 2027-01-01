import {
  getStringLiteralType,
  getStringLiteralTypeUnion,
  type GetterProps,
  GetterPropType,
  type GetterQueryParam,
} from '@orval/core';

/** Names of the operation's header params that `override.query.queryKeyHeaders` allows into its query keys. */
export const getQueryKeyHeaderNames = (
  headers: GetterQueryParam | undefined,
  allowlist: readonly string[] = [],
): string[] => {
  const allowed = new Set(allowlist.map((name) => name.toLowerCase()));
  return (headers?.paramNames ?? []).filter((name) =>
    allowed.has(name.toLowerCase()),
  );
};

/** Object holding the body read from `source`. An `undefined` body is left out, so a key matches all bodies, primitive ones and `null` included. */
export const getQueryKeyBodyObject = (source: string) =>
  `${source} !== undefined ? { body: ${source} } : {}`;

/** Object holding the allowlisted headers read from `source`. An `undefined` header is left out, so a key matches all its values. */
export const getQueryKeyHeadersObject = (
  headerNames: readonly string[],
  source: string,
) => {
  const entries = headerNames.map((name) => {
    const key = `[${getStringLiteralType(name)}]`;
    const value = `${source}?.${key}`;
    return `...(${value} !== undefined ? { ${key}: ${value} } : {})`;
  });

  return `{ headers: { ${entries.join(', ')} } }`;
};

/** Reduces `props` to what the query key depends on. With `isPartial`, required headers can be left out to match all their values. */
export const getQueryKeyProps = (
  props: GetterProps,
  headers: GetterQueryParam | undefined,
  headerNames: readonly string[],
  isPartial = false,
  partialTypeName = 'Partial',
): GetterProps => {
  if (!headers || headerNames.length === 0) {
    return props.filter((prop) => prop.type !== GetterPropType.HEADER);
  }

  const headersType = headers.schema.name;
  const exactType = `Pick<${headersType}, ${getStringLiteralTypeUnion(headerNames)}>`;
  const pickedType = isPartial ? `${partialTypeName}<${exactType}>` : exactType;
  const narrow = (source: string) =>
    source.replace(`: ${headersType}`, () => `: ${pickedType}`);

  return props.map((prop) =>
    prop.type === GetterPropType.HEADER
      ? {
          ...prop,
          definition: narrow(prop.definition),
          implementation: narrow(prop.implementation),
        }
      : prop,
  );
};

/**
 * The key function takes the headers last, even when the operation requires
 * them, so an allowlist keeps the position of the other arguments.
 */
export const sortQueryKeyProps = (props: GetterProps): GetterProps =>
  props.toSorted(
    (a, b) =>
      Number(a.type === GetterPropType.HEADER) -
      Number(b.type === GetterPropType.HEADER),
  );
