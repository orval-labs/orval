import { getFormatTypeConfig } from '../getters';
import { isSchemaParameter } from '../getters/query-param-serialization';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GetterParameters,
  GetterQueryParam,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '../types';
import { isInlineSchema, jsStringLiteralEscape } from '../utils';
import { getDateFormats } from './path-parameters';
import { getStandardSchemaLibrary } from './runtime-validation';

/** Whether a composition or a type union of the schema can hold an array. */
export function canHoldArray(
  member: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  const schema = isInlineSchema(member)
    ? member
    : resolveRef<OpenApiSchemaObject>(member, context).schema;
  return (
    typeof schema !== 'boolean' &&
    (!!(schema.allOf ?? schema.oneOf ?? schema.anyOf) ||
      [schema.type].flat().includes('array'))
  );
}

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

    const isDate = getDateFormats(parameter.schema, context).size > 0;
    return [
      {
        name: parameter.name,
        isDate,
        isArray: !isDate || canHoldArray(parameter.schema, context),
      },
    ];
  });
}

/**
 * The members of an Axios `params` literal. Axios sends every `Date` as a full
 * instant, so date-only parameters become `YYYY-MM-DD` strings. The keys are
 * computed because a plain `'__proto__'` key would set the prototype.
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
              `...(${value} instanceof globalThis.Date ? { [${key}]: params[${key}].toISOString().slice(0, 10) } : {})`,
            ]
          : []),
        ...(isArray
          ? [
              `...(globalThis.Array.isArray(${value}) ? { [${key}]: params[${key}].map((item: unknown) => item instanceof globalThis.Date ? item.toISOString().slice(0, 10) : item) } : {})`,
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
