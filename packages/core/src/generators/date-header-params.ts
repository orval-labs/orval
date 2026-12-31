import { isSchemaParameter } from '../getters/query-param-serialization';
import type { ContextSpec, OpenApiParameterObject } from '../types';
import { jsStringLiteralEscape } from '../utils';
import { canHoldArray } from './date-query-params';
import { getDateEncoding, getDateFormats } from './path-parameters';
import { getStandardSchemaLibrary } from './runtime-validation';

/**
 * Members that go after `...headers` in a headers literal and replace the
 * `Date` values of the declared parameters with strings: `format: date` as
 * `YYYY-MM-DD`, `format: date-time` and unions of both as `toISOString()`.
 *
 * Any other value adds no key, so an omitted header leaves a static one alone.
 * The assertion tells TypeScript that no `Date` is left in the literal. The
 * keys are computed because a plain `'__proto__'` key would set the prototype.
 */
export function getDateHeaderMembers(
  parameters: OpenApiParameterObject[],
  context: ContextSpec,
): string[] {
  if (getStandardSchemaLibrary(context.output)) return [];

  return parameters.flatMap((parameter) => {
    if (parameter.in !== 'header' || !isSchemaParameter(parameter)) return [];
    const { schema } = parameter;
    const encoding = getDateEncoding(schema, context, { items: true });
    if (!encoding) return [];

    const { name, encoded } = encoding;
    const encode = `(${name}: unknown) => (${name} instanceof globalThis.Date ? (globalThis.Number.isNaN(${name}.getTime()) ? 'Invalid Date' : ${encoded}) : ${name}) as string`;
    const isDate = getDateFormats(schema, context).size > 0;
    const isArray = !isDate || canHoldArray(schema, context);
    const key = `'${jsStringLiteralEscape(parameter.name)}'`;
    const type = [isDate ? 'string' : '', isArray ? 'string[]' : '']
      .filter(Boolean)
      .join(' | ');
    const getMember = (condition: string, value: string) =>
      `...(${condition} ? { [${key}]: ${value} } : {}) as { ${key}: ${type} }`;
    return [
      ...(isDate
        ? [
            getMember(
              `headers?.[${key}] instanceof globalThis.Date`,
              `(${encode})(headers[${key}])`,
            ),
          ]
        : []),
      ...(isArray
        ? [
            getMember(
              `globalThis.Array.isArray(headers?.[${key}])`,
              `headers[${key}].map(${encode})`,
            ),
          ]
        : []),
    ];
  });
}
