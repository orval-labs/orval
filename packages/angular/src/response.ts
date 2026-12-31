import {
  type GeneratorImport,
  type GeneratorVerbOptions,
  getArrayResponseSchema,
  getSchemaOutputTypeRef,
  getSchemaValueRef,
  hasSchemaImport,
  isBinaryResponseType,
  isStringNextToBodyless,
  type NormalizedOutputOptions,
  omitSuccessImports,
} from '@orval/core';

import { isJsonContentType, isPrimitiveType, isZodSchemaOutput } from './utils';

// getResponse uses the first default representation for definition.success
// when there are no 2xx responses. Read and decode that same representation.
export const withDefaultSuccess = (
  response: GeneratorVerbOptions['response'],
) => {
  if (response.types.success.length > 0) return response;
  const fallback = response.types.errors.find(({ key }) => key === 'default');
  return fallback
    ? {
        ...response,
        isBlob: isBinaryResponseType(fallback),
        types: { ...response.types, success: [fallback] },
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

export const getTypeNameFromOriginalSchema = (
  schema: unknown,
  fallback = 'unknown',
): string => {
  if (!schema || typeof schema !== 'object') return fallback;
  const ref = (schema as { $ref?: unknown }).$ref;
  if (typeof ref === 'string') {
    const name = ref.split('/').pop();
    return name || fallback;
  }
  const typeValue = (schema as { type?: unknown }).type;
  const type = Array.isArray(typeValue)
    ? (typeValue as unknown[])[0]
    : typeValue;
  switch (type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'array':
    case 'object':
      return 'unknown';
    default:
      break;
  }
  const constValue = (schema as { const?: unknown }).const;
  if (constValue !== undefined) {
    if (typeof constValue === 'string') return 'string';
    if (typeof constValue === 'number') return 'number';
    if (typeof constValue === 'boolean') return 'boolean';
  }
  const enumValues = (schema as { enum?: unknown }).enum;
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    const types = new Set(enumValues.map((value) => typeof value));
    if (types.size === 1) {
      const only = [...types][0];
      if (only === 'string') return 'string';
      if (only === 'number') return 'number';
      if (only === 'boolean') return 'boolean';
    }
  }
  return fallback;
};

export const getJsonSuccessValues = (
  response: GeneratorVerbOptions['response'],
) => [
  ...new Set(
    response.types.success.flatMap((type) => {
      const representations = [
        type,
        ...(type.additionalRepresentations ?? []).map((representation) => ({
          contentType: representation.contentType,
          value: getTypeNameFromOriginalSchema(
            representation.originalSchema,
            type.value,
          ),
        })),
      ];
      return representations
        .filter(
          ({ contentType }) => !!contentType && isJsonContentType(contentType),
        )
        .map(({ value }) => value);
    }),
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
  const parsed =
    resolveValidatableSchema(imports, response.definition.success, output) ??
    (multiContent && jsonValues.length === 1
      ? resolveValidatableSchema(imports, jsonValues[0], output)
      : undefined);
  if (parsed) return { imports, parsed };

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
