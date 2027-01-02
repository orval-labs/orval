/* oxlint-disable unicorn/no-array-reduce */

import {
  allocateConstName,
  camel,
  type CircularRefTarget,
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientGeneratorsBuilder,
  type ContextSpec,
  type DecodeStep,
  findCustomFormatType,
  findMediaType,
  generateMutator,
  type GeneratorDependency,
  type GeneratorImport,
  type GeneratorMutator,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getAtPath,
  getCustomFormatType,
  getFormDataFieldFileType,
  getGlobalTypeNames,
  getModuleIdentifiers,
  getReferencedFormatTypeImports,
  getRefInfo,
  isDateFormatType,
  isDynamicReference,
  isObject,
  isOctetStreamContentType,
  isSchemaNullable,
  type JsonInputContext,
  type NormalizedOverrideOutput,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiParameterObject,
  type OpenApiPathItemObject,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiResponseObject,
  type OpenApiSchemaObject,
  OutputClient,
  pascal,
  resolveRef,
  safeNumericConstraint,
  type SchemaExtension,
  toObjectSchema,
  type ZodCoerceType,
} from '@orval/core';

import { getJsonDecoding } from './all-of';
import { type CircularRef, getCircularRef } from './circular-refs';
import {
  assertZodTarget,
  getParameterFunctions,
  getZodImportSource,
  getZodTypeName,
  resolveIsZodV4,
  supportsZodXor,
} from './compatible-v4';
import {
  getSchemaNodeKey,
  hasEmittedZod3Default,
  isDateSchema,
  isFilledDefault,
  resolveDefaultSchema,
} from './defaults';
import {
  dereference,
  tryResolveRefSchema,
  usesReusableSchemas,
} from './dereference';
import { renderZodExport, zodMiniCall } from './export-emitter';
import {
  isComponentSchemaRef,
  type ZodParamsInjection,
  type ZodValidationSchemaDefinition,
} from './ir';
import {
  getBlobFunctions,
  type GetCircularDefinition,
  getItemContext,
  getPropertyContext,
  isObjectFunction,
  isUnionFunction,
  type NamedRefArgs,
} from './json-input';
import {
  mergeRefinementImports,
  parseZodValidationSchemaDefinition,
} from './render';
import { generateZodValidationSchemaDefinition } from './schema-definition';
import {
  dereferenceCircular,
  getCircularModelType,
  getModelRenames,
  type GetModelType,
  getObjectLevel,
  getRequiredByMember,
  inlineCircularMembers,
  removeDirectionalProperties,
  type RequestSchemaNames,
  resolveUnionMemberSchema,
  resolveZodType,
} from './schema-helpers';
import {
  areExclusive,
  joinPath,
  reportIgnoredKeywords,
  reportUnsupported,
  withoutUnsupportedError,
} from './unsupported';
import { isWireStep } from './zod-intersection-workaround';

export type {
  ZodMetaArgs,
  ZodParamsContext,
  ZodParamsInjection,
  ZodValidationSchemaDefinition,
} from './ir';
export { dereference } from './dereference';
export {
  predefinedZodFormats,
  type RequestSchemaNames,
} from './schema-helpers';
export {
  mergeRefinementImports,
  parseZodValidationSchemaDefinition,
} from './render';
export { generateZodValidationSchemaDefinition } from './schema-definition';

export const getZodDependencies: ClientDependenciesBuilder = (
  _hasGlobalMutator,
  _hasParamsSerializerOptions,
  _packageJson,
  _httpClient,
  _hasTagsMutator,
  override,
): GeneratorDependency[] => [
  {
    exports: [
      {
        default: false,
        name: 'zod',
        syntheticDefaultImport: false,
        namespaceImport: true,
        values: true,
      },
    ],
    dependency: getZodImportSource(override?.zod.variant),
  },
];

/**
 * Rewrites the items of a multipart array that are files, also as members of a
 * `oneOf` or `anyOf`, so that the array is generated like any other one.
 * Returns `undefined` when no item is a file.
 *
 * `original` is `items` before its references were resolved. Members that are
 * not files are taken from there.
 */
const toFileItems = (
  items: OpenApiSchemaObject,
  original: unknown,
  contentType: string | undefined,
  context: ContextSpec,
  path: string,
): OpenApiNonBooleanSchemaObject | undefined => {
  if (typeof items !== 'object') return undefined;
  const { override } = context.output;
  // What the type generator does not type as a file, whatever its media type.
  // The generic path already makes a `format: binary` item a Blob.
  if (
    resolveZodType(items) === 'never' ||
    items.const !== undefined ||
    items.format === 'binary' ||
    isDateFormatType(items.format, override) ||
    getCustomFormatType(items, override)
  ) {
    return undefined;
  }

  const unionKey = items.oneOf ? 'oneOf' : items.anyOf ? 'anyOf' : undefined;
  if (unionKey) {
    const originalMembers = isObject(original) ? original[unionKey] : undefined;
    const members = items[unionKey] as OpenApiSchemaObject[];
    const originals = Array.isArray(originalMembers)
      ? (originalMembers as OpenApiSchemaObject[])
      : members;
    const files = members.map((member, index) =>
      toFileItems(
        member,
        originals[index],
        contentType,
        context,
        joinPath(path, `${unionKey}[${index}]`),
      ),
    );
    if (!files.some(Boolean)) return undefined;
    reportIgnoredKeywords(items, context, path);
    const { [unionKey]: _, ...siblings } = items;
    // A text member becomes a union, which hides that the members of a `oneOf`
    // are exclusive. Where they are, `anyOf` accepts the same values.
    const isExclusive =
      unionKey === 'oneOf' &&
      areExclusive(
        members.map((member) =>
          typeof member === 'object' ? member : undefined,
        ),
      );
    return {
      ...siblings,
      [isExclusive ? 'anyOf' : unionKey]: files.map(
        (file, index) => file ?? originals[index],
      ),
    };
  }

  const fileType = getFormDataFieldFileType(items, contentType);
  if (!fileType) return undefined;
  // The rewrite drops or moves the keywords, so report them where they are.
  reportIgnoredKeywords(items, context, path);
  const file: OpenApiNonBooleanSchemaObject = {
    type: 'string',
    contentMediaType: 'application/octet-stream',
  };
  if (fileType === 'binary') {
    return {
      ...file,
      ...(isSchemaNullable(items) && { type: ['string', 'null'] }),
      ...(items.description && { description: items.description }),
    };
  }
  // The keywords of a text item constrain the string, not the file.
  const { contentMediaType: _, ...text } = items;
  // The client makes a text file of a string.
  return context.jsonInput ? text : { anyOf: [file, text] };
};

// Whether items from `toFileItems` are files only, so that no default fits.
const isFileOnly = (items: OpenApiSchemaObject): boolean => {
  if (typeof items !== 'object') return false;
  const members = (items.oneOf ?? items.anyOf) as
    | OpenApiSchemaObject[]
    | undefined;
  return members
    ? members.every((member) => isFileOnly(member))
    : items.format === 'binary' ||
        isOctetStreamContentType(items.contentMediaType);
};

/**
 * Generate zod schema for form-data request body.
 * Handles file type detection for top-level properties based on encoding.contentType
 * and contentMediaType. Mirrors type gen's resolveFormDataRootObject.
 */
export const generateFormDataZodSchema = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  name: string,
  strict: boolean,
  isZodV4: boolean,
  encoding?: Record<string, { contentType?: string }>,
  useReusableSchemas?: boolean,
  schemaExtension?: SchemaExtension,
  constNameRegistry?: Record<string, number>,
): ZodValidationSchemaDefinition => {
  if (typeof schema !== 'object') {
    return generateZodValidationSchemaDefinition(
      schema,
      context,
      name,
      strict,
      isZodV4,
      {
        required: true,
        useReusableSchemas,
        constNameRegistry,
        schemaExtension,
      },
    );
  }

  const formContext: ContextSpec = context.jsonInput
    ? { ...context, jsonInput: 'form', formEncoding: encoding }
    : context;

  // Precompute file type overrides for top-level properties only
  const propertyOverrides: Record<string, ZodValidationSchemaDefinition> = {};
  // Array properties whose items are files, with the items made explicit.
  const fileArrays: Record<string, OpenApiSchemaObject> = {};

  if (schema.properties) {
    for (const key of Object.keys(schema.properties)) {
      const propSchema = schema.properties[key];
      const resolvedPropSchema = propSchema
        ? dereference(
            propSchema as OpenApiSchemaObject | OpenApiReferenceObject,
            context,
            joinPath(name, key),
            // Only read for its file type; the property reports itself.
            { quiet: true },
          )
        : undefined;

      const fileType = resolvedPropSchema
        ? getFormDataFieldFileType(
            resolvedPropSchema,
            encoding?.[key]?.contentType,
          )
        : undefined;

      if (fileType) {
        const isRequired = schema.required?.includes(key);
        // This override replaces the whole property definition, so the usual
        // nullable/nullish handling never runs for it. A nullable part would
        // otherwise validate as non-null while the type generator emits
        // `Blob | File | null` (#4141). Same precedence as the main path.
        const isNullable =
          !!resolvedPropSchema && isSchemaNullable(resolvedPropSchema);
        const fileFunctions: [string, unknown][] =
          fileType === 'binary'
            ? getBlobFunctions(getPropertyContext(formContext))
            : // The client makes a text file of a string.
              [
                context.jsonInput
                  ? ['string', undefined]
                  : ['fileOrString', getGlobalTypeNames(context).blob],
              ];
        if (!isRequired && isNullable) {
          fileFunctions.push(['nullish', undefined]);
        } else if (isNullable) {
          fileFunctions.push(['nullable', undefined]);
        } else if (!isRequired) {
          fileFunctions.push(['optional', undefined]);
        }
        propertyOverrides[key] = { functions: fileFunctions, consts: [] };
      } else if (
        resolvedPropSchema?.items &&
        resolveZodType(resolvedPropSchema) === 'array'
      ) {
        const itemsPath = joinPath(joinPath(name, key), 'items');
        const resolvedItems = dereference(
          resolvedPropSchema.items as
            | OpenApiSchemaObject
            | OpenApiReferenceObject,
          context,
          itemsPath,
          { quiet: true },
        );
        const fileItems = toFileItems(
          resolvedItems,
          resolvedPropSchema.items,
          encoding?.[key]?.contentType,
          context,
          itemsPath,
        );
        if (fileItems) {
          // Only the items change, so the array keeps its bounds, default,
          // metadata and nullability.
          const fileArray = { ...resolvedPropSchema, items: fileItems };
          // A filled default has strings, which are not files. It is dropped,
          // like the default of a single file.
          if (isFilledDefault(fileArray.default) && isFileOnly(fileItems)) {
            delete fileArray.default;
          }
          fileArrays[key] = fileArray;
        }
      }
    }
  }

  // Delegate to generic handler with file type overrides
  return generateZodValidationSchemaDefinition(
    Object.keys(fileArrays).length > 0
      ? {
          ...schema,
          properties: { ...schema.properties, ...fileArrays },
        }
      : schema,
    formContext,
    name,
    strict,
    isZodV4,
    {
      required: true,
      propertyOverrides:
        Object.keys(propertyOverrides).length > 0
          ? propertyOverrides
          : undefined,
      useReusableSchemas,
      schemaExtension,
      constNameRegistry,
    },
  );
};

/**
 * Parse a request body or response into a zod validation schema definition.
 *
 * Selects the relevant content type — JSON (and `+json` vendor types),
 * `multipart/form-data`, or `application/x-www-form-urlencoded`, plus
 * `text/plain` for responses — and generates the matching schema, handling
 * array roots. The url-encoded string-contract rationale lives where the flag
 * is derived (see `isFormUrlEncoded` below).
 */
/**
 * Resolves one level of `$ref`, keeping keywords declared next to it (e.g.
 * `maxItems`) on top of the target, as `dereference` does, while leaving
 * nested refs untouched.
 */
const resolveShallow = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiSchemaObject => {
  const { $ref: _, ...siblings } = schema as Record<string, unknown>;
  const target = resolveRef<OpenApiSchemaObject>(
    schema as OpenApiReferenceObject,
    context,
  ).schema;
  return typeof target === 'boolean'
    ? target
    : ({ ...target, ...siblings } as OpenApiSchemaObject);
};

const parseBodyAndResponse = ({
  data,
  context,
  name,
  strict,
  generate,
  isZodV4,
  parseType,
  useReusableSchemas,
  schemaExtension,
}: {
  data:
    | OpenApiResponseObject
    | OpenApiRequestBodyObject
    | OpenApiReferenceObject
    | undefined;
  context: ContextSpec;
  name: string;
  strict: boolean;
  generate: boolean;
  isZodV4: boolean;
  parseType: 'body' | 'response';
  useReusableSchemas?: boolean;
  schemaExtension?: SchemaExtension;
}): {
  input: ZodValidationSchemaDefinition;
  isArray: boolean;
  rules?: {
    min?: number;
    max?: number;
  };
  urlEncoded?: boolean;
  /** The declared media type that `input` describes, if there are others. */
  mixedMediaType?: string;
} => {
  if (!data || !generate) {
    return {
      input: { functions: [], consts: [] },
      isArray: false,
    };
  }

  const resolvedRef = resolveRef(data, context).schema as
    | OpenApiResponseObject
    | OpenApiRequestBodyObject;

  // Only handle JSON, form-data and form-urlencoded here; other content types
  // (e.g., application/octet-stream) are skipped - unclear if this is correct
  // behavior for root-level binary/text bodies. The one exception is text/plain
  // responses, which are handled separately below (as a plain string schema).
  const contentEntries = Object.entries(resolvedRef.content ?? {});

  const jsonContent = contentEntries.find(
    isMediaType(
      // application/json
      // application/geo+json
      // application/ld+json
      // application/manifest+json
      // application/vnd.api+json (and other valid vendor subtypes)
      String.raw`^application\/([^/;]+\+)?json$`,
    ),
  );
  const formDataContent = contentEntries.find(
    isMediaType(String.raw`^multipart\/form-data$`),
  );
  // form-urlencoded bodies are plain objects serialized via URLSearchParams, so
  // they validate like JSON (no file fields) — emit a regular object schema.
  const formUrlEncodedContent = contentEntries.find(
    isMediaType(String.raw`^application\/x-www-form-urlencoded$`),
  );
  const [contentType, mediaType, declaredType] = jsonContent
    ? (['application/json', jsonContent[1], jsonContent[0]] as const)
    : formDataContent
      ? ([
          'multipart/form-data',
          formDataContent[1],
          formDataContent[0],
        ] as const)
      : formUrlEncodedContent
        ? ([
            'application/x-www-form-urlencoded',
            formUrlEncodedContent[1],
            formUrlEncodedContent[0],
          ] as const)
        : [undefined, undefined, undefined];
  const ifMixed = (declared: string | undefined) =>
    contentEntries.length > 1 ? declared : undefined;

  // url-encoded bodies serialize via URLSearchParams (strings only); the flag is
  // threaded into the generator so binary fields stay `string` at any depth.
  const isFormUrlEncoded = contentType === 'application/x-www-form-urlencoded';

  const schema = mediaType?.schema;

  if (!schema) {
    if (parseType === 'response') {
      const textPlainContent = contentEntries.find(
        isMediaType(String.raw`^text\/plain$`),
      );
      if (textPlainContent) {
        return {
          input: { functions: [['string', undefined]], consts: [] },
          isArray: false,
          mixedMediaType: ifMixed(textPlainContent[0]),
        };
      }
    }

    return {
      input: { functions: [], consts: [] },
      isArray: false,
    };
  }

  const encoding = mediaType.encoding;
  // Reusable schemas emit nested $refs by name, so only the top level
  // (`items` and the bounds below) is read here. Resolve one level instead of
  // inlining the whole tree, which grows exponentially on specs with widely
  // shared refs (e.g. Stripe runs out of memory).
  const resolvedJsonSchema = useReusableSchemas
    ? toObjectSchema(
        typeof schema === 'boolean' ? schema : resolveShallow(schema, context),
      )
    : dereference(schema, context, name);
  const directionalFlag = parseType === 'body' ? 'readOnly' : 'writeOnly';
  const isFormData = contentType === 'multipart/form-data';

  const hasPrefixItems =
    Array.isArray(resolvedJsonSchema.prefixItems) &&
    resolvedJsonSchema.prefixItems.length > 0;
  const type = hasPrefixItems ? resolveZodType(resolvedJsonSchema) : undefined;
  // A type union can generate a tuple for its array member.
  const generatesTuple =
    type === 'tuple' ||
    (typeof type === 'object' && type.multiType.includes('array'));
  // Composition currently renders its members without the sibling tuple.
  const hasComposition =
    resolvedJsonSchema.allOf ||
    resolvedJsonSchema.oneOf ||
    resolvedJsonSchema.anyOf;
  if (resolvedJsonSchema.items && (!generatesTuple || hasComposition)) {
    // Only the items and the bounds are rendered from the array itself.
    reportIgnoredKeywords(resolvedJsonSchema, context, name);
    // The root array renders only its items and bounds.
    const rootDropped = [
      ...(hasPrefixItems ? ['prefixItems'] : []),
      'enum',
      'const',
      'allOf',
      'oneOf',
      'anyOf',
      'format',
    ].filter(
      (key) =>
        (resolvedJsonSchema as Record<string, unknown>)[key] !== undefined,
    );
    if (
      (Array.isArray(resolvedJsonSchema.type) &&
        resolvedJsonSchema.type.includes('null')) ||
      (resolvedJsonSchema as { nullable?: unknown }).nullable === true
    ) {
      rootDropped.push('null');
    }
    if (rootDropped.length > 0) {
      reportUnsupported(
        context,
        `${rootDropped.map((key) => `\`${key}\``).join(', ')} on an array at the root of a body or response is not validated.`,
        name,
      );
    }
    // These reach `renderArrayWithBounds` and are emitted as bare expressions
    // (`.min(${min})`), so they get the same finite-number assertion the scalar
    // constraint block applies — nothing upstream validates them.
    const rawMin =
      resolvedJsonSchema.minimum ??
      resolvedJsonSchema.minLength ??
      resolvedJsonSchema.minItems;
    const rawMax =
      resolvedJsonSchema.maximum ??
      resolvedJsonSchema.maxLength ??
      resolvedJsonSchema.maxItems;
    const min = safeNumericConstraint(rawMin, 'minimum/minLength/minItems');
    const max = safeNumericConstraint(rawMax, 'maximum/maxLength/maxItems');

    // With useReusableSchemas the items keep their $refs for named-ref
    // emission, e.g. Pets = array of {$ref: Pet} emits Pet, not Pet inlined.
    const rawItems: OpenApiSchemaObject | OpenApiReferenceObject =
      resolvedJsonSchema.items;

    return {
      input: generateZodValidationSchemaDefinition(
        removeDirectionalProperties(rawItems, directionalFlag),
        isFormData && context.jsonInput
          ? getItemContext({ ...context, jsonInput: 'form' }, rawItems)
          : context,
        name,
        strict,
        isZodV4,
        {
          required: true,
          path: joinPath(name, 'items'),
          useReusableSchemas,
          schemaExtension,
          urlEncoded: isFormUrlEncoded,
        },
      ),
      isArray: true,
      urlEncoded: isFormUrlEncoded,
      mixedMediaType: ifMixed(declaredType),
      rules: {
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
      },
    };
  }

  // When useReusableSchemas is on, pass the original schema (possibly a $ref)
  // directly to generateZodValidationSchemaDefinition so that component schema
  // references are emitted as named identifiers instead of being inlined.
  const effectiveSchema: OpenApiSchemaObject | OpenApiReferenceObject =
    removeDirectionalProperties(
      useReusableSchemas ? (schema as OpenApiSchemaObject) : resolvedJsonSchema,
      directionalFlag,
    );

  return {
    input: isFormData
      ? generateFormDataZodSchema(
          effectiveSchema,
          context,
          name,
          strict,
          isZodV4,
          encoding,
          useReusableSchemas,
          schemaExtension,
        )
      : generateZodValidationSchemaDefinition(
          effectiveSchema,
          context,
          name,
          strict,
          isZodV4,
          {
            required: true,
            useReusableSchemas,
            schemaExtension,
            urlEncoded: isFormUrlEncoded,
          },
        ),
    isArray: false,
    urlEncoded: isFormUrlEncoded,
    mixedMediaType: ifMixed(declaredType),
  };
};

const isMediaType =
  (pattern: string) =>
  ([contentType]: [string, object]): boolean =>
    new RegExp(pattern).test(contentType.split(';')[0].trim().toLowerCase());

const getSingleResponse = (
  responses:
    | Record<string, OpenApiResponseObject | OpenApiReferenceObject | undefined>
    | undefined,
) => {
  if (!responses) {
    return;
  }

  const otherSuccess = Object.entries(responses).find(
    ([code]) => code.startsWith('2') && code !== '204' && code !== '205',
  )?.[1];

  return (
    responses['200'] ??
    responses['2XX'] ??
    responses['2xx'] ??
    otherSuccess ??
    responses['204'] ??
    responses['205']
  );
};

// Parses the success response exactly as `generateZodRoute` does, so the
// predicates below describe the `<Operation>Response` that is actually emitted.
const parseResponseSchema = (
  {
    verb,
    pathRoute,
    override,
  }: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
) => {
  const isZodV4 = resolveIsZodV4(
    context.output.override.zod.version,
    context.output.packageJson,
  );
  const pathItem: OpenApiPathItemObject | undefined =
    context.spec.paths?.[pathRoute];

  return {
    isZodV4,
    ...parseBodyAndResponse({
      data: getSingleResponse(pathItem?.[verb]?.responses),
      context: { ...context, circularRefs: { isResponse: true } },
      name: 'response',
      strict: override.zod.strict.response,
      generate: override.zod.generate.response,
      isZodV4,
      parseType: 'response',
    }),
  };
};

/**
 * The declared media type that `<Operation>Response` describes, or `undefined`
 * when the success response declares no other one.
 */
export const getMixedResponseMediaType = (
  verbOptions: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
): string | undefined =>
  parseResponseSchema(verbOptions, context).mixedMediaType;

/** The success response is emitted as a plain `zod.object(...)`. */
export const isObjectResponseSchema = (
  verbOptions: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
): boolean => {
  // Per-status mode emits `<Operation><Status>Response` names instead.
  if (context.output.override.zod.generateEachHttpStatus) return false;

  const { input, isArray, isZodV4 } = parseResponseSchema(verbOptions, context);
  const [root, ...modifiers] = input.functions;
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (isArray || root === undefined) return false;
  // `zod.preprocess(...)` and zod v3 `.brand()` wrap the object.
  if (
    verbOptions.override.zod.preprocess?.response ||
    (verbOptions.override.zod.useBrandedTypes && !isZodV4)
  ) {
    return false;
  }

  const objectRoots = new Set(['object', 'looseObject', 'strictObject']);
  const objectModifiers = new Set(['strict', 'passthrough', 'describe']);

  return (
    objectRoots.has(root[0]) &&
    modifiers.every(([fn]) => objectModifiers.has(fn))
  );
};

/**
 * A `<Operation>Response` schema that can be converted to JSON Schema is
 * emitted for the success response.
 */
export const hasResponseSchema = (
  verbOptions: Pick<GeneratorVerbOptions, 'verb' | 'pathRoute' | 'override'>,
  context: ContextSpec,
): boolean => {
  // Per-status mode emits `<Operation><Status>Response` names instead.
  if (context.output.override.zod.generateEachHttpStatus) return false;

  const { input, isArray, isZodV4 } = parseResponseSchema(verbOptions, context);
  // No schema is emitted as `zod.void()` / `zod.unknown()`, and `void` cannot
  // even be converted to JSON Schema.
  if (!isArray && input.functions.length === 0) return false;

  // Wherever they appear in the schema, these root types cannot be exposed as
  // JSON Schema: `allOf` (also `oneOf` with sibling properties) renders as
  // `.and()`, which becomes an `allOf` of closed objects that rejects every
  // value; `zod.date()` (`useDates`) and `zod.instanceof()` (binary bodies)
  // make the conversion throw. Only the first function is the type: a later
  // `date` is the string `.date()` format validator.
  const unsupportedTypes = new Set(['allOf', 'date', 'instanceof']);
  const seenRefs = new Set<string>();
  const containsUnsupported = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(containsUnsupported);
    if (!isObject(value)) return false;
    if (Array.isArray(value.functions)) {
      const functions = value.functions as [string, unknown][];
      if (functions[0]?.[0] === 'namedRef') {
        const { circularRef } = functions[0][1] as NamedRefArgs;
        if (!circularRef || seenRefs.has(circularRef.key)) return false;
        seenRefs.add(circularRef.key);
        const circularContext = {
          ...context,
          circularRefs: { isResponse: true },
        };
        return containsUnsupported(
          generateZodValidationSchemaDefinition(
            dereferenceCircular(circularRef, circularContext),
            circularContext,
            'response',
            verbOptions.override.zod.strict.response,
            isZodV4,
            { required: true },
          ),
        );
      }
      return (
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        (functions[0] !== undefined && unsupportedTypes.has(functions[0][0])) ||
        // A key-renaming `.transform()`, and a `formatType` transform or
        // codec, have no JSON Schema representation.
        functions.some(
          ([fn]) => fn === 'renameKeys' || fn === 'transform' || fn === 'codec',
        ) ||
        functions.some(([, args]) => containsUnsupported(args))
      );
    }
    return Object.values(value).some(containsUnsupported);
  };

  return !containsUnsupported(input);
};

/**
 * Returns the `schema` a parameter declares when it is a direct
 * `#/components/schemas/*` `$ref`, following only parameter-level `$ref`s.
 * `resolveRef` would resolve that `$ref` too, losing the reusable schema.
 * `undefined` otherwise: any other schema is used as `resolveRef` resolved
 * it. (#4584)
 */
const getDeclaredComponentSchemaRef = (
  parameter: OpenApiParameterObject | OpenApiReferenceObject,
  context: ContextSpec,
): OpenApiReferenceObject | undefined => {
  let current: unknown = parameter;
  const visited = new Set<string>();
  while (isObject(current) && typeof current.$ref === 'string') {
    if (visited.has(current.$ref)) return undefined;
    visited.add(current.$ref);
    const { refPaths } = getRefInfo(current.$ref, context);
    current = refPaths ? getAtPath(context.spec, refPaths) : undefined;
  }
  const schema = isObject(current) ? current.schema : undefined;
  return isObject(schema) &&
    typeof schema.$ref === 'string' &&
    isComponentSchemaRef(schema.$ref)
    ? (schema as OpenApiReferenceObject)
    : undefined;
};

export const parseParameters = ({
  data,
  context,
  operationName,
  isZodV4,
  strict,
  generate,
  useReusableSchemas,
  schemaExtension,
}: {
  data: (OpenApiParameterObject | OpenApiReferenceObject)[] | undefined;
  context: ContextSpec;
  operationName: string;
  isZodV4: boolean;
  strict: {
    param: boolean;
    query: boolean;
    header: boolean;
    body: boolean;
    response: boolean;
  };
  generate: {
    param: boolean;
    query: boolean;
    header: boolean;
    body: boolean;
    response: boolean;
  };
  useReusableSchemas?: boolean;
  schemaExtension?: SchemaExtension;
}): {
  headers: ZodValidationSchemaDefinition;
  queryParams: ZodValidationSchemaDefinition;
  params: ZodValidationSchemaDefinition;
} => {
  if (!data) {
    return {
      headers: {
        functions: [],
        consts: [],
      },
      queryParams: {
        functions: [],
        consts: [],
      },
      params: {
        functions: [],
        consts: [],
      },
    };
  }

  const initialDefinitionsByParameters: Record<
    'headers' | 'queryParams' | 'params',
    Record<string, { functions: [string, unknown][]; consts: string[] }>
  > = {
    headers: {},
    queryParams: {},
    params: {},
  };

  const constNameRegistry: Record<string, number> = {};

  const defintionsByParameters = data.reduce((acc, val) => {
    const { schema: parameter }: { schema: OpenApiParameterObject } =
      resolveRef(val, context);

    // A query parameter can declare its schema under `content` instead.
    const ownSchema =
      'schema' in parameter
        ? parameter.schema
        : parameter.in === 'query'
          ? findMediaType(parameter.content, 'application/json')?.schema
          : undefined;

    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (ownSchema === undefined || !parameter.in || !parameter.name) {
      return acc;
    }

    // `resolveRef` also resolves a component `$ref` in the parameter's
    // `schema`, which would inline it. Keep the declared `$ref` so it stays a
    // named reference.
    const declaredSchema =
      (useReusableSchemas
        ? getDeclaredComponentSchemaRef(val, context)
        : undefined) ?? ownSchema;

    const parameterSchema =
      typeof declaredSchema === 'boolean'
        ? toObjectSchema(declaredSchema)
        : declaredSchema;

    if (
      parameter.in !== 'path' &&
      parameter.in !== 'query' &&
      parameter.in !== 'header'
    ) {
      return acc;
    }

    const mapStrict = {
      path: strict.param,
      query: strict.query,
      header: strict.header,
    };

    const mapGenerate = {
      path: generate.param,
      query: generate.query,
      header: generate.header,
    };

    // A location that is not generated is still walked, which keeps the
    // generated names stable, but it reports nothing.
    const parameterContext = mapGenerate[parameter.in]
      ? context
      : withoutUnsupportedError(context);

    // When useReusableSchemas is on, preserve `$ref` schemas verbatim so the
    // generator can take the namedRef path. We only shallow-clone to attach
    // the parameter-level `description` without mutating the shared ref object.
    // When off, fall back to dereferencing for backward compatibility.
    const schemaForGen: OpenApiSchemaObject | OpenApiReferenceObject =
      useReusableSchemas
        ? parameter.description
          ? Object.assign({}, parameterSchema, {
              description: parameter.description,
            })
          : parameterSchema
        : (() => {
            const dereferenced = dereference(
              parameterSchema,
              parameterContext,
              camel(`${operationName}-${parameter.in}-${parameter.name}`),
            );
            return { ...dereferenced, description: parameter.description };
          })();

    const definition = generateZodValidationSchemaDefinition(
      schemaForGen,
      parameterContext,
      camel(`${operationName}-${parameter.in}-${parameter.name}`),
      mapStrict[parameter.in],
      isZodV4,
      {
        required: parameter.required,
        useReusableSchemas,
        schemaExtension,
        constNameRegistry,
      },
    );

    if (parameter.in === 'header' && mapGenerate.header) {
      return {
        ...acc,
        headers: { ...acc.headers, [parameter.name]: definition },
      };
    }

    if (parameter.in === 'query' && mapGenerate.query) {
      if (
        !('schema' in parameter) &&
        context.output.client === OutputClient.HONO
      ) {
        definition.decodeJson = getJsonDecoding(definition);
      }
      return {
        ...acc,
        queryParams: { ...acc.queryParams, [parameter.name]: definition },
      };
    }

    if (parameter.in === 'path' && mapGenerate.path) {
      return {
        ...acc,
        params: { ...acc.params, [parameter.name]: definition },
      };
    }

    return acc;
  }, initialDefinitionsByParameters);

  const headers: ZodValidationSchemaDefinition = {
    functions: [],
    consts: [],
  };

  if (Object.keys(defintionsByParameters.headers).length > 0) {
    const parameterFunctions = getParameterFunctions(
      isZodV4,
      strict.header,
      defintionsByParameters.headers,
    );

    headers.functions.push(...parameterFunctions);
  }

  const queryParams: ZodValidationSchemaDefinition = {
    functions: [],
    consts: [],
  };

  if (Object.keys(defintionsByParameters.queryParams).length > 0) {
    const parameterFunctions = getParameterFunctions(
      isZodV4,
      strict.query,
      defintionsByParameters.queryParams,
    );

    queryParams.functions.push(...parameterFunctions);
  }

  const params: ZodValidationSchemaDefinition = {
    functions: [],
    consts: [],
  };

  if (Object.keys(defintionsByParameters.params).length > 0) {
    const parameterFunctions = getParameterFunctions(
      isZodV4,
      strict.param,
      defintionsByParameters.params,
    );

    params.functions.push(...parameterFunctions);
  }

  return {
    headers,
    queryParams,
    params,
  };
};

/**
 * Whether the type of the schema has an optional key that its model requires, so
 * the schema does not fit the type of its model without an assertion. That
 * happens where a recursive ref `lacksRequired`. Zod 3 also does it for each
 * value that can be `undefined`, which includes `unknown`.
 */
export const loosensRequiredKeys = (
  definition: ZodValidationSchemaDefinition,
  context: ContextSpec,
  isZodV4: boolean,
): boolean => {
  const unknownRefs = new Map<string, boolean>();
  const isUnknownRef = ({ sourceRef, circularRef }: NamedRefArgs): boolean => {
    if (circularRef) return false;
    const known = unknownRefs.get(sourceRef);
    if (known !== undefined) return known;
    // Ends a cycle of refs.
    unknownRefs.set(sourceRef, false);
    const target = tryResolveRefSchema(sourceRef, context);
    const result =
      target !== undefined &&
      isUnknown(
        generateZodValidationSchemaDefinition(
          target,
          context,
          'schema',
          false,
          false,
          { required: true, useReusableSchemas: true },
        ),
      );
    unknownRefs.set(sourceRef, result);
    return result;
  };
  const isUnknown = ({ functions }: ZodValidationSchemaDefinition): boolean => {
    const [first, ...rest] = functions;
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (!first || rest.some(([fn]) => fn === 'optional' || fn === 'nullish')) {
      return false;
    }
    const [fn, args] = first;
    if (fn === 'unknown' || fn === 'any') return true;
    if (isUnionFunction(fn)) {
      return (args as ZodValidationSchemaDefinition[]).some((member) =>
        isUnknown(member),
      );
    }
    if (fn === 'allOf') {
      return (args as ZodValidationSchemaDefinition[]).every((member) =>
        isUnknown(member),
      );
    }
    return fn === 'namedRef' && isUnknownRef(args as NamedRefArgs);
  };
  const isDefinition = (
    value: unknown,
  ): value is ZodValidationSchemaDefinition =>
    isObject(value) && Array.isArray(value.functions);
  const loosens = ({ functions }: ZodValidationSchemaDefinition): boolean =>
    functions.some(([fn, args]) => {
      if (fn === 'namedRef') return !!(args as NamedRefArgs).lacksRequired;
      if (isDefinition(args)) return loosens(args);
      const children: unknown[] =
        Array.isArray(args) || isObject(args) ? Object.values(args) : [];
      return children
        .filter((child) => isDefinition(child))
        .some(
          (child) =>
            (!isZodV4 && isObjectFunction(fn, args) && isUnknown(child)) ||
            loosens(child),
        );
    });
  return loosens(definition);
};

interface RenderedCircularEntry {
  key: string;
  target: CircularRefTarget;
  required: readonly string[];
  constName: string;
  step?: DecodeStep;
  schema: OpenApiSchemaObject;
  component: ReturnType<typeof parseZodValidationSchemaDefinition>;
  /** See `loosensRequiredKeys`. */
  needsAssertion: boolean;
  outputType: string;
  baseModelType?: string;
}

const findRenderedTarget = (
  circularRef: CircularRef,
  entries: readonly RenderedCircularEntry[],
  required: readonly string[] = [],
  step?: DecodeStep,
): RenderedCircularEntry | undefined =>
  entries.find(
    (entry) =>
      entry.target.key === circularRef.key &&
      entry.step === step &&
      entry.required.length === required.length &&
      entry.required.every((key, index) => key === required[index]),
  ) ?? entries.find((entry) => entry.target.key === circularRef.key);

const zod3SchemaAcceptsUndefined = (
  node: unknown,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  seen = new Set<object>(),
): boolean => {
  if (!isObject(node) || seen.has(node)) return false;
  if (hasEmittedZod3Default(node, context)) return true;
  const circularRef = getCircularRef(node);
  if (circularRef) {
    const entry = findRenderedTarget(circularRef, entries);
    return (
      !!entry &&
      affected.has(entry.key) &&
      isObject(entry.schema) &&
      hasEmittedZod3Default(entry.schema, context)
    );
  }
  seen.add(node);
  for (const key of ['oneOf', 'anyOf'] as const) {
    const members = node[key];
    if (
      Array.isArray(members) &&
      members.some((member) =>
        zod3SchemaAcceptsUndefined(member, context, entries, affected, seen),
      )
    ) {
      return true;
    }
  }
  return false;
};

const getObjectAdditionalProperties = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): OpenApiSchemaObject | undefined => {
  if (seen.has(schema)) return undefined;
  seen.add(schema);
  if (
    isObject(schema.additionalProperties) &&
    (getCircularRef(schema.additionalProperties) !== undefined ||
      Object.keys(schema.additionalProperties).length > 0)
  ) {
    return schema.additionalProperties as OpenApiSchemaObject;
  }
  if (Array.isArray(schema.allOf)) {
    for (const member of schema.allOf) {
      const resolved = resolveUnionMemberSchema(member, context);
      if (!resolved) continue;
      const found = getObjectAdditionalProperties(resolved, context, seen);
      if (found) return found;
    }
  }
  return undefined;
};

// Whether the object or a member of its `allOf` allows any extra key.
const allowsAnyExtraKey = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  seen = new Set<object>(),
): boolean => {
  if (seen.has(schema)) return false;
  seen.add(schema);
  const { additionalProperties } = schema;
  if (
    additionalProperties === true ||
    (isObject(additionalProperties) &&
      getCircularRef(additionalProperties) === undefined &&
      Object.keys(additionalProperties).length === 0)
  ) {
    return true;
  }
  return (Array.isArray(schema.allOf) ? schema.allOf : []).some((member) => {
    if (!isObject(member) || getCircularRef(member) !== undefined) return false;
    const resolved = resolveUnionMemberSchema(
      member as OpenApiSchemaObject,
      context,
    );
    return !!resolved && allowsAnyExtraKey(resolved, context, seen);
  });
};

/** Inlines the recursive members of a union where the validator does so. */
const inlineUnionMembers = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): { schema: OpenApiNonBooleanSchemaObject; context: ContextSpec } => {
  const inlined = schema.allOf
    ? schema
    : inlineCircularMembers(schema, context, '', false);
  return inlined === schema
    ? { schema, context }
    : {
        schema: inlined,
        context: {
          ...context,
          circularRefs: { ...context.circularRefs, isInlined: true },
        },
      };
};

/** The keys that a union, or an `allOf` around it, requires in each member. */
const getUnionRequired = (
  schema: OpenApiNonBooleanSchemaObject,
  extraRequired: readonly string[],
): string[] => [
  ...new Set([
    ...(Array.isArray(schema.required) ? schema.required : []),
    ...extraRequired,
  ]),
];

/**
 * Whether a Zod 3 recursive schema node's input type differs from its output
 * type due to a default (a default on a required position or component root, or
 * a reference to another affected recursive component).
 */
const schemaNeedsZod3Input = (
  node: unknown,
  extraRequired: readonly string[],
  isRequiredPosition: boolean,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  // A node can be reached again with other keys required, or as required itself.
  seen = new Map<string, Set<object>>(),
): boolean => {
  const seenKey = JSON.stringify([isRequiredPosition, ...extraRequired]);
  const visited = seen.get(seenKey) ?? new Set();
  seen.set(seenKey, visited);
  if (!isObject(node) || visited.has(node)) return false;
  if (isRequiredPosition && hasEmittedZod3Default(node, context)) return true;
  const circularRef = getCircularRef(node);
  if (circularRef) {
    const entry = findRenderedTarget(
      circularRef,
      entries,
      getRequiredByMember(circularRef, [...extraRequired], context),
    );
    return !!entry && affected.has(entry.key);
  }
  visited.add(node);

  let schema = node as OpenApiNonBooleanSchemaObject;
  ({ schema, context } = inlineUnionMembers(schema, context));
  if (
    schema.items !== undefined &&
    schemaNeedsZod3Input(
      schema.items,
      [],
      true,
      context,
      entries,
      affected,
      seen,
    )
  ) {
    return true;
  }
  if (
    Array.isArray(schema.prefixItems) &&
    schema.prefixItems.some((item) =>
      schemaNeedsZod3Input(item, [], true, context, entries, affected, seen),
    )
  ) {
    return true;
  }
  const additionalPropertiesSchema = getObjectAdditionalProperties(
    schema,
    context,
  );
  if (
    additionalPropertiesSchema !== undefined &&
    schemaNeedsZod3Input(
      additionalPropertiesSchema,
      [],
      true,
      context,
      entries,
      affected,
      seen,
    )
  ) {
    return true;
  }
  for (const key of ['oneOf', 'anyOf'] as const) {
    const members = schema[key];
    if (
      Array.isArray(members) &&
      members.some((member) =>
        schemaNeedsZod3Input(
          member,
          getUnionRequired(schema, extraRequired),
          isRequiredPosition,
          context,
          entries,
          affected,
          seen,
        ),
      )
    ) {
      return true;
    }
  }
  if (
    schema.type === 'object' ||
    isObject(schema.properties) ||
    Array.isArray(schema.allOf)
  ) {
    const { properties, required } = getObjectLevel(schema, '', context);
    const reqSet = new Set([...required, ...extraRequired]);
    for (const [propKey, propSchema] of Object.entries(properties)) {
      if (
        schemaNeedsZod3Input(
          propSchema,
          [],
          reqSet.has(propKey),
          context,
          entries,
          affected,
          seen,
        )
      ) {
        return true;
      }
    }
    if (
      Array.isArray(schema.allOf) &&
      schema.allOf.some(
        (member) =>
          isObject(member) &&
          getCircularRef(member) !== undefined &&
          schemaNeedsZod3Input(
            member,
            [],
            isRequiredPosition,
            context,
            entries,
            affected,
            seen,
          ),
      )
    ) {
      return true;
    }
    // `getObjectLevel` does not read the properties of a union in an `allOf`.
    if (
      getAllOfUnionMembers(schema, context).some((member) =>
        schemaNeedsZod3Input(
          member,
          [...reqSet],
          false,
          context,
          entries,
          affected,
          seen,
        ),
      )
    ) {
      return true;
    }
  }
  return false;
};

/** The `allOf` members that are a `oneOf` or `anyOf`, which is not a ref to a recursive schema. */
const getAllOfUnionMembers = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject[] =>
  (Array.isArray(schema.allOf) ? schema.allOf : []).flatMap((member) => {
    if (!isObject(member) || getCircularRef(member) !== undefined) return [];
    const resolved = resolveUnionMemberSchema(
      member as OpenApiSchemaObject,
      context,
    );
    return resolved &&
      (Array.isArray(resolved.oneOf) || Array.isArray(resolved.anyOf))
      ? [resolved]
      : [];
  });

const renderZod3StringInputType = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
  urlEncoded: boolean,
): string => {
  if (isDateSchema(schema, context)) return 'Date';
  if (
    !urlEncoded &&
    !findCustomFormatType(schema, context) &&
    (schema.format === 'binary' ||
      (isOctetStreamContentType(schema.contentMediaType) &&
        !schema.contentEncoding))
  ) {
    return getGlobalTypeNames(context).blob;
  }
  return 'string';
};

/**
 * Renders the TypeScript input type for an affected Zod 3 recursive component,
 * making only defaulted fields optional and adding top-level `undefined` only
 * when the schema itself has a default.
 */
const renderZod3InputType = (
  node: unknown,
  baseModelType: string | undefined,
  extraRequired: readonly string[],
  renames: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  context: ContextSpec,
  entries: readonly RenderedCircularEntry[],
  affected: ReadonlySet<string>,
  inputTypeNames: ReadonlyMap<string, string>,
  useDistributiveOmit: () => string,
  urlEncoded: boolean,
  seen = new Set<unknown>(),
): string => {
  const withDefaultUndefined = (typeExpr: string, hasDefault: boolean) =>
    hasDefault ? `(${typeExpr}) | undefined` : typeExpr;

  // `false` and an empty `not` admit no value, as in `resolveZodType`.
  if (node === false) return 'never';
  if (!isObject(node)) return baseModelType ?? 'unknown';
  if (isObject(node.not) && Object.keys(node.not).length === 0) return 'never';
  let schema = node as OpenApiNonBooleanSchemaObject;
  const hasDefault = hasEmittedZod3Default(node, context);
  const isNullable =
    schema.nullable === true ||
    (Array.isArray(schema.type) && schema.type.includes('null'));
  const withWrappers = (typeExpr: string) =>
    withDefaultUndefined(
      isNullable ? `(${typeExpr}) | null` : typeExpr,
      hasDefault,
    );
  const nonNullBase = baseModelType
    ? isNullable
      ? `NonNullable<${baseModelType}>`
      : baseModelType
    : undefined;

  const circularRef = getCircularRef(node);
  if (circularRef) {
    const targetEntry = findRenderedTarget(
      circularRef,
      entries,
      getRequiredByMember(circularRef, [...extraRequired], context),
    );
    const refType = targetEntry
      ? (inputTypeNames.get(targetEntry.key) ?? targetEntry.outputType)
      : (baseModelType ?? 'unknown');
    return withWrappers(refType);
  }

  if (typeof node.$ref === 'string' || isDynamicReference(node)) {
    const key = getSchemaNodeKey(node);
    if (!seen.has(key)) {
      const resolved = resolveDefaultSchema(node, context);
      if (resolved) {
        seen.add(key);
        try {
          return renderZod3InputType(
            resolved,
            baseModelType,
            extraRequired,
            renames,
            context,
            entries,
            affected,
            inputTypeNames,
            useDistributiveOmit,
            urlEncoded,
            seen,
          );
        } finally {
          seen.delete(key);
        }
      }
    }
  }

  // A recursive member of an `allOf` is its own input type. Reading its
  // properties here would not end.
  if (
    Array.isArray(schema.allOf) &&
    schema.allOf.some((member) => getCircularRef(member) !== undefined)
  ) {
    const others = schema.allOf.filter(
      (member) => getCircularRef(member) === undefined,
    );
    const required = [
      ...new Set([
        ...(Array.isArray(schema.required) ? schema.required : []),
        ...extraRequired,
        ...others.flatMap(
          (member) => resolveDefaultSchema(member, context)?.required ?? [],
        ),
      ]),
    ];
    const renderOther = (part: unknown) =>
      renderZod3InputType(
        part,
        undefined,
        required,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
    const parts = [
      ...schema.allOf.flatMap((member) => {
        const ref = getCircularRef(member);
        if (!ref) return [];
        const target = findRenderedTarget(
          ref,
          entries,
          getRequiredByMember(ref, required, context),
        );
        return [
          target
            ? (inputTypeNames.get(target.key) ?? target.outputType)
            : (nonNullBase ?? 'unknown'),
        ];
      }),
      ...others.map((member) => renderOther(member)),
      ...(isObject(schema.properties)
        ? [
            renderOther({
              type: 'object',
              properties: schema.properties,
              required: schema.required,
              additionalProperties: schema.additionalProperties,
            }),
          ]
        : []),
      // A member that only requires keys adds no type of its own.
    ].filter((part) => part !== '{ [key: string]: unknown }');
    return withWrappers(parts.map((part) => `(${part})`).join(' & '));
  }

  const nonNullTypes = [schema.type]
    .flat()
    .filter((t) => typeof t === 'string' && t !== 'null');
  if (nonNullTypes.length > 1) {
    if (schema.const !== undefined) {
      return withWrappers(JSON.stringify(schema.const));
    }
    if (Array.isArray(schema.enum) && schema.enum.length > 0) {
      const enumType = schema.enum
        .map((value) => JSON.stringify(value))
        .join(' | ');
      return withWrappers(enumType);
    }
    if (
      baseModelType &&
      !nonNullTypes.includes('array') &&
      !nonNullTypes.includes('object')
    ) {
      return withDefaultUndefined(baseModelType, hasDefault);
    }
    const memberTypes = nonNullTypes.map((memberType) => {
      if (memberType === 'array') {
        return renderZod3InputType(
          {
            type: 'array',
            items: schema.items,
            prefixItems: schema.prefixItems,
            minItems: schema.minItems,
            maxItems: schema.maxItems,
          },
          nonNullBase
            ? `Extract<${nonNullBase}, readonly unknown[]>`
            : undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
      }
      if (memberType === 'object') {
        return renderZod3InputType(
          {
            type: 'object',
            properties: schema.properties,
            required: schema.required,
            additionalProperties: schema.additionalProperties,
            allOf: schema.allOf,
            oneOf: schema.oneOf,
            anyOf: schema.anyOf,
          },
          nonNullBase
            ? `Exclude<${nonNullBase}, string | number | boolean | readonly unknown[] | null | undefined>`
            : undefined,
          extraRequired,
          renames,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
      }
      if (memberType === 'string') {
        return renderZod3StringInputType(schema, context, urlEncoded);
      }
      if (memberType === 'number' || memberType === 'integer') return 'number';
      return 'boolean';
    });
    return withWrappers(memberTypes.join(' | '));
  }

  if (Array.isArray(schema.prefixItems) && schema.prefixItems.length > 0) {
    const minItems = safeNumericConstraint(schema.minItems, 'minItems') ?? null;
    const maxItems = safeNumericConstraint(schema.maxItems, 'maxItems') ?? null;
    const slicedPrefix = schema.prefixItems.slice(
      0,
      Math.max(0, maxItems ?? schema.prefixItems.length),
    );
    const hasRest =
      !!schema.items &&
      (maxItems === null || maxItems > schema.prefixItems.length);
    const itemTypes = slicedPrefix.map((item, idx) =>
      renderZod3InputType(
        item,
        nonNullBase
          ? `Exclude<(${nonNullBase})[${idx}], undefined>`
          : undefined,
        [],
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      ),
    );
    const restType = hasRest
      ? renderZod3InputType(
          schema.items,
          undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        )
      : undefined;
    const fullTuple = `[${[
      ...itemTypes,
      ...(restType !== undefined ? [`...(${restType})[]`] : []),
    ].join(', ')}]`;
    const shortest = Math.max(
      0,
      Math.ceil(
        minItems ??
          (slicedPrefix.length < schema.prefixItems.length
            ? 0
            : slicedPrefix.length),
      ),
    );
    const tupleType =
      shortest < itemTypes.length
        ? [
            ...Array.from(
              { length: itemTypes.length - shortest },
              (_, index) =>
                `[${itemTypes.slice(0, shortest + index).join(', ')}]`,
            ),
            fullTuple,
          ].join(' | ')
        : fullTuple;
    return withWrappers(tupleType);
  }

  if (
    schema.type === 'array' ||
    nonNullTypes.includes('array') ||
    schema.items !== undefined
  ) {
    const itemBase = nonNullBase ? `(${nonNullBase})[number]` : undefined;
    const arrType = `(${renderZod3InputType(
      schema.items,
      itemBase,
      [],
      undefined,
      context,
      entries,
      affected,
      inputTypeNames,
      useDistributiveOmit,
      urlEncoded,
      seen,
    )})[]`;
    return withWrappers(arrType);
  }

  ({ schema, context } = inlineUnionMembers(schema, context));
  const additionalSchema = getObjectAdditionalProperties(schema, context);
  const unionMembers = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(unionMembers)) {
    const memberRequired = getUnionRequired(schema, extraRequired);
    const parts = unionMembers.map((member) =>
      renderZod3InputType(
        member,
        undefined,
        memberRequired,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      ),
    );
    const unionExpr = parts.join(' | ');
    if (isObject(schema.properties)) {
      const siblingSchema = {
        ...schema,
        oneOf: undefined,
        anyOf: undefined,
        default: undefined,
        nullable: undefined,
      };
      const siblingType = renderZod3InputType(
        siblingSchema,
        undefined,
        extraRequired,
        renames,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
      return withWrappers(`(${unionExpr}) & (${siblingType})`);
    }
    return withWrappers(unionExpr);
  }

  if (
    schema.type === 'object' ||
    nonNullTypes.includes('object') ||
    isObject(schema.properties) ||
    Array.isArray(schema.allOf) ||
    additionalSchema !== undefined
  ) {
    const { properties, required } = getObjectLevel(schema, '', context);
    const propEntries = Object.entries(properties);
    const renderPart = (part: unknown, partRequired: readonly string[] = []) =>
      renderZod3InputType(
        part,
        undefined,
        partRequired,
        undefined,
        context,
        entries,
        affected,
        inputTypeNames,
        useDistributiveOmit,
        urlEncoded,
        seen,
      );
    // An `allOf` without properties can hold scalars, so each member is
    // rendered as it is.
    if (
      Array.isArray(schema.allOf) &&
      schema.allOf.length > 0 &&
      propEntries.length === 0 &&
      additionalSchema === undefined &&
      !nonNullBase &&
      !isObject(schema.properties)
    ) {
      return withWrappers(
        schema.allOf.map((member) => `(${renderPart(member)})`).join(' & '),
      );
    }
    // The input type of a union in the `allOf` differs from the model, so the
    // object is rebuilt beside it.
    const allOfUnions = getAllOfUnionMembers(schema, context);
    const reqSet = new Set([...required, ...extraRequired]);
    const hasChangedUnion = allOfUnions.some((member) =>
      schemaNeedsZod3Input(
        member,
        [...reqSet],
        false,
        context,
        entries,
        affected,
      ),
    );
    const additionalNeedsCustom =
      additionalSchema !== undefined &&
      schemaNeedsZod3Input(
        additionalSchema,
        [],
        true,
        context,
        entries,
        affected,
      );

    if (propEntries.length === 0 && !hasChangedUnion) {
      if (additionalSchema !== undefined) {
        const valueBase = nonNullBase ? `(${nonNullBase})[string]` : undefined;
        const valueType = renderZod3InputType(
          additionalSchema,
          valueBase,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
        // Use an index signature rather than `Record<string, ...>` so a
        // self-referencing root record alias does not trigger TS2456.
        return withWrappers(`{ [key: string]: ${valueType} }`);
      }
      return withWrappers(nonNullBase ?? '{ [key: string]: unknown }');
    }

    const ownRenames = renames ?? getModelRenames(schema, context);
    const rebuildAll = !nonNullBase || additionalNeedsCustom || hasChangedUnion;
    const changedKeys: string[] = [];
    const renderedEntries: string[] = [];
    for (const [propKey, propSchema] of propEntries) {
      const propIsRequired = reqSet.has(propKey);
      const propAcceptsUndefined = zod3SchemaAcceptsUndefined(
        propSchema,
        context,
        entries,
        affected,
      );
      const propNeedsCustom = schemaNeedsZod3Input(
        propSchema,
        [],
        propIsRequired,
        context,
        entries,
        affected,
      );
      // The model type keeps a key optional that only this variant requires.
      const isMadeRequired =
        !!nonNullBase &&
        extraRequired.includes(propKey) &&
        !propAcceptsUndefined;
      const isChanged =
        (propIsRequired && propAcceptsUndefined) ||
        propNeedsCustom ||
        isMadeRequired;
      if (!rebuildAll && !isChanged) {
        continue;
      }
      const [modelKey = propKey] = ownRenames.get(propKey) ?? [];
      const keyLiteral = JSON.stringify(modelKey);
      const propBaseType = nonNullBase
        ? `Exclude<(${nonNullBase})[${keyLiteral}], undefined>`
        : undefined;
      if (!isChanged && nonNullBase) {
        const optionalMark = propIsRequired ? '' : '?';
        renderedEntries.push(
          `${keyLiteral}${optionalMark}: (${nonNullBase})[${keyLiteral}]`,
        );
        continue;
      }
      changedKeys.push(keyLiteral);
      const propType =
        !propNeedsCustom && nonNullBase
          ? isMadeRequired
            ? `Exclude<(${nonNullBase})[${keyLiteral}], undefined>`
            : `(${nonNullBase})[${keyLiteral}] | undefined`
          : renderZod3InputType(
              propSchema,
              propBaseType,
              [],
              undefined,
              context,
              entries,
              affected,
              inputTypeNames,
              useDistributiveOmit,
              urlEncoded,
              seen,
            );
      const optionalMark = !propIsRequired || propAcceptsUndefined ? '?' : '';
      renderedEntries.push(`${keyLiteral}${optionalMark}: ${propType}`);
    }

    let objType: string;
    if (rebuildAll) {
      const baseObj = `{ ${renderedEntries.join('; ')} }`;
      if (additionalSchema !== undefined) {
        const valueType = renderZod3InputType(
          additionalSchema,
          undefined,
          [],
          undefined,
          context,
          entries,
          affected,
          inputTypeNames,
          useDistributiveOmit,
          urlEncoded,
          seen,
        );
        objType = `${baseObj} & { [key: string]: ${valueType} }`;
      } else if (nonNullBase && allowsAnyExtraKey(schema, context)) {
        // The model type has this index signature, which the rebuild loses.
        objType = `${baseObj} & { [key: string]: unknown }`;
      } else {
        objType = baseObj;
      }
    } else {
      objType =
        changedKeys.length === 0
          ? nonNullBase
          : `${useDistributiveOmit()}<${nonNullBase}, ${changedKeys.join(' | ')}> & { ${renderedEntries.join('; ')} }`;
    }
    // A rebuilt object has lost the unions that the model type held.
    if (rebuildAll) {
      for (const member of allOfUnions) {
        objType = `(${objType}) & (${renderPart(member, [...reqSet])})`;
      }
    }
    return withWrappers(objType);
  }

  if (baseModelType) {
    return withDefaultUndefined(baseModelType, hasDefault);
  }
  if (schema.const !== undefined) {
    return withWrappers(JSON.stringify(schema.const));
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const enumType = schema.enum
      .map((value) => JSON.stringify(value))
      .join(' | ');
    return withWrappers(enumType);
  }
  if (schema.type === 'null' || (nonNullTypes.length === 0 && isNullable)) {
    return withDefaultUndefined('null', hasDefault);
  }
  const primitiveTypes = nonNullTypes.map((t) =>
    t === 'string'
      ? renderZod3StringInputType(schema, context, urlEncoded)
      : t === 'number' || t === 'integer'
        ? 'number'
        : t === 'boolean'
          ? 'boolean'
          : 'unknown',
  );
  const leafType =
    primitiveTypes.length > 0 ? primitiveTypes.join(' | ') : 'unknown';
  return withWrappers(leafType);
};

const generateZodRoute = async (
  {
    operationId,
    operationName,
    typeName,
    verb,
    override,
  }: GeneratorVerbOptions,
  { pathRoute, context: baseContext, output }: GeneratorOptions,
  getModelType?: GetModelType,
) => {
  const context: ContextSpec = getModelType
    ? { ...baseContext, circularRefs: {} }
    : baseContext;
  const responseContext: ContextSpec = getModelType
    ? { ...baseContext, circularRefs: { isResponse: true } }
    : baseContext;
  const zodVariant = context.output.override.zod.variant;
  const isZodV4 = resolveIsZodV4(
    context.output.override.zod.version,
    context.output.packageJson,
  );
  // The MCP SDK takes the schemas of Zod 4.2 and later only.
  const jsonInput =
    isZodV4 && baseContext.output.client === OutputClient.MCP
      ? 'json'
      : undefined;
  const parameterContext: ContextSpec = { ...context, jsonInput };
  const bodyContext: ContextSpec = {
    ...baseContext,
    ...(getModelType && { circularRefs: { isBody: true } }),
    jsonInput,
  };
  const hasZodXor = supportsZodXor(context.output.packageJson);
  assertZodTarget({ variant: zodVariant, isZodV4 });
  const useReusableSchemas = usesReusableSchemas(context);
  const schemaExtension =
    override.zod.schemaExtension ?? context.output.override.zod.schemaExtension;
  const spec: OpenApiPathItemObject | undefined =
    context.spec.paths?.[pathRoute];

  if (spec == undefined) {
    throw new Error(`No such path ${pathRoute} in ${context.projectName}`);
  }

  const operation = spec[verb];
  const parameters = [
    ...(spec.parameters ?? []),
    ...(operation?.parameters ?? []),
  ];

  const parsedParameters = parseParameters({
    data: parameters,
    context: parameterContext,
    operationName,
    isZodV4,
    strict: override.zod.strict,
    generate: override.zod.generate,
    useReusableSchemas,
    schemaExtension,
  });

  const requestBody = operation?.requestBody;
  const parsedBody = parseBodyAndResponse({
    data: requestBody,
    context: bodyContext,
    name: camel(`${operationName}-body`),
    strict: override.zod.strict.body,
    generate: override.zod.generate.body,
    isZodV4,
    parseType: 'body',
    useReusableSchemas,
    schemaExtension,
  });

  const responses = (
    context.output.override.zod.generateEachHttpStatus
      ? Object.entries(operation?.responses ?? {})
      : [['', getSingleResponse(operation?.responses)]]
  ) as [string, OpenApiResponseObject | OpenApiReferenceObject][];
  const parsedResponses = responses.map(([code, response]) =>
    parseBodyAndResponse({
      data: response,
      context: responseContext,
      name: camel(`${operationName}-${code}-response`),
      strict: override.zod.strict.response,
      generate: override.zod.generate.response,
      isZodV4,
      parseType: 'response',
      useReusableSchemas,
      schemaExtension,
    }),
  );

  const preprocessParams = override.zod.preprocess?.param
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.param,
        name: `${operationName}PreprocessParams`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  const paramsMutator = override.zod.params
    ? await generateMutator({
        output,
        mutator: override.zod.params,
        name: `${operationName}ZodParams`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  const pascalTypeName = pascal(typeName);
  const makeParamsInjection = (
    location: ZodParamsInjection['location'],
    schemaSuffix: string,
  ): ZodParamsInjection | undefined =>
    paramsMutator
      ? {
          mutator: paramsMutator,
          operationId,
          location,
          schemaName: `${pascalTypeName}${schemaSuffix}`,
        }
      : undefined;

  const recursiveModels = new Set<string>();
  // The circular components that a part refers to are local to that part, as
  // its settings apply to them. The scope also keeps their names from clashing
  // with those of other operations.
  const parsePart = (
    input: ZodValidationSchemaDefinition,
    partContext: ContextSpec,
    coerce: boolean | ZodCoerceType[],
    strict: boolean,
    preprocess: GeneratorMutator | undefined,
    injection: ZodParamsInjection | undefined,
    circular: { getModelType?: GetModelType; urlEncoded?: boolean },
  ): ReturnType<typeof parseZodValidationSchemaDefinition> => {
    const parse = (
      definition: ZodValidationSchemaDefinition,
      parseContext: ContextSpec,
      mutator?: GeneratorMutator,
      step?: DecodeStep,
    ) =>
      parseZodValidationSchemaDefinition(
        definition,
        parseContext,
        coerce,
        strict,
        isZodV4,
        mutator,
        injection,
        zodVariant,
        override.zod.exactOptional,
        hasZodXor,
        undefined,
        step,
      );
    if (!partContext.circularRefs) return parse(input, partContext, preprocess);

    const generateComponent = (
      target: CircularRefTarget,
      required: readonly string[],
      constName: string,
      constNameRegistry: Record<string, number>,
      jsonInput: JsonInputContext | undefined,
    ) => {
      const componentContext = { ...partContext, ...jsonInput };
      return generateZodValidationSchemaDefinition(
        dereferenceCircular(target, componentContext, constName),
        componentContext,
        camel(constName),
        strict,
        isZodV4,
        {
          required: true,
          additionalRequired: [...required],
          constNameRegistry,
          schemaExtension,
          urlEncoded: circular.urlEncoded,
        },
      );
    };
    const definitions = new Map<string, ZodValidationSchemaDefinition>();
    const getDefinition: GetCircularDefinition = (target, jsonInput, step) => {
      if (!jsonInput || isWireStep(step)) return undefined;
      const key = JSON.stringify([target.key, jsonInput]);
      let definition = definitions.get(key);
      if (!definition) {
        const { name } = getRefInfo(target.ref, context);
        definition = generateComponent(target, [], name, {}, jsonInput);
        definitions.set(key, definition);
      }
      return definition;
    };

    const render = (suffix: string) => {
      const components = new Map<
        string,
        {
          target: CircularRefTarget;
          required: readonly string[];
          constName: string;
          jsonInput?: JsonInputContext;
          step?: DecodeStep;
        }
      >();
      const taken = new Set<string>();
      const renderContext: ContextSpec = {
        ...partContext,
        circularRefs: {
          ...partContext.circularRefs,
          getDefinition,
          render: (target, required, jsonInput, step) => {
            const key = JSON.stringify([target.key, required, jsonInput, step]);
            let component = components.get(key);
            if (!component) {
              const name = [
                getRefInfo(target.ref, context).name,
                ...(target.hasSiblings ? ['variant'] : []),
                ...(target.property
                  ? [target.property.name ?? 'additionalProperties']
                  : []),
                ...required,
                ...(step ? [step] : []),
              ]
                .map((part) => pascal(part))
                .join('');
              component = {
                target,
                required,
                jsonInput,
                step,
                constName: allocateConstName(`${name}Schema${suffix}`, taken),
              };
              components.set(key, component);
            }
            const getter = `() => ${component.constName}`;
            return zodVariant === 'mini'
              ? zodMiniCall('lazy', getter)
              : `zod.lazy(${getter})`;
          },
        },
      };

      const main = parse(input, renderContext, preprocess);
      if (components.size === 0) return { parsed: main, clashes: false };

      const constNameRegistry: Record<string, number> = {};
      const imports = [...main.imports];
      const rendered: RenderedCircularEntry[] = [];
      // Grows while it is read, as a component can refer to others.
      for (const [
        key,
        { target, required, constName, jsonInput, step },
      ] of components.entries()) {
        const componentContext = { ...partContext, ...jsonInput };
        const componentSchema = dereferenceCircular(
          target,
          componentContext,
          constName,
        );
        const definition = generateZodValidationSchemaDefinition(
          componentSchema,
          componentContext,
          camel(constName),
          strict,
          isZodV4,
          {
            required: true,
            additionalRequired: [...required],
            constNameRegistry,
            schemaExtension,
            urlEncoded: circular.urlEncoded,
          },
        );
        const component = parse(definition, renderContext, undefined, step);
        imports.push(...component.imports);
        if (circular.getModelType) {
          recursiveModels.add(getRefInfo(target.ref, context).name);
        }
        rendered.push({
          key,
          target,
          required,
          constName,
          step,
          schema: componentSchema,
          component,
          needsAssertion:
            !!circular.getModelType &&
            loosensRequiredKeys(definition, componentContext, isZodV4),
          outputType:
            circular.getModelType && !isWireStep(step)
              ? getCircularModelType(
                  target,
                  required,
                  partContext,
                  circular.getModelType,
                )
              : 'unknown',
          baseModelType:
            circular.getModelType && !isWireStep(step) && !target.property
              ? circular.getModelType(
                  getRefInfo(target.ref, context).name,
                  !!partContext.circularRefs?.isBody,
                )
              : undefined,
        });
      }

      const affectedZod3 = new Set<string>();
      const zod3InputTypeNames = new Map<string, string>();
      if (!isZodV4 && circular.getModelType) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const entry of rendered) {
            if (affectedZod3.has(entry.key) || isWireStep(entry.step)) continue;
            if (
              schemaNeedsZod3Input(
                entry.schema,
                entry.required,
                true,
                partContext,
                rendered,
                affectedZod3,
              )
            ) {
              affectedZod3.add(entry.key);
              changed = true;
            }
          }
        }
        for (const entry of rendered) {
          if (!affectedZod3.has(entry.key)) continue;
          zod3InputTypeNames.set(
            entry.key,
            allocateConstName(`${pascal(entry.constName)}Input`, taken),
          );
        }
      }

      const lines: string[] = [];
      let distributiveOmitName: string | undefined;
      const useDistributiveOmit = () => {
        if (!distributiveOmitName) {
          distributiveOmitName = allocateConstName(
            `DistributiveOmit${suffix}`,
            taken,
          );
        }
        return distributiveOmitName;
      };
      const inputAliasLines: string[] = [];
      for (const entry of rendered) {
        const inputTypeName = zod3InputTypeNames.get(entry.key);
        if (!inputTypeName) continue;
        const inputType = renderZod3InputType(
          entry.schema,
          entry.baseModelType,
          entry.required,
          getModelRenames({ $ref: entry.target.ref }, partContext),
          partContext,
          rendered,
          affectedZod3,
          zod3InputTypeNames,
          useDistributiveOmit,
          !!circular.urlEncoded,
        );
        inputAliasLines.push(`type ${inputTypeName} = ${inputType};`);
      }
      if (distributiveOmitName) {
        lines.push(
          `type ${distributiveOmitName}<T, K extends globalThis.PropertyKey> = T extends unknown ? globalThis.Omit<T, K> : never;`,
        );
      }
      lines.push(...inputAliasLines);

      for (const entry of rendered) {
        const { constName, component, outputType } = entry;
        if (component.consts) {
          // An exported `[]` is a `never[]`. A local one has no type of its own,
          // which `noImplicitAny` rejects.
          lines.push(
            component.consts
              .replaceAll(
                /^export const (\S+) = \[\];$/gm,
                'const $1: never[] = [];',
              )
              .replaceAll(/^export /gm, ''),
          );
        }
        const inputTypeName = zod3InputTypeNames.get(entry.key);
        const typeArguments = inputTypeName
          ? `${outputType}, zod.ZodTypeDef, ${inputTypeName}`
          : outputType;
        const type = `zod.${getZodTypeName(zodVariant)}<${typeArguments}>`;
        const assertion = entry.needsAssertion ? ` as ${type}` : '';
        lines.push(
          `const ${constName}: ${type} = ${component.zod}${assertion};`,
        );
      }
      const body = [...lines, `return ${main.zod};`].join('\n');
      const local = getModuleIdentifiers(lines.join('\n'));
      const outer = [
        ...getModuleIdentifiers(main.consts),
        ...recursiveModels,
        ...[
          ...imports,
          ...getFormatTypeZodImports(body, context.output.override),
        ].map(({ name, alias }) => alias ?? name),
        ...[preprocess, injection?.mutator].map((mutator) => mutator?.name),
      ];
      return {
        parsed: { ...main, imports, zod: `(() => {\n${body}\n})()` },
        clashes: outer.some((name) => name !== undefined && local.has(name)),
      };
    };

    let { parsed, clashes } = render('');
    for (let attempt = 2; clashes; attempt++) {
      ({ parsed, clashes } = render(String(attempt)));
    }
    return parsed;
  };

  let inputParams = parsePart(
    parsedParameters.params,
    parameterContext,
    override.zod.coerce.param,
    override.zod.strict.param,
    preprocessParams,
    makeParamsInjection('param', 'Params'),
    { getModelType },
  );

  const preprocessQueryParams = override.zod.preprocess?.query
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.query,
        name: `${operationName}PreprocessQueryParams`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  let inputQueryParams = parsePart(
    parsedParameters.queryParams,
    parameterContext,
    override.zod.coerce.query,
    override.zod.strict.query,
    preprocessQueryParams,
    makeParamsInjection('query', 'QueryParams'),
    { getModelType },
  );

  const preprocessHeader = override.zod.preprocess?.header
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.header,
        name: `${operationName}PreprocessHeader`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  let inputHeaders = parsePart(
    parsedParameters.headers,
    parameterContext,
    override.zod.coerce.header,
    override.zod.strict.header,
    preprocessHeader,
    makeParamsInjection('header', 'Header'),
    { getModelType },
  );

  const preprocessBody = override.zod.preprocess?.body
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.body,
        name: `${operationName}PreprocessBody`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  let inputBody = parsePart(
    parsedBody.input,
    bodyContext,
    override.zod.coerce.body,
    override.zod.strict.body,
    preprocessBody,
    makeParamsInjection('body', 'Body'),
    { getModelType, urlEncoded: parsedBody.urlEncoded },
  );

  const preprocessResponse = override.zod.preprocess?.response
    ? await generateMutator({
        output,
        mutator: override.zod.preprocess.response,
        name: `${operationName}PreprocessResponse`,
        workspace: context.workspace,
        tsconfig: context.output.tsconfig,
      })
    : undefined;

  const inputResponses = parsedResponses.map((parsedResponse, index) =>
    parsePart(
      parsedResponse.input,
      responseContext,
      override.zod.coerce.response,
      override.zod.strict.response,
      preprocessResponse,
      makeParamsInjection(
        'response',
        responses[index][0] ? `${responses[index][0]}Response` : 'Response',
      ),
      { urlEncoded: parsedResponse.urlEncoded },
    ),
  );

  const SENTINEL_PATTERN = /__REF_([A-Za-z_$][A-Za-z0-9_$]*)__/g;
  const rewriteSentinels = (s: string): string =>
    s.replaceAll(SENTINEL_PATTERN, (_m, name: string) => name);

  const allUsedRefs = new Set<string>([
    ...inputParams.usedRefs,
    ...inputQueryParams.usedRefs,
    ...inputHeaders.usedRefs,
    ...inputBody.usedRefs,
    ...inputResponses.flatMap((r) => [...r.usedRefs]),
  ]);

  const refinementImports = mergeRefinementImports([
    ...inputParams.imports,
    ...inputQueryParams.imports,
    ...inputHeaders.imports,
    ...inputBody.imports,
    ...inputResponses.flatMap((r) => r.imports),
  ]);

  if (useReusableSchemas && allUsedRefs.size > 0) {
    inputParams = { ...inputParams, zod: rewriteSentinels(inputParams.zod) };
    inputQueryParams = {
      ...inputQueryParams,
      zod: rewriteSentinels(inputQueryParams.zod),
    };
    inputHeaders = {
      ...inputHeaders,
      zod: rewriteSentinels(inputHeaders.zod),
    };
    inputBody = { ...inputBody, zod: rewriteSentinels(inputBody.zod) };
    for (let i = 0; i < inputResponses.length; i++) {
      inputResponses[i] = {
        ...inputResponses[i],
        zod: rewriteSentinels(inputResponses[i].zod),
      };
    }
  }

  if (
    !inputParams.zod &&
    !inputQueryParams.zod &&
    !inputHeaders.zod &&
    !inputBody.zod &&
    responses.length === 0
  ) {
    return {
      implementation: '',
      requestSchemas: {} as RequestSchemaNames,
      recursiveModels: [],
      decodedQueryParams: [],
      mutators: [],
      usedRefs: new Set<string>(),
    };
  }

  const useBrandedTypes = override.zod.useBrandedTypes;
  const generateCompanionTypes = override.zod.generateCompanionTypes;
  const renderExport = (
    name: string,
    expression: string,
    arrayItem?: { rules?: { min?: number; max?: number } },
  ) =>
    renderZodExport({
      name,
      expression,
      variant: zodVariant,
      brand: useBrandedTypes ? { isZodV4 } : undefined,
      companionTypes: generateCompanionTypes,
      arrayItem,
    });

  // With `generateReusableSchemas`, operations import component schemas by
  // their PascalCase name from a sibling schemas module. When an operation's
  // own pascalized wrapper name (e.g. `ListPetsResponse` from operationId
  // `listPets`) matches an imported ref, the generated `export const` shadows
  // the import and produces a self-referential initializer that TS rejects
  // with TS7022. Detect the collision and append `Schema` (with a counter for
  // further collisions) so the import keeps its meaning. For the array case
  // both the wrapper and its `Item` companion are checked together so they
  // stay in sync. The original name is preserved when there is no collision,
  // so non-colliding operations are unaffected.
  //
  // `localTaken` seeds from the imported refs and accumulates the names this
  // call hands out, so wrappers within the same operation (`Params`, `Body`,
  // per-status `Response`, …) can't pick a name another wrapper just claimed.
  // The fixed suffixes already keep these distinct in practice, but tracking
  // allocations removes the implicit invariant — future suffix additions stay
  // safe by construction.
  const localTaken = new Set(allUsedRefs);
  const allocateExportName = (baseName: string, hasItem: boolean): string => {
    const collides = (name: string) =>
      localTaken.has(name) || (hasItem && localTaken.has(`${name}Item`));
    const reserve = (name: string) => {
      localTaken.add(name);
      if (hasItem) localTaken.add(`${name}Item`);
    };
    if (!collides(baseName)) {
      reserve(baseName);
      return baseName;
    }
    let counter = 0;
    let candidate = `${baseName}Schema`;
    while (collides(candidate)) {
      counter += 1;
      candidate = `${baseName}Schema${counter}`;
    }
    reserve(candidate);
    return candidate;
  };

  const paramsName = allocateExportName(`${pascalTypeName}Params`, false);
  const queryParamsName = allocateExportName(
    `${pascalTypeName}QueryParams`,
    false,
  );
  const headerName = allocateExportName(`${pascalTypeName}Header`, false);
  const bodyName = allocateExportName(
    `${pascalTypeName}Body`,
    parsedBody.isArray,
  );

  const requestSchemas: RequestSchemaNames = {
    ...(inputParams.zod && { params: paramsName }),
    ...(inputQueryParams.zod && { queryParams: queryParamsName }),
    ...(inputHeaders.zod && { headers: headerName }),
    ...(inputBody.zod && { body: bodyName }),
  };

  const queryDefinitions = (parsedParameters.queryParams.functions[0]?.[1] ??
    {}) as Record<string, ZodValidationSchemaDefinition>;

  return {
    requestSchemas,
    /** The query parameters that arrive as JSON text. */
    decodedQueryParams: Object.keys(queryDefinitions).filter(
      (name) => queryDefinitions[name].decodeJson,
    ),
    request: [
      ...(inputParams.consts ? [inputParams.consts] : []),
      ...(inputParams.zod ? [renderExport(paramsName, inputParams.zod)] : []),
      ...(inputQueryParams.consts ? [inputQueryParams.consts] : []),
      ...(inputQueryParams.zod
        ? [renderExport(queryParamsName, inputQueryParams.zod)]
        : []),
      ...(inputHeaders.consts ? [inputHeaders.consts] : []),
      ...(inputHeaders.zod ? [renderExport(headerName, inputHeaders.zod)] : []),
      ...(inputBody.consts ? [inputBody.consts] : []),
      ...(inputBody.zod
        ? [
            renderExport(
              bodyName,
              inputBody.zod,
              parsedBody.isArray ? { rules: parsedBody.rules } : undefined,
            ),
          ]
        : []),
    ].join('\n\n'),
    response: inputResponses
      .flatMap((inputResponse, index) => {
        const operationResponse = allocateExportName(
          pascal(`${typeName}-${responses[index][0]}-response`),
          parsedResponses[index].isArray,
        );

        if (!inputResponse.zod) {
          if (!override.zod.generate.response) {
            return [];
          }

          const noContentStatusCodes = new Set(['204', '205']);
          const statusCode = responses[index][0];
          const isEachHttpStatusMode = !!statusCode;

          let isNoContent: boolean;
          if (isEachHttpStatusMode) {
            isNoContent = noContentStatusCodes.has(statusCode);
          } else {
            const specResponseKeys = new Set(
              Object.keys(operation?.responses ?? {}),
            );
            const hasStandardSuccess =
              specResponseKeys.has('200') ||
              specResponseKeys.has('2XX') ||
              specResponseKeys.has('2xx');
            isNoContent = !hasStandardSuccess;
          }
          const noContentSchema = isNoContent
            ? zodVariant === 'mini'
              ? zodMiniCall('void')
              : 'zod.void()'
            : zodVariant === 'mini'
              ? zodMiniCall('unknown')
              : 'zod.unknown()';

          return [renderExport(operationResponse, noContentSchema)];
        }

        return [
          ...(inputResponse.consts ? [inputResponse.consts] : []),
          renderExport(
            operationResponse,
            inputResponse.zod,
            parsedResponses[index].isArray
              ? { rules: parsedResponses[index].rules }
              : undefined,
          ),
        ];
      })
      .join('\n\n'),
    mutators: [
      // Gate each request-side preprocess mutator on its parsed `.zod`: it is
      // computed for every operation once the target is configured, so without
      // this an operation lacking the schema would emit an unused import.
      ...(preprocessParams && inputParams.zod ? [preprocessParams] : []),
      ...(preprocessQueryParams && inputQueryParams.zod
        ? [preprocessQueryParams]
        : []),
      ...(preprocessHeader && inputHeaders.zod ? [preprocessHeader] : []),
      ...(preprocessBody && inputBody.zod ? [preprocessBody] : []),
      ...(preprocessResponse ? [preprocessResponse] : []),
      // Unconditional even when this operation's parsed schemas don't
      // reference `paramsMutator.name`: in `single` mode, inline component
      // schemas (which DO reference it) rely on this entry to emit the
      // import. The cost is one harmless `import { zodParams }` line on
      // operations whose request/response have no leaf validators to inject.
      ...(paramsMutator ? [paramsMutator] : []),
    ],
    usedRefs: useReusableSchemas ? allUsedRefs : new Set<string>(),
    recursiveModels: [...recursiveModels],
    refinementImports,
  };
};

/**
 * The `formatType` imports (Zod transforms and codecs, `decode`) that the
 * generated Zod `code` references.
 */
export const getFormatTypeZodImports = (
  code: string,
  override: Pick<NormalizedOverrideOutput, 'formatType'>,
): GeneratorImport[] =>
  getReferencedFormatTypeImports(code, override, (config) => [
    config.zod?.transformImport,
    config.zod?.codecImport,
    config.decodeImport,
  ]);

// Request-side (params, query, header, body) and response-side schemas as
// separate blocks, for clients that interleave their own schemas between them.
export const generateZodSections = async (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
  /** Generates circular schemas, typed as these models. Without it each cycle is cut to an unknown value. */
  getModelType?: GetModelType,
) => {
  const {
    request,
    response,
    requestSchemas,
    recursiveModels,
    decodedQueryParams,
    mutators,
    refinementImports = [],
  } = await generateZodRoute(verbOptions, options, getModelType);
  const imports = getFormatTypeZodImports(
    [request, response].join('\n'),
    options.context.output.override,
  );

  return {
    request,
    response,
    requestSchemas,
    decodedQueryParams,
    /** The models that circular request schemas are typed as. */
    recursiveModels,
    mutators,
    imports: [...imports, ...refinementImports],
  };
};

export const generateZod: ClientBuilder = async (verbOptions, options) => {
  const {
    request,
    response,
    mutators,
    usedRefs,
    refinementImports = [],
  } = await generateZodRoute(verbOptions, options);
  const implementation = [request, response].filter(Boolean).join('\n\n');

  return {
    implementation: implementation ? `${implementation}\n\n` : '',
    // Zod schemas are runtime values (not type-only), so mark with values: true
    // to prevent the import writer from emitting `import type { ... }`. Sort
    // by name so import order is stable across runs.
    imports: [
      ...[...usedRefs].toSorted().map((name) => ({
        name,
        schemaName: name,
        values: true,
      })),
      ...getFormatTypeZodImports(
        implementation,
        options.context.output.override,
      ),
      ...refinementImports,
    ],
    mutators,
  };
};

const zodClientBuilder: ClientGeneratorsBuilder = {
  client: generateZod,
  dependencies: getZodDependencies,
};

export const builder = () => () => zodClientBuilder;

export {
  assertZodTarget,
  getZodImportSource,
  getZodTypeName,
  isZodVersionV4,
  lacksZodExactOptional,
  resolveIsZodV4,
  supportsZodXor,
} from './compatible-v4';

export { getRefCycle } from './circular-refs';

export { getDecodeAllOfHelper } from './zod-intersection-workaround';

export {
  renderZodBrand,
  renderZodExport,
  type ZodExportBlock,
} from './export-emitter';

export default builder;
