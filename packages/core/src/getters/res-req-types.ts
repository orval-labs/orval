import { randomUUID } from 'node:crypto';

import {
  isBooleanJsonSchema,
  isNullSchema,
} from '@scalar/openapi-types/helpers';
import { keyword } from 'esutils';

import { isPrimitiveResponseSchema } from '../generators/runtime-validation';
import { resolveObject } from '../resolvers/object';
import { resolveExampleRefs, resolveRef } from '../resolvers/ref';
import { resolveValue } from '../resolvers/value';
import { getOriginalRequestSchemaName } from '../schema-graph/request-projection';
import {
  type ContextSpec,
  FormDataArrayHandling,
  type GeneratorImport,
  type GetterResponse,
  type OpenApiEncodingObject,
  type OpenApiMediaTypeObject,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiResponseObject,
  type OpenApiSchemaObject,
  type ResReqTypesValue,
} from '../types';
import { uniqueBy } from '../utils';
import {
  camel,
  getComponentBaseName,
  isInlineSchema,
  isSchemaNullable,
  sanitize,
} from '../utils';
import { pascal, conventionName } from '../utils/case';
import {
  type ContentTypeFilter,
  filterByContentType,
  getFormDataFieldFileType,
  getMediaTypeKind,
  isBinaryContentType,
  isFormDataContentType,
  isFormUrlEncodedContentType,
  isJsonOrNdjsonContentType,
  isStreamingContentType,
  isTextContentType,
} from '../utils/content-type';
import { getNumberWord, jsStringLiteralEscape } from '../utils/string';
import { getKey, getPropertyNameCollisionKeys } from './keys';
import type { FormDataContext } from './object';
import { getPropertyNamingConvention } from './property-renames';
import { isComponentRef } from './ref';
import { avoidFormLocalName } from './route';
import {
  callFormatTypeFunction,
  findModelFormatType,
  getFormatTypeError,
  getGlobalTypeNames,
  getModelFormatType,
  getNamedValueContext,
  getUnnamedValueContext,
  hasZodSchemaTypes,
  isBinaryScalarSchema,
  isPlainStringFormatType,
} from './scalar';
import {
  getZodComponentInfo,
  hasZodComponents,
  isUntypedMediaSchema,
  resolveMediaSchema,
} from './zod-media';

const getSchemaType = (s: OpenApiSchemaObject) =>
  isBooleanJsonSchema(s)
    ? undefined
    : (s.type as string | string[] | undefined);
const getSchemaCombined = (s: OpenApiSchemaObject) =>
  isBooleanJsonSchema(s) ? undefined : (s.oneOf ?? s.anyOf ?? s.allOf);
const getSchemaOneOf = (s: OpenApiSchemaObject) =>
  isBooleanJsonSchema(s) ? undefined : s.oneOf;
const getSchemaAnyOf = (s: OpenApiSchemaObject) =>
  isBooleanJsonSchema(s) ? undefined : s.anyOf;
const getSchemaItems = (s: OpenApiSchemaObject) =>
  isBooleanJsonSchema(s) ? undefined : s.items;
const getSchemaRequired = (s: OpenApiSchemaObject) =>
  isBooleanJsonSchema(s) ? undefined : s.required;
const getSchemaProperties = (s: OpenApiSchemaObject) =>
  isBooleanJsonSchema(s) ? undefined : s.properties;
const resolveSchemaRef = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
) =>
  resolveRef(schema as OpenApiReferenceObject, context) as {
    schema: OpenApiSchemaObject;
    imports: GeneratorImport[];
  };
const resolveResponseOrRequestRef = (
  schema: OpenApiReferenceObject,
  context: ContextSpec,
) =>
  resolveRef(schema, context) as {
    schema: OpenApiResponseObject | OpenApiRequestBodyObject;
    imports: GeneratorImport[];
  };

interface GetResReqContentTypesOptions {
  mediaType: OpenApiMediaTypeObject;
  mediaSchema: OpenApiSchemaObject | OpenApiReferenceObject | undefined;
  propName?: string;
  context: ContextSpec;
  isFormData?: boolean;
  contentType: string;
  generatePrimitiveSchema?: boolean;
}

/**
 * Set to `true` by the import on an SSE Media Type Object whose events declare
 * their `data` as JSON, so that a string payload is parsed too.
 */
export const SSE_JSON_MARKER = 'x-orval-sse-json';

export const isEventStreamMediaType = (contentType: string) =>
  getMediaTypeKind(contentType) === 'event-stream';

const getMediaTypeSchema = (
  mediaType: OpenApiMediaTypeObject,
  contentType: string,
  context: ContextSpec,
): OpenApiSchemaObject | OpenApiReferenceObject | undefined => {
  if (isStreamingContentType(contentType)) {
    const withItemSchema = mediaType as OpenApiMediaTypeObject & {
      itemSchema?: OpenApiSchemaObject | OpenApiReferenceObject;
    };
    if (
      withItemSchema.itemSchema !== undefined &&
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      withItemSchema.itemSchema !== null
    ) {
      return withItemSchema.itemSchema;
    }
  }
  // A binary media type implies a Blob unless the schema specifies a type.
  if (hasZodComponents(context) && isBinaryContentType(contentType)) {
    const resolved = resolveMediaSchema(mediaType.schema ?? true, context);
    if (isUntypedMediaSchema(resolved)) {
      return { ...resolved, type: 'string', format: 'binary' };
    }
    if (resolved.default !== undefined && isBinaryScalarSchema(resolved)) {
      return resolved;
    }
  }
  return mediaType.schema ?? undefined;
};

/** Schema keywords that do not constrain the instance. */
const ANNOTATION_KEYS = new Set([
  '$anchor',
  '$comment',
  '$schema',
  '$defs',
  '$id',
  'default',
  'deprecated',
  'description',
  'discriminator',
  'example',
  'examples',
  'externalDocs',
  'readOnly',
  'summary',
  'title',
  'writeOnly',
  'xml',
]);

/**
 * Whether a body schema admits a top-level `null`, following `$ref`s:
 * `isSchemaNullable` alone cannot see behind a reference, and a nullable
 * array item must not count (#5053).
 */
const admitsTopLevelNull = (
  root: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
): boolean => {
  if (root === undefined) return false;
  // Each pass visits a schema once, however many paths lead to it; without
  // this a diamond of `anyOf` refs is walked once per path. A schema in a
  // cycle is read before its answer is known, so repeat when it changes,
  // as in `getJsonKinds` in body.ts.
  const known = new Map<unknown, boolean>();
  const unfinished = new Set<unknown>();
  const readUnfinished = new Set<unknown>();
  const outdated = new Set<unknown>();
  let visited = new Set<unknown>();
  let unfinishedReads = 0;

  const visit = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  ): boolean => {
    if (schema === undefined) return false;
    // A reference is keyed by its `$ref`, as it can be a new copy each time.
    const key = isInlineSchema(schema) ? schema : schema.$ref;
    const before = known.get(key) ?? false;
    if (visited.has(key)) {
      if (unfinished.has(key)) {
        readUnfinished.add(key);
        unfinishedReads++;
      }
      return before;
    }
    visited.add(key);
    unfinished.add(key);
    const admits = compute(schema);
    unfinished.delete(key);
    if (readUnfinished.delete(key) && admits !== before) outdated.add(key);
    known.set(key, admits);
    return admits;
  };

  const compute = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject,
  ): boolean => {
    if (!isInlineSchema(schema)) {
      // One step at a time for a local component, so an alias cycle
      // (`A` -> `B` -> `A`) ends at `visited` instead of recursing inside
      // `resolveRef` (#5053).
      const local = /^#\/components\/schemas\/(.+)$/
        .exec(schema.$ref)?.[1]
        ?.replaceAll('~1', '/')
        .replaceAll('~0', '~');
      let decoded = local;
      try {
        decoded = local === undefined ? undefined : decodeURIComponent(local);
      } catch {
        // A malformed escape keeps the raw name; the lookup just misses.
      }
      const target =
        decoded === undefined
          ? undefined
          : context.spec.components?.schemas?.[decoded];
      return visit(
        target ?? resolveRef<OpenApiSchemaObject>(schema, context).schema,
      );
    }
    if (isBooleanJsonSchema(schema)) return schema;
    // Sibling constraints combine with the variants by AND, so a `type`,
    // `enum` or `const` without `null` rejects it whatever a variant
    // admits (#5053). OAS 3.0 `nullable: true` adds `null` back.
    if ((schema as { nullable?: boolean }).nullable !== true) {
      if (
        schema.type !== undefined &&
        ![schema.type].flat().includes('null' as never)
      ) {
        return false;
      }
      if (Array.isArray(schema.enum) && !schema.enum.includes(null)) {
        return false;
      }
      if (schema.const !== undefined && schema.const !== null) return false;
    }
    const anyOf = Array.isArray(schema.anyOf) ? schema.anyOf : [];
    const oneOf = Array.isArray(schema.oneOf) ? schema.oneOf : [];
    const allOf = Array.isArray(schema.allOf) ? schema.allOf : [];
    if (anyOf.length + oneOf.length + allOf.length > 0) {
      // Composition keywords combine by AND, and `oneOf` admits `null`
      // only when exactly one branch does. In a cycle that rule has no
      // fixpoint (a branch flipping to `true` flips the count back), so
      // a branch read before its answer is known falls back to `anyOf`.
      const readsBefore = unfinishedReads;
      const oneOfAdmits = oneOf.map((branch) => visit(branch));
      const oneOfCyclic = unfinishedReads > readsBefore;
      return (
        (anyOf.length === 0 || anyOf.some((branch) => visit(branch))) &&
        (oneOf.length === 0 ||
          (oneOfCyclic
            ? oneOfAdmits.some(Boolean)
            : oneOfAdmits.filter(Boolean).length === 1)) &&
        allOf.every((branch) => visit(branch))
      );
    }
    if ((schema as { nullable?: boolean }).nullable === true) return true;
    if (isSchemaNullable(schema)) return true;
    if (schema.const === null) return true;
    // An unconstrained schema (annotations only) admits `null` like any
    // other value, so it does not block an `allOf` (#5053).
    if (
      Object.keys(schema).every(
        (key) => ANNOTATION_KEYS.has(key) || key.startsWith('x-'),
      )
    ) {
      return true;
    }
    return false;
  };

  // A recursive `oneOf`/`allOf` pair can flip answers every pass, so
  // `outdated` never empties. The transition is deterministic, so a
  // repeated state means it will never settle; answer from the cycle
  // then, as the helper before memoization did, rather than hang
  // (#5053).
  const keyIds = new Map<unknown, number>();
  const seenStates = new Map<string, boolean>();
  let admits: boolean;
  do {
    outdated.clear();
    visited = new Set();
    admits = visit(root);
    if (outdated.size > 0) {
      const state = [...known]
        .map(([key, value]) => {
          if (!keyIds.has(key)) keyIds.set(key, keyIds.size);
          return `${keyIds.get(key)}:${value ? 1 : 0}`;
        })
        .join(',');
      const cycleStart = [...seenStates.keys()].indexOf(state);
      if (cycleStart >= 0) {
        // Admit `null` only if some pass in the cycle did; a sibling
        // that rejects it in every pass still wins.
        return [...seenStates.values()].slice(cycleStart).some(Boolean);
      }
      seenStates.set(state, admits);
    }
  } while (outdated.size > 0);
  return admits;
};

function getResReqContentTypes({
  mediaType,
  mediaSchema,
  propName,
  context,
  isFormData,
  contentType,
  generatePrimitiveSchema,
}: GetResReqContentTypesOptions) {
  // `false` is a JSON Schema that admits nothing (`never`). Only a missing
  // schema means this media type has no type to emit.
  if (mediaSchema === undefined) {
    return;
  }

  // For form bodies, pass context that tracks encoding for file type
  // detection. url-encoded bodies additionally flag `urlEncoded` so file/binary
  // fields are typed as `string` rather than `Blob` (#1624).
  const isFormUrlEncoded = isFormUrlEncodedContentType(contentType);
  const formDataContext: FormDataContext | undefined = isFormData
    ? { atPart: false, encoding: mediaType.encoding ?? {} }
    : isFormUrlEncoded
      ? { atPart: false, encoding: mediaType.encoding ?? {}, urlEncoded: true }
      : undefined;

  const resolvedObject = resolveObject({
    schema: mediaSchema,
    propName,
    context,
    formDataContext,
  });

  // Known binary content type → Blob (overrides schema)
  // This ensures correct responseType ('blob') even when schema lacks format: binary.
  if (!isFormData && isBinaryContentType(contentType)) {
    return {
      ...resolvedObject,
      value: getGlobalTypeNames(context).blob,
    };
  }

  if (
    generatePrimitiveSchema &&
    propName &&
    isPrimitiveResponseSchema(mediaSchema) &&
    resolvedObject.value !== getGlobalTypeNames(context).blob
  ) {
    // Use the normal schema writers, so Zod version/variant, integer checks,
    // formats, enums and nullability follow the same rules as components.
    const existingSchema = resolvedObject.schemas.find(
      ({ name }) => name === propName,
    );
    return {
      ...resolvedObject,
      value: propName,
      imports: [{ name: propName }],
      schemas: [
        ...resolvedObject.schemas.filter(({ name }) => name !== propName),
        {
          name: propName,
          model:
            existingSchema?.model ??
            `export type ${propName} = ${resolvedObject.value};\n`,
          imports: existingSchema?.imports ?? resolvedObject.imports,
          dependencies:
            existingSchema?.dependencies ?? resolvedObject.dependencies,
          kind: existingSchema?.kind ?? ('schema' as const),
          schema: resolvedObject.originalSchema,
        },
      ],
    };
  }

  return resolvedObject;
}

/** Whether the media type is text whose body is not parsed as JSON. */
const isPlainTextContentType = (contentType: string) =>
  isTextContentType(contentType) && !isJsonOrNdjsonContentType(contentType);

/** Whether the `$ref` points to a schema whose type is `string`. */
function isStringRef(ref: OpenApiReferenceObject, context: ContextSpec) {
  // Not the schema that `resolveObject` returns: it caches by `$ref`, so that
  // one can be from an earlier version of the spec.
  const { schema } = resolveRef<OpenApiSchemaObject>(ref, context);
  // `resolveValue` walks every property, so an object skips it.
  return (
    typeof schema === 'object' &&
    (schema.type
      ? [schema.type].flat().includes('string')
      : !schema.properties) &&
    resolveValue({ schema, context }).value === 'string'
  );
}

/** Whether the schema has a `readOnly` property, at any depth. */
const hasReadonlySchemaProps = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
) => schema !== undefined && resolveValue({ schema, context }).hasReadonlyProps;

export function getResReqTypes(
  responsesOrRequests: [
    string,
    OpenApiReferenceObject | OpenApiResponseObject | OpenApiRequestBodyObject,
  ][],
  name: string,
  context: ContextSpec,
  defaultType = 'unknown',
  uniqueKey: (
    item: ResReqTypesValue,
    index: number,
    data: ResReqTypesValue[],
  ) => unknown = (item) => item.value,
  generatePrimitiveSchemas = false,
  contentTypeFilter?: ContentTypeFilter,
): ResReqTypesValue[] {
  // A request body's `name` is its operation's.
  const operationName = name;
  const typesArray = responsesOrRequests
    .filter(([, res]) => Boolean(res))
    .map(([key, entry]) => {
      // Only refs to a named component slot get an `export type`; any other ref
      // (e.g. bundler-emitted `#/paths/.../responses/200`) would import an
      // undeclared name. Inline the resolved object instead, as #398 does for
      // schemas.
      const res =
        isInlineSchema(entry) || isComponentRef(entry.$ref)
          ? entry
          : resolveResponseOrRequestRef(entry, context).schema;

      if (!isInlineSchema(res)) {
        const {
          schema: bodySchema,
          imports: [{ name, schemaName }],
        } = resolveResponseOrRequestRef(res, context);

        // Keep one named type for the $ref. Its alias already covers every
        // representation, but the runtime still needs their media types.
        const contentEntries = Object.entries(bodySchema.content ?? {});
        const representations = filterByContentType(
          contentEntries.map(([contentType, mediaType]) => ({
            contentType,
            mediaType,
          })),
          contentTypeFilter,
        );

        const firstEntry = representations.at(0);
        if (!firstEntry && contentEntries.length > 0) {
          return [];
        }

        if (!firstEntry) {
          return [
            {
              value: name,
              imports: [{ name, schemaName }],
              schemas: [],
              type: 'unknown',
              isEnum: false,
              isRef: true,
              hasReadonlyProps: false,
              dependencies: [name],
              originalSchema: undefined,
              example: undefined,
              examples: undefined,
              key,
              contentType: '',
            },
          ] as ResReqTypesValue[];
        }

        const { contentType, mediaType } = firstEntry;
        const additionalRepresentations = representations
          .slice(1)
          .map(({ contentType, mediaType }) => {
            const originalSchema = getMediaTypeSchema(
              mediaType,
              contentType,
              context,
            );
            return {
              contentType,
              originalSchema,
              ...(admitsTopLevelNull(originalSchema, context) && {
                isNullable: true,
              }),
            };
          });
        const representationMetadata =
          additionalRepresentations.length > 0
            ? { additionalRepresentations }
            : {};
        // The named type covers every representation, so any of them counts.
        const hasReadonlyProps = representations.some(
          ({ contentType, mediaType }) =>
            hasReadonlySchemaProps(
              getMediaTypeSchema(mediaType, contentType, context),
              context,
            ),
        );
        const firstSchema = getMediaTypeSchema(mediaType, contentType, context);
        const nullableMetadata = admitsTopLevelNull(firstSchema, context)
          ? { isNullable: true }
          : {};
        const untypedMediaTypes = representations
          .filter(
            ({ contentType, mediaType }) =>
              getMediaTypeSchema(mediaType, contentType, context) ===
                undefined &&
              !isBinaryContentType(contentType) &&
              !isEventStreamMediaType(contentType),
          )
          .map(({ contentType }) => contentType);
        const untypedMetadata =
          untypedMediaTypes.length > 0 ? { untypedMediaTypes } : {};

        const isFormData = isFormDataContentType(contentType);
        const isFormUrlEncoded = isFormUrlEncodedContentType(contentType);

        if ((!isFormData && !isFormUrlEncoded) || !mediaType.schema) {
          const inlineBlob =
            isBinaryContentType(contentType) &&
            getZodComponentInfo(bodySchema, name, context)?.inlineBlob;
          return [
            {
              value: inlineBlob ? getGlobalTypeNames(context).blob : name,
              imports: inlineBlob ? [] : [{ name, schemaName }],
              schemas: [],
              type: inlineBlob ? 'Blob' : 'unknown',
              isEnum: false,
              isRef: !inlineBlob,
              hasReadonlyProps: !inlineBlob && hasReadonlyProps,
              dependencies: inlineBlob ? [] : [name],
              originalSchema: firstSchema,
              ...nullableMetadata,
              example: mediaType.example,
              examples: resolveExampleRefs(
                mediaType.examples as
                  | Record<string, OpenApiReferenceObject | { value?: unknown }>
                  | undefined,
                context,
              ),
              key,
              contentType,
              ...representationMetadata,
              ...untypedMetadata,
            },
          ] as ResReqTypesValue[];
        }

        // OpenAPI defaults requestBody.required to false when the key is absent.
        const isRequestBodyOptional =
          !('required' in bodySchema) || bodySchema.required !== true;

        const formatTypeIssues: FormatTypeIssues = {
          operationName,
          errors: [],
          warnings: [],
        };
        const formData = isFormData
          ? getSchemaFormDataAndUrlEncoded({
              name,
              schemaObject: mediaType.schema,
              context,
              isRequestBodyOptional,
              isRef: true,
              encoding: mediaType.encoding,
              formatTypeIssues,
            })
          : undefined;

        const formUrlEncoded = isFormUrlEncoded
          ? getSchemaFormDataAndUrlEncoded({
              name,
              schemaObject: mediaType.schema,
              context,
              isRequestBodyOptional,
              isUrlEncoded: true,
              isRef: true,
              encoding: mediaType.encoding,
              formatTypeIssues,
            })
          : undefined;

        const additionalImports = getFormDataAdditionalImports({
          schemaObject: mediaType.schema,
          context,
        });

        return [
          {
            value: name,
            imports: [{ name, schemaName }, ...additionalImports],
            schemas: [],
            type: 'unknown',
            isEnum: false,
            hasReadonlyProps,
            dependencies: [name],
            ...getFormCode(name, formData, formUrlEncoded),
            formatTypeError: formatTypeIssues.errors[0],
            formatTypeWarnings: formatTypeIssues.warnings,
            isRef: true,
            originalSchema: mediaType.schema,
            ...nullableMetadata,
            example: mediaType.example,
            examples: resolveExampleRefs(mediaType.examples, context),
            key,
            contentType,
            ...representationMetadata,
            ...untypedMetadata,
          },
        ] as ResReqTypesValue[];
      }

      if (res.content) {
        const contents = Object.entries(res.content).map(
          ([contentType, mediaType], index, arr) => {
            let propName = key
              ? sanitize(pascal(name) + pascal(key), {
                  underscore: '_',
                  whitespace: '_',
                  dash: true,
                  es5keyword: true,
                  es5IdentifierName: true,
                })
              : undefined;

            if (propName && arr.length > 1) {
              propName = propName + pascal(getNumberWord(index + 1));
            }

            const isFormData = isFormDataContentType(contentType);
            const isFormUrlEncoded = isFormUrlEncodedContentType(contentType);

            // When schema is a $ref, use schema name for consistent param naming
            let effectivePropName = propName;
            const mediaSchema = getMediaTypeSchema(
              mediaType,
              contentType,
              context,
            );
            if (mediaSchema && !isInlineSchema(mediaSchema)) {
              const { imports } = resolveSchemaRef(mediaSchema, context);
              if (imports[0]?.name) {
                effectivePropName = getOriginalRequestSchemaName(
                  imports[0].name,
                  context.spec,
                );
              }
            } else if ((isFormData || isFormUrlEncoded) && mediaType.schema) {
              // For form-data and url-encoded, the param name is also the
              // runtime variable iterated by the FormData/URLSearchParams code.
              // Derive it from the inner DTO names so it matches the function
              // parameter (#3242). Scoped to these content types: forcing the
              // schema name elsewhere aliases the import to `Foo as __Foo` in
              // split mode and broke the MSW mock filter (#3269).
              const combinedRefs =
                getSchemaOneOf(mediaType.schema) ??
                getSchemaAnyOf(mediaType.schema);
              if (combinedRefs) {
                const names: string[] = [];
                for (const ref of combinedRefs) {
                  if (isInlineSchema(ref)) continue;
                  const refName = resolveSchemaRef(ref, context).imports[0]
                    ?.name;
                  if (refName) {
                    names.push(
                      getOriginalRequestSchemaName(refName, context.spec),
                    );
                  }
                }
                if (names.length > 0) {
                  effectivePropName = names.join('');
                }
              }
            }

            const resolvedValue = getResReqContentTypes({
              mediaType,
              mediaSchema,
              propName: effectivePropName,
              context,
              isFormData,
              contentType,
              generatePrimitiveSchema:
                generatePrimitiveSchemas &&
                key.startsWith('2') &&
                getMediaTypeKind(contentType) === 'json',
            });

            if (!resolvedValue) {
              // openapi spec 3.1 allows describing binary responses with only a content type
              if (isBinaryContentType(contentType)) {
                return {
                  value: getGlobalTypeNames(context).blob,
                  imports: [],
                  schemas: [],
                  type: 'Blob',
                  isEnum: false,
                  key,
                  isRef: false,
                  hasReadonlyProps: false,
                  contentType,
                };
              }

              // Preserve schema-less text/event-stream responses so clients can still stream them.
              if (isEventStreamMediaType(contentType)) {
                return {
                  value: 'unknown',
                  imports: [],
                  schemas: [],
                  type: 'unknown',
                  isEnum: false,
                  key,
                  isRef: false,
                  hasReadonlyProps: false,
                  contentType,
                };
              }

              return;
            }

            if (
              (!isFormData && !isFormUrlEncoded) ||
              !effectivePropName ||
              !mediaType.schema
            ) {
              // Only success responses use it.
              const isStringAlias =
                key.startsWith('2') &&
                isPlainTextContentType(contentType) &&
                mediaSchema !== undefined &&
                !isInlineSchema(mediaSchema) &&
                isStringRef(mediaSchema, context);
              return {
                ...resolvedValue,
                ...(isStringAlias && { isStringAlias }),
                ...(admitsTopLevelNull(mediaSchema, context) && {
                  isNullable: true,
                }),
                imports: resolvedValue.imports,
                dependencies: resolvedValue.dependencies,
                contentType,
                example: mediaType.example,
                examples: resolveExampleRefs(mediaType.examples, context),
              };
            }

            const formatTypeIssues: FormatTypeIssues = {
              operationName,
              errors: [],
              warnings: [],
            };
            const formData = isFormData
              ? getSchemaFormDataAndUrlEncoded({
                  name: effectivePropName,
                  schemaObject: mediaType.schema,
                  context: getUnnamedValueContext(context),
                  isRequestBodyOptional:
                    !('required' in res) || res.required !== true,
                  isRef: true,
                  encoding: mediaType.encoding,
                  formatTypeIssues,
                })
              : undefined;

            const formUrlEncoded = isFormUrlEncoded
              ? getSchemaFormDataAndUrlEncoded({
                  name: effectivePropName,
                  schemaObject: mediaType.schema,
                  context: getUnnamedValueContext(context),
                  isUrlEncoded: true,
                  isRequestBodyOptional:
                    !('required' in res) || res.required !== true,
                  isRef: true,
                  encoding: mediaType.encoding,
                  formatTypeIssues,
                })
              : undefined;

            const additionalImports = getFormDataAdditionalImports({
              schemaObject: mediaType.schema,
              context,
            });
            return {
              ...resolvedValue,
              ...(admitsTopLevelNull(mediaSchema, context) && {
                isNullable: true,
              }),
              imports: [...resolvedValue.imports, ...additionalImports],
              ...getFormCode(effectivePropName, formData, formUrlEncoded),
              formatTypeError: formatTypeIssues.errors[0],
              formatTypeWarnings: formatTypeIssues.warnings,
              contentType,
              example: mediaType.example,
              examples: resolveExampleRefs(
                mediaType.examples as
                  | Record<string, OpenApiReferenceObject | { value?: unknown }>
                  | undefined,
                context,
              ),
            };
          },
        );

        // A media type without a schema resolves to no type above, but
        // its body still reaches the client; keep its declaration on the
        // surviving types so compatibility checks can see it (#5053).
        const untypedMediaTypes = filterByContentType(
          Object.entries(res.content)
            .filter(
              ([contentType, mediaType]) =>
                getMediaTypeSchema(mediaType, contentType, context) ===
                  undefined &&
                !isBinaryContentType(contentType) &&
                !isEventStreamMediaType(contentType),
            )
            .map(([contentType]) => ({ contentType })),
          contentTypeFilter,
        ).map(({ contentType }) => contentType);

        return contents.filter(Boolean).map((x) => ({
          ...x,
          key,
          ...(untypedMediaTypes.length > 0 && { untypedMediaTypes }),
        })) as ResReqTypesValue[];
      }
      const swaggerSchema =
        'schema' in res
          ? (
              res as {
                schema?: OpenApiSchemaObject | OpenApiReferenceObject;
              }
            ).schema
          : undefined;

      if (swaggerSchema) {
        const propName = key
          ? sanitize(pascal(name) + pascal(key), {
              underscore: '_',
              whitespace: '_',
              dash: true,
              es5keyword: true,
              es5IdentifierName: true,
            })
          : undefined;
        const resolvedValue = resolveObject({
          schema: swaggerSchema,
          propName,
          context,
        });

        return [
          {
            ...resolvedValue,
            ...(admitsTopLevelNull(swaggerSchema, context) && {
              isNullable: true,
            }),
            contentType: 'application/json',
            key,
          },
        ] as ResReqTypesValue[];
      }

      return [
        {
          value: defaultType,
          imports: [],
          schemas: [],
          type: defaultType,
          isEnum: false,
          dependencies: [],
          key,
          isRef: false,
          hasReadonlyProps: false,
          contentType: 'application/json',
        },
      ] as ResReqTypesValue[];
    });

  // Filter before deduping: media types often share a schema, and deduping
  // first can drop the one the filter would keep (#1717).
  return uniqueBy(
    filterByContentType(typesArray.flat(), contentTypeFilter),
    uniqueKey,
  );
}

/**
 * The type of each media type of a referenced response, as
 * `generateComponentDefinition` joins them in the response's alias. Returns
 * undefined when the alias covers a single media type or none.
 */
export function getReferencedResponseTypes(
  response: OpenApiReferenceObject,
  context: ContextSpec,
  contentTypeFilter?: ContentTypeFilter,
): ResReqTypesValue[] | undefined {
  if (!isComponentRef(response.$ref)) return undefined;
  const { schema, imports } = resolveResponseOrRequestRef(response, context);
  if (Object.keys(schema.content ?? {}).length < 2) return undefined;
  // Zod schema output has no type of its own for an inline schema of a
  // component. Without a key, the types here spell it out.
  const key = hasZodSchemaTypes(context)
    ? ''
    : context.output.override.components.responses.suffix;
  return getResReqTypes(
    [[key, schema]],
    getComponentBaseName(
      context.spec.components?.responses,
      imports[0].schemaName ?? '',
    ),
    context,
    'void',
    ({ contentType }) => contentType,
    false,
    contentTypeFilter,
  );
}

/**
 * Whether an inline response declares no `content`. It is typed `void` and
 * recorded as `application/json`. A schema whose format maps to `void` gives
 * the same type, but such a response keeps its `originalSchema`.
 */
export const isBodylessResponse = ({
  value,
  originalSchema,
}: ResReqTypesValue): boolean =>
  value === 'void' && originalSchema === undefined;

/**
 * Whether the success responses are strings sent as text plus at least one
 * bodyless response. Text that is JSON or has another schema type doesn't
 * count, because its value comes from parsing it as JSON. A binary body with a
 * text media type counts when `formatType` maps it to `string`. `isBlob` is true
 * for that response.
 */
export function isStringNextToBodyless({
  types: { success },
  hasUntypedJson,
}: GetterResponse): boolean {
  const bodies = success.filter((type) => !isBodylessResponse(type));
  return (
    !hasUntypedJson &&
    bodies.length > 0 &&
    bodies.length < success.length &&
    bodies.every(
      ({ value, isStringAlias, contentType }) =>
        (value === 'string' || isStringAlias) &&
        isPlainTextContentType(contentType),
    )
  );
}

/**
 * The response without the imports of its success types, for a client that
 * declares the value that arrives instead. Imports that an error type also uses
 * stay.
 */
export function omitSuccessImports(response: GetterResponse): GetterResponse {
  const { success, errors } = response.types;
  const uses = (types: ResReqTypesValue[], name: string) =>
    types.some(({ imports }) => imports.some((imp) => imp.name === name));
  return {
    ...response,
    imports: response.imports.filter(
      ({ name }) => !uses(success, name) || uses(errors, name),
    ),
  };
}

/**
 * Determine the responseType option based on success content types only.
 * This avoids error-response content types influencing the responseType.
 */
export function getSuccessResponseType(
  response: GetterResponse,
): 'blob' | 'text' | undefined {
  const successContentTypes = response.types.success
    .map((t) => t.contentType)
    .filter(Boolean);

  if (response.isBlob) {
    return 'blob' as const;
  }

  if (isStringNextToBodyless(response)) {
    return 'text' as const;
  }

  const hasJsonResponse = successContentTypes.some((contentType) =>
    isJsonOrNdjsonContentType(contentType),
  );
  const hasTextResponse = successContentTypes.some((contentType) =>
    isTextContentType(contentType),
  );

  if (!hasJsonResponse && hasTextResponse) {
    return 'text' as const;
  }

  return undefined;
}

/**
 * Get the default content type from a list of content types.
 * Priority: application/json > any JSON-like type > first in list
 *
 * @param contentTypes - Array of content types from OpenAPI spec
 * @returns The default content type to use
 */
export function getDefaultContentType(contentTypes: string[]): string {
  if (contentTypes.length === 0) {
    return 'application/json';
  }

  // Match case-insensitively but return the declared spelling, because callers
  // use it as the default value of the generated `Accept` union.
  // Prefer application/json
  const applicationJson = contentTypes.find(
    (ct) => ct.toLowerCase() === 'application/json',
  );
  if (applicationJson) {
    return applicationJson;
  }

  // Prefer any JSON-like type
  const jsonType = contentTypes.find((ct) => {
    const lowerCt = ct.toLowerCase();
    return lowerCt.includes('+json') || lowerCt.includes('-json');
  });
  if (jsonType) {
    return jsonType;
  }

  // Default to first
  return contentTypes[0];
}

interface GetFormDataAdditionalImportsOptions {
  schemaObject: OpenApiSchemaObject | OpenApiReferenceObject;
  context: ContextSpec;
}

function getFormDataAdditionalImports({
  schemaObject,
  context,
}: GetFormDataAdditionalImportsOptions): GeneratorImport[] {
  const { schema } = resolveSchemaRef(schemaObject, context);

  if (getSchemaType(schema) !== 'object') {
    return [];
  }

  const combinedSchemas = getSchemaOneOf(schema) ?? getSchemaAnyOf(schema);

  if (!combinedSchemas) {
    return [];
  }

  return combinedSchemas
    .map((subSchema) => resolveSchemaRef(subSchema, context).imports[0])
    .filter(Boolean);
}

interface GetSchemaFormDataAndUrlEncodedOptions {
  name: string;
  schemaObject: OpenApiSchemaObject | OpenApiReferenceObject;
  context: ContextSpec;
  isRequestBodyOptional: boolean;
  isUrlEncoded?: boolean;
  isRef?: boolean;
  encoding?: Record<string, OpenApiEncodingObject>;
  formatTypeIssues: FormatTypeIssues;
}

/**
 * Collects the problems with `formatType` values in form code: errors for the
 * ones it can't encode, warnings for the ones sent through `String()` for lack
 * of `encode`. Only a client that emits the code raises them.
 */
interface FormatTypeIssues {
  operationName: string;
  errors: string[];
  warnings: string[];
}

// Stands for the body in form code until its final name is known. Form code
// also holds text of the OpenAPI document and the user's encoders, so the id
// is random: neither can contain the reference by accident or on purpose.
const BODY_REFERENCE = `body_${randomUUID().replaceAll('-', '')}`;

/** The form code for the body's default name, and for any other one. */
function getFormCode(
  name: string,
  formData: string | undefined,
  formUrlEncoded: string | undefined,
): Pick<ResReqTypesValue, 'formData' | 'formUrlEncoded' | 'renderForm'> {
  if (!formData && !formUrlEncoded) return { formData, formUrlEncoded };
  const renderForm = (bodyName: string) => ({
    formData: formData?.replaceAll(BODY_REFERENCE, () => bodyName),
    formUrlEncoded: formUrlEncoded?.replaceAll(BODY_REFERENCE, () => bodyName),
  });
  return { ...renderForm(avoidFormLocalName(camel(name))), renderForm };
}

/** Generates form code that reads the body through {@link BODY_REFERENCE}. */
function getSchemaFormDataAndUrlEncoded({
  name,
  schemaObject,
  context: bodyContext,
  isRequestBodyOptional,
  isUrlEncoded,
  isRef,
  encoding,
  formatTypeIssues,
}: GetSchemaFormDataAndUrlEncodedOptions): string {
  // Only the body's own value and its items can be unnamed, see
  // `getUnnamedValueContext`.
  const context = getNamedValueContext(bodyContext);
  const { array, blob, file } = getGlobalTypeNames(context);
  const valueContext = isInlineSchema(schemaObject) ? bodyContext : context;
  const { schema, imports } = resolveSchemaRef(schemaObject, context);
  const bodyName = camel(
    !isRef && !isInlineSchema(schemaObject) ? imports[0].name : name,
  );
  const propName = BODY_REFERENCE;

  const isRefSchema = !isInlineSchema(schemaObject);
  const variableName = isUrlEncoded ? 'formUrlEncoded' : 'formData';
  let form = isUrlEncoded
    ? `const ${variableName} = new URLSearchParams();\n`
    : `const ${variableName} = new FormData();\n`;

  const combinedSchemas = getSchemaCombined(schema);
  const schemaType = getSchemaType(schema);
  // A plain `allOf` with own `properties`: inline members are merged into the
  // parent's TS type, so they are serialized together with the own properties.
  // Only `$ref` members are serialized one by one.
  const splitAllOf =
    !isBooleanJsonSchema(schema) &&
    !getSchemaOneOf(schema) &&
    !getSchemaAnyOf(schema) &&
    !!schema.allOf &&
    !!getSchemaProperties(schema);
  // Without a type, an `enum` decides the TypeScript type, not the `properties`.
  const hasEnum = !isBooleanJsonSchema(schema) && schema.enum !== undefined;
  if (
    schemaType === 'object' ||
    (schemaType === undefined &&
      (combinedSchemas || (getSchemaProperties(schema) && !hasEnum)))
  ) {
    // Collect allOf members and own properties into one effective pass so a
    // field declared in both places is emitted once while preserving typed
    // schemas, collision-aware accessors, and distinct exploded children (#5116).
    const sources: FormPropertySource[] = [];
    if (combinedSchemas) {
      const shouldCast = !!getSchemaOneOf(schema) || !!getSchemaAnyOf(schema);

      if (shouldCast) {
        const variantFormatType = findModelFormatType(
          { anyOf: combinedSchemas } as OpenApiSchemaObject,
          context,
          (config) =>
            !isPlainStringFormatType(config) || config.encode !== undefined,
        );
        if (variantFormatType) {
          formatTypeIssues.errors.push(
            getFormatTypeError(
              variantFormatType.format,
              variantFormatType.config,
              `operation \`${formatTypeIssues.operationName}\`, the oneOf/anyOf form body \`${bodyName}\` can't encode it`,
            ).message,
          );
        }
        // If the outer schema also has direct properties, those are handled
        // below by the dedicated properties branch. Skip them here to avoid
        // appending the same key twice. Exclude readOnly direct properties
        // so they can still flow through the runtime loop if a variant
        // declares the same key as writable.
        const directProperties = getSchemaProperties(schema);
        const directKeys = directProperties
          ? Object.entries(directProperties)
              .filter(([, value]) => {
                const resolved = resolveSchemaRef(value, context).schema;
                return isBooleanJsonSchema(resolved) || !resolved.readOnly;
              })
              .map(([key]) => key)
          : [];
        const skipLine =
          directKeys.length > 0
            ? `  if ([${directKeys.map((k) => JSON.stringify(k)).join(', ')}].includes(key)) return;\n`
            : '';

        form += `Object.entries(${propName} ?? {}).forEach(([key, value]) => {\n`;
        form += skipLine;
        form += `  if (value !== undefined && value !== null) {\n`;
        if (!isUrlEncoded) {
          // A variant's key is only known at runtime, so a part whose
          // `encoding` declares a JSON type is matched by key here: an object
          // or array value is sent as one part of that type, as the
          // properties branch does (#4560). A file value keeps its own type.
          for (const [key, { contentType }] of Object.entries(encoding ?? {})) {
            if (
              directKeys.includes(key) ||
              contentType === undefined ||
              !isJsonMediaType(contentType)
            ) {
              continue;
            }
            form += `    if (key === ${JSON.stringify(key)} && typeof value === 'object' && !(value instanceof ${blob})) {\n`;
            form += `      ${appendJsonPart(variableName, 'key', 'value', contentType, blob)}\n`;
            form += `      return;\n`;
            form += `    }\n`;
          }
        }
        if (usesFormValueHelper(context)) {
          // The variants are only known at runtime, so `format: date` comes
          // from the property name.
          const variants = combinedSchemas.map(
            (subSchema) => resolveSchemaRef(subSchema, context).schema,
          );
          const value = (expr: string) =>
            formEntryValue(expr, 'key', variants, context);
          form += `    if (${array}.isArray(value)) {\n`;
          form += `      value.forEach(v => {\n`;
          if (!isUrlEncoded) {
            form += `        if ((typeof ${file} !== 'undefined' && v instanceof ${file}) || v instanceof ${blob}) {\n`;
            form += `          ${variableName}.append(key, v);\n`;
            form += `        } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(v)) {\n`;
            form += `          ${variableName}.append(key, new ${blob}([Uint8Array.from(v)]));\n`;
            form += `        } else {\n`;
          }
          form += `        ${variableName}.append(key, ${value('v')});\n`;
          if (!isUrlEncoded) {
            form += `        }\n`;
          }
          form += `      });\n`;
          if (!isUrlEncoded) {
            form += `    } else if ((typeof ${file} !== 'undefined' && value instanceof ${file}) || value instanceof ${blob}) {\n`;
            form += `      ${variableName}.append(key, value);\n`;
            form += `    } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {\n`;
            form += `      ${variableName}.append(key, new ${blob}([Uint8Array.from(value)]));\n`;
          }
          form += `    } else {\n`;
          form += `      ${variableName}.append(key, ${value('value')});\n`;
          form += `    }\n`;
        } else if (isUrlEncoded) {
          // url-encoded: URLSearchParams holds strings only, so File/Blob/
          // Buffer handling does not apply — coerce every value to string (#1624)
          form += `    if (${array}.isArray(value)) {\n`;
          form += `      value.forEach(v => {\n`;
          form += `        ${variableName}.append(key, typeof v === 'object' ? JSON.stringify(v) : String(v));\n`;
          form += `      });\n`;
          form += `    } else if (typeof value === 'object') {\n`;
          form += `      ${variableName}.append(key, JSON.stringify(value));\n`;
          form += `    } else {\n`;
          form += `      ${variableName}.append(key, String(value));\n`;
          form += `    }\n`;
        } else {
          form += `    if ((typeof ${file} !== 'undefined' && value instanceof ${file}) || value instanceof ${blob}) {\n`;
          form += `      ${variableName}.append(key, value);\n`;
          form += `    } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {\n`;
          form += `      ${variableName}.append(key, new ${blob}([Uint8Array.from(value)]));\n`;
          form += `    } else if (${array}.isArray(value)) {\n`;
          form += `      value.forEach(v => {\n`;
          form += `        if ((typeof ${file} !== 'undefined' && v instanceof ${file}) || v instanceof ${blob}) {\n`;
          form += `          ${variableName}.append(key, v);\n`;
          form += `        } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(v)) {\n`;
          form += `          ${variableName}.append(key, new ${blob}([Uint8Array.from(v)]));\n`;
          form += `        } else {\n`;
          form += `          ${variableName}.append(key, typeof v === 'object' ? JSON.stringify(v) : String(v));\n`;
          form += `        }\n`;
          form += `      });\n`;
          form += `    } else if (typeof value === 'object') {\n`;
          form += `      ${variableName}.append(key, JSON.stringify(value));\n`;
          form += `    } else {\n`;
          form += `      ${variableName}.append(key, String(value));\n`;
          form += `    }\n`;
        }
        form += `  }\n`;
        form += `});\n`;
      } else {
        for (const subSchema of combinedSchemas) {
          if (splitAllOf && isInlineSchema(subSchema)) {
            continue;
          }
          const { schema: combinedSchema } = resolveSchemaRef(
            subSchema,
            context,
          );
          sources.push({
            schema: combinedSchema,
            fromComponentSchema: isRefSchema || !isInlineSchema(subSchema),
            ...(combinedSchema !== schema
              ? { ancestors: new Set([schema]) }
              : {}),
          });
        }
      }
    }

    if (getSchemaProperties(schema)) {
      const ownSourceSchema =
        splitAllOf && !isBooleanJsonSchema(schema)
          ? {
              ...schema,
              allOf: schema.allOf?.filter((member) => isInlineSchema(member)),
            }
          : schema;
      sources.push({
        schema: ownSourceSchema,
        fromComponentSchema: isRefSchema,
        ...(ownSourceSchema !== schema ? { ancestors: new Set([schema]) } : {}),
      });
    }

    if (sources.length > 0) {
      form += resolveSchemaPropertiesToFormData({
        schema,
        sources,
        variableName,
        propName,
        context,
        isRequestBodyOptional,
        encoding,
        formatTypeIssues,
        fromComponentSchema: isRefSchema,
      });
    }

    return withFormValueHelper(form);
  }

  if (getSchemaType(schema) === 'array') {
    let valueStr = 'value';
    let stringOnlyItems = false;
    let scalarOnlyItems = false;
    let skipBlobDateItems = false;
    let skipNullItems = false;
    const schemaItems = getSchemaItems(schema);
    if (schemaItems) {
      const { schema: resolvedItem } = resolveSchemaRef(schemaItems, context);
      const itemSchema = unwrapNullableSchema(resolvedItem, context);
      const itemType = getSchemaType(resolvedItem);
      const itemEncode = getFormValueEncode(
        itemSchema,
        isInlineSchema(schemaItems) ? valueContext : context,
        'data',
        formatTypeIssues,
      );
      const itemMembers = getUnionMembers(itemSchema, context);
      const hasBinaryItem =
        isUrlEncoded &&
        isRefSchema &&
        (!!getFormDataFieldFileType(itemSchema, undefined) ||
          isBinaryScalarSchema(itemSchema) ||
          itemMembers.some(
            (member) =>
              !!getFormDataFieldFileType(member, undefined) ||
              isBinaryScalarSchema(member),
          ));
      const hasNonStringScalarItem = itemMembers.some((member) => {
        if (isBooleanJsonSchema(member)) {
          return false;
        }
        const memberType = getSchemaType(member);
        return (
          memberType === 'number' ||
          (Array.isArray(memberType) && memberType.includes('number')) ||
          memberType === 'integer' ||
          (Array.isArray(memberType) && memberType.includes('integer')) ||
          memberType === 'boolean' ||
          (Array.isArray(memberType) && memberType.includes('boolean'))
        );
      });
      if (
        isEffectivelyObjectSchema(itemSchema, context) ||
        isEffectivelyArraySchema(itemSchema, context)
      ) {
        valueStr = 'JSON.stringify(value)';
      } else if (itemEncode) {
        valueStr = callFormatTypeFunction(itemEncode, 'value');
      } else if (
        !isUrlEncoded &&
        itemMembers.some((member) => isEffectivelyObjectSchema(member, context))
      ) {
        valueStr = getObjectUnionItemValue(
          itemSchema,
          'data',
          context,
          formatTypeIssues,
        );
      } else if (
        usesFormValueHelper(context) &&
        getDateFormat(itemSchema, context)
      ) {
        valueStr = formValue('value', itemSchema, context);
        if (hasBinaryItem) {
          skipBlobDateItems = true;
        }
      } else if (hasBinaryItem) {
        if (hasNonStringScalarItem) {
          scalarOnlyItems = true;
          valueStr = `typeof value === 'string' ? value : value.toString()`;
        } else {
          stringOnlyItems = true;
        }
      } else if (
        itemType === 'number' ||
        itemType === 'integer' ||
        itemType === 'boolean'
      ) {
        valueStr = 'value.toString()';
      } else {
        // A date enum is a plain string, but can be null like a date.
        skipNullItems =
          usesFormValueHelper(context) && isItemNullable(resolvedItem, context);
      }
    }

    const append = `${variableName}.append('data', ${valueStr})`;
    const body = skipBlobDateItems
      ? `{ if (value !== null && value !== undefined && !(typeof value === 'object' && (value as unknown) instanceof ${blob})) { ${append}; } }`
      : scalarOnlyItems
        ? `{ if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') { ${append}; } }`
        : stringOnlyItems
          ? `{ if (typeof value === 'string') { ${append}; } }`
          : skipNullItems
            ? `{ if (value !== null && value !== undefined) { ${append}; } }`
            : append;
    return withFormValueHelper(
      `${form}${propName}.forEach(value => ${body})\n`,
    );
  }

  const encode = getFormValueEncode(
    schema,
    valueContext,
    'data',
    formatTypeIssues,
  );
  if (encode) {
    const append = `${variableName}.append('data', ${callFormatTypeFunction(encode, propName)})\n`;
    return isRequestBodyOptional || isSchemaNullable(schema)
      ? `${form}if(${propName} !== undefined && ${propName} !== null) {\n ${append} }\n`
      : `${form}${append}`;
  }

  const { schema: resolvedRoot } = resolveSchemaRef(schema, valueContext);
  if (isPlainStringFormatType(getModelFormatType(resolvedRoot, valueContext))) {
    const append = `${variableName}.append('data', ${propName})\n`;
    return isRequestBodyOptional || isSchemaNullable(schema)
      ? `${form}if(${propName} !== undefined && ${propName} !== null) {\n ${append} }\n`
      : `${form}${append}`;
  }

  if (usesFormValueHelper(context) && getDateFormat(schema, context)) {
    return withFormValueHelper(
      `${form}${variableName}.append('data', ${formValue(propName, schema, context)})\n`,
    );
  }

  const scalarType = getSchemaType(schema);
  if (
    scalarType === 'number' ||
    scalarType === 'integer' ||
    scalarType === 'boolean'
  ) {
    return `${form}${variableName}.append('data', ${propName}.toString())\n`;
  }

  const append = `${variableName}.append('data', ${propName})\n`;
  // A date enum is a plain string, but can be missing or null like a date.
  return usesFormValueHelper(context) &&
    (isRequestBodyOptional || isItemNullable(resolvedRoot, context))
    ? `${form}if(${propName} !== undefined && ${propName} !== null) {\n ${append} }\n`
    : `${form}${append}`;
}

/**
 * Determines whether a schema is object-shaped once `allOf` composition is
 * resolved, without assuming "has allOf" implies "is an object" (allOf is a
 * generic AND-combinator in JSON Schema and can just as validly compose a
 * constrained string or number). Classifies as object-like only when a
 * resolved branch positively establishes an object shape (own `type:
 * object`, `properties`, `additionalProperties`, or a nested allOf member
 * that itself resolves to an object) — an inconclusive/scalar result never
 * defaults to "object".
 */
export function isEffectivelyObjectSchema(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: Set<OpenApiSchemaObject> = new Set(),
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  if (seen.has(schema)) {
    // Recursive schema (e.g. a self-referential allOf chain) — bail out
    // rather than looping; nothing further down this branch can add new
    // information anyway.
    return false;
  }
  seen.add(schema);

  if (
    schema.type === 'object' ||
    (Array.isArray(schema.type) && schema.type.includes('object'))
  ) {
    return true;
  }
  if (schema.properties || schema.additionalProperties) {
    return true;
  }

  const schemaAllOf = schema.allOf;
  if (Array.isArray(schemaAllOf)) {
    return schemaAllOf.some((member) => {
      const { schema: resolved } = resolveSchemaRef(member, context);
      return isEffectivelyObjectSchema(resolved, context, seen);
    });
  }

  return false;
}

/**
 * True when `contentType` is a list of media types: a comma outside a quoted
 * parameter value (RFC 9110 §5.6.4) separates them, while one inside, as in
 * `application/json; profile="a,b"`, belongs to a single type.
 */
const isMediaTypeList = (contentType: string): boolean => {
  let quoted = false;
  for (let i = 0; i < contentType.length; i++) {
    const char = contentType[i];
    if (quoted && char === '\\') {
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      return true;
    }
  }
  return false;
};

/**
 * True for a single JSON media type, `application/json` or any type with a
 * `+json` suffix (`application/vnd.api+json`, `model/gltf+json`), with or
 * without parameters. A list of types is not a single type to label a part
 * with.
 */
export const isJsonMediaType = (contentType: string): boolean =>
  !isMediaTypeList(contentType) &&
  /^(?:application\/json|[\w.-]+\/[\w.-]+\+json)\s*(?:;|$)/i.test(
    contentType.trim(),
  );

/**
 * True for a schema whose value is an object or an array, which a JSON part
 * sends as one document: directly, through a nullable type union such as
 * `type: ['array', 'null']` (which {@link isEffectivelyArraySchema} does not
 * count), or through `oneOf` / `anyOf` branches that all are, `null` branches
 * aside.
 *
 * `ancestors` holds the schemas on the path down to this one, so a schema
 * that contains itself stops the walk while one that two sibling branches
 * share (`anyOf: [$ref Tags, $ref Tags]`) is checked in each.
 */
export const isJsonContainerSchema = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  ancestors: ReadonlySet<OpenApiSchemaObject> = new Set(),
): boolean => {
  if (isBooleanJsonSchema(schema) || ancestors.has(schema)) {
    return false;
  }
  const path = new Set(ancestors).add(schema);

  const type = getSchemaType(schema);
  if (
    (Array.isArray(type) && type.includes('array')) ||
    isEffectivelyArraySchema(schema, context) ||
    isEffectivelyObjectSchema(schema, context)
  ) {
    return true;
  }

  const branches = getSchemaOneOf(schema) ?? getSchemaAnyOf(schema);
  if (!branches) {
    return false;
  }
  const nonNullBranches = branches
    .map((branch) => resolveSchemaRef(branch, context).schema)
    .filter((branch) => isBooleanJsonSchema(branch) || branch.type !== 'null');
  return (
    nonNullBranches.length > 0 &&
    nonNullBranches.every((branch) =>
      isJsonContainerSchema(branch, context, path),
    )
  );
};

/**
 * The form-data statement sending `value` as a single part of the JSON
 * `contentType` its `encoding` declares, see {@link isJsonMediaType}.
 */
const appendJsonPart = (
  variableName: string,
  key: string,
  value: string,
  contentType: string,
  blob: string,
) =>
  `${variableName}.append(${key}, new ${blob}([JSON.stringify(${value})], { type: '${jsStringLiteralEscape(
    contentType,
  )}' }));`;

/**
 * Array counterpart of {@link isEffectivelyObjectSchema}: `type: array`
 * either on the schema itself or behind its `allOf` members.
 */
export function isEffectivelyArraySchema(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: Set<OpenApiSchemaObject> = new Set(),
): boolean {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }
  if (seen.has(schema)) {
    return false;
  }
  seen.add(schema);

  if (schema.type === 'array') {
    return true;
  }

  const schemaAllOf = schema.allOf;
  return (
    Array.isArray(schemaAllOf) &&
    schemaAllOf.some((member) => {
      const { schema: resolved } = resolveSchemaRef(member, context);
      return isEffectivelyArraySchema(resolved, context, seen);
    })
  );
}

/**
 * The only non-null branch of an `anyOf`/`oneOf` wrapper, e.g.
 * `anyOf: [{ $ref }, { type: 'null' }]`, which is how an OAS 3.0
 * `nullable: true` next to a `$ref` or `allOf` arrives after the upgrade.
 * A schema that is typed or object-shaped on its own is returned as is.
 */
export function unwrapNullableSchema(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): OpenApiSchemaObject {
  if (
    isBooleanJsonSchema(schema) ||
    schema.type !== undefined ||
    isEffectivelyObjectSchema(schema, context)
  ) {
    return schema;
  }

  const branches = (schema.anyOf ?? schema.oneOf ?? [])
    .map((branch) => resolveSchemaRef(branch, context).schema)
    .filter((branch) => !isNullSchema(branch));

  return branches.length === 1 ? branches[0] : schema;
}

/** The `type` of a schema as a list, without `null`. */
const getNonNullTypes = (schema: OpenApiSchemaObject) =>
  [getSchemaType(schema) ?? []].flat().filter((type) => type !== 'null');

/** True for a schema with no keyword that says what its value is. */
const isUntypedSchema = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): boolean =>
  isBooleanJsonSchema(schema)
    ? schema
    : schema.type === undefined &&
      schema.enum === undefined &&
      schema.const === undefined &&
      !schema.items &&
      !(schema.oneOf ?? schema.anyOf ?? schema.allOf) &&
      !isEffectivelyObjectSchema(schema, context);

const isArrayMember = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): boolean =>
  getNonNullTypes(schema).includes('array') ||
  !!getSchemaItems(schema) ||
  isEffectivelyArraySchema(schema, context);

/** The item schemas of an array schema, its `allOf` members included. */
function getArrayItems(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: Set<OpenApiSchemaObject> = new Set(),
): OpenApiSchemaObject[] {
  if (isBooleanJsonSchema(schema) || seen.has(schema)) {
    return [];
  }
  const nextSeen = new Set(seen).add(schema);
  return [
    ...(schema.items ? [resolveSchemaRef(schema.items, context).schema] : []),
    ...(schema.allOf ?? []).flatMap((member) =>
      getArrayItems(
        resolveSchemaRef(member, context).schema,
        context,
        nextSeen,
      ),
    ),
  ];
}

/**
 * The members a value can be, with nested `oneOf` / `anyOf` flattened and
 * `null` left out. An `allOf` of one schema and annotations is that schema.
 */
function getUnionMembers(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: Set<OpenApiSchemaObject> = new Set(),
): OpenApiSchemaObject[] {
  if (seen.has(schema) || isNullSchema(schema)) {
    return [];
  }
  if (
    isBooleanJsonSchema(schema) ||
    schema.type !== undefined ||
    isEffectivelyObjectSchema(schema, context)
  ) {
    return [schema];
  }
  // Shared by all branches, so a union they repeat is expanded once.
  seen.add(schema);
  const union = schema.oneOf ?? schema.anyOf;
  const members = (union ?? schema.allOf ?? []).map(
    (member) => resolveSchemaRef(member, context).schema,
  );
  if (union) {
    return members.flatMap((member) => getUnionMembers(member, context, seen));
  }
  const typed = members.filter((member) => !isUntypedSchema(member, context));
  return typed.length === 1
    ? getUnionMembers(typed[0], context, seen)
    : [schema];
}

/**
 * The helper every form value goes through under `useDates`, which types
 * `format: date` / `date-time` fields as `Date`. `FormData` and
 * `URLSearchParams` would otherwise write a `Date` with
 * `Date.prototype.toString()`, or as a JSON-quoted string where the value is
 * JSON-encoded.
 *
 * A valid `Date` becomes ISO 8601, or `YYYY-MM-DD` for `format: date`. Both
 * use the UTC calendar day, the same rule as the request date serializer in
 * `date-transform.ts`. An invalid `Date` falls back to `String()` rather than
 * throwing from `toISOString()`. Objects are JSON-encoded and anything else
 * goes through `String()`.
 *
 * Generated path and body bindings strip `$`, so the helper can use it
 * without reserving a public parameter name.
 */
const FORM_VALUE_HELPER = '$toFormValue';

const FORM_VALUE_HELPER_DECLARATION = `const ${FORM_VALUE_HELPER} = (value: unknown, format?: 'date'): string =>
  value instanceof Date
    ? Number.isNaN(value.getTime())
      ? String(value)
      : format === 'date'
        ? value.toISOString().slice(0, 10)
        : value.toISOString()
    : typeof value === 'object' && value !== null
      ? JSON.stringify(value)
      : String(value);
`;

/** Prepends the {@link FORM_VALUE_HELPER} declaration when the form code calls it. */
const withFormValueHelper = (form: string) =>
  form.includes(`${FORM_VALUE_HELPER}(`)
    ? `${FORM_VALUE_HELPER_DECLARATION}${form}`
    : form;

/** Whether form values go through {@link FORM_VALUE_HELPER}. */
const usesFormValueHelper = (context: ContextSpec) =>
  !!context.output.override.useDates;

/**
 * The schema's `date` / `date-time` format, directly or through an `allOf` /
 * `anyOf` / `oneOf` member (e.g. `allOf: [{ $ref: Timestamp }]`). An enum of
 * strings is typed as its literals, so it has none. One with other members
 * still has to go through the form value helper.
 */
function getDateFormat(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  // Stops a self-referencing schema without limiting how deep an acyclic
  // composition chain can go.
  seen = new Set<OpenApiSchemaObject>(),
): 'date' | 'date-time' | undefined {
  const { schema: resolved } = resolveSchemaRef(schema, context);
  if (isBooleanJsonSchema(resolved) || seen.has(resolved)) return undefined;
  if (
    resolved.enum?.every((value) => value === null || typeof value === 'string')
  ) {
    return undefined;
  }
  seen.add(resolved);
  if (resolved.format === 'date') return 'date';
  if (resolved.format === 'date-time') return 'date-time';
  for (const member of [
    ...(resolved.allOf ?? []),
    ...(resolved.anyOf ?? []),
    ...(resolved.oneOf ?? []),
  ]) {
    const format = getDateFormat(member, context, seen);
    if (format) return format;
  }
  return undefined;
}

const isDateOnlySchema = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
) => getDateFormat(schema, context) === 'date';

/**
 * The `encode` function of a form value that takes a `formatType`, `String`
 * with a warning for such a value without `encode`, or undefined for any
 * other value.
 */
const getFormValueEncode = (
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
  field: string,
  formatTypeIssues: FormatTypeIssues,
) => {
  const { schema: resolved } = resolveSchemaRef(schema, context);
  const formatType = getModelFormatType(resolved, context);
  if (formatType && !formatType.encode) {
    if (isPlainStringFormatType(formatType)) {
      return undefined;
    }
    formatTypeIssues.warnings.push(
      getFormatTypeError(
        (resolved as OpenApiNonBooleanSchemaObject).format,
        formatType,
        `operation \`${formatTypeIssues.operationName}\`, form field \`${field}\` has no \`encode\` and is sent through \`String()\``,
      ).message,
    );
    return 'String';
  }
  return formatType?.encode;
};

/** Whether the schemas with a date format all have `format: date`. */
const hasOnlyDateFormat = (
  schemas: (OpenApiSchemaObject | OpenApiReferenceObject)[],
  context: ContextSpec,
) => {
  const formats = schemas.flatMap(
    (schema) => getDateFormat(schema, context) ?? [],
  );
  return formats.length > 0 && formats.every((format) => format === 'date');
};

/** A {@link FORM_VALUE_HELPER} call for a value whose schema is known. */
const formValue = (
  expr: string,
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
) =>
  `${FORM_VALUE_HELPER}(${expr}${isDateOnlySchema(schema, context) ? ", 'date'" : ''})`;

/** The form text of a value by its runtime type: objects are JSON-encoded. */
const stringifyValue = (expr: string) =>
  `typeof ${expr} === 'object' ? JSON.stringify(${expr}) : String(${expr})`;

/**
 * The multipart value of `expr`, whose schema allows an object next to other
 * types. `FormData` takes a `Blob` as is, anything else goes through `text`.
 */
const blobOr = (expr: string, text: string, blob: string) =>
  `${expr} instanceof ${blob} ? ${expr} : ${text}`;

/**
 * The multipart value of an array item whose union allows an object. Records
 * an error for a `formatType` member, as the code can't tell when to encode it.
 */
const getObjectUnionItemValue = (
  itemSchema: OpenApiSchemaObject,
  field: string,
  context: ContextSpec,
  formatTypeIssues: FormatTypeIssues,
) => {
  const nested = findModelFormatType(
    {
      anyOf: getUnionMembers(itemSchema, context).filter(
        (member) =>
          !isEffectivelyObjectSchema(member, context) &&
          !isArrayMember(member, context),
      ),
    },
    context,
    (config) => !isPlainStringFormatType(config) || config.encode !== undefined,
  );
  if (nested) {
    formatTypeIssues.errors.push(
      getFormatTypeError(
        nested.format,
        nested.config,
        `operation \`${formatTypeIssues.operationName}\`, the oneOf/anyOf items of the form field \`${field}\` can't encode it`,
      ).message,
    );
  }
  const text = usesFormValueHelper(context)
    ? formValue('value', itemSchema, context)
    : stringifyValue('value');
  return blobOr('value', text, getGlobalTypeNames(context).blob);
};

/**
 * A {@link FORM_VALUE_HELPER} call for a property read at runtime through
 * `Object.entries`, passing `'date'` for the `format: date` property names.
 */
const formEntryValue = (
  expr: string,
  keyExpr: string,
  schemas: OpenApiSchemaObject[],
  context: ContextSpec,
) => {
  const dateOnlyKeys = [
    ...new Set(
      schemas.flatMap((schema) =>
        Object.entries(collectPropertiesThroughAllOf(schema, context))
          .filter(([, property]) => isDateOnlySchema(property, context))
          .map(([key]) => key),
      ),
    ),
  ];
  return dateOnlyKeys.length > 0
    ? `${FORM_VALUE_HELPER}(${expr}, ${JSON.stringify(dateOnlyKeys)}.includes(${keyExpr}) ? 'date' : undefined)`
    : `${FORM_VALUE_HELPER}(${expr})`;
};

/**
 * Whether a form value may be `null`, also through a member of its composition
 * or a `$ref` (which `isSchemaNullable` does not resolve). It only decides on a
 * null guard, which does no harm where another `allOf` member rejects `null`.
 */
function isItemNullable(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen = new Set<OpenApiSchemaObject>(),
): boolean {
  if (isSchemaNullable(schema)) {
    return true;
  }
  if (isBooleanJsonSchema(schema) || seen.has(schema)) {
    return false;
  }
  seen.add(schema);
  return [
    ...(schema.allOf ?? []),
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
  ].some((member) =>
    isItemNullable(resolveSchemaRef(member, context).schema, context, seen),
  );
}

/**
 * Collects a schema's own `properties`, merged with any `properties`
 * reachable through `allOf` composition (recursively, following `$ref`s).
 * A pure wrapper schema (`{ allOf: [{ $ref: ... }] }`) has no `properties`
 * of its own — its fields only exist behind the allOf member — so a plain
 * `schema.properties` read misses them entirely.
 */
export function collectPropertiesThroughAllOf(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: Set<OpenApiSchemaObject> = new Set(),
): Record<string, OpenApiSchemaObject | OpenApiReferenceObject> {
  if (isBooleanJsonSchema(schema)) {
    return {};
  }
  if (seen.has(schema)) {
    return {};
  }
  seen.add(schema);

  const ownProps = getSchemaProperties(schema) ?? {};
  const schemaAllOf = schema.allOf;

  if (!Array.isArray(schemaAllOf)) {
    return ownProps;
  }

  let merged: Record<string, OpenApiSchemaObject | OpenApiReferenceObject> = {};
  for (const member of schemaAllOf) {
    const { schema: resolved } = resolveSchemaRef(member, context);
    merged = {
      ...merged,
      ...collectPropertiesThroughAllOf(resolved, context, seen),
    };
  }
  // Own properties (if any) take precedence over allOf-inherited ones,
  // matching how allOf member conflicts are resolved elsewhere.
  return { ...merged, ...ownProps };
}

/**
 * Same reasoning as {@link collectPropertiesThroughAllOf}, but for
 * `required`: a pure `allOf` wrapper schema has no `required` array of its
 * own, so a plain `schema.required` read loses required-ness for every
 * field that only exists behind the allOf composition.
 */
export function collectRequiredThroughAllOf(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: Set<OpenApiSchemaObject> = new Set(),
): string[] {
  if (isBooleanJsonSchema(schema)) {
    return [];
  }
  if (seen.has(schema)) {
    return [];
  }
  seen.add(schema);

  const ownRequired = getSchemaRequired(schema) ?? [];
  const schemaAllOf = schema.allOf;

  if (!Array.isArray(schemaAllOf)) {
    return ownRequired;
  }

  const inherited = schemaAllOf.flatMap((member) => {
    const { schema: resolved } = resolveSchemaRef(member, context);
    return collectRequiredThroughAllOf(resolved, context, seen);
  });

  return [...inherited, ...ownRequired];
}

interface CollectedFormPropertyEntry {
  key: string;
  value: OpenApiSchemaObject | OpenApiReferenceObject;
  ancestors: Set<OpenApiSchemaObject>;
  anyAncestors: Set<OpenApiSchemaObject>;
}

const intersectSetInto = (
  target: Set<OpenApiSchemaObject>,
  source: ReadonlySet<OpenApiSchemaObject>,
  keep: OpenApiSchemaObject,
) => {
  for (const item of target) {
    if (item !== keep && !source.has(item)) {
      target.delete(item);
    }
  }
};

const unionSetInto = (
  target: Set<OpenApiSchemaObject>,
  source: ReadonlySet<OpenApiSchemaObject>,
) => {
  for (const item of source) {
    target.add(item);
  }
};

/**
 * Like {@link collectPropertiesThroughAllOf}, but visits each reachable schema
 * once in DFS post-order and propagates ancestor metadata across the DAG:
 * `ancestors` holds schemas on every path (used to decide whether expansion
 * can continue), while `anyAncestors` holds schemas on at least one path (used
 * to preserve recursive JSON fallbacks). Shared diamond subgraphs are therefore
 * expanded once instead of once per path, without retaining duplicate entries.
 */
function collectFormPropertyEntriesThroughAllOf(
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  ancestors: ReadonlySet<OpenApiSchemaObject> = new Set(),
  anyAncestors: ReadonlySet<OpenApiSchemaObject> = ancestors,
): Map<string, CollectedFormPropertyEntry[]> {
  const result = new Map<string, CollectedFormPropertyEntry[]>();
  if (isBooleanJsonSchema(schema)) {
    return result;
  }

  const visited = new Set<OpenApiSchemaObject>();
  const inStack = new Set<OpenApiSchemaObject>();
  const childrenByNode = new Map<OpenApiSchemaObject, OpenApiSchemaObject[]>();
  const postOrder: OpenApiSchemaObject[] = [];

  const visit = (current: OpenApiSchemaObject) => {
    if (isBooleanJsonSchema(current) || inStack.has(current)) {
      return;
    }
    if (visited.has(current)) {
      return;
    }
    visited.add(current);
    inStack.add(current);

    const children: OpenApiSchemaObject[] = [];
    const seenChildren = new Set<OpenApiSchemaObject>();
    const schemaAllOf = current.allOf;
    if (Array.isArray(schemaAllOf)) {
      for (const member of schemaAllOf) {
        const { schema: resolved } = resolveSchemaRef(member, context);
        if (isBooleanJsonSchema(resolved) || inStack.has(resolved)) {
          continue;
        }
        if (!seenChildren.has(resolved)) {
          seenChildren.add(resolved);
          children.push(resolved);
        }
        visit(resolved);
      }
    }
    childrenByNode.set(current, children);
    inStack.delete(current);
    postOrder.push(current);
  };

  visit(schema);

  const allAncestorsByNode = new Map<
    OpenApiSchemaObject,
    Set<OpenApiSchemaObject>
  >();
  const anyAncestorsByNode = new Map<
    OpenApiSchemaObject,
    Set<OpenApiSchemaObject>
  >();
  allAncestorsByNode.set(schema, new Set(ancestors).add(schema));
  anyAncestorsByNode.set(schema, new Set(anyAncestors).add(schema));

  // Reverse DFS post-order is topological for the cycle-free edge set in `childrenByNode`.
  for (let i = postOrder.length - 1; i >= 0; i--) {
    const node = postOrder[i];
    const nodeAll = allAncestorsByNode.get(node);
    const nodeAny = anyAncestorsByNode.get(node);
    if (!nodeAll || !nodeAny) {
      continue;
    }
    const children = childrenByNode.get(node);
    if (!children) {
      continue;
    }
    for (const child of children) {
      const existingAll = allAncestorsByNode.get(child);
      if (existingAll) {
        intersectSetInto(existingAll, nodeAll, child);
      } else {
        allAncestorsByNode.set(child, new Set(nodeAll).add(child));
      }
      const existingAny = anyAncestorsByNode.get(child);
      if (existingAny) {
        unionSetInto(existingAny, nodeAny);
        existingAny.add(child);
      } else {
        anyAncestorsByNode.set(child, new Set(nodeAny).add(child));
      }
    }
  }

  for (const owner of postOrder) {
    const ownProps = getSchemaProperties(owner);
    if (!ownProps) {
      continue;
    }
    const ownerAll = allAncestorsByNode.get(owner) ?? new Set([owner]);
    const ownerAny = anyAncestorsByNode.get(owner) ?? ownerAll;
    for (const [key, value] of Object.entries(ownProps)) {
      const existingEntries = result.get(key);
      const entry: CollectedFormPropertyEntry = {
        key,
        value,
        ancestors: ownerAll,
        anyAncestors: ownerAny,
      };
      if (existingEntries) {
        existingEntries.push(entry);
      } else {
        result.set(key, [entry]);
      }
    }
  }
  return result;
}

const hasAdditionalPropertiesThroughAllOf = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  seen: Set<OpenApiSchemaObject> = new Set(),
): boolean => {
  if (isBooleanJsonSchema(schema) || seen.has(schema)) {
    return false;
  }
  seen.add(schema);
  if (schema.additionalProperties) {
    return true;
  }
  return (
    Array.isArray(schema.allOf) &&
    schema.allOf.some((member) =>
      hasAdditionalPropertiesThroughAllOf(
        resolveSchemaRef(member, context).schema,
        context,
        seen,
      ),
    )
  );
};

const isMapShapedItemSource = (
  schema: OpenApiSchemaObject,
  context: ContextSpec,
): boolean =>
  hasAdditionalPropertiesThroughAllOf(schema, context) &&
  Object.values(collectPropertiesThroughAllOf(schema, context)).every(
    (prop) => {
      const { schema: resolved } = resolveSchemaRef(prop, context);
      return isBooleanJsonSchema(resolved) || !!resolved.readOnly;
    },
  );

const mergeTypedFormPropertyMetadata = (
  existing: MergedFormProperty,
  incoming: MergedFormProperty,
  context: ContextSpec,
) => {
  const existingType = existing.property.type;
  const incomingType = incoming.property.type;
  if (
    existingType === undefined &&
    incomingType !== undefined &&
    !existing.property.oneOf &&
    !existing.property.anyOf
  ) {
    existing.property = {
      ...existing.property,
      type: incomingType,
    } as Exclude<OpenApiSchemaObject, boolean>;
  }

  const existingValueSchema = unwrapNullableSchema(existing.property, context);
  const incomingValueSchema = unwrapNullableSchema(incoming.property, context);
  if (
    isBooleanJsonSchema(existingValueSchema) ||
    isBooleanJsonSchema(incomingValueSchema)
  ) {
    return;
  }

  const existingTypes = getNonNullTypes(existingValueSchema);
  const canMergeFormat =
    existingValueSchema.enum === undefined &&
    existingValueSchema.const === undefined &&
    (existingTypes.length === 0 || existingTypes.includes('string'));
  if (!canMergeFormat || !incomingValueSchema.format) {
    return;
  }

  const existingFormatType = getModelFormatType(existingValueSchema, context);
  const incomingFormatType = getModelFormatType(incomingValueSchema, context);
  const shouldTakeEncodeFormat =
    !existingFormatType?.encode && !!incomingFormatType?.encode;
  const shouldTakeDateFormat =
    !existingValueSchema.format &&
    !existingFormatType &&
    usesFormValueHelper(context) &&
    !!getDateFormat(incomingValueSchema, context) &&
    !getDateFormat(existing.property, context);

  if (shouldTakeEncodeFormat || shouldTakeDateFormat) {
    existing.property =
      existingValueSchema === existing.property
        ? { ...existing.property, format: incomingValueSchema.format }
        : {
            ...incomingValueSchema,
            ...(isSchemaNullable(existing.property) ? { nullable: true } : {}),
          };
  }
};

interface FormPropertySource {
  schema: OpenApiSchemaObject;
  fromComponentSchema: boolean;
  ancestors?: ReadonlySet<OpenApiSchemaObject>;
  anyAncestors?: ReadonlySet<OpenApiSchemaObject>;
}

interface MergedFormProperty {
  key: string;
  value: OpenApiSchemaObject | OpenApiReferenceObject;
  property: Exclude<OpenApiSchemaObject, boolean>;
  fromComponentSchema: boolean;
  required: boolean;
  collision: boolean;
  ancestors: ReadonlySet<OpenApiSchemaObject>;
  anyAncestors: ReadonlySet<OpenApiSchemaObject>;
  mergedObjectSources?: FormPropertySource[];
  mergedArrayItemSources?: FormPropertySource[];
  mergedArrayItemNullable?: boolean;
}

function collectMergedFormProperties(
  sources: FormPropertySource[],
  context: ContextSpec,
  isUrlEncoded: boolean,
  ancestors: ReadonlySet<OpenApiSchemaObject>,
): MergedFormProperty[] {
  const isExplode =
    context.output.override.formData.arrayHandling ===
    FormDataArrayHandling.EXPLODE;
  const propertyConvention = getPropertyNamingConvention(context.output);
  // Same collision set the type renderer computes: keys that would collide
  // after conversion keep their original schema key in the TS type, so the
  // serializer must read those from the original key too (#2381).
  const converter = propertyConvention
    ? (name: string) => conventionName(name, propertyConvention)
    : undefined;
  const byKey = new Map<string, MergedFormProperty>();

  for (const source of sources) {
    const initialAncestors = source.ancestors ?? ancestors;
    const propertyEntries = collectFormPropertyEntriesThroughAllOf(
      source.schema,
      context,
      initialAncestors,
      source.anyAncestors ?? initialAncestors,
    );
    const sourceRequired = collectRequiredThroughAllOf(source.schema, context);
    const collisionKeys = getPropertyNameCollisionKeys(
      [...propertyEntries.keys()],
      converter,
    );

    for (const entriesForKey of propertyEntries.values()) {
      for (const {
        key,
        value,
        ancestors: entryAncestors,
        anyAncestors: entryAnyAncestors,
      } of entriesForKey) {
        const { schema: resolvedProperty } = resolveSchemaRef(value, context);
        // `true` allows any value, like `{}`.
        const property =
          isUrlEncoded && resolvedProperty === true ? {} : resolvedProperty;
        if (isBooleanJsonSchema(property) || property.readOnly) {
          continue;
        }

        const incoming: MergedFormProperty = {
          key,
          value,
          property,
          fromComponentSchema: source.fromComponentSchema,
          required: sourceRequired.includes(key),
          collision: collisionKeys.has(key),
          ancestors: entryAncestors,
          anyAncestors: entryAnyAncestors,
        };

        const existing = byKey.get(key);
        if (!existing) {
          byKey.set(key, incoming);
          continue;
        }

        const required = existing.required || incoming.required;
        const collision = existing.collision || incoming.collision;
        const existingUntyped = isUntypedSchema(existing.property, context);
        const incomingUntyped = isUntypedSchema(incoming.property, context);

        if (existingUntyped && !incomingUntyped) {
          byKey.set(key, { ...incoming, required, collision });
          continue;
        }

        if (!existingUntyped && incomingUntyped) {
          existing.required = required;
          existing.collision = collision;
          continue;
        }

        const existingValueSchema = unwrapNullableSchema(
          existing.property,
          context,
        );
        const incomingValueSchema = unwrapNullableSchema(
          incoming.property,
          context,
        );
        if (
          isExplode &&
          isEffectivelyObjectSchema(existingValueSchema, context) &&
          isEffectivelyObjectSchema(incomingValueSchema, context)
        ) {
          existing.required = required;
          existing.collision = collision;
          if (!existing.mergedObjectSources) {
            existing.mergedObjectSources = [
              {
                schema: existingValueSchema,
                fromComponentSchema:
                  existing.fromComponentSchema ||
                  isUrlEncoded ||
                  !isInlineSchema(existing.value),
                ancestors: existing.ancestors,
                anyAncestors: existing.anyAncestors,
              },
            ];
          }
          existing.mergedObjectSources.push({
            schema: incomingValueSchema,
            fromComponentSchema:
              incoming.fromComponentSchema ||
              isUrlEncoded ||
              !isInlineSchema(incoming.value),
            ancestors: incoming.ancestors,
            anyAncestors: incoming.anyAncestors,
          });
          continue;
        }

        if (
          getNonNullTypes(existingValueSchema).includes('array') &&
          getNonNullTypes(incomingValueSchema).includes('array')
        ) {
          const existingItems = getSchemaItems(existingValueSchema);
          const incomingItems = getSchemaItems(incomingValueSchema);
          const resolvedExistingItem = existingItems
            ? resolveSchemaRef(existingItems, context).schema
            : undefined;
          const resolvedIncomingItem = incomingItems
            ? resolveSchemaRef(incomingItems, context).schema
            : undefined;
          const existingItemUntyped =
            !resolvedExistingItem ||
            isUntypedSchema(resolvedExistingItem, context);
          const incomingItemUntyped =
            !resolvedIncomingItem ||
            isUntypedSchema(resolvedIncomingItem, context);

          if (existingItemUntyped && !incomingItemUntyped) {
            byKey.set(key, { ...incoming, required, collision });
            continue;
          }

          if (!existingItemUntyped && incomingItemUntyped) {
            existing.required = required;
            existing.collision = collision;
            continue;
          }

          if (
            isExplode &&
            existingItems &&
            incomingItems &&
            resolvedExistingItem !== undefined &&
            resolvedIncomingItem !== undefined
          ) {
            const existingItemSchema = unwrapNullableSchema(
              resolvedExistingItem,
              context,
            );
            const incomingItemSchema = unwrapNullableSchema(
              resolvedIncomingItem,
              context,
            );
            if (
              isEffectivelyObjectSchema(existingItemSchema, context) &&
              isEffectivelyObjectSchema(incomingItemSchema, context)
            ) {
              existing.required = required;
              existing.collision = collision;
              if (!existing.mergedArrayItemSources) {
                existing.mergedArrayItemSources = [
                  {
                    schema: existingItemSchema,
                    fromComponentSchema:
                      existing.fromComponentSchema ||
                      !isInlineSchema(existingItems),
                    ancestors: existing.ancestors,
                    anyAncestors: existing.anyAncestors,
                  },
                ];
                existing.mergedArrayItemNullable =
                  isSchemaNullable(resolvedExistingItem);
              }
              existing.mergedArrayItemSources.push({
                schema: incomingItemSchema,
                fromComponentSchema:
                  incoming.fromComponentSchema ||
                  !isInlineSchema(incomingItems),
                ancestors: incoming.ancestors,
                anyAncestors: incoming.anyAncestors,
              });
              existing.mergedArrayItemNullable ||=
                isSchemaNullable(resolvedIncomingItem);
              continue;
            }
          }
        }

        existing.required = required;
        existing.collision = collision;
        mergeTypedFormPropertyMetadata(existing, incoming, context);
      }
    }
  }

  return [...byKey.values()];
}

interface ResolveSchemaPropertiesToFormDataOptions {
  schema: OpenApiSchemaObject;
  sources?: FormPropertySource[];
  variableName: string;
  propName: string;
  context: ContextSpec;
  isRequestBodyOptional: boolean;
  keyPrefix?: string;
  depth?: number;
  encoding?: Record<string, OpenApiEncodingObject>;
  // Schemas already being exploded further up, to stop on recursive models.
  ancestors?: ReadonlySet<OpenApiSchemaObject>;
  formatTypeIssues: FormatTypeIssues;
  // True when properties come from a shared component schema (where binary
  // fields stay typed as Blob rather than being narrowed to string).
  fromComponentSchema?: boolean;
}

function resolveSchemaPropertiesToFormData({
  schema,
  sources,
  variableName,
  propName,
  context,
  isRequestBodyOptional,
  keyPrefix = '',
  depth = 0,
  encoding,
  ancestors = new Set(),
  formatTypeIssues,
  fromComponentSchema = false,
}: ResolveSchemaPropertiesToFormDataOptions): string {
  let formDataValues = '';
  const { array, blob } = getGlobalTypeNames(context);
  const effectiveSources = sources ?? [{ schema, fromComponentSchema }];
  // url-encoded bodies use URLSearchParams (string values only), so file/binary
  // fields are appended as plain strings rather than wrapped in a Blob (#1624).
  const isUrlEncoded = variableName === 'formUrlEncoded';
  const propertyConvention = getPropertyNamingConvention(context.output);
  const entries = collectMergedFormProperties(
    effectiveSources,
    context,
    isUrlEncoded,
    ancestors,
  );
  for (const entry of entries) {
    const {
      key,
      value,
      property,
      fromComponentSchema: entryFromComponentSchema,
      required: isEntryRequired,
      collision,
      ancestors: entryAncestors,
      anyAncestors: entryAnyAncestors,
      mergedObjectSources,
      mergedArrayItemSources,
      mergedArrayItemNullable,
    } = entry;
    const escapedKey = key
      .replace(/\\/g, '\\\\')
      .replace(/`/g, '\\`')
      .replace(/\$\{/g, '\\${');

    let formDataValue = '';

    // Get encoding.contentType for this field (only at top level, depth === 0)
    const fieldEncoding = depth === 0 ? encoding?.[key] : undefined;
    const partContentType = fieldEncoding?.contentType;

    // The TS type emits the namingConvention-converted property name, so the
    // runtime serializer must read the same converted name from the body while
    // still appending the ORIGINAL schema key on the wire (#2381). Colliding
    // keys (e.g. first_name + firstName) keep the original key in the type,
    // so read the original key too.
    const accessorKey =
      propertyConvention && !collision
        ? conventionName(key, propertyConvention)
        : key;
    const formattedConvertedKeyPrefix = isRequestBodyOptional
      ? keyword.isIdentifierNameES5(accessorKey)
        ? '?'
        : '?.'
      : '';
    const formattedConvertedKey = keyword.isIdentifierNameES5(accessorKey)
      ? `.${accessorKey}`
      : `[${getKey(accessorKey)}]`;

    const valueKey = `${propName}${formattedConvertedKeyPrefix}${formattedConvertedKey}`;
    const nonOptionalValueKey = `${propName}${formattedConvertedKey}`;

    // Use shared file type detection (same logic as type generation)
    const fileType = getFormDataFieldFileType(property, partContentType);
    const effectiveContentType = partContentType ?? property.contentMediaType;
    // A nullable wrapper is serialized like its non-null branch; the null
    // case is guarded below.
    const valueSchema = unwrapNullableSchema(property, context);
    const valueType = getSchemaType(valueSchema);
    // Under `useDates` a date field (also behind `allOf`, or next to other
    // types in `anyOf` / `oneOf`) is typed `Date`, so it goes through the
    // form value helper.
    const isDateValue =
      usesFormValueHelper(context) && !!getDateFormat(property, context);
    const encode = getFormValueEncode(
      valueSchema,
      context,
      `${keyPrefix}${key}`,
      formatTypeIssues,
    );

    const isJsonPart =
      !isUrlEncoded &&
      partContentType !== undefined &&
      isJsonMediaType(partContentType) &&
      isJsonContainerSchema(valueSchema, context);

    // A union that allows an object is encoded by its runtime type.
    // `URLSearchParams.append` takes strings only, so there an untyped value or
    // a union that allows an array is too.
    const unionMembers =
      valueType === undefined ? getUnionMembers(valueSchema, context) : [];
    const isRuntimeTyped =
      !fileType &&
      property.format !== 'binary' &&
      !encode &&
      !isJsonPart &&
      !isEffectivelyObjectSchema(valueSchema, context) &&
      unionMembers.some(
        (member) =>
          isEffectivelyObjectSchema(member, context) ||
          (isUrlEncoded &&
            (isUntypedSchema(member, context) ||
              isArrayMember(member, context))),
      );

    // Records an error for a `formatType` value the runtime code below reads
    // without knowing its schema, so that it can't call the encoder.
    const reportNestedFormatType = (
      kind: string,
      nestedSchema: OpenApiSchemaObject,
    ) => {
      const nested = findModelFormatType(
        nestedSchema,
        context,
        (config) =>
          !isPlainStringFormatType(config) || config.encode !== undefined,
      );
      if (nested) {
        formatTypeIssues.errors.push(
          getFormatTypeError(
            nested.format,
            nested.config,
            `operation \`${formatTypeIssues.operationName}\`, the ${kind} form field \`${keyPrefix}${key}\` can't encode it`,
          ).message,
        );
      }
    };

    if (isRuntimeTyped) {
      const isDeepObject = fieldEncoding?.style === 'deepObject';
      const itemSchemas = unionMembers.flatMap((member) =>
        getArrayItems(member, context).flatMap((item) =>
          getUnionMembers(item, context),
        ),
      );
      // An object or array sent as JSON writes its own values.
      const isSentAsJson = (member: OpenApiSchemaObject) =>
        isArrayMember(member, context) ||
        isEffectivelyObjectSchema(member, context);
      reportNestedFormatType('oneOf/anyOf', {
        anyOf: [
          ...unionMembers.filter((member) =>
            isDeepObject
              ? !isArrayMember(member, context)
              : !isSentAsJson(member),
          ),
          ...itemSchemas.filter((item) => !isSentAsJson(item)),
        ],
      });
      const { arrayHandling } = context.output.override.formData;
      const isExplode = arrayHandling === FormDataArrayHandling.EXPLODE;
      const itemSuffix = isExplode
        ? '[${i}]'
        : arrayHandling === FormDataArrayHandling.SERIALIZE_WITH_BRACKETS
          ? '[]'
          : '';
      const useHelper = usesFormValueHelper(context);
      const toValue = (expr: string, schemas: OpenApiSchemaObject[]) => {
        const text = useHelper
          ? `${FORM_VALUE_HELPER}(${expr}${hasOnlyDateFormat(schemas, context) ? ", 'date'" : ''})`
          : stringifyValue(expr);
        // Array items may all be scalars, which `instanceof` doesn't accept.
        const mayBeBlob =
          !isUrlEncoded &&
          schemas.some(
            (member) =>
              isEffectivelyObjectSchema(member, context) ||
              isBinaryScalarSchema(member) ||
              !!getFormDataFieldFileType(member, undefined),
          );
        return mayBeBlob ? blobOr(expr, text, blob) : text;
      };
      const append = (suffix: string, value: string) =>
        `${variableName}.append(\`${keyPrefix}${escapedKey}${suffix}\`, ${value});`;
      const appendDeepObject = isDeepObject
        ? ` else if (typeof ${nonOptionalValueKey} === 'object'${useHelper ? ` && !((${nonOptionalValueKey} as unknown) instanceof Date)` : ''}) {
  Object.entries(${nonOptionalValueKey}).forEach(([k, v]) => {
    if (v !== undefined && v !== null) { ${append('[${k}]', useHelper ? formEntryValue('v', 'k', unionMembers, context) : stringifyValue('v'))} }
  });
}`
        : '';
      const appendValue = append(
        '',
        toValue(nonOptionalValueKey, unionMembers),
      );
      // `null` items are skipped under `useDates` only, as in a plain array field.
      formDataValue =
        !isUrlEncoded &&
        !unionMembers.some((member) => isArrayMember(member, context))
          ? `${appendValue}\n`
          : `if (${array}.isArray(${nonOptionalValueKey})) {
  ${nonOptionalValueKey}.forEach((v${isExplode ? ', i' : ''}) => { ${useHelper ? 'if (v !== null && v !== undefined) ' : ''}${append(itemSuffix, toValue('v', itemSchemas))} });
}${appendDeepObject} else {
  ${appendValue}
}\n`;
    }
    const isNonStringScalarMember = (member: OpenApiSchemaObject) => {
      if (isBooleanJsonSchema(member)) {
        return false;
      }
      const memberType = getSchemaType(member);
      return (
        memberType === 'number' ||
        (Array.isArray(memberType) && memberType.includes('number')) ||
        memberType === 'integer' ||
        (Array.isArray(memberType) && memberType.includes('integer')) ||
        memberType === 'boolean' ||
        (Array.isArray(memberType) && memberType.includes('boolean'))
      );
    };
    const unionMembersForBinary = getUnionMembers(valueSchema, context);
    const hasBinaryUnionMember =
      entryFromComponentSchema &&
      unionMembersForBinary.some(
        (member) =>
          !!getFormDataFieldFileType(member, partContentType) ||
          isBinaryScalarSchema(member),
      );
    const isGuardedUrlEncodedBinary =
      isUrlEncoded &&
      entryFromComponentSchema &&
      (!!fileType || property.format === 'binary' || hasBinaryUnionMember);

    if (isRuntimeTyped) {
      // Already handled above.
    } else if (isUrlEncoded && encode) {
      formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${callFormatTypeFunction(encode, nonOptionalValueKey)});\n`;
    } else if (
      isUrlEncoded &&
      (fileType || property.format === 'binary' || hasBinaryUnionMember)
    ) {
      // url-encoded: inline binary fields are typed as string, while shared
      // component schemas keep Blob (#4183). Guard so Blob values compile with
      // URLSearchParams without sending "[object Blob]", while preserving
      // valid non-binary union members (Date, number, integer, boolean).
      if (entryFromComponentSchema && isDateValue) {
        const append = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${formValue(nonOptionalValueKey, property, context)});\n`;
        formDataValue = `if (${nonOptionalValueKey} !== null && ${nonOptionalValueKey} !== undefined && !(typeof ${nonOptionalValueKey} === 'object' && (${nonOptionalValueKey} as unknown) instanceof ${blob})) {\n ${append} }\n`;
      } else if (
        entryFromComponentSchema &&
        unionMembersForBinary.some(isNonStringScalarMember)
      ) {
        const append = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, typeof ${nonOptionalValueKey} === 'string' ? ${nonOptionalValueKey} : ${nonOptionalValueKey}.toString());\n`;
        formDataValue = `if (typeof ${nonOptionalValueKey} === 'string' || typeof ${nonOptionalValueKey} === 'number' || typeof ${nonOptionalValueKey} === 'boolean') {\n ${append} }\n`;
      } else {
        const append = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${nonOptionalValueKey});\n`;
        formDataValue = entryFromComponentSchema
          ? `if (typeof ${nonOptionalValueKey} === 'string') {\n ${append} }\n`
          : append;
      }
    } else if (fileType === 'binary' || property.format === 'binary') {
      // Binary: append directly (value is Blob)
      formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${nonOptionalValueKey});\n`;
    } else if (fileType === 'text') {
      // Text file: value is Blob | string, check at runtime
      formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${nonOptionalValueKey} instanceof ${blob} ? ${nonOptionalValueKey} : new ${blob}([${nonOptionalValueKey}], { type: '${jsStringLiteralEscape(
        effectiveContentType ?? '',
      )}' }));\n`;
    } else if (isJsonPart) {
      // An object or array part whose `encoding.contentType` is JSON is sent
      // as one part carrying that type, as a server binding the part by its
      // media type (e.g. Spring's `@RequestPart`) needs. A plain string part
      // has no content type. Only an explicit encoding opts in: a Blob part
      // is also sent with a filename, which some servers read as a file.
      formDataValue = `${appendJsonPart(
        variableName,
        `\`${keyPrefix}${escapedKey}\``,
        nonOptionalValueKey,
        partContentType,
        blob,
      )}\n`;
    } else if (isEffectivelyObjectSchema(valueSchema, context)) {
      // `style: deepObject` + `explode: true` encodes each property as a
      // bracketed key on the parent, e.g. `metadata[order_id]=6735`. This is
      // the default for `deepObject` and is how Swagger/OpenAPI serializers
      // (and the generated runtime) represent nested objects in url-encoded
      // bodies. See orval issue #3803.
      const isDeepObject =
        isUrlEncoded && fieldEncoding?.style === 'deepObject';

      if (isDeepObject) {
        reportNestedFormatType('deepObject', valueSchema);
        // style: deepObject — emit each property as `key[subkey]=value`
        const inner = `${nonOptionalValueKey} && Object.entries(${nonOptionalValueKey}).forEach(([k, v]) => {
          if (v !== undefined && v !== null) {
            ${variableName}.append(\`${keyPrefix}${escapedKey}[\${k}]\`, ${usesFormValueHelper(context) ? formEntryValue('v', 'k', [valueSchema], context) : "typeof v === 'object' ? JSON.stringify(v) : String(v)"});
          }
        });\n`;
        formDataValue = inner;
      } else {
        const sourceList = mergedObjectSources ?? [
          {
            schema: valueSchema,
            fromComponentSchema:
              entryFromComponentSchema ||
              isUrlEncoded ||
              !isInlineSchema(value),
            ancestors: entryAncestors,
            anyAncestors: entryAnyAncestors,
          },
        ];
        const expandableSources = sourceList.filter(
          (nested) => !(nested.ancestors ?? entryAncestors).has(nested.schema),
        );
        const hasRecursiveSource = sourceList.some((nested) =>
          (nested.anyAncestors ?? nested.ancestors ?? entryAnyAncestors).has(
            nested.schema,
          ),
        );
        if (
          context.output.override.formData.arrayHandling ===
            FormDataArrayHandling.EXPLODE &&
          expandableSources.length > 0
        ) {
          const jsonFallback = hasRecursiveSource
            ? `${variableName}.append(\`${keyPrefix}${escapedKey}\`, JSON.stringify(${nonOptionalValueKey}));\n`
            : '';
          const expanded = resolveSchemaPropertiesToFormData({
            schema: valueSchema,
            sources: expandableSources,
            variableName,
            propName: nonOptionalValueKey,
            context,
            isRequestBodyOptional,
            keyPrefix: `${keyPrefix}${escapedKey}.`,
            depth: depth + 1,
            encoding,
            ancestors: entryAncestors,
            formatTypeIssues,
            fromComponentSchema:
              entryFromComponentSchema ||
              isUrlEncoded ||
              !isInlineSchema(value),
          });
          formDataValue = `${jsonFallback}${expanded}`;
        } else {
          formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, JSON.stringify(${nonOptionalValueKey}));\n`;
        }
      }
    } else if (
      valueType === 'array' ||
      (Array.isArray(valueType) && valueType.includes('array'))
    ) {
      let valueStr = 'value';
      let hasNonPrimitiveChild = false;
      // Items that go through the form value helper skip `null` instead of
      // appending it.
      let skipNullItems = false;
      let stringOnlyItems = false;
      let scalarOnlyItems = false;
      let skipBlobDateItems = false;
      const propertyItems = getSchemaItems(valueSchema);
      if (propertyItems) {
        const { schema: resolvedItem } = resolveSchemaRef(
          propertyItems,
          context,
        );
        const itemSchema = unwrapNullableSchema(resolvedItem, context);
        if (
          isEffectivelyObjectSchema(itemSchema, context) ||
          isEffectivelyArraySchema(itemSchema, context)
        ) {
          // Without fields to explode (maps, nested arrays) or on a recursive
          // model, fall back to appending the whole item as JSON.
          const indexName = `index${depth > 0 ? depth : ''}`;
          const itemSources = mergedArrayItemSources ?? [
            {
              schema: itemSchema,
              fromComponentSchema:
                entryFromComponentSchema || !isInlineSchema(propertyItems),
              ancestors: entryAncestors,
              anyAncestors: entryAnyAncestors,
            },
          ];
          const expandableItemSources = itemSources.filter(
            (nested) =>
              !(nested.ancestors ?? entryAncestors).has(nested.schema),
          );
          const hasRecursiveItemSource = itemSources.some((nested) =>
            (nested.anyAncestors ?? nested.ancestors ?? entryAnyAncestors).has(
              nested.schema,
            ),
          );
          const hasMapItemSource = expandableItemSources.some((nested) =>
            isMapShapedItemSource(nested.schema, context),
          );
          const resolvedValue =
            context.output.override.formData.arrayHandling ===
              FormDataArrayHandling.EXPLODE && expandableItemSources.length > 0
              ? resolveSchemaPropertiesToFormData({
                  schema: itemSchema,
                  sources: expandableItemSources,
                  variableName,
                  propName: 'value',
                  context,
                  isRequestBodyOptional,
                  keyPrefix: `${keyPrefix}${escapedKey}[\${${indexName}}].`,
                  depth: depth + 1,
                  ancestors: entryAncestors,
                  formatTypeIssues,
                  fromComponentSchema:
                    entryFromComponentSchema || !isInlineSchema(propertyItems),
                })
              : '';
          if (resolvedValue) {
            hasNonPrimitiveChild = true;
            const itemFallback =
              hasRecursiveItemSource || hasMapItemSource
                ? `${variableName}.append(\`${keyPrefix}${escapedKey}[\${${indexName}}]\`, JSON.stringify(value));\n`
                : '';
            const innerBody = `${itemFallback}${resolvedValue}`;
            const body =
              mergedArrayItemNullable || isSchemaNullable(resolvedItem)
                ? `if (value !== null && value !== undefined) {\n ${innerBody} }\n`
                : innerBody;
            formDataValue = `${valueKey}.forEach((value, ${indexName}) => {
    ${body}});\n`;
          } else {
            valueStr = 'JSON.stringify(value)';
          }
        } else {
          const itemType = getSchemaType(resolvedItem);
          const itemEncode = getFormValueEncode(
            itemSchema,
            context,
            `${keyPrefix}${key}`,
            formatTypeIssues,
          );
          const itemMembers = getUnionMembers(itemSchema, context);
          const hasBinaryItem =
            isUrlEncoded &&
            (entryFromComponentSchema || !isInlineSchema(value)) &&
            itemMembers.some(
              (member) =>
                !!getFormDataFieldFileType(member, undefined) ||
                isBinaryScalarSchema(member),
            );
          if (itemEncode) {
            valueStr = callFormatTypeFunction(itemEncode, 'value');
            skipNullItems = isItemNullable(resolvedItem, context);
          } else if (
            !isUrlEncoded &&
            itemMembers.some((member) =>
              isEffectivelyObjectSchema(member, context),
            )
          ) {
            valueStr = getObjectUnionItemValue(
              itemSchema,
              `${keyPrefix}${key}`,
              context,
              formatTypeIssues,
            );
            skipNullItems =
              usesFormValueHelper(context) &&
              isItemNullable(resolvedItem, context);
          } else if (
            usesFormValueHelper(context) &&
            getDateFormat(resolvedItem, context)
          ) {
            valueStr = formValue('value', itemSchema, context);
            skipNullItems = isItemNullable(resolvedItem, context);
            if (hasBinaryItem) {
              skipBlobDateItems = true;
            }
          } else if (hasBinaryItem) {
            if (itemMembers.some(isNonStringScalarMember)) {
              scalarOnlyItems = true;
              valueStr = `typeof value === 'string' ? value : value.toString()`;
            } else {
              stringOnlyItems = true;
            }
          } else if (
            itemType === 'number' ||
            (Array.isArray(itemType) && itemType.includes('number')) ||
            itemType === 'integer' ||
            (Array.isArray(itemType) && itemType.includes('integer')) ||
            itemType === 'boolean' ||
            (Array.isArray(itemType) && itemType.includes('boolean'))
          ) {
            valueStr = 'value.toString()';
          } else {
            // A date enum is a plain string, but can be null like a date.
            skipNullItems =
              usesFormValueHelper(context) &&
              isItemNullable(resolvedItem, context);
          }
        }
      }
      const appendItem = (append: string) =>
        skipBlobDateItems
          ? `{ if (value !== null && value !== undefined && !(typeof value === 'object' && (value as unknown) instanceof ${blob})) { ${append}; } }`
          : skipNullItems
            ? `{ if (value !== null && value !== undefined) { ${append}; } }`
            : scalarOnlyItems
              ? `{ if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') { ${append}; } }`
              : stringOnlyItems
                ? `{ if (typeof value === 'string') { ${append}; } }`
                : append;
      if (
        context.output.override.formData.arrayHandling ===
        FormDataArrayHandling.EXPLODE
      ) {
        if (!hasNonPrimitiveChild) {
          formDataValue = `${valueKey}.forEach((value, index${depth > 0 ? depth : ''}) => ${appendItem(`${variableName}.append(\`${keyPrefix}${escapedKey}[\${index${depth > 0 ? depth : ''}}]\`, ${valueStr})`)});\n`;
        }
      } else {
        formDataValue = `${valueKey}.forEach(value => ${appendItem(`${variableName}.append(\`${keyPrefix}${escapedKey}${context.output.override.formData.arrayHandling === FormDataArrayHandling.SERIALIZE_WITH_BRACKETS ? '[]' : ''}\`, ${valueStr})`)});\n`;
      }
    } else if (encode) {
      formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${callFormatTypeFunction(encode, nonOptionalValueKey)});\n`;
    } else if (isDateValue) {
      formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${formValue(nonOptionalValueKey, property, context)})\n`;
    } else if (
      (() => {
        const propType = getSchemaType(property);
        return (
          propType === 'number' ||
          (Array.isArray(propType) && propType.includes('number')) ||
          propType === 'integer' ||
          (Array.isArray(propType) && propType.includes('integer')) ||
          propType === 'boolean' ||
          (Array.isArray(propType) && propType.includes('boolean'))
        );
      })()
    ) {
      formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${nonOptionalValueKey}.toString())\n`;
    } else {
      formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${nonOptionalValueKey});\n`;
    }

    // A value of any type may be null too.
    let existSubSchemaNullable = isRuntimeTyped;
    const combine = getSchemaCombined(property);
    if (combine) {
      const subSchemas = combine.map((c) =>
        resolveObject({ schema: c, combined: true, context: context }),
      );
      // A date value already goes through the form value helper, which
      // stringifies the other types too.
      if (
        !isDateValue &&
        !isRuntimeTyped &&
        !isGuardedUrlEncodedBinary &&
        subSchemas.some((subSchema) => {
          return ['number', 'integer', 'boolean'].includes(subSchema.type);
        })
      ) {
        formDataValue = `${variableName}.append(\`${keyPrefix}${escapedKey}\`, ${nonOptionalValueKey}.toString())\n`;
      }

      if (
        subSchemas.some((subSchema) => {
          return subSchema.type === 'null';
        })
      ) {
        existSubSchemaNullable = true;
      }
    }

    const isRequired = isEntryRequired && !isRequestBodyOptional;

    const propType = getSchemaType(property);
    if (
      (Array.isArray(propType) && propType.includes('null')) ||
      existSubSchemaNullable ||
      // A date enum without a type is nullable by its `null` member only.
      (usesFormValueHelper(context) && isItemNullable(property, context)) ||
      // `useNullForOptional` types optional properties as `T | null`.
      (!isRequired && context.output.override.useNullForOptional === true)
    ) {
      if (isRequired) {
        formDataValues += `if(${valueKey} !== null) {\n ${formDataValue} }\n`;
        continue;
      }

      formDataValues += `if(${valueKey} !== undefined && ${nonOptionalValueKey} !== null) {\n ${formDataValue} }\n`;
      continue;
    }

    if (isRequired) {
      formDataValues += formDataValue;
      continue;
    }

    formDataValues += `if(${valueKey} !== undefined) {\n ${formDataValue} }\n`;
  }

  return formDataValues;
}
