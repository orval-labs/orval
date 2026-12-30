import {
  type GeneratorImport,
  type GeneratorVerbOptions,
  getArrayResponseSchema,
  getSchemaOutputTypeRef,
  getSchemaValueRef,
  getStandardSchemaLibrary,
  hasSchemaImport,
  isBinaryResponseType,
  isBodylessResponse,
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

/**
 * The JSON branches of a multi-content response that each parse with their
 * own schema in the `accept` dispatch, one per media type. A bodyless
 * sibling (a 204 recorded as `void`) is not a branch; the dispatch guards
 * its empty body instead. Empty when a single JSON value covers every
 * media type (the shared dispatch parses it), when no branch names a
 * schema, or when statuses share a media type with different schemas,
 * which `accept` cannot tell apart (#5053).
 */
export const getJsonBranchSchemas = (
  response: GeneratorVerbOptions['response'],
  override: GeneratorVerbOptions['override'],
  output: NormalizedOutputOptions,
) => {
  if (
    !override.angular.runtimeValidation.enabled ||
    !isZodSchemaOutput(output) ||
    getJsonSuccessValues(response).length <= 1
  ) {
    return [];
  }
  const byContentType = new Map<string, ResReqTypesValue>();
  for (const type of getSuccessTypes(response)) {
    if (
      !type.contentType ||
      !isJsonContentType(type.contentType) ||
      isBodylessResponse(type)
    ) {
      continue;
    }
    const seen = byContentType.get(type.contentType);
    if (seen && seen.value !== type.value) return [];
    byContentType.set(type.contentType, seen ?? type);
  }
  // Media types that only a parameter (or casing) tells apart cannot be
  // matched reliably once parameters are normalized away, so conflicting
  // schemas under one base type stay unparsed like a shared media type.
  const byBaseType = new Map<string, string>();
  for (const type of byContentType.values()) {
    const base = (type.contentType.split(';')[0] ?? '').trim().toLowerCase();
    const seen = byBaseType.get(base);
    if (seen && seen !== type.value) return [];
    byBaseType.set(base, type.value);
  }
  const branches = [...byContentType.values()].map((type) => ({
    contentType: type.contentType as string,
    value: type.value,
    schema: resolveValidatableSchema(response.imports, type.value, output),
  }));
  if (!branches.some(({ schema }) => schema)) return [];
  // Only a referenced response gets a deserializer that converts each
  // media type; inline JSON media types keep their date strings, which a
  // `zod.date()` schema would reject, so those branches stay unparsed
  // under `useDatesTransform` as they were (#5053).
  if (
    override.useDatesTransform &&
    !getStandardSchemaLibrary(output) &&
    (byContentType.size > 1 ||
      getSuccessTypes(response).some(
        (type) => isBodylessResponse(type) || !type.contentType,
      ))
  ) {
    const bodyBearing = response.types.success.filter(
      (type) => !isBodylessResponse(type) && !!type.contentType,
    );
    const referenced =
      bodyBearing.length === 1 &&
      !!bodyBearing[0].representations &&
      !!bodyBearing[0].additionalRepresentations?.length;
    if (!referenced) return [];
  }
  return branches;
};

/** Service methods, including mutations in resource files, share these bindings. */
export const getHttpClientResponseSchemas = (
  { response, override, mutator }: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
  multiContent: boolean,
) => {
  const { imports } = response;
  if (mutator) return { imports, parsedSchemas: [] };
  if (
    isStringNextToBodyless(response) &&
    (output.override.useBrandedTypes || multiContent)
  ) {
    return {
      imports: omitSuccessImports(response).imports,
      parsedSchemas: [],
    };
  }
  if (
    !override.angular.runtimeValidation.enabled ||
    !isZodSchemaOutput(output)
  ) {
    return { imports, parsedSchemas: [] };
  }

  const jsonValues = getJsonSuccessValues(response);
  // Each JSON branch is parsed with the schema it names, not the alias
  // union of every media type a referenced response lists (#5053).
  const branchSchemas = multiContent
    ? getJsonBranchSchemas(response, override, output).flatMap(
        ({ schema }) => schema ?? [],
      )
    : [];
  const parsed =
    multiContent && jsonValues.length !== 1
      ? undefined
      : ((multiContent
          ? resolveValidatableSchema(imports, jsonValues[0], output)
          : undefined) ??
        resolveValidatableSchema(imports, response.definition.success, output));
  const parsedSchemas = branchSchemas.length
    ? branchSchemas
    : parsed
      ? [parsed]
      : [];
  if (parsedSchemas.length) {
    // A JSON branch is typed with the output of the schema it names,
    // which an alias parse does not import (#5053).
    const branchNames = new Set(
      jsonValues.flatMap(
        (value) =>
          resolveValidatableSchema(imports, value, output)?.importNames ?? [],
      ),
    );
    for (const schema of parsedSchemas) {
      for (const name of schema.importNames) branchNames.delete(name);
    }
    return {
      imports: [...imports, ...getOutputImports(branchNames)],
      parsedSchemas,
    };
  }

  // A status union has no single parser. ClientResult still references the
  // output types of its JSON members, including the elements of inline arrays.
  const names = new Set(
    jsonValues.flatMap(
      (value) =>
        resolveValidatableSchema(imports, value, output)?.importNames ?? [],
    ),
  );
  return {
    imports: [...imports, ...getOutputImports(names)],
    parsedSchemas,
  };
};

export const getOutputImports = (
  names: ReadonlySet<string>,
): GeneratorImport[] =>
  [...names].map((name) => ({
    name: getSchemaOutputTypeRef(name),
    zodBaseName: name,
  }));
