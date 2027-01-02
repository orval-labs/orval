import {
  type ContextSpec,
  generalJSTypesWithArray,
  type GeneratorImport,
  getGlobalTypeNames,
  type GlobalMockOptions,
  isBinaryContentType,
  isBrandablePrimitiveSchema,
  isFunction,
  isOctetStreamContentType,
  type MockOptions,
  type NormalizedOverrideOutput,
  type OpenApiDocument,
  type OpenApiReferenceObject,
  type OpenApiSchemaObject,
  resolveRef,
  toObjectSchema,
  type ResReqTypesValue,
  stringify,
} from '@orval/core';

import { formatSchemaExampleValue } from '../faker/format-example-value';
import { getMockScalar } from '../faker/getters';
import {
  appendImportsDelta,
  collectSplitMockTypeImports,
} from '../faker/imports';

function getMockPropertiesWithoutFunc(
  properties:
    | Record<string, unknown>
    | ((spec: OpenApiDocument) => Record<string, unknown>),
  spec: OpenApiDocument,
) {
  const resolvedProperties =
    typeof properties === 'function' ? properties(spec) : properties;
  const mockProperties: Record<string, string> = {};

  for (const [key, value] of Object.entries(resolvedProperties)) {
    const implementation = isFunction(value)
      ? `(${String(value)})()`
      : (stringify(value) ?? 'undefined');

    mockProperties[key] = implementation.replaceAll(
      /import_faker\.defaults|import_faker\.faker|_faker\.faker/g,
      'faker',
    );
  }

  return mockProperties;
}

export function getMockWithoutFunc(
  spec: OpenApiDocument,
  override?: NormalizedOverrideOutput,
): MockOptions {
  const operations = override?.operations
    ? (() => {
        const operationMocks: Exclude<MockOptions['operations'], undefined> =
          {};

        for (const [key, value] of Object.entries(override.operations)) {
          if (!value?.mock?.properties) {
            continue;
          }

          operationMocks[key] = {
            properties: getMockPropertiesWithoutFunc(
              value.mock.properties,
              spec,
            ),
          };
        }

        return operationMocks;
      })()
    : undefined;
  const tags = override?.tags
    ? (() => {
        const tagMocks: Exclude<MockOptions['tags'], undefined> = {};

        for (const [key, value] of Object.entries(override.tags)) {
          if (!value?.mock?.properties) {
            continue;
          }

          tagMocks[key] = {
            properties: getMockPropertiesWithoutFunc(
              value.mock.properties,
              spec,
            ),
          };
        }

        return tagMocks;
      })()
    : undefined;
  const schemas = override?.mock?.schemas
    ? (() => {
        const schemaMocks: Exclude<MockOptions['schemas'], undefined> = {};

        for (const [key, value] of Object.entries(override.mock.schemas)) {
          // oxlint-disable-next-line typescript/no-unnecessary-condition
          if (!value?.properties) {
            continue;
          }

          schemaMocks[key] = {
            properties: getMockPropertiesWithoutFunc(value.properties, spec),
          };
        }

        return schemaMocks;
      })()
    : undefined;

  return {
    arrayMin: override?.mock?.arrayMin,
    arrayMax: override?.mock?.arrayMax,
    stringMin: override?.mock?.stringMin,
    stringMax: override?.mock?.stringMax,
    numberMin: override?.mock?.numberMin,
    numberMax: override?.mock?.numberMax,
    required: override?.mock?.required,
    nonNullable: override?.mock?.nonNullable,
    exactOptional: override?.mock?.exactOptional,
    fractionDigits: override?.mock?.fractionDigits,
    ...(override?.mock?.properties
      ? {
          properties: getMockPropertiesWithoutFunc(
            override.mock.properties,
            spec,
          ),
        }
      : {}),
    ...(override?.mock?.format
      ? {
          format: getMockPropertiesWithoutFunc(override.mock.format, spec),
        }
      : {}),
    ...(operations ? { operations } : {}),
    ...(tags ? { tags } : {}),
    ...(schemas ? { schemas } : {}),
  };
}

function getMockNumberOption(
  mockOptionsWithoutFunc: Record<string, unknown>,
  key: 'arrayMin' | 'arrayMax',
) {
  const value = mockOptionsWithoutFunc[key];
  return typeof value === 'number' ? value : undefined;
}

function getMockScalarJsTypes(
  definition: string,
  mockOptionsWithoutFunc: Record<string, unknown>,
  arrayName: string,
) {
  // `generalJSTypesWithArray` includes both `T[]` and `Array<T>`; treat them
  // the same so number/string keep their faker paths and other array JS types
  // (notably `unknown[]` from `items: {}`) stay assignable (#4728).
  const arrayGenericMatch = /^Array<(.+)>$/.exec(definition);
  const isArray = Boolean(arrayGenericMatch) || definition.endsWith('[]');
  const type = arrayGenericMatch
    ? arrayGenericMatch[1]
    : isArray
      ? definition.slice(0, -2)
      : definition;
  const arrayMin = getMockNumberOption(mockOptionsWithoutFunc, 'arrayMin');
  const arrayMax = getMockNumberOption(mockOptionsWithoutFunc, 'arrayMax');

  switch (type) {
    case 'number': {
      const numArrParts: string[] = [];
      if (arrayMin !== undefined) numArrParts.push(`min: ${arrayMin}`);
      if (arrayMax !== undefined) numArrParts.push(`max: ${arrayMax}`);
      const numArrArg =
        numArrParts.length > 0 ? `{${numArrParts.join(', ')}}` : '';
      return isArray
        ? `${arrayName}.from({length: faker.number.int(${numArrArg})}, () => faker.number.int())`
        : 'faker.number.int()';
    }
    case 'string': {
      const strArrParts: string[] = [];
      if (arrayMin !== undefined) strArrParts.push(`min: ${arrayMin}`);
      if (arrayMax !== undefined) strArrParts.push(`max: ${arrayMax}`);
      const strArrArg =
        strArrParts.length > 0 ? `{${strArrParts.join(', ')}}` : '';
      return isArray
        ? `${arrayName}.from({length: faker.number.int(${strArrArg})}, () => faker.word.sample())`
        : 'faker.word.sample()';
    }
    default: {
      // Prefer a type-correct empty array over `undefined` for JS-type arrays
      // such as `unknown[]`. With multiple response content types those
      // `undefined`s are wrapped in `faker.helpers.arrayElement([...])` and
      // fail assignability to `T[]` (#4728).
      return isArray ? '[]' : 'undefined';
    }
  }
}

interface GetResponsesMockDefinitionOptions {
  operationId: string;
  tags: string[];
  returnType: string;
  responses: ResReqTypesValue[];
  mockOptionsWithoutFunc: Record<string, unknown>;
  transformer?: (value: unknown, definition: string) => string;
  context: ContextSpec;
  mockOptions?: GlobalMockOptions;
  splitMockImplementations: string[];
}

function getExampleEntries(examples: unknown): unknown[] {
  if (Array.isArray(examples)) {
    return examples;
  }

  if (examples && typeof examples === 'object') {
    return Object.values(examples as Record<string, unknown>);
  }

  return [];
}

function unwrapExampleValue(example: unknown): unknown {
  if (example && typeof example === 'object' && 'value' in example) {
    return (example as { value?: unknown }).value;
  }

  return example;
}

/** Whether a value of the schema, or of any schema it composes, is an object or array. */
function isStructuredSchema(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  seenRefs: ReadonlySet<string> = new Set(),
): boolean {
  const ref =
    typeof schema === 'object' && '$ref' in schema ? schema.$ref : undefined;
  if (typeof ref === 'string') {
    if (seenRefs.has(ref)) {
      return false;
    }
    seenRefs = new Set([...seenRefs, ref]);
  }

  const resolved = toObjectSchema(
    resolveRef<OpenApiSchemaObject>(schema as OpenApiReferenceObject, context)
      .schema,
  );
  const types = [resolved.type].flat();
  return (
    types.includes('object') ||
    types.includes('array') ||
    !!resolved.properties ||
    !!resolved.additionalProperties ||
    !!resolved.items ||
    [resolved.allOf, resolved.oneOf, resolved.anyOf].some((members) =>
      members?.some((member) => isStructuredSchema(member, context, seenRefs)),
    )
  );
}

/**
 * Whether the response body is structured. Core types every schema under a
 * binary media type as `Blob`, structured ones included, but those are still
 * mocked field by field and served as JSON (#2962).
 */
export function isStructuredResponse(
  { originalSchema }: ResReqTypesValue,
  context: ContextSpec,
): boolean {
  return (
    !!originalSchema &&
    typeof originalSchema === 'object' &&
    isStructuredSchema(originalSchema, context)
  );
}

/**
 * Whether core types the response as `Blob` and its body is raw binary data. A
 * referenced response has its alias as value, so its media type decides.
 */
export function isTypedBlobResponse(
  response: ResReqTypesValue,
  context: ContextSpec,
): boolean {
  return (
    (response.value === getGlobalTypeNames(context).blob ||
      isBinaryContentType(response.contentType)) &&
    !isStructuredResponse(response, context)
  );
}

export function getResponsesMockDefinition({
  operationId,
  tags,
  returnType,
  responses,
  mockOptionsWithoutFunc,
  transformer,
  context,
  mockOptions,
  splitMockImplementations,
}: GetResponsesMockDefinitionOptions) {
  const result = {
    definitions: [] as string[],
    imports: [] as GeneratorImport[],
  };
  const scalarMockOptions =
    mockOptions?.useExamples === undefined
      ? mockOptionsWithoutFunc
      : {
          ...mockOptionsWithoutFunc,
          useExamples: mockOptions.useExamples,
        };

  for (const response of responses) {
    const { value: definition, example, examples, imports, isRef } = response;
    let { originalSchema } = response;

    const schemaObject =
      originalSchema && typeof originalSchema === 'object'
        ? originalSchema
        : undefined;

    const brandCast =
      context.output.override.useBrandedTypes &&
      isRef &&
      schemaObject &&
      isBrandablePrimitiveSchema(
        resolveRef<OpenApiSchemaObject>(
          schemaObject as OpenApiReferenceObject,
          context,
        ).schema,
      )
        ? ` as ${definition}`
        : '';

    if (context.output.override.mock?.useExamples || mockOptions?.useExamples) {
      const exampleValue = unwrapExampleValue(
        example ??
          schemaObject?.example ??
          getExampleEntries(examples)[0] ??
          getExampleEntries(schemaObject?.examples)[0],
      );

      if (exampleValue !== undefined) {
        const formatted = `${formatSchemaExampleValue(
          exampleValue,
          originalSchema,
          context,
          result.imports,
        )}${brandCast}`;
        result.definitions.push(
          transformer ? transformer(formatted, returnType) : formatted,
        );
        continue;
      }
    }

    const scalarDefinition =
      context.output.override.useReadonlyArrays && definition
        ? definition.replace(/^readonly /, '')
        : definition;
    const hasBoundedUnknownArray =
      scalarDefinition === 'unknown[]' &&
      schemaObject?.type === 'array' &&
      (schemaObject.items === undefined || schemaObject.items === true) &&
      (schemaObject.minItems ?? 0) > 0;
    if (
      !scalarDefinition ||
      (!hasBoundedUnknownArray &&
        generalJSTypesWithArray.includes(scalarDefinition))
    ) {
      const value = getMockScalarJsTypes(
        scalarDefinition,
        mockOptionsWithoutFunc,
        getGlobalTypeNames(context).array,
      );

      result.definitions.push(
        transformer ? transformer(value, returnType) : value,
      );
      continue;
    }

    if (
      !originalSchema &&
      // A response component can have the name `Blob` too.
      (['Blob', getGlobalTypeNames(context).blob].includes(definition) ||
        isTypedBlobResponse(response, context))
    ) {
      originalSchema = { type: 'string', format: 'binary' };
    } else if (!originalSchema) {
      continue;
    }

    const resolvedSchema = toObjectSchema(
      resolveRef<OpenApiSchemaObject>(
        originalSchema as OpenApiReferenceObject,
        context,
      ).schema,
    );

    // `imports` belongs to the response type entry, which core shares across
    // operations that resolve the same schema. Mock resolution appends the
    // value imports it needs (`Object.values(Enum)`), and only the delta is
    // reported below, so work on a copy: mutating the shared array would leak
    // mock-only value imports into every later client that imports the same
    // schema, turning its `import type` into a value import (#3931).
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    const responseImports = imports ? [...imports] : [];
    const importsBefore = responseImports.length;
    const isBinaryMediaBlob =
      isTypedBlobResponse(response, context) &&
      !!response.contentType &&
      isBinaryContentType(response.contentType);
    const mockSchema =
      isBinaryMediaBlob &&
      resolvedSchema.format !== 'binary' &&
      !(
        isOctetStreamContentType(resolvedSchema.contentMediaType) &&
        !resolvedSchema.contentEncoding
      )
        ? {
            ...(resolvedSchema as Record<string, unknown>),
            format: 'binary',
          }
        : (resolvedSchema as Record<string, unknown>);

    const scalar = getMockScalar({
      item: {
        ...mockSchema,
        name: definition,
        ...(context.output.override.enumGenerationType === 'enum' && isRef
          ? { isRef: true }
          : {}),
      },
      imports: responseImports,
      mockOptions: scalarMockOptions,
      operationId,
      tags,
      context,
      existingReferencedProperties: [],
      splitMockImplementations,
      allowOverride: true,
    });

    appendImportsDelta(result.imports, responseImports, importsBefore);
    if (scalar.imports !== responseImports) {
      appendImportsDelta(result.imports, scalar.imports, 0);
    }
    const value = `${scalar.value}${brandCast}`;
    result.definitions.push(
      transformer ? transformer(value, returnType) : value,
    );
  }

  appendImportsDelta(
    result.imports,
    collectSplitMockTypeImports(splitMockImplementations),
    0,
  );

  return result;
}

interface GetMockDefinitionOptions {
  operationId: string;
  tags: string[];
  returnType: string;
  responses: ResReqTypesValue[];
  imports: GeneratorImport[];
  override: NormalizedOverrideOutput;
  transformer?: (value: unknown, definition: string) => string;
  context: ContextSpec;
  mockOptions?: GlobalMockOptions;
  splitMockImplementations: string[];
}

export function getMockDefinition({
  operationId,
  tags,
  returnType,
  responses,
  override,
  transformer,
  context,
  mockOptions,
  splitMockImplementations,
}: GetMockDefinitionOptions) {
  const mockOptionsWithoutFunc = getMockWithoutFunc(context.spec, override);

  const { definitions, imports } = getResponsesMockDefinition({
    operationId,
    tags,
    returnType,
    responses,
    mockOptionsWithoutFunc,
    transformer,
    context,
    mockOptions,
    splitMockImplementations,
  });

  return {
    definition: '[' + definitions.join(', ') + ']',
    definitions,
    imports,
  };
}

export function getMockOptionsDataOverride(
  operationTags: string[],
  operationId: string,
  override: NormalizedOverrideOutput,
) {
  const responseOverride =
    override.operations[operationId]?.mock?.data ??
    operationTags
      .map((operationTag) => override.tags[operationTag]?.mock?.data)
      .find((e) => e !== undefined);
  const implementation = isFunction(responseOverride)
    ? `(${String(responseOverride)})()`
    : stringify(responseOverride);

  return implementation?.replaceAll(
    /import_faker\.defaults|import_faker\.faker|_faker\.faker/g,
    'faker',
  );
}
