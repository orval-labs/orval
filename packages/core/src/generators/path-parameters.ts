import {
  callFormatTypeFunction,
  encodeRouteParameters,
  getFormatTypeConfig,
  isDateFormatType,
} from '../getters';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GetterParam,
  GlobalTypeContext,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '../types';
import { isInlineSchema } from '../utils';
import { getStandardSchemaLibrary } from './runtime-validation';

// getParams carries the resolved schema alongside the generated declaration.
type PathParameter = GetterParam & { originalSchema?: OpenApiSchemaObject };

/**
 * The formats of the strings that the schema, or a member of its composition,
 * types as `Date`. `items` also looks at array items.
 */
export function getDateFormats(
  root: OpenApiSchemaObject | OpenApiReferenceObject,
  context: GlobalTypeContext,
  { items = false } = {},
): Set<string> {
  const { override } = context.output;
  const formats = new Set<string>();
  // References too: `resolveRef` can return a new object each time.
  const seen = new Set<OpenApiSchemaObject | OpenApiReferenceObject>();
  function visit(member: OpenApiSchemaObject | OpenApiReferenceObject) {
    if (seen.has(member)) return;
    seen.add(member);
    // The context of a file header has a spec, but its type leaves it optional.
    if (!isInlineSchema(member) && !context.spec) return;
    const schema = isInlineSchema(member)
      ? member
      : resolveRef<OpenApiSchemaObject>(member, context as ContextSpec).schema;
    if (typeof schema === 'boolean') return;
    if (schema !== member) {
      if (seen.has(schema)) return;
      seen.add(schema);
    }

    const { format, type } = schema;
    if (
      format &&
      isDateFormatType(format, override) &&
      [type].flat().includes('string') &&
      !schema.enum?.every((value) => value === null) &&
      schema.const === undefined
    ) {
      formats.add(format);
    }
    schema.allOf?.forEach(visit);
    schema.oneOf?.forEach(visit);
    schema.anyOf?.forEach(visit);
    if (items) {
      // `items` is an array in the tuple form that predates `prefixItems`.
      const members = [schema.items, schema.prefixItems].flat() as (
        | OpenApiSchemaObject
        | OpenApiReferenceObject
        | undefined
      )[];
      for (const item of members) {
        if (item !== undefined) visit(item);
      }
    }
  }
  visit(root);
  return formats;
}

/**
 * The expression that turns a valid `Date` of the schema into its wire string,
 * and the name it has for that `Date`. Returns undefined for a schema without
 * dates, or with several encoders. `items` also looks at array items.
 */
export function getDateEncoding(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: GlobalTypeContext,
  options?: { items?: boolean },
): { name: string; encoded: string } | undefined {
  const { override } = context.output;
  const formats = getDateFormats(schema, context, options);
  const encoders = new Set<string>();
  for (const format of formats) {
    const encode = getFormatTypeConfig(format, override)?.encode;
    if (encode) encoders.add(encode);
  }
  if (!formats.size || encoders.size > 1) return undefined;

  // An encoder of `date` alone would drop the time of a `date-time` member.
  const encoder =
    formats.has('date-time') &&
    !getFormatTypeConfig('date-time', override)?.encode
      ? undefined
      : [...encoders].at(0);
  // A configured encoder can have the same name as the callback's parameter.
  let name = 'value';
  while (encoder?.includes(name)) name = `_${name}`;
  const encoded = encoder
    ? callFormatTypeFunction(encoder, name)
    : `${name}.toISOString()${formats.has('date-time') ? '' : '.slice(0, 10)'}`;
  return { name, encoded };
}

function encodeDatePathParameter(
  param: PathParameter,
  context: GlobalTypeContext,
): GetterParam {
  if (param.formatTypeEncoding || param.originalSchema === undefined) {
    return param;
  }
  const encoding = getDateEncoding(param.originalSchema, context);
  if (!encoding) return param;

  const { name, encoded } = encoding;
  return {
    ...param,
    formatTypeEncoding: {
      encode: `(${name}: unknown) => ${name} instanceof globalThis.Date && !globalThis.Number.isNaN(${name}.getTime()) ? ${encoded} : globalThis.String(${name})`,
    },
  };
}

/** `encodeRouteParameters` that also sends `Date` values in ISO format. */
export function encodeDateRouteParameters(
  route: string,
  params: PathParameter[],
  context: GlobalTypeContext,
): string {
  const { urlEncodeParameters } = context.output;
  if (getStandardSchemaLibrary(context.output)) {
    return encodeRouteParameters(route, params, urlEncodeParameters);
  }

  return encodeRouteParameters(
    route,
    params.map((param) => encodeDatePathParameter(param, context)),
    urlEncodeParameters,
  );
}
