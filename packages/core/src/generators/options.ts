import { getJsonReplacerArgument } from '../getters/query-param-serialization';
import {
  getSuccessResponseType,
  isStringNextToBodyless,
} from '../getters/res-req-types';
import {
  type GeneratorMutator,
  type GeneratorSchema,
  type GeneratorVerbOptions,
  type GetterBody,
  type GetterProps,
  type GetterQueryParam,
  type GetterResponse,
  type NormalizedOutputOptions,
  OutputClient,
  OutputHttpClient,
  type ParamsSerializerOptions,
  Verbs,
} from '../types';
import {
  getIsBodyVerb,
  isFormDataContentType,
  isFormUrlEncodedContentType,
  isJsonValueContentType,
  isObject,
  isString,
  jsStringLiteralEscape,
  logger,
  stringify,
} from '../utils';
import {
  getAxiosParamsMembers,
  getAxiosParamsProperty,
} from './date-query-params';

/**
 * Per-parameter Angular query-object serialization strategy, mirroring
 * {@link GetterQueryParam.objectQueryParams}. See issue #3705.
 */
export type AngularObjectParamStrategy = 'flatten' | 'comma' | 'deepObject';
type AngularArrayDelimiters = readonly (readonly [string, string])[];

const getRequiredNullCondition = (requiredNullableKeys: string[]) =>
  requiredNullableKeys.length > 0
    ? ` || (value === null && ${JSON.stringify(requiredNullableKeys)}.includes(key))`
    : '';

/**
 * Converts header parameters to what Angular's `HttpHeaders` accepts. `null`
 * and `undefined` have no header form, so those values and array items are left
 * out, and so is an array that has no items left. A `Date` is sent as ISO text.
 *
 * A `null` for a required nullable header is still sent as the text `null`:
 * the server expects the header, and OpenAPI does not say how to send `null`.
 */
export const getAngularHeadersExpression = (
  headersExpression: string,
  requiredNullableKeys: string[] = [],
  arrayName = 'Array',
) =>
  `Object.fromEntries(Object.entries(${headersExpression}).flatMap(([key, value]) => {
    const values = ([value] as unknown[]).flat().filter((item) => item != null${getRequiredNullCondition(requiredNullableKeys)}).map((item) => item instanceof Date ? item.toISOString() : String(item as string | number));
    return values.length > 0 ? [[key, ${arrayName}.isArray(value) ? values : String(values[0])]] : [];
  }))`;

/**
 * The header parameters for an Angular mutator, which converts the values
 * itself. Only `null` and `undefined` are left out, so what remains still has
 * the declared type: a `Date` stays a `Date`, an array stays even when it is
 * empty, and a required nullable header keeps its `null`.
 */
const getAngularMutatorHeadersExpression = (
  headersExpression: string,
  requiredNullableKeys: string[] = [],
  arrayName = 'Array',
) =>
  `Object.fromEntries(Object.entries(${headersExpression}).filter(([${requiredNullableKeys.length > 0 ? 'key' : ''}, value]) => value != null${getRequiredNullCondition(requiredNullableKeys)}).map(([key, value]) => [key, ${arrayName}.isArray(value) ? value.filter((item) => item != null) : value])) as NonNullable<typeof headers>`;

/**
 * Filters query params for Angular's HttpClient.
 *
 * Why: Angular's HttpParams / HttpClient `params` type does not accept `null` or
 * `undefined` values, and arrays must only contain string/number/boolean.
 * Orval models often include nullable query params, so we remove nullish values
 * (including nulls inside arrays) before passing params to HttpClient to avoid
 * runtime and type issues.
 *
 * Required-nullable params (spec `required: true` + `nullable: true`) are the
 * exception: dropping them silently would violate the OpenAPI contract. With
 * `preserveRequiredNullables`, a `null` value is preserved. Without it, `null`
 * is instead emitted as an empty string (`''`, wire form `?key=`) so the key
 * still reaches the request. See #3712.
 *
 * Returns an inline IIFE expression. For paths that benefit from a shared helper
 * (e.g. observe-mode branches), prefer getAngularFilteredParamsCallExpression +
 * getAngularFilteredParamsHelperBody instead.
 *
 * With `useBigInt`, a `bigint` is sent as its decimal digits.
 */
export const getAngularFilteredParamsExpression = (
  paramsExpression: string,
  requiredNullableParamKeys: string[] = [],
  preserveRequiredNullables = false,
  nonPrimitiveKeys: string[] = [],
  objectParamStrategies: Readonly<
    Record<string, AngularObjectParamStrategy>
  > = {},
  useBigInt = false,
  recordTypeName = 'Record',
  arrayDelimiters: AngularArrayDelimiters = [],
  arrayTypeName = 'Array',
): string => {
  const hasArrayDelimiters = arrayDelimiters.length > 0;
  const bigIntCheck = (name: string) =>
    useBigInt ? `typeof ${name} === 'bigint' || ` : '';
  // The values have the params' own types here. One without a `bigint` narrows
  // to `never`, which has no `toString`.
  const bigIntToString = (name: string) =>
    useBigInt
      ? `typeof ${name} === 'bigint' ? (${name} as unknown as bigint).toString() : `
      : '';
  const bigIntItems = useBigInt
    ? `.map((item) => ${bigIntToString('item')}item)`
    : '';
  const hasPassthrough = nonPrimitiveKeys.length > 0;
  const hasObjectStrategies = Object.keys(objectParamStrategies).length > 0;
  const filteredParamValueType = hasPassthrough
    ? 'unknown'
    : `string | number | boolean${preserveRequiredNullables ? ' | null' : ''} | ${arrayTypeName}<string | number | boolean>`;
  const passthroughBranch = hasPassthrough
    ? `    if (passthroughKeys.has(key)) {
      if (value !== undefined) {
        filteredParams[key] = value;
      }
      continue;
    }
`
    : '';

  const objectStrategyBranch = hasObjectStrategies
    ? `    if (
      value != null &&
      typeof value === 'object' &&
      !${arrayTypeName}.isArray(value) &&
      Object.prototype.hasOwnProperty.call(objectParamStrategies, key)
    ) {
      const objectStrategy = objectParamStrategies[key];
      const entries = Object.entries(value as ${recordTypeName}<string, unknown>);
      if (objectStrategy === 'comma') {
        const commaParts: string[] = [];
        for (const [prop, propValue] of entries) {
          if (${arrayTypeName}.isArray(propValue)) {
            const filteredItems = propValue.filter(
              (item) =>
                item != null &&
                (${bigIntCheck('item')}typeof item === 'string' ||
                  typeof item === 'number' ||
                  typeof item === 'boolean'),
            ) as ${arrayTypeName}<string | number | boolean>;
            if (filteredItems.length) {
              commaParts.push(prop, ...filteredItems.map(String));
            }
          } else if (
            propValue != null &&
            (${bigIntCheck('propValue')}typeof propValue === 'string' ||
              typeof propValue === 'number' ||
              typeof propValue === 'boolean')
          ) {
            commaParts.push(prop, String(propValue));
          } else if (
            propValue instanceof Date &&
            !Number.isNaN(propValue.getTime())
          ) {
            commaParts.push(prop, propValue.toISOString());
          }
        }
        if (commaParts.length) {
          filteredParams[key] = commaParts.join(',');
        }
      } else {
        for (const [prop, propValue] of entries) {
          const targetKey =
            objectStrategy === 'deepObject' ? key + '[' + prop + ']' : prop;
          if (${arrayTypeName}.isArray(propValue)) {
            const filteredProp = propValue.filter(
              (item) =>
                item != null &&
                (${bigIntCheck('item')}typeof item === 'string' ||
                  typeof item === 'number' ||
                  typeof item === 'boolean'),
            )${bigIntItems} as ${arrayTypeName}<string | number | boolean>;
            if (filteredProp.length) {
              filteredParams[targetKey] = filteredProp;
            }
          } else if (
            propValue != null &&
            (${bigIntCheck('propValue')}typeof propValue === 'string' ||
              typeof propValue === 'number' ||
              typeof propValue === 'boolean')
          ) {
            filteredParams[targetKey] = ${bigIntToString('propValue')}propValue;
          } else if (
            propValue instanceof Date &&
            !Number.isNaN(propValue.getTime())
          ) {
            filteredParams[targetKey] = propValue.toISOString();
          }
        }
      }
      continue;
    }
`
    : '';

  // With preserveRequiredNullables the literal `null` is preserved; without
  // it, `null` becomes an empty string so the required key still reaches the
  // wire as `?key=` instead of being silently dropped (#3712). The Set
  // declaration is only emitted when the branch that reads it is emitted,
  // otherwise TypeScript reports TS6133 (see #3593).
  const emitRequiredNullableBranch =
    preserveRequiredNullables || requiredNullableParamKeys.length > 0;
  const preserveNullableBranch = emitRequiredNullableBranch
    ? `    } else if (value === null && requiredNullableParamKeys.has(key)) {
      filteredParams[key] = ${preserveRequiredNullables ? 'null' : "''"};
`
    : '';
  const requiredNullableParamKeysBranch = emitRequiredNullableBranch
    ? `const requiredNullableParamKeys = new Set<string>(${JSON.stringify(requiredNullableParamKeys)});`
    : '';

  const scalarBranch = `    } else if (
      (value as unknown) instanceof Date &&
      !Number.isNaN((value as unknown as Date).getTime())
    ) {
      // useDates produces Date query params; serialize to ISO so they reach
      // the wire instead of being dropped by the primitive check below.
      filteredParams[key] = (value as unknown as Date).toISOString();
    } else if (
      value != null &&
      (${bigIntCheck('value')}typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean')
    ) {
      filteredParams[key] = ${bigIntToString('value')}value;
    }
`;
  const passthroughDecl = hasPassthrough
    ? `  const passthroughKeys = new Set<string>(${JSON.stringify(nonPrimitiveKeys)});\n`
    : '';
  const objectStrategiesDecl = hasObjectStrategies
    ? `  const objectParamStrategies: Readonly<${recordTypeName}<string, 'flatten' | 'comma' | 'deepObject'>> = ${JSON.stringify(objectParamStrategies)};\n`
    : '';

  const arrayDelimitersDecl = hasArrayDelimiters
    ? `  const arrayDelimiters = new Map<string, string>(${JSON.stringify(arrayDelimiters)});\n`
    : '';

  return `(() => {
${arrayDelimitersDecl}${passthroughDecl}${objectStrategiesDecl}  ${requiredNullableParamKeysBranch}
  const filteredParams: ${recordTypeName}<string, ${filteredParamValueType}> = {};
  for (const [key, value] of Object.entries(${paramsExpression})) {
${passthroughBranch}${objectStrategyBranch}    if (${arrayTypeName}.isArray(value)) {
      const filtered = value
        .filter(
          (item) =>
            item != null &&
            (${bigIntCheck('item')}typeof item === 'string' ||
              typeof item === 'number' ||
              typeof item === 'boolean' ||
              ((item as unknown) instanceof Date &&
                !Number.isNaN((item as unknown as Date).getTime()))),
        )
        .map((item) =>
          (item as unknown) instanceof Date
            ? (item as unknown as Date).toISOString()
            : ${bigIntToString('item')}item,
        ) as ${arrayTypeName}<string | number | boolean>;
      if (filtered.length) {
        filteredParams[key] = ${
          hasArrayDelimiters
            ? `arrayDelimiters.has(key) ? filtered.join(arrayDelimiters.get(key)) : filtered`
            : 'filtered'
        };
      }
${preserveNullableBranch}${scalarBranch}  }
  return filteredParams;
})()`;
};

/**
 * Returns the body of a standalone `filterParams` helper function
 * to be emitted once in the generated file header, replacing the
 * inline IIFE that was previously duplicated in every method.
 *
 * Pass `{ hasObjectParams: true }` only when at least one operation in the
 * file actually needs the object-serialization overload (issue #3705) —
 * with the flag omitted/false this returns the exact same string as before
 * that feature existed, so files without object query params see zero
 * helper churn.
 *
 * Required-nullable handling: a query param that the spec marks both
 * `required` and `nullable` must still reach the wire when its runtime
 * value is `null`, or the request violates the OpenAPI contract. With
 * `preserveRequiredNullables`, the literal `null` is preserved. Without it,
 * `null` is instead emitted as an empty string (`''`, wire form `?key=`) so
 * the key is not silently dropped. See #3712.
 *
 * With `useBigInt`, a `bigint` is sent as its decimal digits.
 */
export const getAngularFilteredParamsHelperBody = ({
  hasObjectParams = false,
  hasArrayDelimiters = false,
  useBigInt = false,
  name = 'filterParams',
}: {
  hasObjectParams?: boolean;
  hasArrayDelimiters?: boolean;
  useBigInt?: boolean;
  name?: string;
} = {}): string => {
  const arrayDelimiterOverload = hasArrayDelimiters
    ? `function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: false,
  passthroughKeys: ReadonlySet<string> | undefined,
  objectParamStrategies: Readonly<Record<string, 'flatten' | 'comma' | 'deepObject'>> | undefined,
  arrayDelimiters: ReadonlyArray<readonly [string, string]>,
): Record<string, AngularHttpParamValue>;
`
    : '';
  const arrayDelimiterParam = hasArrayDelimiters
    ? '  arrayDelimiters: ReadonlyArray<readonly [string, string]> = [],\n'
    : '';
  const filteredArrayValue = hasArrayDelimiters
    ? `const delimiter = arrayDelimiters.find(([name]) => name === key)?.[1];
        filteredParams[key] =
          delimiter === undefined ? filtered : filtered.join(delimiter);`
    : 'filteredParams[key] = filtered;';
  const bigIntCheck = (name: string) =>
    useBigInt ? `typeof ${name} === 'bigint' || ` : '';
  const bigIntToString = (name: string) =>
    useBigInt ? `typeof ${name} === 'bigint' ? ${name}.toString() : ` : '';
  if (!hasObjectParams) {
    return `type AngularHttpParamValue = string | number | boolean | Array<string | number | boolean>;
type AngularHttpParamValueWithNullable = AngularHttpParamValue | null;

function ${name}(
  params: object,
  requiredNullableKeys?: ReadonlySet<string>,
  preserveRequiredNullables?: false,
  passthroughKeys?: undefined,
): Record<string, AngularHttpParamValue>;
function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: true,
  passthroughKeys?: undefined,
): Record<string, AngularHttpParamValueWithNullable>;
function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: boolean | undefined,
  passthroughKeys: ReadonlySet<string>,
): Record<string, unknown>;
${arrayDelimiterOverload}function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> = new Set(),
  preserveRequiredNullables = false,
  passthroughKeys: ReadonlySet<string> = new Set(),
${hasArrayDelimiters ? '  _objectParamStrategies?: unknown,\n' : ''}${arrayDelimiterParam}): Record<string, unknown> {
  const filteredParams: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (passthroughKeys.has(key)) {
      if (value !== undefined) {
        filteredParams[key] = value;
      }
      continue;
    }
    if (Array.isArray(value)) {
      const filtered = value
        .filter(
          (item) =>
            item != null &&
            (${bigIntCheck('item')}typeof item === 'string' ||
              typeof item === 'number' ||
              typeof item === 'boolean' ||
              (item instanceof Date && !Number.isNaN(item.getTime()))),
        )
        .map((item) =>
          item instanceof Date ? item.toISOString() : ${bigIntToString('item')}item,
        ) as Array<string | number | boolean>;
      if (filtered.length) {
        ${filteredArrayValue}
      }
    } else if (value === null && requiredNullableKeys.has(key)) {
      // With a paramsSerializer (preserveRequiredNullables) the literal null
      // is passed through for it to consume; without one, emit an empty
      // string so the required key still reaches the wire as \`?key=\`
      // instead of being silently dropped.
      filteredParams[key] = preserveRequiredNullables ? null : '';
    } else if (value instanceof Date && !Number.isNaN(value.getTime())) {
      // useDates produces Date query params; serialize to ISO so they reach
      // the wire instead of being dropped by the primitive check below.
      filteredParams[key] = value.toISOString();
    } else if (
      value != null &&
      (${bigIntCheck('value')}typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean')
    ) {
      filteredParams[key] = ${bigIntToString('value')}value;
    }
  }
  return filteredParams;
}`;
  }

  return `type AngularHttpParamValue = string | number | boolean | Array<string | number | boolean>;
type AngularHttpParamValueWithNullable = AngularHttpParamValue | null;
type AngularObjectParamStrategy = 'flatten' | 'comma' | 'deepObject';

function ${name}(
  params: object,
  requiredNullableKeys?: ReadonlySet<string>,
  preserveRequiredNullables?: false,
  passthroughKeys?: undefined,
): Record<string, AngularHttpParamValue>;
function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: true,
  passthroughKeys?: undefined,
): Record<string, AngularHttpParamValueWithNullable>;
function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: boolean | undefined,
  passthroughKeys: ReadonlySet<string>,
): Record<string, unknown>;
function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> | undefined,
  preserveRequiredNullables: boolean | undefined,
  passthroughKeys: ReadonlySet<string> | undefined,
  objectParamStrategies: Readonly<Record<string, AngularObjectParamStrategy>>,
): Record<string, AngularHttpParamValue>;
${arrayDelimiterOverload}function ${name}(
  params: object,
  requiredNullableKeys: ReadonlySet<string> = new Set(),
  preserveRequiredNullables = false,
  passthroughKeys: ReadonlySet<string> = new Set(),
  objectParamStrategies: Readonly<Record<string, AngularObjectParamStrategy>> = {},
${arrayDelimiterParam}): Record<string, unknown> {
  const filteredParams: Record<string, unknown> = {};
  const filterPrimitiveArray = (
    value: unknown[],
  ): Array<string | number | boolean> =>
    value
      .filter(
        (item) =>
          item != null &&
          (${bigIntCheck('item')}typeof item === 'string' ||
            typeof item === 'number' ||
            typeof item === 'boolean' ||
            (item instanceof Date && !Number.isNaN(item.getTime()))),
      )
      .map((item) => (item instanceof Date ? item.toISOString() : ${bigIntToString('item')}item)) as Array<
      string | number | boolean
    >;
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (passthroughKeys.has(key)) {
      if (value !== undefined) {
        filteredParams[key] = value;
      }
      continue;
    }
    if (
      value != null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.prototype.hasOwnProperty.call(objectParamStrategies, key)
    ) {
      const objectStrategy = objectParamStrategies[key];
      const entries = Object.entries(value as Record<string, unknown>);
      if (objectStrategy === 'comma') {
        const commaParts: string[] = [];
        for (const [prop, propValue] of entries) {
          if (Array.isArray(propValue)) {
            const filteredItems = filterPrimitiveArray(propValue);
            if (filteredItems.length) {
              commaParts.push(prop, ...filteredItems.map(String));
            }
          } else if (
            propValue != null &&
            (${bigIntCheck('propValue')}typeof propValue === 'string' ||
              typeof propValue === 'number' ||
              typeof propValue === 'boolean')
          ) {
            commaParts.push(prop, String(propValue));
          } else if (
            propValue instanceof Date &&
            !Number.isNaN(propValue.getTime())
          ) {
            commaParts.push(prop, propValue.toISOString());
          }
        }
        if (commaParts.length) {
          filteredParams[key] = commaParts.join(',');
        }
      } else {
        for (const [prop, propValue] of entries) {
          const targetKey =
            objectStrategy === 'deepObject' ? key + '[' + prop + ']' : prop;
          if (Array.isArray(propValue)) {
            const filteredProp = filterPrimitiveArray(propValue);
            if (filteredProp.length) {
              filteredParams[targetKey] = filteredProp;
            }
          } else if (
            propValue != null &&
            (${bigIntCheck('propValue')}typeof propValue === 'string' ||
              typeof propValue === 'number' ||
              typeof propValue === 'boolean')
          ) {
            filteredParams[targetKey] = ${bigIntToString('propValue')}propValue;
          } else if (
            propValue instanceof Date &&
            !Number.isNaN(propValue.getTime())
          ) {
            filteredParams[targetKey] = propValue.toISOString();
          }
        }
      }
      continue;
    }
    if (Array.isArray(value)) {
      const filtered = filterPrimitiveArray(value);
      if (filtered.length) {
        ${filteredArrayValue}
      }
    } else if (value === null && requiredNullableKeys.has(key)) {
      // With a paramsSerializer (preserveRequiredNullables) the literal null
      // is passed through for it to consume; without one, emit an empty
      // string so the required key still reaches the wire as \`?key=\`
      // instead of being silently dropped.
      filteredParams[key] = preserveRequiredNullables ? null : '';
    } else if (value instanceof Date && !Number.isNaN(value.getTime())) {
      // useDates produces Date query params; serialize to ISO so they reach
      // the wire instead of being dropped by the primitive check below.
      filteredParams[key] = value.toISOString();
    } else if (
      value != null &&
      (${bigIntCheck('value')}typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean')
    ) {
      filteredParams[key] = ${bigIntToString('value')}value;
    }
  }
  return filteredParams;
}`;
};

/**
 * Returns a call expression to the `filterParams` helper function.
 */
export const getAngularFilteredParamsCallExpression = (
  paramsExpression: string,
  requiredNullableParamKeys: string[] = [],
  preserveRequiredNullables = false,
  nonPrimitiveKeys: string[] = [],
  objectParamStrategies: Readonly<
    Record<string, AngularObjectParamStrategy>
  > = {},
  helperName = 'filterParams',
  arrayDelimiters: AngularArrayDelimiters = [],
): string => {
  const baseArgs = `${paramsExpression}, new Set<string>(${JSON.stringify(requiredNullableParamKeys)})`;
  const hasObjectStrategies = Object.keys(objectParamStrategies).length > 0;
  if (arrayDelimiters.length > 0) {
    const passthrough =
      nonPrimitiveKeys.length > 0
        ? `new Set<string>(${JSON.stringify(nonPrimitiveKeys)})`
        : 'undefined';
    const objects = hasObjectStrategies
      ? `${JSON.stringify(objectParamStrategies)} as const`
      : 'undefined';
    return `${helperName}(${baseArgs}, ${preserveRequiredNullables}, ${passthrough}, ${objects}, ${JSON.stringify(arrayDelimiters)})`;
  }
  if (hasObjectStrategies) {
    return `${helperName}(${baseArgs}, ${preserveRequiredNullables}, new Set<string>(${JSON.stringify(nonPrimitiveKeys)}), ${JSON.stringify(objectParamStrategies)} as const)`;
  }
  if (nonPrimitiveKeys.length > 0) {
    return `${helperName}(${baseArgs}, ${preserveRequiredNullables}, new Set<string>(${JSON.stringify(nonPrimitiveKeys)}))`;
  }
  return `${helperName}(${baseArgs}${preserveRequiredNullables ? ', true' : ''})`;
};

/**
 * Returns the filter call/IIFE used to massage query params before passing
 * them to Angular's HttpParams. When the user supplied a `paramsFilter`
 * mutator, the built-in `filterParams` is bypassed entirely and the user's
 * function is called with the raw params — they own nullish-stripping and
 * any object/array handling.
 *
 * Otherwise `preserveRequiredNullables` says that a `paramsSerializer`
 * receives the result. It gets every value but `undefined` and a `null` that
 * is not required-nullable, and `nonPrimitiveKeys`, `objectParamStrategies`
 * and `useSharedHelper` are ignored.
 *
 * Without either, the built-in filter is used (the shared helper or an inline
 * IIFE). Callers should only pass `nonPrimitiveKeys` when a custom consumer
 * can handle raw object/array values.
 */
export const buildAngularParamsFilterExpression = ({
  paramsExpression,
  requiredNullableParamKeys = [],
  preserveRequiredNullables = false,
  nonPrimitiveKeys = [],
  objectParamStrategies = {},
  paramsFilter,
  useSharedHelper,
  arrayDelimiters = [],
  useBigInt,
  recordTypeName,
  arrayTypeName,
  filterParamsName = 'filterParams',
}: {
  paramsExpression: string;
  requiredNullableParamKeys?: string[];
  preserveRequiredNullables?: boolean;
  nonPrimitiveKeys?: string[];
  objectParamStrategies?: Readonly<Record<string, AngularObjectParamStrategy>>;
  paramsFilter?: GeneratorMutator;
  useSharedHelper: boolean;
  arrayDelimiters?: AngularArrayDelimiters;
  /** For the inline filter. The shared helper is emitted once per file. */
  useBigInt?: boolean;
  /** For the inline filter, see `getGlobalTypeNames`. */
  recordTypeName?: string;
  /** For the inline filter, see `getGlobalTypeNames`. */
  arrayTypeName?: string;
  /** Local name of the shared Angular `filterParams` helper. */
  filterParamsName?: string;
}): string => {
  if (paramsFilter) {
    return `${paramsFilter.localAlias ?? paramsFilter.name}(${paramsExpression})`;
  }
  if (preserveRequiredNullables) {
    const keepsNull = getRequiredNullCondition(requiredNullableParamKeys);
    return `Object.fromEntries(Object.entries(${paramsExpression}).filter(([${keepsNull ? 'key' : ''}, value]) => value != null${keepsNull}))`;
  }
  if (useSharedHelper) {
    return getAngularFilteredParamsCallExpression(
      paramsExpression,
      requiredNullableParamKeys,
      preserveRequiredNullables,
      nonPrimitiveKeys,
      objectParamStrategies,
      filterParamsName,
      arrayDelimiters,
    );
  }
  return getAngularFilteredParamsExpression(
    paramsExpression,
    requiredNullableParamKeys,
    preserveRequiredNullables,
    nonPrimitiveKeys,
    objectParamStrategies,
    useBigInt,
    recordTypeName,
    arrayDelimiters,
    arrayTypeName,
  );
};

/**
 * Computes the gated object-serialization strategy map for a single
 * operation's query params (issue #3705).
 *
 * Strategies are suppressed — returning `{}`, restoring the pre-#3705
 * dropping behavior — whenever:
 * - a `paramsFilter` mutator is configured (it bypasses the built-in filter
 *   entirely and owns raw object/array handling itself), or
 * - a `paramsSerializer` mutator is configured (it receives the raw object
 *   without the built-in filter), or
 * - `override.angular.queryObjectSerialization` is `'legacy'`.
 */
export const getAngularObjectParamStrategies = ({
  queryParams,
  paramsSerializer,
  paramsFilter,
  queryObjectSerialization,
}: {
  queryParams?: GetterQueryParam;
  paramsSerializer?: GeneratorMutator;
  paramsFilter?: GeneratorMutator;
  queryObjectSerialization: 'spec' | 'legacy';
}): Readonly<Record<string, AngularObjectParamStrategy>> => {
  if (
    paramsFilter ||
    paramsSerializer ||
    queryObjectSerialization === 'legacy' ||
    !queryParams?.objectQueryParams?.length
  ) {
    return {};
  }
  return Object.fromEntries(
    queryParams.objectQueryParams.map(({ key, strategy }) => [key, strategy]),
  );
};

/**
 * Delimiters for Angular array query params. Custom filters and serializers
 * keep receiving the arrays as before.
 */
export const getAngularArrayQueryParamDelimiters = ({
  queryParams,
  paramsSerializer,
  paramsFilter,
}: {
  queryParams?: GetterQueryParam;
  paramsSerializer?: GeneratorMutator;
  paramsFilter?: GeneratorMutator;
}): AngularArrayDelimiters =>
  paramsSerializer || paramsFilter
    ? []
    : (queryParams?.arrayQueryParamDelimiters ?? []);

/** Whether a generated file's shared filter needs array delimiter support. */
export const hasAngularArrayQueryParamDelimiters = (
  verbOption: GeneratorVerbOptions,
): boolean =>
  !verbOption.mutator &&
  getAngularArrayQueryParamDelimiters(verbOption).length > 0;

/**
 * Wraps a query params expression so the objects and arrays of parameters
 * declared with `content` are sent as JSON, which `filterParams` then passes on
 * as strings. Strings are kept, since they can already be JSON.
 *
 * Wrap the operation's own params only: `options.params` values are sent as
 * they are. Returns the expression unchanged in the cases
 * {@link getAngularObjectParamStrategies} returns no strategies for.
 */
export const getAngularJsonParamsExpression = ({
  paramsExpression,
  queryParams,
  paramsSerializer,
  paramsFilter,
  queryObjectSerialization,
  useBigInt,
}: {
  paramsExpression: string;
  queryParams?: GetterQueryParam;
  paramsSerializer?: GeneratorMutator;
  paramsFilter?: GeneratorMutator;
  queryObjectSerialization: 'spec' | 'legacy';
  useBigInt?: boolean;
}): string => {
  if (
    paramsFilter ||
    paramsSerializer ||
    queryObjectSerialization === 'legacy' ||
    !queryParams?.jsonKeys?.length
  ) {
    return paramsExpression;
  }
  const jsonKeys = queryParams.jsonKeys
    .map((key) => `'${jsStringLiteralEscape(key)}'`)
    .join(', ');
  return `Object.fromEntries(Object.entries({ ...${paramsExpression} }).map(([key, value]) => [key, typeof value === 'object' && [${jsonKeys}].includes(key) ? ${useBigInt ? 'globalThis.' : ''}JSON.stringify(value${getJsonReplacerArgument(useBigInt, { keepDigits: true })}) : value]))`;
};

/** A JSON body that the generated Angular code serializes itself. */
export interface AngularJsonBody {
  /** The expression that gives the JSON text. */
  implementation: string;
  contentType: string;
  /** The body as the caller passes it, when the caller can leave it out. */
  optionalSource?: string;
}

/**
 * The JSON body of an Angular request with `useBigInt`, `undefined` for any
 * other body. `HttpClient` calls `JSON.stringify` without a replacer, which
 * throws on a `bigint`. It also labels a string body `text/plain`, so the
 * request needs {@link getAngularContentTypeMember} in its headers.
 */
export const getAngularJsonBody = ({
  body,
  source = body.implementation,
  implementation = source,
  isOptional = body.isOptional,
  useBigInt,
}: {
  body: GetterBody;
  /** The expression that reads the body the caller passed. */
  source?: string;
  /** The expression for the value to send, such as a converted `source`. */
  implementation?: string;
  isOptional?: boolean;
  useBigInt: boolean | undefined;
}): AngularJsonBody | undefined =>
  useBigInt &&
  body.definition &&
  !body.isBlob &&
  isJsonValueContentType(body.contentType)
    ? {
        implementation: `globalThis.JSON.stringify(${implementation}${getJsonReplacerArgument(useBigInt, { keepDigits: true })})`,
        contentType: body.contentType,
        ...(isOptional && { optionalSource: source }),
      }
    : undefined;

/**
 * The `Content-Type` member of a headers literal. It goes before the header
 * parameters and takes the spelling of one that is a `Content-Type`, which then
 * replaces it. A request without a body gets no `Content-Type`.
 */
export const getAngularContentTypeMember = (
  { contentType, optionalSource }: Omit<AngularJsonBody, 'implementation'>,
  headerNames: readonly string[] = [],
): string => {
  const name =
    headerNames.find((header) => header.toLowerCase() === 'content-type') ??
    'Content-Type';
  const member = `'${name}': '${jsStringLiteralEscape(contentType)}'`;
  return optionalSource
    ? `...(${optionalSource} === undefined ? {} : { ${member} })`
    : member;
};

/**
 * The caller's headers as an `HttpHeaders`, with the `declaredHeaders`, the
 * `staticHeaders` and then the `Content-Type` that they lack. `HttpHeaders`
 * ignores the case of a name. In a plain object, a `Content-Type` in another
 * case would be a second key, and the caller's value could come before the one
 * it has to replace.
 */
export const getAngularHttpHeadersExpression = ({
  jsonBody,
  declaredHeaders,
  staticHeaders,
  callerHeaders = 'options?.headers',
  hasOptions = true,
  recordTypeName = 'Record',
  arrayTypeName = 'Array',
}: {
  jsonBody?: Omit<AngularJsonBody, 'implementation'>;
  declaredHeaders?: string;
  /** The headers of `override.requestOptions`. The caller's replace them all. */
  staticHeaders?: string;
  /** The caller's headers when they are not an `HttpHeaders`. */
  callerHeaders?: string;
  /** Whether the method has an `options` parameter. */
  hasOptions?: boolean;
  /** See `getGlobalTypeNames`. */
  recordTypeName?: string;
  /** See `getGlobalTypeNames`. */
  arrayTypeName?: string;
}): string => {
  const defaults = [
    declaredHeaders,
    staticHeaders && `{ ...(options?.headers ? {} : ${staticHeaders}) }`,
    jsonBody && `{ ${getAngularContentTypeMember(jsonBody)} }`,
  ].filter((values) => values !== undefined);
  const base = hasOptions
    ? `options?.headers instanceof HttpHeaders ? options.headers : new HttpHeaders(${callerHeaders})`
    : 'new HttpHeaders()';
  if (defaults.length === 0) return `(${base})`;

  const valueType =
    declaredHeaders || staticHeaders ? 'string | string[]' : 'string';
  let entries = `Object.entries<${valueType}>(${defaults[0]})`;
  if (defaults.length > 1) {
    // In an array literal, TypeScript gives each object the keys of the others
    // as `undefined`, which `Object.entries` rejects. `Array.of` checks each
    // object by itself. A cast would let a static `null` or number through.
    entries = staticHeaders
      ? `${arrayTypeName}.of<${recordTypeName}<string, ${valueType}>>(${defaults.join(', ')}).flatMap(Object.entries)`
      : `[${defaults.join(', ')}].flatMap((values) => Object.entries<${valueType}>(values))`;
  }
  return `${entries}.reduce((merged, [key, value]) => (merged.has(key) ? merged : merged.set(key, value)), ${base})`;
};

/**
 * The header parameters as members of a headers literal. Axios does not send a
 * header with the value `false`, so booleans become strings. So do dates, which
 * Axios sends in the local format of the machine.
 */
const getAxiosHeaderMembers = (
  booleanKeys: string[] = [],
  dateHeaderMembers: string[] = [],
): string =>
  [
    '...headers',
    ...booleanKeys.map((name) => {
      const key = `'${jsStringLiteralEscape(name)}'`;
      return `...(typeof headers?.[${key}] === 'boolean' ? { ${key}: headers[${key}] ? 'true' : 'false' } : {})`;
    }),
    ...dateHeaderMembers,
  ].join(', ');

interface GenerateFormDataAndUrlEncodedFunctionOptions {
  body: GetterBody;
  formData?: GeneratorMutator;
  formUrlEncoded?: GeneratorMutator;
  isFormData: boolean;
  isFormUrlEncoded: boolean;
}

export function generateBodyOptions(
  body: GetterBody,
  isFormData: boolean,
  isFormUrlEncoded: boolean,
): string | undefined {
  if (isFormData && body.formData) {
    return 'formData';
  }

  if (isFormUrlEncoded && body.formUrlEncoded) {
    return 'formUrlEncoded';
  }

  if (body.implementation) {
    return body.implementation;
  }

  return undefined;
}

/**
 * What an Angular method with several response media types sets per `accept`.
 * Both go last, so neither the static options nor the caller's replace them.
 */
interface AngularDispatch {
  responseType: 'json' | 'text' | 'blob';
  /** The variable that holds all headers, also those of `headers`. */
  headersRef: string;
}

interface GenerateAxiosOptions {
  bodyOptionKey?: 'body' | 'data';
  /** The options are a whole `request()` config, with `method` and `url`. */
  isRequestConfig?: boolean;
  response: GetterResponse;
  isExactOptionalPropertyTypes: boolean;
  angularObserve?: 'body' | 'events' | 'response';
  angularParamsRef?: string;
  requiredNullableQueryParamKeys?: string[];
  objectQueryParamStrategies?: Readonly<
    Record<string, AngularObjectParamStrategy>
  >;
  arrayQueryParamDelimiters?: AngularArrayDelimiters;
  queryParams?: GeneratorSchema;
  dateOnlyParams?: GetterQueryParam['dateOnlyParams'];
  headers?: GeneratorSchema;
  requiredNullableHeaderKeys?: string[];
  booleanHeaderKeys?: string[];
  dateHeaderMembers?: string[];
  /** Request body media type to send as `Content-Type`. */
  contentType?: string;
  /** Whether to send `contentType`, for one that not every body gets. */
  contentTypeCondition?: string;
  /** The `Content-Type` key, in the spelling of a header parameter. */
  contentTypeName?: string;
  /** The body, when the generated Angular code serializes it. */
  angularJsonBody?: AngularJsonBody;
  angularDispatch?: AngularDispatch;
  requestOptions?: object | boolean;
  lockedRequestOptions?: Record<string, unknown>;
  hasSignal: boolean;
  hasSignalParam?: boolean;
  isAngular: boolean;
  paramsSerializer?: GeneratorMutator;
  paramsSerializerOptions?: ParamsSerializerOptions;
  paramsFilter?: GeneratorMutator;
  /** See `getGlobalTypeNames`. */
  recordTypeName?: string;
  /** See `getGlobalTypeNames`. */
  arrayTypeName?: string;
  /** Local name of the shared Angular `filterParams` helper. */
  filterParamsName?: string;
}

interface GenerateAxiosUrlOptions {
  functionName: string;
  propsImplementation: string;
  route: string;
  axiosRef: string;
  hasQueryParams: boolean;
  dateOnlyParams?: GetterQueryParam['dateOnlyParams'];
  beforeReturn?: string;
  paramsSerializer?: string;
  paramsSerializerOptions?: ParamsSerializerOptions;
}

/**
 * Generates an Axios URL helper without applying runtime request options.
 *
 * Axios owns query-string serialization, so getUri is used to keep the helper
 * aligned with the request's paramsSerializer and Axios defaults. A derived
 * instance clears default params while retaining the configured serializer;
 * an empty baseURL keeps the helper's result at the generated OpenAPI route
 * instead of turning it into the final transport URL for a configured Axios
 * instance.
 */
export function generateAxiosUrl({
  functionName,
  propsImplementation,
  route,
  axiosRef,
  hasQueryParams,
  dateOnlyParams,
  beforeReturn,
  paramsSerializer,
  paramsSerializerOptions,
}: GenerateAxiosUrlOptions) {
  const serializer = paramsSerializer
    ? `paramsSerializer: ${paramsSerializer},`
    : paramsSerializerOptions?.qs
      ? `paramsSerializer: (params) => qs.stringify(params, ${JSON.stringify(paramsSerializerOptions.qs)}),`
      : '';

  return `export const ${functionName} = (${propsImplementation}) => {
    ${beforeReturn ?? ''}
  return ${axiosRef}.create({
    baseURL: '',
    params: null,
  }).getUri({
    url: \`${route}\`,
    baseURL: '',
    ${hasQueryParams ? `${getAxiosParamsProperty(dateOnlyParams)},` : ''}
    ${serializer}
  });
}
`;
}

export function generateAxiosOptions({
  bodyOptionKey,
  isRequestConfig,
  response,
  isExactOptionalPropertyTypes,
  angularObserve,
  angularParamsRef,
  requiredNullableQueryParamKeys,
  objectQueryParamStrategies,
  arrayQueryParamDelimiters,
  queryParams,
  dateOnlyParams,
  headers,
  requiredNullableHeaderKeys,
  booleanHeaderKeys,
  dateHeaderMembers,
  contentType,
  contentTypeCondition,
  contentTypeName = 'Content-Type',
  angularJsonBody,
  angularDispatch,
  requestOptions,
  lockedRequestOptions,
  hasSignal,
  hasSignalParam = false,
  isAngular,
  paramsSerializer,
  paramsSerializerOptions,
  paramsFilter,
  recordTypeName,
  arrayTypeName,
  filterParamsName,
}: GenerateAxiosOptions) {
  const isRequestOptions = requestOptions !== false;
  // Object-serialization strategies (issue #3705) are only meaningful when
  // there's no downstream `paramsSerializer` to hand the raw object to — a
  // configured serializer always wins and receives the untouched value
  // instead.
  const angularObjectParamStrategies = paramsSerializer
    ? {}
    : (objectQueryParamStrategies ?? {});
  // Use querySignal if API has a param named "signal" to avoid conflict
  const signalVar = hasSignalParam ? 'querySignal' : 'signal';
  const signalProp = hasSignalParam ? `signal: ${signalVar}` : 'signal';

  const contentTypeMember = contentType
    ? `'${contentTypeName}': '${jsStringLiteralEscape(contentType)}'`
    : '';
  const contentTypeHeader = contentTypeCondition
    ? `...(${contentTypeCondition} ? { ${contentTypeMember} } : {})`
    : contentTypeMember;

  const headerMembers = getAxiosHeaderMembers(
    booleanHeaderKeys,
    dateHeaderMembers,
  );

  const lockedSplit = splitLockedRequestOptions(lockedRequestOptions);
  const lockedHeaders = lockedSplit.headers;
  const locked = generateLockedRequestOptions(lockedRequestOptions);

  const generatedKeys = new Set(
    [
      bodyOptionKey,
      isAngular && angularObserve ? 'observe' : undefined,
      queryParams ? 'params' : undefined,
      ...(isRequestConfig ? ['method', 'url'] : []),
      ...(angularDispatch ? ['headers', 'responseType'] : []),
    ].filter((key): key is string => key !== undefined),
  );

  const hasStaticOptions =
    isObject(requestOptions) &&
    Object.keys(requestOptions).some((key) => !generatedKeys.has(key));

  const isStringResponse =
    response.definition.success === 'string' ||
    isStringNextToBodyless(response) ||
    // Angular fails when it parses text as JSON. Axios then returns the text,
    // but turns the text `123` into a number. `responseType: 'text'` also stops
    // axios from parsing JSON errors, so it needs a response without those.
    (!!(isAngular ? response.hasOnlyRawText : response.hasNoParsedBody) &&
      getSuccessResponseType(response) === 'text');

  if (
    !hasStaticOptions &&
    !locked &&
    !lockedHeaders &&
    !queryParams &&
    !headers &&
    !contentType &&
    !angularJsonBody &&
    !angularDispatch &&
    !response.isBlob &&
    !isStringResponse
  ) {
    if (isRequestOptions) {
      return isAngular
        ? angularObserve
          ? `{
        ...(options as Omit<NonNullable<typeof options>, 'observe'>),
        observe: '${angularObserve}',
      }`
          : "(options as Omit<NonNullable<typeof options>, 'observe'>)"
        : 'options';
    }
    if (isAngular && angularObserve) {
      return `observe: '${angularObserve}'`;
    }
    if (hasSignal) {
      return isExactOptionalPropertyTypes
        ? `...(${signalVar} ? { ${signalProp} } : {})`
        : signalProp;
    }
    return '';
  }

  let value = '';

  if (!isRequestOptions) {
    if (queryParams) {
      if (isAngular && angularParamsRef) {
        value += `\n        params: ${angularParamsRef},`;
      } else if (isAngular) {
        const iifeExpr = buildAngularParamsFilterExpression({
          paramsExpression: 'params ?? {}',
          requiredNullableParamKeys: requiredNullableQueryParamKeys,
          preserveRequiredNullables: !!paramsSerializer,
          objectParamStrategies: angularObjectParamStrategies,
          arrayDelimiters: arrayQueryParamDelimiters,
          paramsFilter,
          useSharedHelper: false,
          recordTypeName,
          arrayTypeName,
        });
        value += paramsSerializer
          ? `\n        params: ${paramsSerializer.localAlias ?? paramsSerializer.name}(${iifeExpr}),`
          : `\n        params: ${iifeExpr},`;
      } else {
        value += `\n        ${getAxiosParamsProperty(dateOnlyParams)},`;
      }
    }

    if (angularJsonBody) {
      value += `\n        headers: {${getAngularContentTypeMember(angularJsonBody)}${headers ? `, ...${getAngularHeadersExpression('headers ?? {}', requiredNullableHeaderKeys, arrayTypeName)}` : ''}},`;
    } else if (headers && isAngular) {
      value += `\n        headers: ${getAngularHeadersExpression('headers ?? {}', requiredNullableHeaderKeys, arrayTypeName)},`;
    } else if (contentType) {
      value += `\n        headers: {${contentTypeHeader}${headers ? `, ${headerMembers}` : ''}},`;
    } else if (headers) {
      value +=
        (booleanHeaderKeys ?? dateHeaderMembers)
          ? `\n        headers: headers && {${headerMembers}},`
          : '\n        headers,';
    }

    if (hasSignal) {
      value += isExactOptionalPropertyTypes
        ? `\n        ...(${signalVar} ? { ${signalProp} } : {}),`
        : `\n        ${signalProp},`;
    }
  }

  if (
    !angularDispatch &&
    (!isObject(requestOptions) ||
      !Object.hasOwn(requestOptions, 'responseType'))
  ) {
    const successResponseType = getSuccessResponseType(response);
    if (successResponseType) {
      value += `\n        responseType: '${successResponseType}',`;
    }
  }

  // The generated headers key also holds any static headers.
  const mergesHeaders =
    isRequestOptions && (!!headers || !!contentType || !!lockedHeaders);
  const { headers: staticHeaders, ...staticOptions } = isObject(requestOptions)
    ? requestOptions
    : {};

  if (isObject(requestOptions)) {
    // The operation body, generated observe, and locked options each supply
    // their own key.
    const lockedKeys = new Set(
      Object.keys(splitLockedRequestOptions(lockedRequestOptions).rest),
    );
    const staticMembers = Object.fromEntries(
      Object.entries(
        mergesHeaders || angularJsonBody ? staticOptions : requestOptions,
      ).filter(([key]) => !generatedKeys.has(key) && !lockedKeys.has(key)),
    );
    value += `\n ${stringify(staticMembers)?.slice(1, -1)}`;
  }

  if (!isRequestOptions && isAngular && angularObserve) {
    value += `\n        observe: '${angularObserve}',`;
  }

  if (isRequestOptions) {
    value += isAngular
      ? "\n    ...(options as Omit<NonNullable<typeof options>, 'observe'>),"
      : '\n    ...options,';

    if (isAngular && angularObserve) {
      value += `\n        observe: '${angularObserve}',`;
    }

    if (queryParams) {
      if (isAngular && angularParamsRef) {
        value += `\n        params: ${angularParamsRef},`;
      } else if (isAngular && paramsSerializer) {
        const callExpr = buildAngularParamsFilterExpression({
          paramsExpression: '{...params, ...options?.params}',
          requiredNullableParamKeys: requiredNullableQueryParamKeys,
          preserveRequiredNullables: true,
          objectParamStrategies: angularObjectParamStrategies,
          paramsFilter,
          useSharedHelper: true,
          filterParamsName,
        });
        value += `\n        params: ${paramsSerializer.localAlias ?? paramsSerializer.name}(${callExpr}),`;
      } else if (isAngular) {
        const callExpr = buildAngularParamsFilterExpression({
          paramsExpression: '{...params, ...options?.params}',
          requiredNullableParamKeys: requiredNullableQueryParamKeys,
          objectParamStrategies: angularObjectParamStrategies,
          arrayDelimiters: arrayQueryParamDelimiters,
          paramsFilter,
          useSharedHelper: true,
          filterParamsName,
        });
        value += `\n        params: ${callExpr},`;
      } else {
        const defaults = isObject(staticOptions.params)
          ? `...${stringify(staticOptions.params)}, `
          : '';
        value += `\n        params: {${defaults}${getAxiosParamsMembers(dateOnlyParams)}, ...options?.params},`;
      }
    }

    if (angularJsonBody || (isAngular && headers && isObject(staticHeaders))) {
      const declaredHeaders = headers
        ? getAngularHeadersExpression(
            'headers ?? {}',
            requiredNullableHeaderKeys,
            arrayTypeName,
          )
        : undefined;
      // The caller replaces the static headers. With header parameters,
      // apply those first so a static key cannot mask a declared one.
      const defaults = isObject(staticHeaders)
        ? stringify(staticHeaders)
        : undefined;
      value += `\n        headers: ${getAngularHttpHeadersExpression({
        jsonBody: angularJsonBody,
        declaredHeaders,
        staticHeaders: headers ? defaults : undefined,
        callerHeaders:
          !headers && defaults ? `options?.headers ?? ${defaults}` : undefined,
        recordTypeName,
        arrayTypeName,
      })},`;
    } else if (headers && isAngular) {
      const headersExpression = getAngularHeadersExpression(
        'headers ?? {}',
        requiredNullableHeaderKeys,
        arrayTypeName,
      );
      value += `\n        headers: options?.headers instanceof HttpHeaders
          ? Object.entries(${headersExpression}).reduce((merged, [key, value]) => (merged.has(key) ? merged : merged.set(key, value)), options.headers)
          : {...${headersExpression}, ...options?.headers},`;
    } else if (mergesHeaders) {
      // Not `isObject`: an `AxiosHeaders` instance has its own toStringTag.
      const staticHeaderNames =
        typeof staticHeaders === 'object' && staticHeaders !== null
          ? Object.keys(staticHeaders)
          : undefined;
      const staticHeadersSpread = staticHeaderNames
        ? `...${stringify(staticHeaders)}, `
        : '';
      // A static Content-Type wins over the declared one. Axios merges header
      // names in any case in key order, so a declared `Content-Type` key ahead
      // of a static `content-type` would let the static value replace a
      // runtime override.
      const hasStaticContentType = staticHeaderNames?.some(
        (name) => name.toLowerCase() === 'content-type',
      );
      const contentTypeSpread =
        contentTypeHeader && !hasStaticContentType
          ? `${contentTypeHeader}, `
          : '';
      const headerSources = `${contentTypeSpread}${staticHeadersSpread}${headers ? `${headerMembers}, ` : ''}...options?.headers`;
      value += `\n        headers: ${lockedHeaders ? mergeLockedHeaders(headerSources, lockedSplit) : `{${headerSources}}`},`;
    }
  }

  if (
    !isAngular &&
    queryParams &&
    (paramsSerializer || paramsSerializerOptions?.qs)
  ) {
    const qsOptions = paramsSerializerOptions?.qs;
    value += paramsSerializer
      ? `\n        paramsSerializer: ${paramsSerializer.localAlias ?? paramsSerializer.name},`
      : `\n        paramsSerializer: (params) => qs.stringify(params, ${JSON.stringify(
          qsOptions,
        )}),`;
  }

  if (isRequestOptions && !isAngular && locked) {
    value += `\n ${locked}`;
  }

  if (angularDispatch) {
    value += `\n        responseType: '${angularDispatch.responseType}',\n        headers: ${angularDispatch.headersRef},`;
  }

  return value;
}

interface GenerateOptionsOptions {
  route: string;
  body: GetterBody;
  angularObserve?: 'body' | 'events' | 'response';
  angularParamsRef?: string;
  headers?: GetterQueryParam;
  queryParams?: GetterQueryParam;
  /** See {@link getAngularJsonBody}. `body` already holds its expression. */
  angularJsonBody?: AngularJsonBody;
  angularDispatch?: AngularDispatch;
  /**
   * Per-parameter object-serialization strategies (issue #3705), already
   * gated by the caller for `override.angular.queryObjectSerialization` and
   * any configured `paramsFilter`/`paramsSerializer`.
   */
  objectQueryParamStrategies?: Readonly<
    Record<string, AngularObjectParamStrategy>
  >;
  response: GetterResponse;
  verb: Verbs;
  requestOptions?: object | boolean;
  lockedRequestOptions?: Record<string, unknown>;
  isFormData: boolean;
  isFormUrlEncoded: boolean;
  isAngular?: boolean;
  isExactOptionalPropertyTypes: boolean;
  hasSignal: boolean;
  hasSignalParam?: boolean;
  paramsSerializer?: GeneratorMutator;
  paramsSerializerOptions?: ParamsSerializerOptions;
  paramsFilter?: GeneratorMutator;
  /** See `getGlobalTypeNames`. */
  recordTypeName?: string;
  /** See `getGlobalTypeNames`. */
  arrayTypeName?: string;
  /** Local name of the shared Angular `filterParams` helper. */
  filterParamsName?: string;
}

export function generateOptions({
  route,
  body,
  angularObserve,
  angularParamsRef,
  headers,
  queryParams,
  angularJsonBody,
  angularDispatch,
  objectQueryParamStrategies,
  response,
  verb,
  requestOptions,
  lockedRequestOptions,
  isFormData,
  isFormUrlEncoded,
  isAngular,
  isExactOptionalPropertyTypes,
  hasSignal,
  hasSignalParam,
  paramsSerializer,
  paramsSerializerOptions,
  paramsFilter,
  recordTypeName,
  arrayTypeName,
  filterParamsName,
}: GenerateOptionsOptions) {
  const bodyIdentifier = getIsBodyVerb(verb)
    ? generateBodyOptions(body, isFormData, isFormUrlEncoded)
    : undefined;
  const jsonScalar = isAngular ? undefined : body.jsonScalar;

  // Axios infers `Content-Type` from the data for JSON objects, `FormData` and
  // `URLSearchParams` bodies only. Any other body, such as a JSON string or
  // `application/merge-patch+json`, needs it explicitly.
  const isPlainJson = body.contentType.toLowerCase() === 'application/json';
  const contentType =
    !isAngular &&
    bodyIdentifier &&
    body.contentType &&
    (!isPlainJson || jsonScalar) &&
    !isFormDataContentType(body.contentType) &&
    !isFormUrlEncodedContentType(body.contentType)
      ? body.contentType
      : undefined;

  // Axios labels an object by its class, such as `FormData`, and an omitted body
  // has no type. `generateJsonScalarBody` turns every other value into a string.
  const contentTypeCondition =
    contentType &&
    isPlainJson &&
    (jsonScalar === 'sometimes' || body.isOptional)
      ? `typeof ${bodyIdentifier} === 'string'`
      : undefined;
  // Axios merges header names in any case in key order. A key ahead of a header
  // parameter in another case would let that one replace the caller's value.
  const contentTypeName = jsonScalar
    ? headers?.paramNames?.find((name) => name.toLowerCase() === 'content-type')
    : undefined;

  const sendsBodyAsOption = verb === Verbs.DELETE || verb === Verbs.QUERY;
  // `axios.query()` exists from Axios 1.16 on. `request()` also works on older
  // versions.
  const isAxiosRequestConfig = !isAngular && verb === Verbs.QUERY;
  const bodyOptionKey = isAngular ? 'body' : 'data';
  const axiosOptions = generateAxiosOptions({
    bodyOptionKey:
      sendsBodyAsOption && bodyIdentifier ? bodyOptionKey : undefined,
    isRequestConfig: isAxiosRequestConfig,
    response,
    angularObserve,
    angularParamsRef,
    requiredNullableQueryParamKeys: queryParams?.requiredNullableKeys,
    objectQueryParamStrategies,
    arrayQueryParamDelimiters: isAngular
      ? getAngularArrayQueryParamDelimiters({
          queryParams,
          paramsSerializer,
          paramsFilter,
        })
      : undefined,
    queryParams: queryParams?.schema,
    dateOnlyParams: queryParams?.dateOnlyParams,
    headers: angularDispatch ? undefined : headers?.schema,
    requiredNullableHeaderKeys: headers?.requiredNullableKeys,
    booleanHeaderKeys: headers?.booleanKeys,
    dateHeaderMembers: headers?.dateHeaderMembers,
    contentType,
    contentTypeCondition,
    contentTypeName,
    angularJsonBody:
      bodyIdentifier && !angularDispatch ? angularJsonBody : undefined,
    angularDispatch,
    requestOptions,
    lockedRequestOptions,
    isExactOptionalPropertyTypes,
    hasSignal,
    hasSignalParam,
    isAngular: isAngular ?? false,
    paramsSerializer,
    paramsSerializerOptions,
    paramsFilter,
    recordTypeName,
    arrayTypeName,
    filterParamsName,
  });

  const trimmedAxiosOptions = axiosOptions.trim();
  const isRawOptionsArgument =
    trimmedAxiosOptions === 'options' ||
    (trimmedAxiosOptions.startsWith('(') &&
      trimmedAxiosOptions.endsWith(')')) ||
    (trimmedAxiosOptions.startsWith('{') && trimmedAxiosOptions.endsWith('}'));

  const optionsArgument = axiosOptions
    ? isRawOptionsArgument
      ? axiosOptions
      : `{${axiosOptions}}`
    : '';

  // `request()` takes everything in one config, where the fixed keys go last,
  // so the caller's options cannot replace them.
  if (isAxiosRequestConfig) {
    const fields = [
      isRawOptionsArgument
        ? `...${optionsArgument}`
        : trimmedAxiosOptions.replace(/,$/, ''),
      "method: 'QUERY'",
      `url: \`${route}\``,
      bodyIdentifier ? `data: ${bodyIdentifier}` : '',
    ].filter(Boolean);

    return `{\n      ${fields.join(',\n      ')}\n    }`;
  }

  // Angular sends a QUERY through `HttpClient.request()`, which takes the body
  // as an option, like `delete()`.
  if (sendsBodyAsOption) {
    if (!bodyIdentifier) {
      return `\n      \`${route}\`${optionsArgument ? `,${optionsArgument}` : ''}\n    `;
    }

    const optionsWithoutBody = isRawOptionsArgument
      ? `...${optionsArgument}`
      : axiosOptions;
    const bodyField = `${bodyOptionKey}: ${bodyIdentifier}`;

    // The body goes last, so the caller's options cannot replace it. POST, PUT
    // and PATCH take the body as an argument, which has the same effect.
    const fields = axiosOptions
      ? `${optionsWithoutBody.trimEnd().replace(/,$/, '')},${bodyField}`
      : bodyField;

    return `\n      \`${route}\`,{${fields}}\n    `;
  }

  const bodyOrOptions = getIsBodyVerb(verb)
    ? `\n      ${bodyIdentifier ?? 'undefined'},`
    : '';
  const separator = bodyOrOptions || optionsArgument ? ',' : '';

  return `\n      \`${route}\`${separator}${bodyOrOptions}${optionsArgument}\n    `;
}

/**
 * Serializes the scalars of a JSON body for Axios, which does so only for
 * objects. It rejects a number or a boolean, drops `null`, and sends a string
 * that is valid JSON, such as "42", as it is.
 *
 * Returns the body for {@link generateOptions}, and the statements that go
 * before the request. A schema enum named `JSON` can shadow the global in a
 * generated file, hence `globalThis`.
 */
export function generateJsonScalarBody({
  body,
  source = body.implementation,
  props,
  verb,
}: {
  body: GetterBody;
  /** The expression for the value to send, such as a converted body. */
  source?: string;
  props: GetterProps;
  verb: Verbs;
}): { body: GetterBody; statements: string } {
  if (!body.jsonScalar || !getIsBodyVerb(verb)) {
    return { body: { ...body, implementation: source }, statements: '' };
  }
  if (body.jsonScalar === 'always' && !body.isOptional) {
    return {
      body: { ...body, implementation: `globalThis.JSON.stringify(${source})` },
      statements: '',
    };
  }

  const getLocalName = (suffix: string) => {
    let name = `${body.implementation}${suffix}`;
    while (props.some((prop) => prop.implementation.includes(name))) {
      name = `_${name}`;
    }
    return name;
  };
  const json = getLocalName('Json');
  if (body.jsonScalar === 'always') {
    return {
      body: { ...body, implementation: json },
      statements: `const ${json} = globalThis.JSON.stringify(${source});\n`,
    };
  }

  // A converted body is a call, so it gets a name to run once.
  const value = source === body.implementation ? source : getLocalName('Value');
  return {
    body: { ...body, implementation: json },
    statements: `${value === source ? '' : `const ${value} = ${source};\n`}const ${json} = typeof ${value} === 'object' && ${value} !== null ? ${value} : globalThis.JSON.stringify(${value});\n`,
  };
}

export function generateBodyMutatorConfig(
  body: GetterBody,
  isFormData: boolean,
  isFormUrlEncoded: boolean,
) {
  if (isFormData && body.formData) {
    return ',\n       data: formData';
  }

  if (isFormUrlEncoded && body.formUrlEncoded) {
    return ',\n       data: formUrlEncoded';
  }

  if (body.implementation) {
    return `,\n      data: ${body.implementation}`;
  }

  return '';
}

export function generateQueryParamsAxiosConfig(
  response: GetterResponse,
  isAngular: boolean,
  requiredNullableQueryParamKeys?: string[],
  queryParams?: GetterQueryParam,
  paramsFilter?: GeneratorMutator,
  paramsExpression = 'params ?? {}',
  responseTypeExpression?: string,
  filterParamsName?: string,
) {
  const responseType = responseTypeExpression
    ? undefined
    : isAngular
      ? getSuccessResponseType(response)
      : response.isBlob
        ? 'blob'
        : undefined;

  if (!queryParams && !responseType && !responseTypeExpression) {
    return '';
  }

  let value = '';

  if (queryParams) {
    if (isAngular) {
      const paramsExpr = buildAngularParamsFilterExpression({
        paramsExpression,
        requiredNullableParamKeys: requiredNullableQueryParamKeys,
        nonPrimitiveKeys: queryParams.nonPrimitiveKeys,
        paramsFilter,
        useSharedHelper: true,
        filterParamsName,
      });
      value += `,\n        params: ${paramsExpr}`;
    } else {
      value += `,\n        ${getAxiosParamsProperty(queryParams.dateOnlyParams)}`;
    }
  }

  if (responseTypeExpression) {
    value += `,\n        responseType: ${responseTypeExpression}`;
  } else if (responseType) {
    value += `,\n        responseType: '${responseType}'`;
  }

  return value;
}

interface GenerateMutatorConfigOptions {
  route: string;
  body: GetterBody;
  headers?: GetterQueryParam;
  queryParams?: GetterQueryParam;
  response: GetterResponse;
  verb: Verbs;
  isFormData: boolean;
  isFormUrlEncoded: boolean;
  hasSignal: boolean;
  hasSignalParam?: boolean;
  isExactOptionalPropertyTypes: boolean;
  isAngular?: boolean;
  paramsFilter?: GeneratorMutator;
  accept?: string;
  /** The query params an Angular config filters, `params ?? {}` by default. */
  paramsExpression?: string;
  /** Optional JS expression overriding the inferred `responseType` option. */
  responseType?: string;
  /** Local name of the shared Angular `filterParams` helper. */
  filterParamsName?: string;
  /** See `getGlobalTypeNames`. */
  arrayTypeName?: string;
}

/**
 * The `headers` expression a mutator config carries (`Content-Type`, header
 * parameters and `Accept`), or an empty string when it has none.
 */
export function getMutatorConfigHeaders({
  body,
  headers,
  isAngular,
  accept,
  arrayTypeName,
}: {
  body: GetterBody;
  headers?: GetterQueryParam;
  isAngular?: boolean;
  accept?: string;
  /** See `getGlobalTypeNames`. */
  arrayTypeName?: string;
}): string {
  const shouldSetContentType =
    body.contentType && !(isAngular && isFormDataContentType(body.contentType));
  // A mutator gets booleans as they are, but dates as text, like the dates of
  // the path and the query.
  const dateMembers = isAngular ? undefined : headers?.dateHeaderMembers;
  const headersExpression =
    headers && isAngular
      ? getAngularMutatorHeadersExpression(
          'headers ?? {}',
          headers.requiredNullableKeys,
          arrayTypeName,
        )
      : 'headers';

  if (accept) {
    return `{${
      shouldSetContentType
        ? `'Content-Type': '${jsStringLiteralEscape(body.contentType)}', `
        : ''
    }${headers ? `${[`...${headersExpression}`, ...(dateMembers ?? [])].join(', ')}, ` : ''}Accept: ${accept}}`;
  }
  if (shouldSetContentType) {
    return `{'Content-Type': '${jsStringLiteralEscape(
      body.contentType,
    )}', ${headers ? [`...${headersExpression}`, ...(dateMembers ?? [])].join(', ') : ''}}`;
  }
  if (headers?.isOptional && isAngular) {
    // The mutator can tell an omitted argument from an empty object.
    return `headers && ${getAngularMutatorHeadersExpression('headers', headers.requiredNullableKeys, arrayTypeName)}`;
  }
  if (dateMembers) {
    return `headers && {${['...headers', ...dateMembers].join(', ')}}`;
  }
  return headers ? headersExpression : '';
}

export function generateMutatorConfig({
  route,
  body,
  headers,
  queryParams,
  response,
  verb,
  isFormData,
  isFormUrlEncoded,
  hasSignal,
  hasSignalParam = false,
  isExactOptionalPropertyTypes,
  isAngular,
  paramsFilter,
  accept,
  paramsExpression,
  responseType,
  filterParamsName,
  arrayTypeName,
}: GenerateMutatorConfigOptions) {
  const bodyOptions = getIsBodyVerb(verb)
    ? generateBodyMutatorConfig(body, isFormData, isFormUrlEncoded)
    : '';

  const queryParamsOptions = generateQueryParamsAxiosConfig(
    response,
    isAngular ?? false,
    queryParams?.requiredNullableKeys,
    queryParams,
    paramsFilter,
    paramsExpression,
    responseType,
    filterParamsName,
  );

  const configHeaders = getMutatorConfigHeaders({
    body,
    headers,
    isAngular,
    accept,
    arrayTypeName,
  });
  const headerOptions = !configHeaders
    ? ''
    : configHeaders === 'headers'
      ? ',\n      headers'
      : `,\n      headers: ${configHeaders}`;

  // Use querySignal if API has a param named "signal" to avoid conflict
  const signalVar = hasSignalParam ? 'querySignal' : 'signal';
  const signalProp = hasSignalParam ? `signal: ${signalVar}` : 'signal';

  return `{url: \`${route}\`, method: '${verb.toUpperCase()}'${headerOptions}${bodyOptions}${queryParamsOptions}${
    hasSignal
      ? `, ${
          isExactOptionalPropertyTypes
            ? `...(${signalVar} ? { ${signalProp} }: {})`
            : signalProp
        }`
      : ''
  }\n    }`;
}

/** Splits locked `headers`, which merge with the generated ones, from the rest. */
export function splitLockedRequestOptions(
  lockedRequestOptions: Record<string, unknown> | undefined,
): { headers?: string; headerNames: string[]; rest: Record<string, unknown> } {
  const { headers, ...rest } = isObject(lockedRequestOptions)
    ? lockedRequestOptions
    : {};
  return {
    headers: isObject(headers) ? stringify(headers) : undefined,
    headerNames: isObject(headers) ? Object.keys(headers) : [],
    rest,
  };
}

/**
 * Combines the locked headers of the override levels (least specific first).
 * Names compare case-insensitively and the most specific spelling and value win.
 */
export function combineLockedHeaders(
  levels: unknown[],
): Record<string, unknown> {
  const headers = new Map<string, [string, unknown]>();
  for (const level of levels) {
    if (!isObject(level)) continue;
    for (const [name, value] of Object.entries(level)) {
      headers.set(name.toLowerCase(), [name, value]);
    }
  }
  return Object.fromEntries(headers.values());
}

/**
 * A headers literal where the locked headers replace same-named headers from
 * `sources` regardless of the name's case.
 */
function mergeLockedHeaders(
  sources: string,
  locked: { headers?: string; headerNames: string[] },
): string {
  if (locked.headerNames.length === 0) return `{${sources}}`;
  const names = locked.headerNames
    .map((name) => `'${jsStringLiteralEscape(name.toLowerCase())}'`)
    .join(', ');
  return `{...Object.fromEntries(Object.entries({${sources}}).filter(([name]) => ![${names}].includes(name.toLowerCase()))), ...${locked.headers}}`;
}

/** Object literal members (without `headers`) callers must not override. */
export function generateLockedRequestOptions(
  lockedRequestOptions: Record<string, unknown> | undefined,
): string {
  const { rest } = splitLockedRequestOptions(lockedRequestOptions);
  return Object.keys(rest).length > 0
    ? (stringify(rest)?.slice(1, -1) ?? '')
    : '';
}

// Clients that build their own calls or send no requests.
const LOCKED_REQUEST_OPTIONS_UNSUPPORTED_CLIENTS: ReadonlySet<string> = new Set(
  [
    OutputClient.ANGULAR,
    OutputClient.ANGULAR_QUERY,
    OutputClient.SWR,
    OutputClient.SOLID_START,
    OutputClient.ZOD,
    OutputClient.EFFECT,
    OutputClient.VALIBOT,
    OutputClient.HONO,
    OutputClient.MCP,
  ],
);

/**
 * Returns why `override.lockedRequestOptions` can't be used with this output,
 * or `undefined` if it can.
 */
export function getLockedRequestOptionsUnsupportedReason(
  output: Pick<NormalizedOutputOptions, 'client' | 'httpClient'>,
  override: {
    requestOptions: unknown;
    fetch: { runtimeImplementationStyle?: string };
  },
): string | undefined {
  const { client } = output;
  if (override.requestOptions === false) {
    return '`override.requestOptions` is `false`, so the generated functions take no options';
  }
  // A custom client function decides for itself.
  if (typeof client !== 'string') return undefined;
  if (LOCKED_REQUEST_OPTIONS_UNSUPPORTED_CLIENTS.has(client)) {
    return `\`client: '${client}'\` does not support it`;
  }
  if (
    override.fetch.runtimeImplementationStyle === 'shared' &&
    isFetchRequestFunction(output)
  ) {
    return "`override.fetch.runtimeImplementationStyle: 'shared'` sends every request through one shared transport";
  }
  return undefined;
}

/**
 * Whether `@orval/fetch` generates the requests of an HTTP client: fetch, and
 * ky, which wraps it and is called the same way.
 */
export const isFetchBasedHttpClient = (
  httpClient: OutputHttpClient | undefined,
): boolean =>
  httpClient === OutputHttpClient.FETCH || httpClient === OutputHttpClient.KY;

/**
 * Name and type of the request options a generated hook takes, such as
 * `axios?: AxiosRequestConfig`.
 */
export const getHttpClientOptions = (
  httpClient: OutputHttpClient,
): { name: string; type: string } => {
  switch (httpClient) {
    case OutputHttpClient.AXIOS: {
      return { name: 'axios', type: 'AxiosRequestConfig' };
    }
    case OutputHttpClient.KY: {
      return { name: 'ky', type: 'KyRequestOptions' };
    }
    default: {
      return { name: 'fetch', type: 'RequestInit' };
    }
  }
};

/** Clients that build their requests with `@orval/fetch` when `httpClient` is fetch or ky. */
export const FETCH_HTTP_CLIENTS: ReadonlySet<string> = new Set([
  OutputClient.REACT_QUERY,
  OutputClient.VUE_QUERY,
  OutputClient.SVELTE_QUERY,
  OutputClient.SOLID_QUERY,
  OutputClient.SWR,
  OutputClient.PINIA_COLADA,
]);

/**
 * Whether the generated client builds its requests with `@orval/fetch`: its
 * URL builder (the only one that reads `override.fetch.arrayFormat`) and its
 * `mutator(url, options)` call. `httpClient` defaults to fetch for every
 * client, so it alone doesn't tell: Axios, Angular and solid-start build
 * requests their own way.
 */
export const usesFetchRequestBuilder = (
  output: Pick<NormalizedOutputOptions, 'client' | 'httpClient'>,
) => {
  if (!isString(output.client)) return false;
  if (
    output.client === OutputClient.FETCH ||
    output.client === OutputClient.MCP
  ) {
    return true;
  }
  return (
    FETCH_HTTP_CLIENTS.has(output.client) &&
    isFetchBasedHttpClient(output.httpClient)
  );
};

/** Whether the generated request functions call `fetch` or ky rather than axios. */
export function isFetchRequestFunction({
  client,
  httpClient,
}: Pick<NormalizedOutputOptions, 'client' | 'httpClient'>): boolean {
  return (
    client === OutputClient.FETCH ||
    (isFetchBasedHttpClient(httpClient) &&
      client !== OutputClient.AXIOS &&
      client !== OutputClient.AXIOS_FUNCTIONS)
  );
}

/**
 * Keys the generated request code writes itself in the options literal. A
 * locked copy would repeat the key, so it is skipped.
 */
export function getGeneratedRequestOptionKeys(
  output: Pick<NormalizedOutputOptions, 'client' | 'httpClient'>,
  override: { mutator?: unknown },
): string[] {
  if (isFetchRequestFunction(output)) return ['method', 'body', 'schema'];
  // A mutator receives the locked options as a separate argument.
  return override.mutator
    ? []
    : [
        'url',
        'method',
        'data',
        'params',
        'paramsSerializer',
        'responseType',
        'signal',
      ];
}

/**
 * Caller-facing options type without the locked keys. `headers` stay, as locked
 * headers are merged with the caller's instead of replacing them.
 */
export function omitLockedRequestOptions(
  type: string,
  lockedRequestOptions: Record<string, unknown> | undefined,
  /** The parameter is required but may still receive `undefined`. */
  isRequired = false,
): string {
  const keys = isObject(lockedRequestOptions)
    ? Object.keys(lockedRequestOptions).filter((key) => key !== 'headers')
    : [];
  return keys.length > 0
    ? `Omit<NonNullable<${type}>, ${keys.map((key) => `'${jsStringLiteralEscape(key)}'`).join(' | ')}>${isRequired ? ' | undefined' : ''}`
    : type;
}

export function generateMutatorRequestOptions(
  requestOptions: boolean | object | undefined,
  hasSecondArgument: boolean,
  lockedRequestOptions?: Record<string, unknown>,
  /** The `headers` expression of the mutator config, see `getMutatorConfigHeaders`. */
  configHeaders = '',
) {
  const lockedSplit = splitLockedRequestOptions(lockedRequestOptions);
  const { headers: lockedHeaders, rest: lockedRest } = lockedSplit;

  if (!hasSecondArgument) {
    return isObject(requestOptions)
      ? `{${stringify(requestOptions)?.slice(1, -1)}}`
      : '';
  }

  // Locked keys win over static ones, and a repeated key in the literal is a
  // type error.
  const staticEntries = Object.entries(
    isObject(requestOptions) ? requestOptions : {},
  );
  const staticHeaders = staticEntries.find(([key]) => key === 'headers')?.[1];
  const staticOptions = Object.fromEntries(
    staticEntries.filter(
      ([key]) =>
        !(key in lockedRest) &&
        !(lockedHeaders !== undefined && key === 'headers'),
    ),
  );
  const staticMembers =
    Object.keys(staticOptions).length > 0
      ? (stringify(staticOptions)?.slice(1, -1) ?? '')
      : '';

  // The mutator typically spreads `options` over its config, so a `headers`
  // key in `options` replaces the config headers. Merge them back in so header
  // parameters and `Content-Type` survive.
  const headerSources = [
    ...(configHeaders ? [`...${configHeaders}`] : []),
    ...(staticHeaders === undefined ? [] : [`...${stringify(staticHeaders)}`]),
    '...options?.headers',
  ];
  const lockedMembers = `${generateLockedRequestOptions(lockedRequestOptions)}${
    lockedHeaders === undefined
      ? ''
      : ` headers: ${mergeLockedHeaders(headerSources.join(', '), lockedSplit)},`
  }`;

  if (isObject(requestOptions)) {
    return `{${staticMembers} ...options${lockedMembers ? `, ${lockedMembers}` : ''}}`;
  }

  return lockedMembers ? `{...options, ${lockedMembers}}` : 'options';
}

export function generateFormDataAndUrlEncodedFunction({
  body,
  formData,
  formUrlEncoded,
  isFormData,
  isFormUrlEncoded,
}: GenerateFormDataAndUrlEncodedFunctionOptions) {
  // An omitted optional body is sent as no body, not as an empty form.
  const guard = body.isOptional
    ? `${body.implementation} === undefined ? undefined : `
    : '';
  const build = (name: string, form: string) =>
    body.isOptional
      ? `const ${name} = ${guard}(() => {\n${form}return ${name};\n})();\n`
      : form;

  if (isFormData && body.formData) {
    if (formData) {
      return `const formData = ${guard}${formData.localAlias ?? formData.name}(${body.implementation})`;
    }

    if (body.formatTypeError) throw new Error(body.formatTypeError);
    for (const warning of body.formatTypeWarnings ?? []) logger.warn(warning);
    return build('formData', body.formData);
  }

  if (isFormUrlEncoded && body.formUrlEncoded) {
    if (formUrlEncoded) {
      return `const formUrlEncoded = ${guard}${formUrlEncoded.localAlias ?? formUrlEncoded.name}(${body.implementation})`;
    }

    if (body.formatTypeError) throw new Error(body.formatTypeError);
    for (const warning of body.formatTypeWarnings ?? []) logger.warn(warning);
    return build('formUrlEncoded', body.formUrlEncoded);
  }

  return '';
}
