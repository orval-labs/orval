import {
  type GeneratorImport,
  type GeneratorVerbOptions,
  getArrayResponseSchema,
  getSchemaOutputTypeRef,
  getSchemaValueRef,
  hasSchemaImport,
  isBinaryResponseType,
  isStringNextToBodyless,
  isTextContentType,
  type NormalizedOutputOptions,
  type ResReqTypesValue,
  omitSuccessImports,
} from '@orval/core';

import { isJsonContentType, isPrimitiveType, isZodSchemaOutput } from './utils';

// getResponse uses the first default representation for definition.success
// when there are no 2xx responses. Read and decode that same representation:
// a referenced response lists its further media types on it, and expanding
// them would give `default` the `accept` branches an inline `default`, read
// through its first media type alone, never gets (#5053).
export const withDefaultSuccess = (
  response: GeneratorVerbOptions['response'],
) => {
  if (response.types.success.length > 0) return response;
  const fallback = response.types.errors.find(({ key }) => key === 'default');
  return fallback
    ? {
        ...response,
        isBlob: isBinaryResponseType(fallback),
        types: {
          ...response.types,
          success: [{ ...fallback, additionalRepresentations: undefined }],
        },
      }
    : response;
};

/** The expression, output type and bindings of a named schema or inline array. */
export const resolveValidatableSchema = (
  imports: readonly { name: string }[],
  value: string,
  output: NormalizedOutputOptions,
  toValueRef = getSchemaValueRef,
) => {
  if (isPrimitiveType(value)) return undefined;
  if (hasSchemaImport(imports, value)) {
    return {
      outputTypeRef: getSchemaOutputTypeRef(value),
      schemaRef: toValueRef(value),
      importNames: [value],
    };
  }
  const array = getArrayResponseSchema(imports, value, toValueRef, output);
  return array && { ...array, importNames: array.elementNames };
};

/**
 * The success types with one entry per media type. A referenced response
 * names one alias for all of them and lists the rest as
 * `additionalRepresentations`; `representations` carries the type of each
 * one, which is what an `accept` branch is typed with (#5053). A media type
 * without a resolved type (no schema, or a caller that did not resolve
 * representations) keeps the alias for JSON and the raw body type otherwise.
 */
export const getSuccessTypes = (
  response: GeneratorVerbOptions['response'],
): ResReqTypesValue[] =>
  response.types.success.flatMap((type) => {
    if (!type.additionalRepresentations?.length) return [type];
    const branches = [
      { contentType: type.contentType, originalSchema: type.originalSchema },
      ...type.additionalRepresentations,
    ];
    return branches.map(({ contentType, originalSchema }) => {
      const representation = type.representations?.find(
        (entry) => entry.contentType === contentType,
      );
      if (representation) return { ...representation, key: type.key };
      return {
        ...type,
        contentType,
        originalSchema,
        additionalRepresentations: undefined,
        representations: undefined,
        // `text/json` is read as JSON, so it keeps the alias type.
        value:
          contentType && isJsonContentType(contentType)
            ? type.value
            : isTextContentType(contentType)
              ? 'string'
              : contentType
                ? (response.blobTypeName ?? 'Blob')
                : type.value,
      };
    });
  });

/**
 * Whether a non-JSON branch names a type of its own, which the alias
 * union holds but the JSON branch is not typed with (#5053).
 */
export const aliasAddsType = (
  response: GeneratorVerbOptions['response'],
): boolean =>
  getSuccessTypes(response).some(
    ({ contentType, value }) =>
      !!contentType &&
      !isJsonContentType(contentType) &&
      value !== 'string' &&
      value !== (response.blobTypeName ?? 'Blob'),
  );

export const getJsonSuccessValues = (
  response: GeneratorVerbOptions['response'],
) => [
  ...new Set(
    getSuccessTypes(response)
      .filter(
        ({ contentType }) => !!contentType && isJsonContentType(contentType),
      )
      .map(({ value }) => value),
  ),
];

/** Service methods, including mutations in resource files, share these bindings. */
export const getHttpClientResponseSchemas = (
  { response, override, mutator }: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
  multiContent: boolean,
) => {
  const { imports } = response;
  if (mutator) return { imports };
  if (
    isStringNextToBodyless(response) &&
    (output.override.useBrandedTypes || multiContent)
  ) {
    return { imports: omitSuccessImports(response).imports };
  }
  if (
    !override.angular.runtimeValidation.enabled ||
    !isZodSchemaOutput(output)
  ) {
    return { imports };
  }

  const jsonValues = getJsonSuccessValues(response);
  // The JSON branch is parsed with the schema it names, not the alias
  // union of every media type a referenced response lists (#5053).
  const parsed =
    multiContent && jsonValues.length !== 1
      ? undefined
      : ((multiContent
          ? resolveValidatableSchema(imports, jsonValues[0], output)
          : undefined) ??
        resolveValidatableSchema(imports, response.definition.success, output));
  if (parsed) {
    // The JSON branch is typed with the output of the schema it names,
    // which the alias parse does not import (#5053).
    const branchNames = new Set(
      jsonValues.flatMap(
        (value) =>
          resolveValidatableSchema(imports, value, output)?.importNames ?? [],
      ),
    );
    for (const name of parsed.importNames) branchNames.delete(name);
    return { imports: [...imports, ...getOutputImports(branchNames)], parsed };
  }

  // A status union has no single parser. ClientResult still references the
  // output types of its JSON members, including the elements of inline arrays.
  const names = new Set(
    jsonValues.flatMap(
      (value) =>
        resolveValidatableSchema(imports, value, output)?.importNames ?? [],
    ),
  );
  return { imports: [...imports, ...getOutputImports(names)] };
};

export const getOutputImports = (
  names: ReadonlySet<string>,
): GeneratorImport[] =>
  [...names].map((name) => ({
    name: getSchemaOutputTypeRef(name),
    zodBaseName: name,
  }));
