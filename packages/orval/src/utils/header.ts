import { jsDoc, type OpenApiInfoObject } from '@orval/core';

/** The header comment of the generated files, from `output.override.header`. */
export function getHeader(
  option: false | ((info: OpenApiInfoObject) => string | string[]),
  info: OpenApiInfoObject,
): string {
  if (!option) {
    return '';
  }

  const header = option(info);
  return Array.isArray(header) ? jsDoc({ description: header }) : header;
}
