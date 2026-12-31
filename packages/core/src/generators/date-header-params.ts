import { isSchemaParameter } from '../getters/query-param-serialization';
import type { ContextSpec, OpenApiParameterObject } from '../types';
import { canHoldArray, getDateMembers } from './date-query-params';
import { getDateEncoding, getDateFormats } from './path-parameters';
import { getStandardSchemaLibrary } from './runtime-validation';

/**
 * Members that go after `...headers` in a headers literal and replace the
 * `Date` values of the declared parameters with strings: `format: date` as
 * `YYYY-MM-DD`, `format: date-time` and unions of both as `toISOString()`.
 *
 * Any other value adds no key, so an omitted header leaves a static one alone.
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
    return getDateMembers({
      source: 'headers',
      name: parameter.name,
      isDate,
      isArray,
      encode,
      assertedType: [isDate ? 'string' : '', isArray ? 'string[]' : '']
        .filter(Boolean)
        .join(' | '),
    });
  });
}
