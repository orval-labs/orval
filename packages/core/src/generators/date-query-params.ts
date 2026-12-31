import { getFormatTypeConfig } from '../getters';
import { isSchemaParameter } from '../getters/query-param-serialization';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GetterParameters,
  GetterQueryParam,
  OpenApiSchemaObject,
} from '../types';
import { isInlineSchema, jsStringLiteralEscape } from '../utils';
import { getDateFormats } from './path-parameters';
import { getStandardSchemaLibrary } from './runtime-validation';

/**
 * The query parameters whose every `Date` has `format: date`. One with its own
 * `encode` is left out, and so are the properties of an object parameter.
 */
export function getDateOnlyQueryParams(
  parameters: GetterParameters['query'],
  context: ContextSpec,
): NonNullable<GetterQueryParam['dateOnlyParams']> {
  if (
    getStandardSchemaLibrary(context.output) ||
    getFormatTypeConfig('date', context.output.override)?.encode
  ) {
    return [];
  }

  return parameters.flatMap(({ parameter }) => {
    if (!isSchemaParameter(parameter)) return [];
    const formats = getDateFormats(parameter.schema, context, { items: true });
    if (formats.size !== 1 || !formats.has('date')) return [];

    const schema = isInlineSchema(parameter.schema)
      ? parameter.schema
      : resolveRef<OpenApiSchemaObject>(parameter.schema, context).schema;
    const isComposed =
      typeof schema !== 'boolean' &&
      !!(schema.allOf ?? schema.oneOf ?? schema.anyOf);
    const isDate = getDateFormats(parameter.schema, context).size > 0;
    // A composition can take both a date and an array of dates.
    return [{ name: parameter.name, isDate, isArray: !isDate || isComposed }];
  });
}

/**
 * The members of an Axios `params` literal. Axios sends every `Date` as a full
 * instant, so date-only parameters become `YYYY-MM-DD` strings.
 */
export function getAxiosParamsMembers(
  dateOnlyParams: GetterQueryParam['dateOnlyParams'] = [],
): string {
  return [
    '...params',
    ...dateOnlyParams.flatMap(({ name, isDate, isArray }) => {
      const key = `'${jsStringLiteralEscape(name)}'`;
      const value = `params?.[${key}]`;
      return [
        ...(isDate
          ? [
              `...(${value} instanceof globalThis.Date ? { ${key}: params[${key}].toISOString().slice(0, 10) } : {})`,
            ]
          : []),
        ...(isArray
          ? [
              `...(globalThis.Array.isArray(${value}) ? { ${key}: params[${key}].map((item) => item instanceof globalThis.Date ? item.toISOString().slice(0, 10) : item) } : {})`,
            ]
          : []),
      ];
    }),
  ].join(', ');
}

/** The `params` property of an Axios config that has no other params. */
export function getAxiosParamsProperty(
  dateOnlyParams: GetterQueryParam['dateOnlyParams'],
): string {
  return dateOnlyParams?.length
    ? `params: params && {${getAxiosParamsMembers(dateOnlyParams)}}`
    : 'params';
}
