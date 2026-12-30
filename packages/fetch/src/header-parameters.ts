import {
  callFormatTypeFunction,
  type ContextSpec,
  getFormatTypeConfig,
  getStandardSchemaLibrary,
  isDateFormatType,
  isInlineSchema,
  jsStringLiteralEscape,
  type OpenApiParameterObject,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  resolveRef,
} from '@orval/core';

type HeaderDateFormat = {
  formats: Set<string>;
  encoders: Set<string>;
};

function getHeaderDateFormats(
  parameter: OpenApiParameterObject,
  context: ContextSpec,
): HeaderDateFormat | undefined {
  if (!('schema' in parameter)) return;
  const { override } = context.output;
  const formats = new Set<string>();
  const encoders = new Set<string>();
  const seen = new Set<OpenApiSchemaObject>();

  function visit(member: OpenApiSchemaObject | OpenApiReferenceObject) {
    if (typeof member === 'boolean') return;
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

  visit(parameter.schema as OpenApiSchemaObject | OpenApiReferenceObject);
  return formats.size > 0 ? { formats, encoders } : undefined;
}

/**
 * Serializes Date values of typed header parameters before they reach
 * `getHeaders`: `format: date` becomes `YYYY-MM-DD`, `format: date-time` and
 * mixed unions become `toISOString()`. Non-Date values pass through untouched.
 */
export function serializeDateHeaders(
  parameterObjects: OpenApiParameterObject[],
  context: ContextSpec,
): string | undefined {
  const { override } = context.output;
  if (getStandardSchemaLibrary(context.output)) {
    return undefined;
  }
  const dateFormatType = getFormatTypeConfig('date', override);
  const dateTimeFormatType = getFormatTypeConfig('date-time', override);
  if (
    !override.useDates &&
    dateFormatType?.type !== 'Date' &&
    dateTimeFormatType?.type !== 'Date'
  ) {
    return undefined;
  }

  const properties: string[] = [];
  for (const parameter of parameterObjects) {
    if (parameter.in !== 'header' || typeof parameter.name !== 'string') {
      continue;
    }
    const dates = getHeaderDateFormats(parameter, context);
    if (!dates || dates.encoders.size > 1) {
      continue;
    }

    const encoder =
      dates.formats.has('date-time') &&
      !getFormatTypeConfig('date-time', override)?.encode
        ? undefined
        : [...dates.encoders].at(0);
    const key = `'${jsStringLiteralEscape(parameter.name)}'`;
    let name = 'value';
    while (encoder?.includes(name)) name = `_${name}`;
    const formatted = encoder
      ? callFormatTypeFunction(encoder, name)
      : `${name}.toISOString()${dates.formats.has('date-time') ? '' : '.slice(0, 10)'}`;
    properties.push(
      `${key}: ((${name}: unknown): string => ${name} instanceof globalThis.Date ? (globalThis.Number.isNaN(${name}.getTime()) ? String(${name}) : ${formatted}) : (${name} as string))(headers[${key}])`,
    );
  }

  if (properties.length === 0) return undefined;
  return `headers ? { ...headers, ${properties.join(', ')} } : headers`;
}
