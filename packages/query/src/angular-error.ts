import {
  type ContextSpec,
  dedupeUnionType,
  type GeneratorVerbOptions,
  getUniqueName,
  splitUnionType,
} from '@orval/core';

import { getAngularResponseType } from './client';
import type { RequestError } from './framework-adapter';

const ERROR_CLASS = 'HttpErrorResponse';

// `$` keeps it apart from schema names, though not from a `formatType` import.
const ERROR_TYPE = '$HttpErrorResponseWithBody';

// Angular returns `null` for an empty error body, never `undefined` (`void`).
const getJsonErrorBody = (errors: string): string => {
  if (!errors) return 'unknown';
  const members = splitUnionType(errors).filter((member) => member !== 'void');
  return members.length > 0 ? members.join(' | ') : 'null';
};

/**
 * `HttpClient` rejects with an `HttpErrorResponse`, whose `error` holds the
 * response body. The type is an exported interface that extends the class, so
 * `instanceof` keeps the body type and declaration emit (`tsc --declaration`)
 * can name it in consumers. See #4939.
 *
 * `choosesAccept` is whether the hooks can pass a media type to the request.
 */
export const getAngularRequestError = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
  choosesAccept: boolean,
): RequestError => {
  const { response } = verbOptions;
  const reserved = context.reservedSchemaNames ?? new Set<string>();
  // A schema or an import can have either name.
  const binding = reserved.has(ERROR_CLASS)
    ? getUniqueName(`Angular${ERROR_CLASS}`, reserved)
    : ERROR_CLASS;
  const typeName = getUniqueName(ERROR_TYPE, reserved);
  const blob =
    response.blobTypeName ??
    (reserved.has('Blob') ? 'globalThis.Blob' : 'Blob');

  // `HttpClient` does not parse the error body of a text or blob request.
  const { values, defaultValue } = getAngularResponseType(verbOptions, context);
  const bodies = (choosesAccept ? values : [defaultValue]).map(
    (responseType) => {
      if (responseType === 'text') return 'string';
      if (responseType === 'blob') return blob;
      return getJsonErrorBody(response.definition.errors);
    },
  );
  const nonNullBodies = bodies.filter((member) => member !== 'null');
  const body = bodies.includes('unknown')
    ? 'unknown'
    : nonNullBodies.length > 0
      ? dedupeUnionType(nonNullBodies.join(' | '))
      : 'null';

  return {
    type: `${typeName}<${body}>`,
    import: {
      name: ERROR_CLASS,
      ...(binding !== ERROR_CLASS && { alias: binding }),
      importPath: '@angular/common/http',
    },
    declaration: {
      name: typeName,
      exported: true,
      code: `interface ${typeName}<TBody> extends ${binding} {\n  readonly error: TBody | null;\n}\n`,
    },
  };
};
