import {
  callFormatTypeFunction,
  getCustomFormatType,
  getFormatTypeError,
  isDateFormatType,
  isOctetStreamContentType,
  jsStringLiteralEscape,
} from '@orval/core';

import {
  getZodDateFormat,
  getZodDateTimeFormat,
  getZodTimeFormat,
} from '../compatible-v4';
import { getBlobFunctions } from '../json-input';
import {
  buildRegExpLiteral,
  predefinedZodFormats,
  ZOD_V4_HOSTNAME_REGEXP,
} from '../schema-helpers';
import type { CaseInput, CaseOutput } from './state';

export const generateStringCase = (
  { schema, context, name, isZodV4, urlEncoded, constsCounterValue }: CaseInput,
  functions: [string, unknown][],
  consts: string[],
): CaseOutput => {
  const output: CaseOutput = {};

  const formatType = getCustomFormatType(schema, context.output.override);
  if (formatType?.zod?.codec) {
    if (!isZodV4) {
      throw getFormatTypeError(
        schema.format,
        formatType,
        '`zod.codec` needs Zod 4',
      );
    }
    // The codec reference replaces the whole schema. The generator's
    // optional, nullable and default handling still applies to it.
    functions.push(['codec', formatType.zod.codec]);
    return output;
  }
  if (formatType) {
    output.formatTypeTransform =
      formatType.zod?.transform ??
      (formatType.decode &&
        `(value) => ${callFormatTypeFunction(formatType.decode, 'value')}`);
    if (!output.formatTypeTransform) {
      throw getFormatTypeError(
        schema.format,
        formatType,
        'Zod schemas need `zod.codec`, `zod.transform` or `decode`',
      );
    }
  }

  if (isDateFormatType(schema.format, context.output.override)) {
    if (!context.jsonInput) {
      functions.push(['date', undefined]);
      return output;
    }
    // The model types a constant as its literal.
    output.decodesDate = schema.const === undefined;
  }

  // url-encoded bodies serialize via URLSearchParams (strings only), so
  // binary fields stay `string` rather than becoming `File` (#3664). A
  // mapped binary format is a wire string its conversion decodes.
  if (
    !urlEncoded &&
    schema.format === 'binary' &&
    !output.formatTypeTransform
  ) {
    functions.push(...getBlobFunctions(context));
    output.isEncodedBlob = !!context.jsonInput;
    return output;
  }

  // The @scalar/openapi-parser upgrader converts format: binary to
  // contentMediaType: application/octet-stream when upgrading
  // Swagger 2.0 / OAS 3.0 → OAS 3.1. Treat it the same as
  // format: binary so $ref-based model types generate Blob validation.
  if (
    !urlEncoded &&
    isOctetStreamContentType(schema.contentMediaType) &&
    !schema.contentEncoding
  ) {
    functions.push(...getBlobFunctions(context));
    output.isEncodedBlob = !!context.jsonInput;
    return output;
  }

  if ('const' in schema) {
    functions.push(['literal', JSON.stringify(String(schema.const))]);
    output.isConstLiteral = true;
    return output;
  }

  if (isZodV4) {
    if (!predefinedZodFormats.has(schema.format ?? '')) {
      if (schema.pattern && schema.format) {
        const regexp = buildRegExpLiteral(schema.pattern);
        consts.push(
          `export const ${name}RegExp${constsCounterValue} = ${regexp};\n`,
        );
        functions.push([
          'stringFormat',
          [
            `'${jsStringLiteralEscape(schema.format)}'`,
            `${name}RegExp${constsCounterValue}`,
          ],
        ]);
      } else {
        functions.push(['string', undefined]);
      }
      return output;
    }
  } else {
    functions.push(['string', undefined]);
  }

  if (schema.format === 'date') {
    const formatAPI = getZodDateFormat(isZodV4);

    functions.push([formatAPI, undefined]);
    return output;
  }

  // Zod's time validator rejects offsets, so it matches OpenAPI
  // `time-local` exactly; `time` keeps the same mapping for
  // backwards compatibility.
  if (schema.format === 'time' || schema.format === 'time-local') {
    const options = context.output.override.zod.timeOptions;
    const formatAPI = getZodTimeFormat(isZodV4);

    functions.push([formatAPI, JSON.stringify(options)]);
    return output;
  }

  if (schema.format === 'date-time' || schema.format === 'date-time-local') {
    const options =
      schema.format === 'date-time-local'
        ? { local: true }
        : context.output.override.zod.dateTimeOptions;
    const formatAPI = getZodDateTimeFormat(isZodV4);

    functions.push([formatAPI, JSON.stringify(options)]);
    return output;
  }

  if (schema.format === 'email') {
    functions.push(['email', undefined]);
    return output;
  }

  if (schema.format === 'uri') {
    functions.push(['url', undefined]);
    return output;
  }

  if (schema.format === 'hostname') {
    if (isZodV4) {
      functions.push(['hostname', undefined]);
    } else {
      // Zod 3 has no hostname validator, and `.url()` needs a scheme, so
      // it rejects every hostname. Check the pattern Zod 4's `.hostname()`
      // checks against, inline so it adds no constant that could clash
      // with another one. A `pattern` of the schema still applies below.
      functions.push(['regex', ZOD_V4_HOSTNAME_REGEXP]);
    }
    return output;
  }

  if (schema.format === 'uuid') {
    functions.push(['uuid', undefined]);
    return output;
  }

  if (schema.format === 'ipv4' || schema.format === 'ipv6') {
    // A fixed value is stricter than the format check. Zod 3 already
    // emitted the literal above, and a literal has no `.ip()` method.
    if ('const' in schema) {
      if (isZodV4) {
        functions.push(['literal', JSON.stringify(String(schema.const))]);
      }
      return output;
    }
    if (isZodV4) {
      functions.push([schema.format, undefined]);
    } else {
      const version = schema.format === 'ipv4' ? 'v4' : 'v6';
      functions.push(['ip', `{ version: '${version}' }`]);
    }
    return output;
  }

  return output;
};
