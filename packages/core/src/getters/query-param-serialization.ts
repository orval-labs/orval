import { resolveRef } from '../resolvers';
import type {
  ContextSpec,
  GeneratorVerbOptions,
  GetterQueryParam,
  OpenApiParameterObject,
  OpenApiParameterWithSchemaObject,
  OpenApiPathItemObject,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '../types';
import { isInlineSchema, logger, toObjectSchema } from '../utils';
import { hasScalarEnum } from './scalar';

export type QueryArrayFormat = 'repeat' | 'brackets' | 'comma';

/** `pipeDelimited` / `spaceDelimited` query styles, which join array items. */
export type QueryDelimitedStyle = 'pipeDelimited' | 'spaceDelimited';

export const isDelimitedStyle = (
  style: string | undefined,
): style is QueryDelimitedStyle =>
  style === 'pipeDelimited' || style === 'spaceDelimited';

/** The percent-encoded separator a delimited style joins its items with. */
export const getQueryDelimiter = (style: QueryDelimitedStyle) =>
  style === 'pipeDelimited' ? '%7C' : '%20';

/** Whether the parameter declares a `schema` (rather than `content`). */
export const isSchemaParameter = (
  parameter: OpenApiParameterObject,
): parameter is OpenApiParameterWithSchemaObject => 'schema' in parameter;

/** Resolves a schema `$ref` and normalizes a boolean schema to an object. */
const resolveSchemaRef = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
) => {
  if (typeof schema === 'boolean') {
    return { schema: toObjectSchema(schema) };
  }
  const resolved = resolveRef(schema as OpenApiReferenceObject, context) as {
    schema: OpenApiSchemaObject;
  };
  return { schema: toObjectSchema(resolved.schema) };
};

/**
 * The operation's parameters, path-item-level ones first, deduplicated so an
 * operation-level parameter overrides a path-item-level one with the same
 * name and location. Reads the spec rather than `verbOptions.queryParams`,
 * which only carries the generated type.
 */
export function getOperationParameters(
  { pathRoute, verb }: Pick<GeneratorVerbOptions, 'pathRoute' | 'verb'>,
  context: ContextSpec,
): OpenApiParameterObject[] {
  const pathItem = context.spec.paths?.[pathRoute];
  // The path item itself may be a `$ref`.
  const spec: OpenApiPathItemObject | undefined =
    pathItem && !isInlineSchema(pathItem)
      ? resolveRef<OpenApiPathItemObject>(pathItem, context).schema
      : pathItem;
  const operation = spec?.[verb];
  // Same dedup rule as `getParameters`.
  const declared = [
    ...(spec?.parameters ?? []),
    ...(operation?.parameters ?? []),
  ];
  return [
    ...new Map(
      declared.map((parameter) => {
        const { schema } = resolveRef(parameter, context);
        const parameterObject = schema as OpenApiParameterObject;
        return [
          // oxlint-disable-next-line typescript/no-unnecessary-condition
          `${parameterObject.in}:${parameterObject.in === 'header' ? parameterObject.name?.toLowerCase() : parameterObject.name}`,
          parameterObject,
        ] as const;
      }),
    ).values(),
  ];
}

const isArrayLikeParam = (
  parameterObject: OpenApiParameterObject,
  context: ContextSpec,
) => {
  if (!isSchemaParameter(parameterObject)) return false;
  const { schema: schemaObject } = resolveSchemaRef(
    parameterObject.schema,
    context,
  );
  const compositionIncludesArray = (
    members: readonly (OpenApiSchemaObject | OpenApiReferenceObject)[] = [],
  ) =>
    members.some(
      (member) => resolveSchemaRef(member, context).schema.type === 'array',
    );
  return (
    schemaObject.type === 'array' ||
    compositionIncludesArray(schemaObject.oneOf) ||
    compositionIncludesArray(schemaObject.anyOf) ||
    compositionIncludesArray(schemaObject.allOf)
  );
};

/**
 * Whether the schema is `format: date-time`, directly, as array or tuple items,
 * or through a `oneOf` / `anyOf` / `allOf` member.
 */
export const isDateTimeSchema = (
  root: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
) => {
  const isDateTime = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject,
    depth: number,
  ): boolean => {
    // Bounded so a self-referencing schema can't recurse forever.
    if (depth > 4) return false;
    const { schema: schemaObject } = resolveSchemaRef(schema, context);
    if (hasScalarEnum(schemaObject)) return false;
    return (
      schemaObject.format === 'date-time' ||
      [
        ...((schemaObject.items === undefined
          ? []
          : [schemaObject.items].flat()) as (
          | OpenApiSchemaObject
          | OpenApiReferenceObject
        )[]),
        ...(schemaObject.prefixItems ?? []),
        ...(schemaObject.oneOf ?? []),
        ...(schemaObject.anyOf ?? []),
        ...(schemaObject.allOf ?? []),
      ].some((member) => isDateTime(member, depth + 1))
    );
  };
  return isDateTime(root, 0);
};

/** {@link isDateTimeSchema} for the schema of a parameter. */
export const isDateTimeParam = (
  parameterObject: OpenApiParameterObject,
  context: ContextSpec,
) =>
  isSchemaParameter(parameterObject) &&
  isDateTimeSchema(parameterObject.schema, context);

/**
 * Array query params serialized as repeated keys: `form` + `explode`, and
 * `pipeDelimited` / `spaceDelimited` with an explicit `explode: true`.
 *
 * @param arrayFormat The fetch client's `override.fetch.arrayFormat`. When set,
 * array params without an explicit `explode` are left to it instead of the
 * OpenAPI default.
 */
export const getExplodeParameters = (
  parameters: OpenApiParameterObject[],
  context: ContextSpec,
  arrayFormat?: QueryArrayFormat,
) =>
  parameters.filter(
    (parameterObject): parameterObject is OpenApiParameterWithSchemaObject =>
      isSchemaParameter(parameterObject) &&
      parameterObject.in === 'query' &&
      isArrayLikeParam(parameterObject, context) &&
      ((parameterObject.style ?? 'form') === 'form'
        ? (parameterObject.explode ?? true) &&
          !(arrayFormat && parameterObject.explode === undefined)
        : isDelimitedStyle(parameterObject.style) &&
          parameterObject.explode === true),
  );

/**
 * Array query params with `style: pipeDelimited` / `spaceDelimited` and no
 * `explode: true` (`explode` defaults to false for these styles), joined into
 * one value. They take precedence over `arrayFormat`.
 */
export const getDelimitedParameters = (
  parameters: OpenApiParameterObject[],
  context: ContextSpec,
) =>
  parameters.filter(
    (
      parameterObject,
    ): parameterObject is OpenApiParameterWithSchemaObject & {
      style: QueryDelimitedStyle;
    } =>
      isSchemaParameter(parameterObject) &&
      parameterObject.in === 'query' &&
      isDelimitedStyle(parameterObject.style) &&
      parameterObject.explode !== true &&
      isArrayLikeParam(parameterObject, context),
  );

/**
 * Array query params without an explicit `explode`, serialized per
 * `arrayFormat`. Delimited styles keep their own separator.
 */
export const getArrayFormatParameters = (
  parameters: OpenApiParameterObject[],
  context: ContextSpec,
  arrayFormat?: QueryArrayFormat,
) =>
  arrayFormat
    ? parameters.filter(
        (
          parameterObject,
        ): parameterObject is OpenApiParameterWithSchemaObject =>
          isSchemaParameter(parameterObject) &&
          parameterObject.in === 'query' &&
          isArrayLikeParam(parameterObject, context) &&
          parameterObject.explode === undefined &&
          !isDelimitedStyle(parameterObject.style),
      )
    : [];

/**
 * Raw delimiters for array query params that explicitly join their items.
 * Angular's HttpParams encodes these values itself.
 */
export const getArrayQueryParamDelimiters = (
  parameters: OpenApiParameterObject[],
  context: ContextSpec,
): [string, string][] => [
  ...getDelimitedParameters(parameters, context).map(
    (parameter): [string, string] => [
      parameter.name,
      parameter.style === 'pipeDelimited' ? '|' : ' ',
    ],
  ),
  ...parameters.flatMap((parameter): [string, string][] =>
    isSchemaParameter(parameter) &&
    parameter.in === 'query' &&
    (parameter.style ?? 'form') === 'form' &&
    parameter.explode === false &&
    isArrayLikeParam(parameter, context)
      ? [[parameter.name, ',']]
      : [],
  ),
];

/** Query params with `style: deepObject`. */
export const getDeepObjectParameters = (parameters: OpenApiParameterObject[]) =>
  parameters.filter(
    (parameterObject): parameterObject is OpenApiParameterWithSchemaObject =>
      isSchemaParameter(parameterObject) &&
      parameterObject.in === 'query' &&
      parameterObject.style === 'deepObject',
  );

/** Query params declared with `content`, whose objects and arrays are sent as JSON. */
export const getJsonParameters = (parameters: OpenApiParameterObject[]) =>
  parameters.filter(
    (parameterObject) =>
      parameterObject.in === 'query' && !isSchemaParameter(parameterObject),
  );

/**
 * Whether every query param falls into one of the serialized groups, so the
 * generated URL helpers drop values that none of them handle.
 */
export const isExplodeOnly = (
  parameters: OpenApiParameterObject[],
  ...serialized: OpenApiParameterObject[][]
) =>
  serialized.reduce((count, group) => count + group.length, 0) ===
  parameters.filter((parameter) => parameter.in === 'query').length;

/** How a plain-object query param in `form` style reaches the URL. */
export type FormObjectStrategy = 'flatten' | 'comma';

/** Properties of an object schema, including `allOf` / `oneOf` / `anyOf` members. */
export const getObjectProperties = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  depth = 0,
): [string, OpenApiSchemaObject | OpenApiReferenceObject][] => {
  // Bounded so a self-referencing schema can't recurse forever.
  if (depth > 4) return [];
  const { schema: schemaObject } = resolveSchemaRef(schema, context);
  return [
    ...Object.entries(schemaObject.properties ?? {}),
    ...[
      ...(schemaObject.allOf ?? []),
      ...(schemaObject.oneOf ?? []),
      ...(schemaObject.anyOf ?? []),
    ].flatMap((member) => getObjectProperties(member, context, depth + 1)),
  ];
};

/**
 * Plain-object query params in `form` style, the OpenAPI default, with their
 * strategy from `queryParams.objectQueryParams`:
 *
 * - `flatten` (`explode: true`): each property becomes its own key.
 * - `comma` (`explode: false`): one key with `prop,value,...`.
 *
 * `deepObject` params are left to {@link getDeepObjectParameters}. Warns when a
 * flattened property shares its key with another query param, since both then
 * reach the URL under the same name.
 */
export const getFormObjectParameters = (
  queryParams: GetterQueryParam | undefined,
  parameters: OpenApiParameterObject[],
  context: ContextSpec,
  operationName: string,
) => {
  const formObjectParameters = (queryParams?.objectQueryParams ?? []).filter(
    (parameter): parameter is { key: string; strategy: FormObjectStrategy } =>
      parameter.strategy !== 'deepObject',
  );

  const queryParameters = parameters.filter(
    (parameter): parameter is OpenApiParameterWithSchemaObject =>
      isSchemaParameter(parameter) && parameter.in === 'query',
  );
  const owners = new Map<string, string[]>();
  const addOwner = (key: string, owner: string) =>
    owners.set(key, [...(owners.get(key) ?? []), owner]);
  for (const parameter of queryParameters) {
    const flattened = formObjectParameters.some(
      ({ key, strategy }) => key === parameter.name && strategy === 'flatten',
    );
    if (flattened) {
      for (const property of new Set(
        getObjectProperties(parameter.schema, context).map(([name]) => name),
      )) {
        addOwner(property, `\`${parameter.name}.${property}\``);
      }
    } else {
      addOwner(parameter.name, `\`${parameter.name}\``);
    }
  }
  for (const [key, keyOwners] of owners) {
    if (keyOwners.length > 1) {
      logger.warn(
        `${operationName}: query key \`${key}\` is written by ${keyOwners.join(' and ')}, ` +
          `because flattened (\`form\` + \`explode: true\`) object properties become ` +
          `top-level query keys. The request will repeat \`${key}\`.`,
      );
    }
  }

  return formObjectParameters;
};

/**
 * The replacer argument of a generated `JSON.stringify` call, `''` without
 * `useBigInt`. `JSON.stringify` throws on a `bigint`, so it is sent as a JSON
 * number, which rounds values beyond `Number.MAX_SAFE_INTEGER`. A schema named
 * `Number` or `JSON` can shadow the global in a generated file, hence
 * `globalThis`.
 *
 * `keepDigits` sends every digit through `JSON.rawJSON`, and rounds only in a
 * runtime that lacks it. TypeScript's `JSON` type does not declare it either.
 */
export const getJsonReplacerArgument = (
  useBigInt: boolean | undefined,
  { keepDigits = false }: { keepDigits?: boolean } = {},
) => {
  if (!useBigInt) return '';
  const rounded = 'globalThis.Number(v)';
  return `, (_key, v: unknown) => typeof v === 'bigint' ? ${
    keepDigits
      ? `(globalThis.JSON as { rawJSON?: (text: string) => unknown }).rawJSON?.(v.toString()) ?? ${rounded}`
      : rounded
  } : v`;
};

/**
 * The generated expression for the query value of the `Date` `name`. `isDay` is
 * the generated condition for sending it as `YYYY-MM-DD`.
 */
export const getDateQueryValue = (name: string, isDay?: string) =>
  isDay
    ? `(${isDay} ? ${name}.toISOString().slice(0, 10) : ${name}.toISOString())`
    : `${name}.toISOString()`;

/**
 * The generated expression that turns the query value `name` into a string.
 * `String()` joins an array with commas, and with `hasDateArrays` the dates in
 * it are converted first. An invalid `Date` throws from `toISOString()`.
 */
export const getQueryValue = (
  name: string,
  {
    hasDates,
    hasDateArrays,
    isDay,
    arrayName = 'Array',
  }: {
    hasDates: boolean;
    hasDateArrays?: boolean;
    isDay?: string;
    /** See `getGlobalTypeNames`. */
    arrayName?: string;
  },
) =>
  [
    // First, because TypeScript rejects `instanceof` on what `Array.isArray`
    // leaves of a value that is always an array.
    hasDates || isDay
      ? `${name} instanceof Date ? ${getDateQueryValue(name, isDay)} : `
      : '',
    hasDateArrays
      ? `${arrayName}.isArray(${name}) ? ${name}.map((v: unknown) => v instanceof Date ? ${getDateQueryValue('v', isDay)} : v).join(',') : `
      : '',
    `String(${name})`,
  ].join('');

/**
 * The generated `forEach` branch that serializes the {@link getFormObjectParameters}
 * params, read from a `formObjectParameters` map of key to strategy. Shared by the
 * fetch and solid-start URL builders, and mirrored by the fetch shared runtime's
 * `serializeQuery`.
 *
 * Undefined properties are skipped, and an object with none left adds no key.
 * Array properties repeat the property key (`flatten`) or append their items
 * (`comma`), `Date` values use `toISOString()`, `null` is `'null'`, and nested
 * objects are JSON-encoded, see {@link getJsonReplacerArgument}.
 *
 * @param isDay The generated condition for sending the dates of the property
 * `subKey` as `YYYY-MM-DD`.
 * @param arrayName See `getGlobalTypeNames`.
 */
export const getFormObjectQueryImplementation = (
  useBigInt?: boolean,
  isDay?: string,
  arrayName = 'Array',
) =>
  `if (typeof value === 'object' && value !== null && !${arrayName}.isArray(value) && !(value instanceof Date) && formObjectParameters.has(key)) {
      const commaParts: string[] = [];
      Object.entries(value).forEach(([subKey, subValue]) => {
        const items = (${arrayName}.isArray(subValue) ? subValue : [subValue])
          .filter((v) => v !== undefined)
          .map((v: unknown) => v === null ? 'null' : v instanceof Date ? ${getDateQueryValue('v', isDay)} : typeof v === 'object' ? JSON.stringify(v${getJsonReplacerArgument(useBigInt)}) : String(v));
        if (formObjectParameters.get(key) === 'flatten') {
          items.forEach((item) => normalizedParams.append(subKey, item));
        } else if (items.length > 0) {
          commaParts.push(subKey, ...items);
        }
      });
      if (commaParts.length > 0) {
        normalizedParams.append(key, commaParts.join(','));
      }
      return;
    }
      `;

/**
 * The generated `dateOnlyProperties` map declaration, from a parameter to its
 * `format: date` properties, or `''` when there are none.
 */
export const getDateOnlyPropertiesDeclaration = (
  dateOnlyProperties: [parameter: string, properties: string[]][],
  indent: string,
) =>
  dateOnlyProperties.length > 0
    ? `${indent}const dateOnlyProperties = new Map<string, string[]>(${JSON.stringify(dateOnlyProperties)});\n`
    : '';

/** The generated `formObjectParameters` map declaration, or `''` when there are none. */
export const getFormObjectParametersDeclaration = (
  formObjectParameters: { key: string; strategy: FormObjectStrategy }[],
  indent: string,
) =>
  formObjectParameters.length > 0
    ? `${indent}const formObjectParameters = new Map<string, string>(${JSON.stringify(formObjectParameters.map(({ key, strategy }) => [key, strategy]))});\n`
    : '';
