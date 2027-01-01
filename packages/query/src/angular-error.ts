import {
  type ContextSpec,
  dedupeUnionType,
  type GeneratorVerbOptions,
  getUniqueName,
} from '@orval/core';

import { getAngularResponseType } from './client';
import type { RequestError } from './framework-adapter';

const ERROR_CLASS = 'HttpErrorResponse';

// `$` cannot appear in a schema's type name, so no type can clash with this one.
const ERROR_TYPE = '$HttpErrorResponseWithBody';

/**
 * `HttpClient` rejects with an `HttpErrorResponse`, whose `error` holds the
 * response body. The type is an interface that extends the class, so that an
 * `instanceof` check keeps the type of the body. See #4939.
 */
export const getAngularRequestError = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
): RequestError => {
  const { response } = verbOptions;
  const { reservedSchemaNames } = context;
  // A schema can have the name of the class, which then gets an alias.
  const binding = reservedSchemaNames?.has(ERROR_CLASS)
    ? getUniqueName(`Angular${ERROR_CLASS}`, reservedSchemaNames)
    : ERROR_CLASS;

  // `HttpClient` does not parse the error body of a text or blob request.
  const bodies = getAngularResponseType(verbOptions, context).values.map(
    (responseType) => {
      if (responseType === 'text') return 'string';
      if (responseType === 'blob') return response.blobTypeName ?? 'Blob';
      return response.definition.errors || 'unknown';
    },
  );
  const body = bodies.includes('unknown')
    ? 'unknown'
    : dedupeUnionType(bodies.join(' | '));

  return {
    type: `${ERROR_TYPE}<${body}>`,
    import: {
      name: ERROR_CLASS,
      ...(binding !== ERROR_CLASS && { alias: binding }),
      importPath: '@angular/common/http',
    },
    declaration: {
      name: ERROR_TYPE,
      exported: false,
      code: `interface ${ERROR_TYPE}<TBody> extends ${binding} {\n  readonly error: TBody | null;\n}\n`,
    },
  };
};
