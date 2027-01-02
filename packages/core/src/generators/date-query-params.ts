import {
  getFormatTypeConfig,
  getGlobalTypeNames,
  isDateFormatType,
} from '../getters';
import {
  getObjectProperties,
  getQueryValue,
  isDateTimeSchema,
  isSchemaParameter,
} from '../getters/query-param-serialization';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GetterParameters,
  GetterQueryParam,
  OpenApiParameterObject,
  OpenApiParameterWithSchemaObject,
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
 * Whether the schema, or a member of its composition, is an array that can have
 * `Date` items.
 */
export function holdsDateArray(
  root: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): boolean {
  if (getStandardSchemaLibrary(context.output)) return false;
  const seen = new Set<OpenApiSchemaObject | OpenApiReferenceObject>();
  const visit = (
    member: OpenApiSchemaObject | OpenApiReferenceObject,
  ): boolean => {
    if (seen.has(member)) return false;
    seen.add(member);
    const schema = isInlineSchema(member)
      ? member
      : resolveRef<OpenApiSchemaObject>(member, context).schema;
    if (typeof schema === 'boolean') return false;
    const { items, prefixItems } = schema;
    return (
      ([schema.type].flat().includes('array') &&
        getDateFormats(
          { type: 'array', items, prefixItems } as OpenApiSchemaObject,
          context,
          { items: true },
        ).size > 0) ||
      [schema.allOf, schema.oneOf, schema.anyOf].some((members) =>
        members?.some(visit),
      )
    );
  };
  return visit(root);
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
 * Per `deepObject` and `form` object parameter, the
 * properties whose every `Date` has `format: date`. A `date` with its own
 * `encode` is left out.
 */
export function getDateOnlyQueryProperties(
  parameters: OpenApiParameterObject[],
  formObjectParameters: { key: string }[],
  context: ContextSpec,
): [parameter: string, properties: string[]][] {
  if (
    getStandardSchemaLibrary(context.output) ||
    getFormatTypeConfig('date', context.output.override)?.encode
  ) {
    return [];
  }

  return parameters.flatMap((parameter): [string, string[]][] => {
    if (
      parameter.in !== 'query' ||
      !isSchemaParameter(parameter) ||
      (parameter.style !== 'deepObject' &&
        !formObjectParameters.some(({ key }) => key === parameter.name))
    ) {
      return [];
    }
    // Members of a composition can declare a property with different formats.
    const formatsByProperty = new Map<string, Set<string>>();
    for (const [name, schema] of getObjectProperties(
      parameter.schema,
      context,
    )) {
      formatsByProperty.set(
        name,
        new Set([
          ...(formatsByProperty.get(name) ?? []),
          ...getDateFormats(schema, context, { items: true }),
        ]),
      );
    }
    const properties = [...formatsByProperty]
      .filter(([, formats]) => formats.size === 1 && formats.has('date'))
      .map(([name]) => name);
    return properties.length > 0 ? [[parameter.name, properties]] : [];
  });
}

/**
 * The generated expression that stringifies `subValue`, a property of one of
 * the `deepObject` parameters. `isDay` is as in {@link getQueryValue}.
 */
export function getDeepObjectQueryValue(
  parameters: OpenApiParameterWithSchemaObject[],
  isDay: string | undefined,
  context: ContextSpec,
): string {
  const schemas = parameters.flatMap(({ schema }) =>
    getObjectProperties(schema, context).map(([, property]) => property),
  );
  return getQueryValue('subValue', {
    hasDates:
      !getStandardSchemaLibrary(context.output) &&
      isDateFormatType('date-time', context.output.override) &&
      schemas.some((schema) => isDateTimeSchema(schema, context)),
    hasDateArrays: schemas.some((schema) => holdsDateArray(schema, context)),
    isDay,
    arrayName: getGlobalTypeNames(context).array,
  });
}

/**
 * Members that go after `...source` in an object literal and replace the dates
 * of the property `name` with what the function expression `encode` returns.
 * Any other value adds no key.
 *
 * The check is on an `unknown` value because a parameter with an `enum` has the
 * type of its strings, on which TypeScript rejects `instanceof`. The keys are
 * computed because a plain `'__proto__'` key would set the prototype.
 */
export function getDateMembers({
  source,
  name,
  isDate,
  isArray,
  encode,
  assertedType,
}: {
  source: string;
  name: string;
  isDate: boolean;
  isArray: boolean;
  encode: string;
  /** Tells TypeScript that no `Date` is left in the property. */
  assertedType?: string;
}): string[] {
  const key = `'${jsStringLiteralEscape(name)}'`;
  const value = `${source}?.[${key}]`;
  const assertion = assertedType ? ` as { ${key}: ${assertedType} }` : '';
  const getMember = (condition: string, encoded: string) =>
    `...(${condition} ? { [${key}]: ${encoded} } : {})${assertion}`;
  return [
    ...(isDate
      ? [
          getMember(
            `(${value} as unknown) instanceof globalThis.Date`,
            `(${encode})(${value})`,
          ),
        ]
      : []),
    ...(isArray
      ? [
          getMember(
            `globalThis.Array.isArray(${value})`,
            `${source}[${key}].map(${encode})`,
          ),
        ]
      : []),
  ];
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
    ...dateOnlyParams.flatMap((param) =>
      getDateMembers({
        ...param,
        source: 'params',
        encode:
          '(value: unknown) => value instanceof globalThis.Date ? value.toISOString().slice(0, 10) : value',
      }),
    ),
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
