import {
  callFormatTypeFunction,
  type ContextSpec,
  encodeRouteParameters,
  getFormatTypeConfig,
  getStandardSchemaLibrary,
  type GetterParam,
  isDateFormatType,
  isInlineSchema,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  resolveRef,
} from '@orval/core';

// getParams carries the resolved schema alongside the generated declaration.
type PathParameter = GetterParam & { originalSchema?: OpenApiSchemaObject };

function encodeDatePathParameter(
  param: PathParameter,
  context: ContextSpec,
): GetterParam {
  if (param.formatTypeEncoding || param.originalSchema === undefined) {
    return param;
  }
  const { override } = context.output;
  const formats = new Set<string>();
  const encoders = new Set<string>();
  const seen = new Set<OpenApiSchemaObject>();
  function visit(member: OpenApiSchemaObject | OpenApiReferenceObject) {
    const schema = isInlineSchema(member)
      ? member
      : resolveRef<OpenApiSchemaObject>(member, context).schema;
    if (typeof schema === 'boolean' || seen.has(schema)) return;
    seen.add(schema);

    const { format, type } = schema;
    if (
      format &&
      isDateFormatType(format, override) &&
      [type].flat().includes('string') &&
      !schema.enum?.every((value) => value === null) &&
      schema.const === undefined
    ) {
      formats.add(format);
      const encode = getFormatTypeConfig(format, override)?.encode;
      if (encode) encoders.add(encode);
    }
    schema.allOf?.forEach(visit);
    schema.oneOf?.forEach(visit);
    schema.anyOf?.forEach(visit);
  }
  visit(param.originalSchema);
  if (!formats.size || encoders.size > 1) return param;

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
  return {
    ...param,
    formatTypeEncoding: {
      encode: `(${name}: unknown) => ${name} instanceof globalThis.Date && !globalThis.Number.isNaN(${name}.getTime()) ? ${encoded} : String(${name})`,
    },
  };
}

export function encodeFetchRouteParameters(
  route: string,
  params: PathParameter[],
  context: ContextSpec,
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
