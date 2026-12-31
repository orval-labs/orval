import {
  canHoldArray,
  type ContextSpec,
  getDateEncoding,
  getStandardSchemaLibrary,
  isSchemaParameter,
  jsStringLiteralEscape,
  type OpenApiParameterObject,
} from '@orval/core';

/**
 * The `headers` argument with the `Date` values of its declared parameters as
 * strings, or undefined when no parameter holds one: `format: date` becomes
 * `YYYY-MM-DD`, `format: date-time` and unions of both `toISOString()`. Other
 * values pass through untouched, for `getHeaders` to stringify.
 */
export function serializeDateHeaders(
  parameters: OpenApiParameterObject[],
  context: ContextSpec,
): string | undefined {
  if (getStandardSchemaLibrary(context.output)) return undefined;

  const members = parameters.flatMap((parameter) => {
    if (parameter.in !== 'header' || !isSchemaParameter(parameter)) return [];
    const encoding = getDateEncoding(parameter.schema, context, {
      items: true,
    });
    if (!encoding) return [];

    const { name, encoded } = encoding;
    const encode = `(${name}: unknown) => (${name} instanceof globalThis.Date ? (globalThis.Number.isNaN(${name}.getTime()) ? globalThis.String(${name}) : ${encoded}) : ${name}) as string`;
    const serialize = canHoldArray(parameter.schema, context)
      ? `(values: unknown) => globalThis.Array.isArray(values) ? values.map(${encode}) : (${encode})(values)`
      : encode;
    const key = `'${jsStringLiteralEscape(parameter.name)}'`;
    const value = `(${serialize})(headers[${key}])`;
    // An omitted header must not read a member of `Object.prototype`. The key is
    // computed, as a plain `'__proto__'` would set the prototype.
    return parameter.name in Object.prototype
      ? `[${key}]: globalThis.Object.prototype.propertyIsEnumerable.call(headers, ${key}) ? ${value} : undefined`
      : `${key}: ${value}`;
  });

  return members.length > 0
    ? `headers ? { ...headers, ${members.join(', ')} } : headers`
    : undefined;
}
