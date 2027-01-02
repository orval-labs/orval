import nodePath from 'node:path';

import {
  buildAngularParamsFilterExpression,
  callFormatTypeFunction,
  getAngularHeadersExpression,
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientExtraFilesBuilder,
  type ClientFooterBuilder,
  type ClientHeaderBuilder,
  type ContextSpec,
  dedupeSchemaImports,
  dedupeUnionType,
  emitResponseValidation,
  composesArraySchema,
  encodeDateRouteParameters,
  getGlobalTypeNames,
  getSchemaLibrary,
  getSchemaNamespaceImport,
  getSchemaValueRef,
  type GlobalTypeContext,
  qualifyTemplate,
  resolveErrorSchemaAlias,
  resolveStandardSchema,
  escapeRegExp,
  generateDependencyImports,
  generateFormDataAndUrlEncodedFunction,
  generateMutatorImports,
  generateResponseDateDeserializer,
  generateVerbImports,
  type GeneratorDependency,
  type GeneratorClient,
  type GeneratorImport,
  type GeneratorMutator,
  type GeneratorVerbOptions,
  getAngularFilteredParamsHelperBody,
  getAngularContentTypeMember,
  getAngularJsonBody,
  getAngularJsonParamsExpression,
  getAngularArrayQueryParamDelimiters,
  getAngularObjectParamStrategies,
  hasAngularArrayQueryParamDelimiters,
  getQueryParamsEncoding,
  getFileInfo,
  getBaseUrlRuntimeImports,
  getDateHelperNames,
  getFormatTypeFunctionImports,
  getImportExtension,
  getFullRoute,
  getOperationServers,
  GetterPropType,
  getOperationTagKey,
  getContentMapperSchemasImportPath,
  getSchemasImportPath,
  getStandardSchemaHelper,
  getTagKey,
  getReferencedIdentifiers,
  getUniqueName,
  getTargetFileInfo,
  filterUsedMutators,
  hasPackageVersionAtLeast,
  isBodylessResponse,
  isObject,
  isSameMediaType,
  isSchemaNullable,
  isSyntheticDefaultImportsAllow,
  isTextContentType,
  jsDoc,
  jsStringLiteralEscape,
  mapTemplateExpressions,
  type NormalizedOutputOptions,
  type OpenApiInfoObject,
  OutputMode,
  pascal,
  type ResReqTypesValue,
  resolveSchemaImportDependencies,
  type SchemaOutputPlan,
  type SharedExports,
  stringify,
  toObjectString,
  upath,
} from '@orval/core';

import {
  getAngularBaseUrlFilePath,
  getAngularBaseUrlImportSpecifier,
  getBaseUrlTokenName,
} from './base-url';
import {
  ANGULAR_HTTP_CLIENT_DEPENDENCIES,
  ANGULAR_HTTP_RESOURCE_DEPENDENCIES,
} from './constants';
import {
  buildAcceptHelpers,
  convertsDates,
  type DateHelperNames,
  DEFER_IMPORT,
  generateHttpClientImplementation,
  getDateHelpers,
  getHttpClientObserveOptions,
  getAngularHttpResponseImport,
  getRequestBodySchema,
  withValueBodyImport,
  withValueImports,
  narrowsResponseEvents,
  getAcceptHelperName,
  getSuccessDataType,
  getUniqueContentTypes,
  type HttpClientGeneratorContext,
  buildClientResultAlias,
  getClientResultAliases,
} from './http-client';
import { logger } from './logger';
import {
  getHttpClientResponseSchemas,
  aliasAddsType,
  getJsonSuccessValues,
  getOutputImports,
  getSuccessTypes,
  resolveValidatableSchema,
  withDefaultSuccess,
} from './response';
import { dropUnusedExports } from './unused-exports';
import {
  buildAcceptJsonCondition,
  buildAcceptTextCondition,
  buildServiceClassOpen,
  type ClientOverride,
  createRouteRegistry,
  getAcceptExpression,
  getOverrideMutatorNames,
  getReservedNames,
  getDefaultSuccessType,
  getRelevantVerbOptionsForTag,
  hasGatedObjectQueryParamStrategies,
  isJsonContentType,
  isMutationVerb,
  isRetrievalVerb,
  isZodSchemaOutput,
} from './utils';

/**
 * Reads the per-operation angular client override from the orval config.
 *
 * Mirrors the pattern used by `@orval/query` for `operationQueryOptions`:
 * ```ts
 * override: {
 *   operations: {
 *     myPostSearch: { angular: { retrievalClient: 'httpResource' } },
 *   }
 * }
 * ```
 */
interface AngularOperationOverride {
  readonly client?: ClientOverride;
  readonly httpResource?: AngularHttpResourceOptionsConfig;
}

interface AngularHttpResourceOptionsConfig {
  defaultValue?: unknown;
  debugName?: string;
  injector?: string;
  equal?: string;
}

const isAngularHttpResourceOptions = (
  value: unknown,
): value is AngularHttpResourceOptionsConfig =>
  value === undefined ||
  (isObject(value) &&
    (value.defaultValue === undefined ||
      typeof value.defaultValue === 'string' ||
      typeof value.defaultValue === 'number' ||
      typeof value.defaultValue === 'boolean' ||
      value.defaultValue === null ||
      Array.isArray(value.defaultValue) ||
      isObject(value.defaultValue)) &&
    (value.debugName === undefined || typeof value.debugName === 'string') &&
    (value.injector === undefined || typeof value.injector === 'string') &&
    (value.equal === undefined || typeof value.equal === 'string'));

const isAngularOperationOverride = (
  value: unknown,
): value is AngularOperationOverride =>
  value !== undefined &&
  typeof value === 'object' &&
  value !== null &&
  (!('client' in value) ||
    value.client === 'httpClient' ||
    value.client === 'httpResource' ||
    value.client === 'both') &&
  (!('httpResource' in value) ||
    isAngularHttpResourceOptions(value.httpResource));

/** @internal */
export const getClientOverride = (
  verbOption: GeneratorVerbOptions,
): ClientOverride | undefined => {
  const angular =
    verbOption.override.operations[verbOption.operationId]?.angular;

  return isAngularOperationOverride(angular) ? angular.client : undefined;
};

/**
 * Resolves the effective `httpResource` option override for an operation.
 *
 * Operation-level configuration takes precedence over the configuration of the
 * operation's tags, which takes precedence over the global
 * `override.angular.httpResource` block. Unspecified values are inherited from
 * the less specific level.
 *
 * @returns The merged resource options for the operation, or `undefined` when no override exists.
 */
const getHttpResourceOverride = (
  verbOption: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
): AngularHttpResourceOptionsConfig | undefined => {
  const { operations, tags } = verbOption.override;
  const specificOverrides = [
    ...Object.entries(tags)
      .filter(([tag]) => verbOption.tags.includes(tag))
      .map(([, tagOverride]) => tagOverride),
    operations[verbOption.operationId],
  ]
    .map((level) => level?.angular)
    .map((angular) =>
      isAngularOperationOverride(angular) ? angular.httpResource : undefined,
    );
  const angularOverride = output.override.angular as unknown;
  const globalOverride =
    isObject(angularOverride) &&
    'httpResource' in angularOverride &&
    isAngularHttpResourceOptions(angularOverride.httpResource)
      ? angularOverride.httpResource
      : undefined;

  const levels = [globalOverride, ...specificOverrides].filter(
    (level) => level !== undefined,
  );

  if (levels.length === 0) return undefined;

  let merged: AngularHttpResourceOptionsConfig = {};
  for (const level of levels) merged = { ...merged, ...level };
  return merged;
};

/** @internal Exported for testing only */
export const routeRegistry = createRouteRegistry();

const collectVerbSchemaNames = (
  verbOptions: readonly GeneratorVerbOptions[],
): string[] => {
  const names: string[] = [];
  for (const verbOption of verbOptions) {
    names.push(verbOption.operationName);
    for (const imp of verbOption.response.imports) names.push(imp.name);
    for (const imp of verbOption.body.imports) names.push(imp.name);
    if (verbOption.queryParams) names.push(verbOption.queryParams.schema.name);
    if (verbOption.headers) names.push(verbOption.headers.schema.name);
    for (const prop of verbOption.props) {
      if (prop.type === GetterPropType.NAMED_PATH_PARAMS) {
        names.push(prop.schema.name);
      }
    }
  }
  return names;
};

const getHttpResourceErrorAlias = (
  verbOption: GeneratorVerbOptions,
  route: string,
  context?: ContextSpec,
  siblingVerbOptions: readonly GeneratorVerbOptions[] = [verbOption],
): string =>
  resolveErrorSchemaAlias(
    context ?? { reservedSchemaNames: verbOption.reservedSchemaNames },
    [
      ...getReservedNames(verbOption, route),
      ...collectVerbSchemaNames(siblingVerbOptions),
    ],
  );

const getVerbOptionsRecord = (
  verbOptions: readonly GeneratorVerbOptions[],
): Record<string, GeneratorVerbOptions> =>
  Object.fromEntries(
    verbOptions.map((verbOption) => [verbOption.operationId, verbOption]),
  );

const getPrimaryTag = (verbOption: GeneratorVerbOptions): string =>
  getOperationTagKey(verbOption);

const hasRetrievalOperations = (
  verbOptions: Record<string, GeneratorVerbOptions>,
): boolean =>
  Object.values(verbOptions).some((verbOption) =>
    isRetrievalVerb(
      verbOption.verb,
      verbOption.operationName,
      getClientOverride(verbOption),
    ),
  );

const getHeader = (
  option: false | ((info: OpenApiInfoObject) => string | string[]),
  info: OpenApiInfoObject | undefined,
): string => {
  if (!option || !info) {
    return '';
  }

  const header = option(info);

  return Array.isArray(header) ? jsDoc({ description: header }) : header;
};

const mergeDependencies = (
  deps: GeneratorDependency[],
): GeneratorDependency[] =>
  [...Map.groupBy(deps, (dep) => dep.dependency)].map(
    ([dependency, group]) => ({
      dependency,
      exports: dedupeSchemaImports(group.flatMap((dep) => dep.exports)),
    }),
  );

const cloneDependencies = (
  deps: readonly GeneratorDependency[],
): GeneratorDependency[] =>
  deps.map((dep) => ({
    ...dep,
    exports: [...dep.exports],
  }));

/**
 * Returns the merged dependency list required when Angular `httpResource`
 * output coexists with Angular `HttpClient` service generation.
 *
 * This is used for pure `httpResource` mode as well as mixed generation paths
 * that still need Angular common HTTP symbols and service helpers.
 *
 * @returns The de-duplicated dependency descriptors for Angular resource generation.
 */
export const getAngularHttpResourceDependencies: ClientDependenciesBuilder = (
  _hasGlobalMutator,
  _hasParamsSerializerOptions,
  _packageJson,
  _httpClient,
  _hasTagsMutator,
  _override,
  implementation,
) =>
  dropUnusedExports(
    mergeDependencies([
      ...ANGULAR_HTTP_CLIENT_DEPENDENCIES,
      ...ANGULAR_HTTP_RESOURCE_DEPENDENCIES,
    ]),
    implementation,
  );

/**
 * Returns only the dependencies required by standalone generated resource
 * files, such as the sibling `*.resource.ts` output used in `both` mode.
 *
 * @returns The dependency descriptors required by resource-only files.
 */
export const getAngularHttpResourceOnlyDependencies: ClientDependenciesBuilder =
  () => cloneDependencies(ANGULAR_HTTP_RESOURCE_DEPENDENCIES);

const isResponseText = (
  contentType: string | undefined,
  dataType: string,
): boolean => {
  if (dataType === 'string') return true;
  if (!contentType) return false;
  return isTextContentType(contentType);
};

const isResponseArrayBuffer = (contentType: string | undefined): boolean => {
  if (!contentType) return false;
  const lowerContentType = contentType.toLowerCase();
  return (
    lowerContentType.includes('application/octet-stream') ||
    lowerContentType.includes('application/pdf')
  );
};

const isResponseBlob = (
  contentType: string | undefined,
  isBlob: boolean,
): boolean => {
  if (isBlob) return true;
  if (!contentType) return false;
  const lowerContentType = contentType.toLowerCase();
  return (
    lowerContentType.startsWith('image/') || lowerContentType.includes('blob')
  );
};

type HttpResourceFactoryName =
  | 'httpResource'
  | 'httpResource.text'
  | 'httpResource.arrayBuffer'
  | 'httpResource.blob';

const HTTP_RESOURCE_OPTIONS_TYPE_NAME = 'OrvalHttpResourceOptions';
const HTTP_RESOURCE_REQUEST_EXTENSION_TYPE_NAME =
  'OrvalHttpResourceRequestExtension';
const RESOURCE_STATE_TYPE_NAME = 'ResourceState';
const RESOLVED_RESOURCE_STATE_TYPE_NAME = 'ResolvedResourceState';
const APPLY_REQUEST_EXTENSION_FUNCTION_NAME = 'applyOrvalRequestExtension';
const TO_RESOURCE_STATE_FUNCTION_NAME = 'toResourceState';

/**
 * Boilerplate that every generated `*.resource.ts` declares. In a tag-based
 * mode each tag repeats it. The barrel writer needs the list to prevent
 * TS2308. See `buildBarrelReExports`.
 *
 * These are the same constants that the templates interpolate, so a rename
 * cannot desynchronise the two.
 */
const HTTP_RESOURCE_SHARED_EXPORTS: SharedExports = {
  types: [
    HTTP_RESOURCE_OPTIONS_TYPE_NAME,
    HTTP_RESOURCE_REQUEST_EXTENSION_TYPE_NAME,
    RESOURCE_STATE_TYPE_NAME,
    RESOLVED_RESOURCE_STATE_TYPE_NAME,
  ],
  values: [
    APPLY_REQUEST_EXTENSION_FUNCTION_NAME,
    TO_RESOURCE_STATE_FUNCTION_NAME,
  ],
};

const HTTP_RESOURCE_EXPORTED_VALUE_HELPERS = new Set<string>(
  HTTP_RESOURCE_SHARED_EXPORTS.values,
);

const MUTATOR_KEYS = [
  'mutator',
  'formData',
  'formUrlEncoded',
  'paramsSerializer',
  'paramsFilter',
] as const;

const aliasCollidingMutator = (
  mutator: GeneratorMutator | undefined,
  reservedNames: ReadonlySet<string>,
): GeneratorMutator | undefined => {
  if (!mutator || !HTTP_RESOURCE_EXPORTED_VALUE_HELPERS.has(mutator.name)) {
    return mutator;
  }
  return {
    ...mutator,
    localAlias: getUniqueName(mutator.name, reservedNames),
  };
};

// Keep exported shared helpers under their public names (for tags-split
// barrels) and alias colliding user mutator imports locally instead.
const getExportedHelperMutatorOverrides = (
  verbOption: GeneratorVerbOptions,
  override: NormalizedOutputOptions['override'],
  route: string,
): NonNullable<GeneratorClient['mutatorOverrides']> => {
  const reserved = new Set([
    ...getReservedNames(verbOption, route),
    ...getOverrideMutatorNames(override),
    ...HTTP_RESOURCE_EXPORTED_VALUE_HELPERS,
  ]);
  const overrides: NonNullable<GeneratorClient['mutatorOverrides']> = {};
  for (const key of MUTATOR_KEYS) {
    const aliased = aliasCollidingMutator(verbOption[key], reserved);
    if (aliased && aliased !== verbOption[key]) {
      overrides[key] = aliased;
    }
  }
  return overrides;
};

const withExportedHelperMutatorAliases = (
  verbOption: GeneratorVerbOptions,
  override: NormalizedOutputOptions['override'],
  route: string,
): GeneratorVerbOptions => {
  const overrides = getExportedHelperMutatorOverrides(
    verbOption,
    override,
    route,
  );
  return Object.keys(overrides).length > 0
    ? { ...verbOption, ...overrides }
    : verbOption;
};

const getHttpResourceFactory = (
  response: { readonly isBlob: boolean },
  contentType: string | undefined,
  dataType: string,
): HttpResourceFactoryName => {
  if (isResponseBlob(contentType, response.isBlob)) return 'httpResource.blob';
  if (isResponseText(contentType, dataType)) return 'httpResource.text';
  if (isResponseArrayBuffer(contentType)) return 'httpResource.arrayBuffer';
  return 'httpResource';
};

/**
 * The factory of the multi-content dispatch branch that `contentType` lands
 * in. Checks run in the order of the emitted `if`s, which lowercase `accept`
 * whenever the operation declares an uppercase media type.
 */
const getDispatchFactory = (
  contentType: string,
): HttpResourceFactoryName | undefined => {
  if (isJsonContentType(contentType)) return 'httpResource';
  if (isTextContentType(contentType)) return 'httpResource.text';
  const lowerContentType = contentType.toLowerCase();
  if (
    lowerContentType.startsWith('image/') ||
    lowerContentType.includes('blob')
  ) {
    return 'httpResource.blob';
  }
  if (
    lowerContentType.includes('octet-stream') ||
    lowerContentType.includes('pdf')
  ) {
    return 'httpResource.arrayBuffer';
  }
  return undefined;
};

/**
 * A multi-content resource routes each `accept` value by media type, so a
 * success type takes the factory of the branch its media type lands in. The
 * operation-wide `isBlob` and the schema type would disagree with that
 * routing. A media type no branch matches is typed `Blob` (see
 * `getContentTypeReturnType`), so the fallback reads it as one.
 * Single-content resources, and success types without a media type, keep the
 * plain rules.
 */
const getSuccessTypeFactory = (
  response: GeneratorVerbOptions['response'],
  successType: ResReqTypesValue,
): HttpResourceFactoryName => {
  if (!successType.contentType || getUniqueContentTypes(response).length <= 1) {
    return getHttpResourceFactory(
      response,
      successType.contentType,
      successType.value,
    );
  }
  return getDispatchFactory(successType.contentType) ?? 'httpResource.blob';
};

/**
 * Whether `getUniqueContentTypes` left out a bodyless 204, so the only body is
 * text or binary.
 */
const omitsBodyless204 = (response: GeneratorVerbOptions['response']) => {
  const contentTypes = getUniqueContentTypes(response);
  return response.types.success.some(
    (type) =>
      isBodylessResponse(type) && !contentTypes.includes(type.contentType),
  );
};

/**
 * A PDF or octet stream next to a bodyless 204 stays an `ArrayBuffer`, as in a
 * multi-content resource. Without the 204 it is a `Blob`.
 */
const isArrayBufferNextTo204 = (response: GeneratorVerbOptions['response']) =>
  omitsBodyless204(response) &&
  getDispatchFactory(getUniqueContentTypes(response)[0]) ===
    'httpResource.arrayBuffer';

const getHttpResourceRawType = (
  factory: HttpResourceFactoryName,
  blobTypeName = 'Blob',
): string => {
  switch (factory) {
    case 'httpResource.text': {
      return 'string';
    }
    case 'httpResource.arrayBuffer': {
      return 'ArrayBuffer';
    }
    case 'httpResource.blob': {
      return blobTypeName;
    }
    default: {
      return 'unknown';
    }
  }
};

// A prop definition is `name: Type` or `name?: Type`. It carries no default.
const getPropType = (definition: string): string =>
  definition.replace(/^[^:]+:\s*/, '');

// `getParams` in core writes `name?: Type` as the definition of a param with a
// default, and `name: Type = value` as its implementation. The type and the
// value can both contain `=`, so cut off the known `name: Type = ` prefix.
const getRouteDefault = ({
  definition,
  implementation,
  default: schemaDefault,
}: GeneratorVerbOptions['params'][number]): string | undefined =>
  schemaDefault === undefined
    ? undefined
    : implementation.slice(`${definition.replace('?:', ':')} = `.length);

// Angular 22 passes a context with `chain` to the request function. Older
// versions do not export its type, so an unknown version counts as unsupported.
const supportsResourceContext = (output: NormalizedOutputOptions): boolean =>
  hasPackageVersionAtLeast(output.packageJson, '@angular/core', '22.0.0') ??
  false;

/**
 * The `formatType` functions that the request code of an operation calls. A
 * custom serializer, filter or form function takes the values as they are.
 */
const getCalledFormatTypeFunctions = (
  {
    params,
    queryParams,
    body,
    mutator,
    formData,
    formUrlEncoded,
    paramsSerializer,
    paramsFilter,
    override,
  }: GeneratorVerbOptions,
  isMutation: boolean,
  formatType: NormalizedOutputOptions['override']['formatType'],
): string[] => {
  // The mutator of an `HttpClient` method gets encoded values even so.
  const encodesQuery =
    !paramsFilter && (!paramsSerializer || (isMutation && !!mutator));
  const isFormData = !override.formData.disabled && !!body.formData;
  const isFormUrlEncoded = !isFormData && override.formUrlEncoded !== false;
  const code = [
    ...(encodesQuery
      ? (queryParams?.formatTypeEncoding?.statements ?? [])
      : []),
    isFormData && !formData ? body.formData : '',
    isFormUrlEncoded && !formUrlEncoded ? body.formUrlEncoded : '',
  ].join('\n');

  return [
    // An `encode` is a function name or an inline function.
    ...params.flatMap(({ formatTypeEncoding }) =>
      formatTypeEncoding && 'encode' in formatTypeEncoding
        ? [formatTypeEncoding.encode]
        : [],
    ),
    // Only a call counts: a form field can have the name of an encoder.
    ...Object.values(formatType ?? {}).flatMap((config) => {
      if (!config?.encode) return [];
      const call = callFormatTypeFunction(config.encode, '').slice(0, -1);
      return new RegExp(
        String.raw`(?<![\w$.]|\bnew )${escapeRegExp(call)}`,
      ).test(code)
        ? [config.encode]
        : [];
    }),
    ...params.flatMap(({ defaultDecode }) => defaultDecode ?? []),
  ];
};

const hasSeveralContentTypes = ({ response }: GeneratorVerbOptions): boolean =>
  getUniqueContentTypes(response).length > 1;

/** The `useDatesTransform` helpers a resource helper calls, by name. */
interface ResourceDateHelperNames extends DateHelperNames {
  /**
   * The deserializer of each JSON media type of an operation with several
   * media types.
   */
  jsonDeserializers?: ReadonlyMap<string, { readonly name: string }>;
}

/**
 * The JSON success types of an operation with several media types, grouped by
 * the deserializer that converts them. Media types with the same schema share
 * one. The names depend on the operation alone, because the header looks up
 * the helpers that `generateHttpResourceClient` declared.
 */
const getJsonDeserializerGroups = (
  verbOption: GeneratorVerbOptions,
  route: string,
) => {
  if (!hasSeveralContentTypes(verbOption)) return [];

  const success = getSuccessTypes(verbOption.response);
  const { deserializer } = getDateHelperNames(verbOption.operationName);
  const takenNames = getReservedNames(verbOption, route);
  const groups = new Map<
    string,
    { name: string; contentTypes: string[]; successTypes: ResReqTypesValue[] }
  >();
  for (const contentType of getUniqueContentTypes(verbOption.response)) {
    if (!isJsonContentType(contentType)) continue;

    const successTypes = success.filter(
      (type) => type.contentType === contentType,
    );
    const key = JSON.stringify(
      successTypes.map(({ value, originalSchema }) => [value, originalSchema]),
    );
    const group = groups.get(key);
    if (group) {
      group.contentTypes.push(contentType);
      continue;
    }

    const name = getUniqueName(deserializer, takenNames);
    takenNames.add(name);
    groups.set(key, { name, contentTypes: [contentType], successTypes });
  }
  return [...groups.values()];
};

/**
 * `getDateHelpers` for an operation rendered as `httpResource`. Each JSON
 * branch of a helper with several media types parses its own response type, so
 * it gets a deserializer for that type.
 */
const getResourceDateHelpers = (
  verbOption: GeneratorVerbOptions,
  context: ContextSpec,
  route: string,
): ResourceDateHelperNames & { implementation: string } => {
  const dateHelpers = getDateHelpers(verbOption, context, {
    parsesBody: false,
  });
  if (!convertsDates(verbOption, context.output)) return dateHelpers;

  const { operationName, response } = verbOption;
  const jsonDeserializers = new Map<string, { name: string }>();
  const { implementation } = dateHelpers;
  const groupImplementations: string[] = [];
  for (const { name, contentTypes, successTypes } of getJsonDeserializerGroups(
    verbOption,
    route,
  )) {
    const deserializer = generateResponseDateDeserializer({
      operationName,
      name,
      context,
      response: {
        ...response,
        definition: {
          ...response.definition,
          success: dedupeUnionType(
            successTypes.map(({ value }) => value).join(' | '),
          ),
        },
        types: { ...response.types, success: successTypes },
        // A schema-less JSON body suppresses only its own media type's
        // deserializer, not a sibling branch's (#5053).
        hasUntypedJson: response.untypedJsonMediaTypes
          ? response.untypedJsonMediaTypes.some((contentType) =>
              contentTypes.some((selected) =>
                isSameMediaType(contentType, selected),
              ),
            )
          : response.hasUntypedJson,
        // Set when any media type is binary, which these are not.
        isBlob: false,
      },
    });
    if (!deserializer) continue;

    groupImplementations.push(`\n${deserializer.implementation}`);
    for (const contentType of contentTypes) {
      jsonDeserializers.set(contentType, { name });
    }
  }
  if (!groupImplementations.length) {
    return { ...dateHelpers, jsonDeserializers, implementation };
  }
  // Each JSON branch converts with its own deserializer, which takes the
  // name the operation-wide one would have declared.
  return {
    ...dateHelpers,
    deserializer: undefined,
    jsonDeserializers,
    implementation:
      (dateHelpers.serializer
        ? `\n${dateHelpers.serializer.implementation}`
        : '') + groupImplementations.join(''),
  };
};

interface HeaderHelperNames {
  readonly setAccept: string;
  readonly merge: string;
  readonly copyOptions: string;
  readonly filterParams: string;
  readonly paramsToObject: string;
}

// One helper serves the whole file, so its name must be free in every operation.
const getHeaderHelperNames = (
  verbOptions: readonly GeneratorVerbOptions[],
  getRoute: (verbOption: GeneratorVerbOptions) => string,
  override: NormalizedOutputOptions['override'],
): HeaderHelperNames => {
  const reservedNames = new Set([
    ...getOverrideMutatorNames(override),
    ...verbOptions.flatMap((verbOption) => [
      ...getReservedNames(verbOption, getRoute(verbOption)),
    ]),
  ]);
  return {
    setAccept: getUniqueName('setOrvalAcceptHeader', reservedNames),
    // Emitted unconditionally in buildHttpResourceOptionsUtilities and called by
    // applyOrvalRequestExtension, so always pick a collision-free name.
    merge: getUniqueName('mergeOrvalResourceHeaders', reservedNames),
    copyOptions: getUniqueName('copyOrvalResourceOptions', reservedNames),
    filterParams: getUniqueName('filterParams', reservedNames),
    paramsToObject: getUniqueName('paramsToObject', reservedNames),
  };
};

const getInputType = (type: string, receivesContext: boolean): string =>
  receivesContext
    ? `(ctx: ResourceParamsContext) => ${type}`
    : `Signal<${type}>`;

interface SignalProp {
  readonly definition: string;
  readonly implementation: string;
}

const withSignal = (
  prop: GeneratorVerbOptions['props'][number],
  {
    hasDefault,
    acceptsUndefined,
    receivesContext,
  }: {
    readonly hasDefault: boolean;
    readonly acceptsUndefined: boolean;
    readonly receivesContext: boolean;
  },
): SignalProp => {
  const type = getPropType(prop.definition);
  const nameMatch = /^([^:]+):/.exec(prop.definition);
  const namePart = nameMatch ? nameMatch[1] : prop.name;
  const hasOptionalMark = namePart.includes('?');
  const optional = prop.required && !hasDefault && !hasOptionalMark ? '' : '?';
  const definition = `${prop.name}${optional}: ${getInputType(`${type}${acceptsUndefined ? ' | undefined' : ''}`, receivesContext)}`;

  return {
    definition,
    implementation: definition,
  };
};

const isDirectRequestBody = ({
  body,
  override,
}: GeneratorVerbOptions): boolean => {
  const hasFormData = !override.formData.disabled && !!body.formData;
  const hasFormUrlEncoded =
    override.formUrlEncoded !== false && !!body.formUrlEncoded;
  return !!body.definition && !hasFormData && !hasFormUrlEncoded;
};

interface IdleInput {
  readonly name: string;
  readonly optional: boolean;
  readonly idleWhenOmitted: boolean;
}

// The inputs a request can't be built without. Each one accepts `undefined`,
// and while one holds it the request factory returns `undefined`, so the
// resource stays idle like an Angular `resource` whose params are `undefined`
// (#4423). Path params with a default and form bodies never keep it idle.
const getIdleInputs = (
  verbOption: GeneratorVerbOptions,
  { idleWithoutBody }: { readonly idleWithoutBody: boolean },
): IdleInput[] => {
  const routeDefaults = new Set(
    verbOption.params
      .filter((param) => param.default !== undefined)
      .map((param) => param.name),
  );
  return verbOption.props.flatMap((prop): IdleInput[] => {
    switch (prop.type) {
      case GetterPropType.NAMED_PATH_PARAMS: {
        return [
          { name: 'pathParams', optional: false, idleWhenOmitted: false },
        ];
      }
      case GetterPropType.PARAM: {
        return routeDefaults.has(prop.name)
          ? []
          : [{ name: prop.name, optional: false, idleWhenOmitted: false }];
      }
      case GetterPropType.QUERY_PARAM: {
        return [
          {
            name: prop.name,
            optional: !prop.required,
            idleWhenOmitted: false,
          },
        ];
      }
      case GetterPropType.BODY: {
        return isDirectRequestBody(verbOption)
          ? [
              {
                name: prop.name,
                optional: !prop.required,
                idleWhenOmitted: idleWithoutBody,
              },
            ]
          : [];
      }
      default: {
        return [];
      }
    }
  });
};

// An omitted optional input still sends the request without it, except for the
// body of a helper with one response media type (#3700).
const buildIdleCondition = (
  { name, optional, idleWhenOmitted }: IdleInput,
  contextName: string,
): string => {
  if (!optional) return `${name}(${contextName}) === undefined`;
  return idleWhenOmitted
    ? `${name}?.(${contextName}) === undefined`
    : `${name} && ${name}(${contextName}) === undefined`;
};

const buildSignalProps = (
  props: GeneratorVerbOptions['props'],
  params: GeneratorVerbOptions['params'],
  idleInputs: readonly IdleInput[],
  receivesContext: (prop: GeneratorVerbOptions['props'][number]) => boolean,
): GeneratorVerbOptions['props'] => {
  const paramDefaults = new Map(
    params.map((param) => [param.name, param.default !== undefined]),
  );
  const acceptsUndefined = new Set(idleInputs.map((input) => input.name));

  return props.map((prop) => {
    switch (prop.type) {
      case GetterPropType.NAMED_PATH_PARAMS: {
        const definition = `pathParams: ${getInputType(`${prop.schema.name}${acceptsUndefined.has('pathParams') ? ' | undefined' : ''}`, receivesContext(prop))}`;
        return {
          ...prop,
          name: 'pathParams',
          definition,
          implementation: definition,
        };
      }
      case GetterPropType.PARAM:
      case GetterPropType.QUERY_PARAM:
      case GetterPropType.BODY:
      case GetterPropType.HEADER: {
        // Only PARAM can carry a real default. `getProps()` sets the
        // `default` of QUERY_PARAM / BODY / HEADER props to the boolean
        // sentinel `false`, so those props always pass `hasDefault: false`.
        const hasDefault =
          prop.type === GetterPropType.PARAM
            ? (paramDefaults.get(prop.name) ?? false)
            : false;
        const signalProp = withSignal(prop, {
          hasDefault,
          acceptsUndefined: acceptsUndefined.has(prop.name),
          receivesContext: receivesContext(prop),
        });
        return {
          ...prop,
          definition: signalProp.definition,
          implementation: signalProp.implementation,
        };
      }
      default: {
        return prop;
      }
    }
  });
};

const applySignalRoute = (
  route: string,
  params: GeneratorVerbOptions['params'],
  useNamedParams: boolean,
  contextName: string,
): string => {
  const paramsByName = new Map(
    params.map((param) => [param.localName ?? param.name, param]),
  );
  // Rewrite the route's interpolations only. A plain `replaceAll('${x}', ...)`
  // would also hit escaped static text such as `\${x}` coming from a spec path
  // like `/foo${x}` (#3703).
  return mapTemplateExpressions(route, (expression) => {
    const param = paramsByName.get(expression);
    if (!param) return expression;

    const defaultValue = getRouteDefault(param);
    // The idle guard has ruled out `undefined`, but TypeScript does not carry
    // that over to a second call. `String` takes any value.
    const { formatTypeEncoding } = param;
    const needsAssertion =
      !!formatTypeEncoding &&
      'encode' in formatTypeEncoding &&
      formatTypeEncoding.encode !== 'String' &&
      !formatTypeEncoding.nullable;
    if (useNamedParams) {
      const access = needsAssertion ? '!.' : '?.';
      return defaultValue === undefined
        ? `pathParams(${contextName})${access}${param.name}`
        : `pathParams(${contextName})?.${param.name} ?? ${defaultValue}`;
    }
    return defaultValue === undefined
      ? `${param.name}(${contextName})${needsAssertion ? '!' : ''}`
      : `${param.name}?.(${contextName}) ?? ${defaultValue}`;
  });
};

// The keys of Angular's `HttpResourceRequest` that `override.requestOptions` can
// set. The generated request sets `url`, `method`, `body` and `params` itself.
// `context` requires an HttpContext instance supplied at the call site.
const STATIC_RESOURCE_REQUEST_KEYS: ReadonlySet<string> = new Set([
  'withCredentials',
  'timeout',
  'reportProgress',
  'keepalive',
  'cache',
  'credentials',
  'priority',
  'mode',
  'redirect',
  'referrer',
  'referrerPolicy',
  'integrity',
  'transferCache',
  'headers',
]);

const getStaticRequestOptions = ({
  override: { requestOptions },
}: Pick<GeneratorVerbOptions, 'override'>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(isObject(requestOptions) ? requestOptions : {}).filter(
      ([key, value]) =>
        STATIC_RESOURCE_REQUEST_KEYS.has(key) && value !== undefined,
    ),
  );

const hasStaticHeaders = (verbOption: GeneratorVerbOptions): boolean =>
  'headers' in getStaticRequestOptions(verbOption);

interface ResourceRequest {
  readonly bodyForm: string;
  readonly request: string;
  readonly isUrlOnly: boolean;
  readonly idleGuards: readonly string[];
}

const buildResourceRequest = (
  {
    verb,
    body,
    headers,
    queryParams,
    mutator,
    paramsSerializer,
    paramsFilter,
    override,
    formData,
    formUrlEncoded,
  }: GeneratorVerbOptions,
  route: string,
  idleInputs: readonly IdleInput[],
  { serializer }: DateHelperNames,
  contextName: string,
  mergeHeadersName: string,
  filterParamsName: string,
  _isExactOptionalPropertyTypes: boolean,
  context: GlobalTypeContext,
): ResourceRequest => {
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;

  // A `paramsFilter` or `paramsSerializer` takes the values as they are.
  const paramsEncoding =
    paramsFilter || paramsSerializer
      ? undefined
      : getQueryParamsEncoding(queryParams, `params?.(${contextName})`);
  const hasFormData = isFormData && body.formData;
  const hasFormUrlEncoded = isFormUrlEncoded && body.formUrlEncoded;

  const form = generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    body,
    isFormData,
    isFormUrlEncoded,
  });
  const formName = hasFormData ? 'formData' : 'formUrlEncoded';
  const bodyForm = [
    paramsEncoding,
    // The form code reads a plain value, so a parameter with the name of the
    // body signal gives it the value.
    form &&
      `const ${formName} = ((${body.implementation}) => {\n${form}\nreturn ${formName};\n})(${body.implementation}${body.isOptional ? '?.' : ''}())`,
  ]
    .filter(Boolean)
    .join('\n');

  const idleGuards = idleInputs.map(
    (input) =>
      `if (${buildIdleCondition(input, contextName)}) return undefined;`,
  );
  const isBodyGuarded = idleInputs.some((input) => input.idleWhenOmitted);

  const bodyRead =
    body.isOptional && !isBodyGuarded
      ? `?.(${contextName})`
      : `(${contextName})`;
  const bodyAccess = body.definition
    ? serializer
      ? // Past the idle guard, see `applySignalRoute`. The serializer of an
        // optional body takes `undefined`.
        `${serializer.name}(${body.implementation}${bodyRead}${body.isOptional ? '' : '!'})`
      : `${body.implementation}${bodyRead}`
    : undefined;
  const jsonBody = getAngularJsonBody({
    body,
    source: `${body.implementation}${bodyRead}`,
    implementation: bodyAccess,
    isOptional: body.isOptional && !isBodyGuarded,
    useBigInt: override.useBigInt,
  });
  const bodyValue = hasFormData
    ? 'formData'
    : hasFormUrlEncoded
      ? 'formUrlEncoded'
      : (jsonBody?.implementation ?? bodyAccess);

  const paramsAccess = queryParams ? `params?.(${contextName})` : undefined;
  const declaredHeaders = headers
    ? getAngularHeadersExpression(
        `headers?.(${contextName}) ?? {}`,
        headers.requiredNullableKeys,
        getGlobalTypeNames(context).array,
      )
    : undefined;
  const { headers: staticHeaders, ...staticOptions } = getStaticRequestOptions({
    override,
  });
  // The operation headers go over the static ones, so the default stays out when
  // the config sets a `Content-Type`.
  const hasStaticContentType =
    isObject(staticHeaders) &&
    Object.keys(staticHeaders).some(
      (name) => name.toLowerCase() === 'content-type',
    );
  const operationHeaders =
    jsonBody && !hasStaticContentType
      ? `{ ${getAngularContentTypeMember(jsonBody, headers?.paramNames)}${declaredHeaders ? `, ...${declaredHeaders}` : ''} }`
      : declaredHeaders;
  const staticHeadersValue = stringify(staticHeaders);
  const headersValue =
    staticHeadersValue && operationHeaders
      ? `${mergeHeadersName}(${staticHeadersValue}, ${operationHeaders})`
      : (staticHeadersValue ?? operationHeaders);
  const staticLines = Object.entries(staticOptions).map(
    ([key, value]) => `${key}: ${stringify(value)}`,
  );
  // Object-typed query param serialization (issue #3705), gated for
  // `override.angular.queryObjectSerialization`, `paramsFilter`, and
  // `paramsSerializer`.
  const objectParamStrategies = getAngularObjectParamStrategies({
    queryParams,
    paramsSerializer,
    paramsFilter,
    queryObjectSerialization: override.angular.queryObjectSerialization,
  });
  const filteredParamsValue = paramsAccess
    ? buildAngularParamsFilterExpression({
        paramsExpression: getAngularJsonParamsExpression({
          paramsExpression: paramsEncoding
            ? 'encodedParams'
            : `${paramsAccess} ?? {}`,
          queryParams,
          paramsSerializer,
          paramsFilter,
          queryObjectSerialization: override.angular.queryObjectSerialization,
          useBigInt: override.useBigInt,
        }),
        requiredNullableParamKeys: queryParams?.requiredNullableKeys ?? [],
        preserveRequiredNullables: !!paramsSerializer,
        objectParamStrategies,
        arrayDelimiters: getAngularArrayQueryParamDelimiters({
          queryParams,
          paramsSerializer,
          paramsFilter,
        }),
        paramsFilter,
        useSharedHelper: true,
        filterParamsName,
      })
    : undefined;
  let paramsLine: string | undefined;
  if (paramsAccess && paramsSerializer && !mutator) {
    const serialized = `${paramsSerializer.localAlias ?? paramsSerializer.name}(${filteredParamsValue} as any)`;
    paramsLine = `...(${paramsAccess} ? { params: ${serialized} } : {})`;
  } else if (paramsAccess) {
    paramsLine = `params: ${filteredParamsValue}`;
  }

  const isGet = verb === 'get';
  const hasExtras =
    !isGet ||
    !!bodyValue ||
    !!paramsLine ||
    !!headersValue ||
    staticLines.length > 0;
  const isUrlOnly = !hasExtras && !bodyForm;

  const requestLines = [
    `url: \`${route}\``,
    isGet ? undefined : `method: '${verb.toUpperCase()}'`,
    bodyValue ? `body: ${bodyValue}` : undefined,
    paramsLine,
    headersValue ? `headers: ${headersValue}` : undefined,
    ...staticLines,
  ].filter(Boolean);

  const request = isUrlOnly
    ? `\`${route}\``
    : `({\n      ${requestLines.join(',\n      ')}\n    })`;

  return {
    bodyForm,
    request,
    isUrlOnly,
    idleGuards,
  };
};

const getHttpResourceResponseImports = (
  response: GeneratorVerbOptions['response'],
): GeneratorImport[] => {
  const successDefinition = response.definition.success;
  if (!successDefinition) return [];

  // A referenced response names its branch schemas only in the media types
  // it expands to, not in the alias the definition spells (#5053).
  const referenced = [
    successDefinition,
    ...getSuccessTypes(response).map(({ value }) => value),
  ].join(' | ');
  return response.imports.filter((imp) => {
    const name = imp.alias ?? imp.name;
    const pattern = new RegExp(String.raw`\b${escapeRegExp(name)}\b`, 'g');
    return pattern.test(referenced);
  });
};

const resolveParseSchema = (
  response: GeneratorVerbOptions['response'],
  factory: HttpResourceFactoryName,
  output: NormalizedOutputOptions,
  responseTypeOverride?: string,
  errorAlias = getSchemaValueRef('Error'),
) => {
  const responseType = responseTypeOverride ?? response.definition.success;
  if (
    factory !== 'httpResource' ||
    !output.override.angular.runtimeValidation.enabled ||
    !isZodSchemaOutput(output) ||
    !responseType
  ) {
    return undefined;
  }
  const toValueRef = (name: string) => (name === 'Error' ? errorAlias : name);
  return (
    resolveValidatableSchema(
      response.imports,
      responseType,
      output,
      toValueRef,
    ) ??
    // A referenced response spells its JSON branch inline, so only the
    // alias schema can parse it. With two JSON schemas the alias union
    // would strip the other branch's fields (#5053).
    (responseTypeOverride &&
    getJsonSuccessValues(response).length === 1 &&
    !aliasAddsType(response) &&
    response.definition.success &&
    response.definition.success !== responseType
      ? resolveValidatableSchema(
          response.imports,
          response.definition.success,
          output,
          toValueRef,
        )
      : undefined)
  );
};

/**
 * The value types of a resource helper: `parsed` for the response definition,
 * and `overall` for the union over its media types.
 */
const getResourceValueTypes = (
  originalResponse: GeneratorVerbOptions['response'],
  output: NormalizedOutputOptions,
) => {
  const response = withDefaultSuccess(originalResponse);
  const dataType = getSuccessDataType({ response }, output);
  const contentTypes = getUniqueContentTypes(response);
  const arrayBuffer = isArrayBufferNextTo204(response);
  const factory = arrayBuffer
    ? 'httpResource.arrayBuffer'
    : getHttpResourceFactory(response, contentTypes[0], dataType);
  const schema = resolveParseSchema(response, factory, output, dataType);
  const parsed = arrayBuffer
    ? dedupeUnionType(
        dataType.replaceAll(/(?:globalThis\.)?Blob/g, 'ArrayBuffer'),
      )
    : (schema?.outputTypeRef ?? dataType);
  if (contentTypes.length <= 1) {
    return {
      parsed,
      overall: parsed,
      factory,
      schemas: schema ? [schema] : [],
    };
  }

  // A referenced response without content has no Accept overload and cannot
  // serve as the fallback for a declared media type.
  const branches = getSuccessTypes(response).filter((type) => type.contentType);
  const responseSchemaImports = getHttpResourceResponseImports(response);
  const overall = [
    ...new Set(
      branches.map((type) =>
        getHttpResourceGeneratedResponseType(
          type.value,
          type.contentType,
          responseSchemaImports,
          output,
          response.blobTypeName,
        ),
      ),
    ),
  ].join(' | ');
  const schemas = branches.flatMap(
    (type) =>
      resolveParseSchema(
        response,
        getSuccessTypeFactory(response, type),
        output,
        type.value,
      ) ?? [],
  );
  return { parsed, overall, factory, schemas, branches };
};

const getHttpResourceVerbImports = (
  verbOptions: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
  dateHelpers: string,
  errorAlias = getSchemaValueRef('Error'),
): GeneratorImport[] => {
  const response = {
    ...verbOptions.response,
    imports: getHttpResourceResponseImports(verbOptions.response),
  };
  const isRetrieval = isRetrievalVerb(
    verbOptions.verb,
    verbOptions.operationName,
    getClientOverride(verbOptions),
  );
  const resource = isRetrieval
    ? getResourceValueTypes(response, output)
    : undefined;
  const { imports, parsedSchemas } = resource
    ? { imports: response.imports, parsedSchemas: [] }
    : getHttpClientResponseSchemas(
        { ...verbOptions, response },
        output,
        getUniqueContentTypes(response).length > 1,
      );
  const schemas = resource?.schemas ?? parsedSchemas;
  const parsedNames = new Set(schemas.flatMap((schema) => schema.importNames));
  // The writer cannot drop an unused `Error` type, because a comment in the
  // file names it. A parsed response only needs its input type for date conversion.
  const usedTypeNames = getReferencedIdentifiers(
    `${resource?.overall ?? ''}\n${dateHelpers}`,
  );

  return [
    ...(schemas.some(({ schemaRef }) =>
      composesArraySchema(schemaRef, getSchemaLibrary(output)),
    )
      ? [getSchemaNamespaceImport(output)]
      : []),
    ...withValueImports(
      imports,
      (name) => parsedNames.has(name),
      errorAlias,
    ).filter(
      (imp) =>
        imp.values ||
        usedTypeNames.has(imp.name) ||
        (!isRetrieval && !parsedNames.has(imp.name)),
    ),
    ...getOutputImports(parsedNames),
    // The deserializer names the JSON type that a response alias joins.
    ...withDefaultSuccess(response)
      .types.success.flatMap(({ representations = [] }) => representations)
      .flatMap(({ imports }) => imports)
      .filter(({ name, alias }) => usedTypeNames.has(alias ?? name)),
    ...generateVerbImports({
      ...verbOptions,
      response: { ...response, imports: [] },
    }),
    { name: 'map', values: true, importPath: 'rxjs' },
  ];
};

// Only a top-level `null` union member makes the response itself nullable:
// `(Pet | null | Tag)[]` is a non-nullable array of nullable items, so a
// bodyless sibling must still answer `undefined` for an empty body (#5053).
const hasTopLevelNull = (value: string): boolean => {
  let depth = 0;
  let start = 0;
  const isNullMember = (end: number) =>
    value.slice(start, end).trim() === 'null';
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "'" || char === '"' || char === '`') {
      index++;
      while (index < value.length && value[index] !== char) {
        if (value[index] === '\\') index++;
        index++;
      }
    } else if (char === '=' && value[index + 1] === '>') {
      index++;
    } else if ('([{<'.includes(char)) {
      depth++;
    } else if (')]}>'.includes(char)) {
      depth = Math.max(0, depth - 1);
    } else if (char === '|' && depth === 0) {
      if (isNullMember(index)) return true;
      start = index + 1;
    }
  }
  return isNullMember(value.length);
};

const getParseExpression = (
  response: GeneratorVerbOptions['response'],
  factory: HttpResourceFactoryName,
  output: NormalizedOutputOptions,
  operationName: string,
  responseTypeOverride?: string,
  deserializer?: DateHelperNames['deserializer'],
  errorAlias = getSchemaValueRef('Error'),
): string | undefined => {
  const resolved = resolveParseSchema(
    response,
    factory,
    output,
    responseTypeOverride,
    errorAlias,
  );
  const validate = (
    schemaRef: string,
    context: 'parse-fn' | 'clone-expression',
    inputExpression?: string,
  ) =>
    emitResponseValidation({
      schemaRef,
      operationName,
      strategy: output.override.angular.runtimeValidation.strategy,
      context,
      inputExpression,
      standardSchema: resolveStandardSchema(
        output,
        output.override.angular.runtimeValidation,
      ),
    });

  // A bodyless sibling (a 204) answers with an empty body, which the JSON
  // branch schema would reject; it passes through as the `void` it is
  // typed as. A nullable schema must still receive a valid JSON `null`
  // and return it, so only an undefined body skips it (#5053).
  const hasBodyless = response.types.success.some(
    (type) => isBodylessResponse(type) || !type.contentType,
  );
  const nullable =
    hasBodyless &&
    (getSuccessTypes(response).some(
      (type) =>
        !!type.contentType &&
        (!responseTypeOverride || type.value === responseTypeOverride) &&
        (type.isNullable ||
          (type.originalSchema && isSchemaNullable(type.originalSchema)) ||
          hasTopLevelNull(type.value)),
    ) ||
      (!responseTypeOverride && hasTopLevelNull(response.definition.success)));
  const emptyGuard = nullable ? 'raw === undefined' : 'raw == null';

  // Dates are converted before the schema validates, since `zod.date()`
  // rejects the wire string.
  if (deserializer) {
    const decoded = `${deserializer.name}(raw as ${responseTypeOverride ?? response.definition.success})`;
    const inner = resolved
      ? validate(resolved.schemaRef, 'clone-expression', decoded)
      : decoded;
    return hasBodyless
      ? `(raw: unknown) => (${emptyGuard} ? undefined : ${inner})`
      : `(raw: unknown) => ${inner}`;
  }

  if (!resolved) return undefined;
  return hasBodyless
    ? `(raw: unknown) => (${emptyGuard} ? undefined : ${validate(resolved.schemaRef, 'clone-expression', 'raw')})`
    : validate(resolved.schemaRef, 'parse-fn');
};

// Older versions reject `debugName` in `HttpResourceOptions` as an unknown
// property, so an unknown version counts as unsupported.
const supportsDebugName = (output: NormalizedOutputOptions): boolean =>
  hasPackageVersionAtLeast(output.packageJson, '@angular/core', '21.1.0') ??
  false;

/**
 * Builds the literal option entries that Orval injects into generated
 * `httpResource()` calls.
 *
 * This merges user-supplied generator configuration such as `defaultValue` or
 * `debugName` with automatically derived runtime-validation hooks like
 * `parse: Schema.parse`.
 *
 * @returns The option entries plus metadata about whether a configured default value exists.
 */
const buildHttpResourceOptionsLiteral = (
  verbOption: GeneratorVerbOptions,
  factory: HttpResourceFactoryName,
  output: NormalizedOutputOptions,
  responseTypeOverride?: string,
  deserializer?: DateHelperNames['deserializer'],
  errorAlias = getSchemaValueRef('Error'),
): {
  entries: string[];
  hasDefaultValue: boolean;
} => {
  const override = getHttpResourceOverride(verbOption, output);
  const parseExpression = getParseExpression(
    verbOption.response,
    factory,
    output,
    verbOption.operationName,
    responseTypeOverride,
    deserializer,
    errorAlias,
  );

  const defaultValueLiteral =
    override?.defaultValue === undefined
      ? undefined
      : JSON.stringify(override.defaultValue);

  const optionEntries = [
    parseExpression ? `parse: ${parseExpression}` : undefined,
    defaultValueLiteral ? `defaultValue: ${defaultValueLiteral}` : undefined,
    override?.injector ? `injector: ${override.injector}` : undefined,
    override?.equal ? `equal: ${override.equal}` : undefined,
  ].filter((value): value is string => value !== undefined);

  return {
    entries: optionEntries,
    hasDefaultValue: defaultValueLiteral !== undefined,
  };
};

const appendArgument = (args: string, argument: string): string => {
  const normalizedArgs = args.trim().replace(/,\s*$/, '');

  return normalizedArgs.length > 0
    ? `${normalizedArgs},
  ${argument}`
    : argument;
};

/**
 * Renders optional props as positionally required `T | undefined` arguments,
 * for an overload whose trailing options argument is required (TS1016). Each
 * prop is rewritten on its own, so a comma inside its type is left alone.
 */
const normalizeOptionalParametersForRequiredTrailingArg = (
  props: GeneratorVerbOptions['props'],
): string =>
  toObjectString(
    props.map(({ name, implementation }) => {
      const optionalMarker = `${name}?: `;
      if (!implementation.startsWith(optionalMarker)) return { implementation };
      const type = implementation.slice(optionalMarker.length);
      // A function type needs parentheses, or `| undefined` joins its return
      // type.
      const memberType = type.startsWith('(') ? `(${type})` : type;
      return { implementation: `${name}: ${memberType} | undefined` };
    }),
    'implementation',
  );

const buildHttpResourceOptionsArgument = (
  valueType: string,
  rawType: string,
  options: { readonly requiresDefaultValue: boolean },
  omitParse: boolean,
  omitsParseByDefault: boolean,
): string => {
  const baseType = buildBranchOptionsType(
    valueType,
    rawType,
    omitParse,
    omitsParseByDefault,
  );
  return options.requiresDefaultValue
    ? `options: ${baseType} & { defaultValue: NoInfer<${valueType}> }`
    : `options?: ${baseType}`;
};

const buildHttpResourceFunctionSignatures = (
  resourceName: string,
  props: GeneratorVerbOptions['props'],
  valueType: string,
  rawType: string,
  hasConfiguredDefaultValue: boolean,
  omitParse: boolean,
  omitsParseByDefault: boolean,
): string => {
  const args = toObjectString(props, 'implementation');
  if (hasConfiguredDefaultValue) {
    return `export function ${resourceName}(${appendArgument(
      args,
      buildHttpResourceOptionsArgument(
        valueType,
        rawType,
        {
          requiresDefaultValue: false,
        },
        omitParse,
        omitsParseByDefault,
      ),
    )}): HttpResourceRef<${valueType}>`;
  }

  const overloadArgs = appendArgument(
    normalizeOptionalParametersForRequiredTrailingArg(props),
    buildHttpResourceOptionsArgument(
      valueType,
      rawType,
      {
        requiresDefaultValue: true,
      },
      omitParse,
      omitsParseByDefault,
    ),
  );
  const implementationArgs = appendArgument(
    args,
    buildHttpResourceOptionsArgument(
      valueType,
      rawType,
      {
        requiresDefaultValue: false,
      },
      omitParse,
      omitsParseByDefault,
    ),
  );

  return `export function ${resourceName}(${overloadArgs}): HttpResourceRef<${valueType}>;
export function ${resourceName}(${implementationArgs}): HttpResourceRef<${valueType} | undefined>`;
};

/**
 * Generates a single Angular `httpResource` helper function for an operation.
 *
 * The generated output handles signal-wrapped parameters, route interpolation,
 * request-body construction, content-type branching, runtime validation, and
 * optional mutator integration when the mutator is compatible with standalone
 * resource functions.
 *
 * @remarks
 * This function emits overloads when content negotiation or caller-supplied
 * `defaultValue` support requires multiple signatures.
 *
 * @returns A string containing the complete generated resource helper.
 */
const buildHttpResourceFunction = (
  verbOption: GeneratorVerbOptions,
  route: string,
  context: GlobalTypeContext,
  headerHelperNames: HeaderHelperNames,
  dateHelpers: ResourceDateHelperNames = {},
  errorAlias = getSchemaValueRef('Error'),
): { implementation: string; resourceAlias: string } => {
  const { output } = context;
  const { typeName, response, props, params, mutator } = verbOption;

  const configuredName = getHttpResourceOverride(verbOption, output)?.debugName;
  const defaultName =
    configuredName === undefined && supportsDebugName(output)
      ? verbOption.operationName
      : undefined;

  const buildOptionsExpression = (entries: string[] = []) => {
    if (
      !entries.length &&
      configuredName === undefined &&
      defaultName === undefined
    ) {
      return 'options';
    }

    const properties = [
      ...(defaultName === undefined
        ? []
        : [`debugName: ${JSON.stringify(defaultName)}`]),
      `...${headerHelperNames.copyOptions}(options)`,
      ...entries,
      ...(configuredName === undefined
        ? []
        : [`debugName: ${JSON.stringify(configuredName)}`]),
    ];
    return `{
    ${properties.join(',\n    ')}
  }`;
  };

  const dataType = getSuccessDataType({ response }, output);
  const isZodOutput = isZodSchemaOutput(output);
  // The `parse` converting dates would replace the caller's, so the options
  // type leaves it out, as it does for schema output.
  // A text or binary body next to a bodyless 204 isn't parsed, so the caller can
  // pass `parse`, as for that branch of a multi-content resource.
  const omitParse =
    (isZodOutput && !omitsBodyless204(response)) || !!dateHelpers.deserializer;
  const responseSchemaImports = getHttpResourceResponseImports(response);
  // A module-level export, so it takes the globally unique `typeName` (like its
  // `ResourceResult` alias) rather than the class-local method name (#4424).
  const resourceName = `${typeName}Resource`;
  const {
    parsed: parsedDataType,
    overall: overallReturnType,
    factory: resourceFactory,
    branches,
  } = getResourceValueTypes(response, output);
  const uniqueContentTypes = getUniqueContentTypes(response);
  const resourceAlias = `export type ${pascal(
    typeName,
  )}ResourceResult = NonNullable<${overallReturnType}>`;

  const hasNamedParams = props.some(
    (prop) => prop.type === GetterPropType.NAMED_PATH_PARAMS,
  );
  const idleInputs = getIdleInputs(verbOption, {
    // Helpers with several media types send the request without the body.
    idleWithoutBody: uniqueContentTypes.length <= 1,
  });
  // A form body stays a `Signal`, which is read without the context.
  const receivesContext = (prop: GeneratorVerbOptions['props'][number]) =>
    supportsResourceContext(output) &&
    (prop.type !== GetterPropType.BODY || isDirectRequestBody(verbOption));
  const reservedNames = getReservedNames(verbOption, route);
  // Empty when no input takes the context, so `noUnusedParameters` holds.
  const contextName = props.some((prop) => receivesContext(prop))
    ? getUniqueName('ctx', reservedNames)
    : '';
  const signalRoute = applySignalRoute(
    route,
    params,
    hasNamedParams,
    contextName,
  );
  // Opt-in URL-encoding of path parameters (`urlEncodeParameters`). Must run
  // AFTER `applySignalRoute`: that step matches the literal `${param}` template
  // to rewrite it to its signal form (e.g. `${param()}`), so encoding first
  // would stop the substitution from matching. Wrapping the already-rewritten
  // form yields `${encodeURIComponent(String(param()))}`, which is correct.
  let encodedRoute = encodeDateRouteParameters(signalRoute, params, context);
  // MUST run after the urlEncodeParameters/makeRouteSafe step above (see the
  // comment on `encodedRoute` for why): prefixing before it would wrap
  // `baseUrl` in `encodeURIComponent(String(...))`.
  const baseUrlOption = output.override.angular.baseUrl;
  if (baseUrlOption) {
    encodedRoute = '${baseUrl}' + encodedRoute;
  }
  const baseUrlDeclaration = baseUrlOption
    ? `const baseUrl = options?.injector ? options.injector.get(${getBaseUrlTokenName(baseUrlOption.apiId)}) : inject(${getBaseUrlTokenName(baseUrlOption.apiId)});\n  `
    : '';

  const signalProps = buildSignalProps(
    props,
    params,
    idleInputs,
    receivesContext,
  );
  const args = toObjectString(signalProps, 'implementation');

  const { bodyForm, request, isUrlOnly, idleGuards } = buildResourceRequest(
    verbOption,
    encodedRoute,
    idleInputs,
    dateHelpers,
    contextName,
    headerHelperNames.merge,
    headerHelperNames.filterParams,
    !!output.tsconfig?.compilerOptions?.exactOptionalPropertyTypes,
    context,
  );

  // Statements emitted at the top of the request factory, before the request
  // object is assembled: the idle guards (when present) followed by any
  // form-data/url-encoded body construction.
  const factoryPrelude = [...idleGuards, bodyForm ? `${bodyForm};` : undefined]
    .filter(Boolean)
    .join('\n    ');

  // HttpClient-style mutators expect (config, httpClient) — incompatible with
  // standalone httpResource functions which have no HttpClient instance.
  // Only apply mutators that accept a single argument (request config only).
  if (mutator?.hasSecondArg) {
    logger.warn(
      `${verbOption.operationName}: httpResource skipped the two-argument mutator ${mutator.exportName ?? mutator.name}; httpResource has no HttpClient instance to pass to it.`,
    );
  }
  const isResourceCompatibleMutator =
    mutator !== undefined && !mutator.hasSecondArg;

  const requestName = getUniqueName('request', reservedNames);
  const baseRequest = isResourceCompatibleMutator
    ? `${mutator.localAlias ?? mutator.name}(${requestName})`
    : requestName;

  if (branches) {
    const { contentType: defaultContentType } = getDefaultSuccessType(
      branches,
      dataType,
    );
    const acceptTypeName = getAcceptHelperName(typeName);
    const acceptName = getUniqueName('accept', reservedNames);
    const requiredProps = signalProps.filter(
      (_, index) =>
        props[index]?.required && props[index]?.default === undefined,
    );
    const optionalProps = signalProps.filter(
      (_, index) =>
        !props[index]?.required || props[index]?.default !== undefined,
    );
    const requiredPart = requiredProps
      .map((prop) => prop.implementation)
      .join(',\n    ');
    const optionalPart = optionalProps
      .map((prop) => prop.implementation)
      .join(',\n    ');
    const getBranchReturnType = (type: ResReqTypesValue) =>
      getHttpResourceGeneratedResponseType(
        type.value,
        type.contentType,
        responseSchemaImports,
        output,
        response.blobTypeName,
      );
    const getBranchDeserializer = (type: ResReqTypesValue) =>
      getSuccessTypeFactory(response, type) === 'httpResource'
        ? dateHelpers.jsonDeserializers?.get(type.contentType)
        : undefined;
    // Only a JSON branch can have a generated `parse`, so the caller may pass
    // one to the other branches.
    const getBranchOptionsType = (type: ResReqTypesValue): string => {
      const factory = getSuccessTypeFactory(response, type);
      return buildBranchOptionsType(
        getBranchReturnType(type),
        getHttpResourceRawType(factory, response.blobTypeName),
        factory === 'httpResource' &&
          (isZodOutput || !!getBranchDeserializer(type)),
        isZodOutput,
      );
    };
    // Per-branch options types (one per distinct content-type branch).
    // Deduped so text-like content types (text/plain, application/xml) that
    // share the same factory don't produce duplicate union members.
    const branchOptionsTypes = [...new Set(branches.map(getBranchOptionsType))];
    // The implementation signature accepts the union of branch option types.
    // This keeps each overload's narrow `options` assignable to the
    // implementation signature (required for TS overload compatibility) while
    // preventing mismatched `defaultValue`/`parse` across content types.
    const implementationOptionsType = branchOptionsTypes.join(' | ');
    // Per-accept overloads pin `options` to the branch-specific value/raw
    // types so `defaultValue` / `parse` type-check against the actual content
    // type — e.g. passing a `string` default to the `application/json`
    // overload is now a type error.
    const branchOverloads = branches
      .map((type) => {
        const returnType = getBranchReturnType(type);
        const overloadArgs = [
          requiredPart,
          // oxlint-disable-next-line typescript/no-unnecessary-condition
          `${acceptName}: '${jsStringLiteralEscape(type.contentType ?? '')}'`,
          optionalPart,
          `options?: ${getBranchOptionsType(type)}`,
        ]
          .filter(Boolean)
          .join(',\n    ');

        return `export function ${resourceName}(${overloadArgs}): HttpResourceRef<${returnType} | undefined>;`;
      })
      .join('\n');
    // The implementation defaults `accept`, so the default branch also
    // gets an overload that omits it, with that branch's options type. A
    // union overload would let a literal call fall through to it with
    // another branch's options.
    const defaultBranch =
      branches.find((type) => type.contentType === defaultContentType) ??
      branches[0];
    const defaultOverloadArgs = [
      requiredPart,
      `${acceptName}?: '${jsStringLiteralEscape(defaultContentType)}'`,
      optionalPart,
      `options?: ${getBranchOptionsType(defaultBranch)}`,
    ]
      .filter(Boolean)
      .join(',\n    ');
    const branchOverloadsWithDefault = `${branchOverloads}
export function ${resourceName}(${defaultOverloadArgs}): HttpResourceRef<${getBranchReturnType(defaultBranch)} | undefined>;`;
    const implementationArgsWithDefault = [
      requiredPart,
      `${acceptName}: ${acceptTypeName} = '${jsStringLiteralEscape(
        defaultContentType,
      )}'`,
      optionalPart,
      `options?: ${implementationOptionsType}`,
    ]
      .filter(Boolean)
      .join(',\n    ');

    const getBranchOptions = (type?: ResReqTypesValue) => {
      if (!type) {
        const optionsType = buildBranchOptionsType(
          overallReturnType,
          'unknown',
          isZodOutput,
          isZodOutput,
        );
        return `${buildOptionsExpression()} as unknown as ${optionsType}`;
      }

      const branchOptions = buildHttpResourceOptionsLiteral(
        verbOption,
        getSuccessTypeFactory(response, type),
        output,
        type.value,
        getBranchDeserializer(type),
        errorAlias,
      );
      const branchOptionsExpression = buildOptionsExpression(
        branchOptions.entries,
      );

      return `${branchOptionsExpression} as unknown as ${getBranchOptionsType(type)}`;
    };

    const findBranchType = (factory: HttpResourceFactoryName) =>
      branches.find((type) => getDispatchFactory(type.contentType) === factory);
    const jsonType = findBranchType('httpResource');
    const textType = findBranchType('httpResource.text');
    const arrayBufferType = findBranchType('httpResource.arrayBuffer');
    const blobType = findBranchType('httpResource.blob');

    // A declared media type that matches no branch above (e.g.
    // `application/zip`) only ever reaches the fallback, so the fallback
    // serves it. Otherwise it must match the branch the default `accept`
    // argument targets: pick the success type whose content type is
    // `defaultContentType`, then the remaining branches in the same priority
    // order as the runtime dispatch above.
    const fallbackType =
      branches.find(
        (type) => getDispatchFactory(type.contentType) === undefined,
      ) ??
      branches.find((type) => type.contentType === defaultContentType) ??
      jsonType ??
      textType ??
      arrayBufferType ??
      blobType;

    const buildRequestName = getUniqueName('buildRequest', reservedNames);

    const buildBranchReturn = (type: ResReqTypesValue): string => {
      const factory = getSuccessTypeFactory(response, type);
      const returnType =
        factory === 'httpResource'
          ? getBranchReturnType(type)
          : getHttpResourceRawType(factory, response.blobTypeName);
      return `return ${factory}<${returnType}>(${buildRequestName}, ${getBranchOptions(type)});`;
    };

    const fallbackReturn = fallbackType
      ? buildBranchReturn(fallbackType)
      : `return httpResource<${parsedDataType}>(${buildRequestName}, ${getBranchOptions()});`;

    const acceptExpression = getAcceptExpression(
      uniqueContentTypes,
      acceptName,
    );

    // JSON media types that differ in type or `parse` each get a branch of
    // their own. It compares `accept` as declared, because a parameter value can
    // be case-sensitive. The first type wins when statuses share a media type.
    const jsonReturns = uniqueContentTypes.flatMap((contentType) => {
      const type = branches.find(
        (successType) => successType.contentType === contentType,
      );
      return type && isJsonContentType(contentType)
        ? [{ contentType, branchReturn: buildBranchReturn(type) }]
        : [];
    });
    const sharesJsonBranch =
      new Set(jsonReturns.map(({ branchReturn }) => branchReturn)).size <= 1;
    const jsonBranches = sharesJsonBranch
      ? `if (${buildAcceptJsonCondition(uniqueContentTypes, acceptName)}) {
    ${jsonReturns.at(0)?.branchReturn ?? `return httpResource<${overallReturnType}>(${buildRequestName}, ${getBranchOptions()});`}
  }`
      : jsonReturns
          .map(
            ({
              contentType,
              branchReturn,
            }) => `if (${acceptName} === '${jsStringLiteralEscape(contentType)}') {
    ${branchReturn}
  }`,
          )
          .join('\n\n  ');

    return {
      implementation: `${branchOverloadsWithDefault}
export function ${resourceName}(
    ${implementationArgsWithDefault}
): HttpResourceRef<${overallReturnType} | undefined> {
  ${baseUrlDeclaration}const ${buildRequestName} = (${contextName ? `${contextName}: ResourceParamsContext` : ''}): HttpResourceRequest | undefined => {
    ${factoryPrelude}
    const ${requestName} = ${request};
    return ${headerHelperNames.setAccept}(${APPLY_REQUEST_EXTENSION_FUNCTION_NAME}(${baseRequest}, options), ${acceptName});
  };

  ${jsonBranches}

  ${
    textType
      ? `if (${buildAcceptTextCondition(uniqueContentTypes, acceptName)}) {
    return httpResource.text<string>(${buildRequestName}, ${getBranchOptions(textType)});
  }

  `
      : ''
  }${
    blobType
      ? `if (${acceptExpression}.startsWith('image/') || ${acceptExpression}.includes('blob')) {
    return httpResource.blob<${response.blobTypeName ?? 'Blob'}>(${buildRequestName}, ${getBranchOptions(blobType)});
  }

  `
      : ''
  }${
    arrayBufferType
      ? `if (${acceptExpression}.includes('octet-stream') || ${acceptExpression}.includes('pdf')) {
    return httpResource.arrayBuffer<ArrayBuffer>(${buildRequestName}, ${getBranchOptions(arrayBufferType)});
  }

  `
      : ''
  }${fallbackReturn}
}
`,
      resourceAlias,
    };
  }

  const resourceOptions = buildHttpResourceOptionsLiteral(
    verbOption,
    resourceFactory,
    output,
    undefined,
    dateHelpers.deserializer,
    errorAlias,
  );
  const rawType = getHttpResourceRawType(
    resourceFactory,
    response.blobTypeName,
  );
  const resourceValueType = resourceOptions.hasDefaultValue
    ? parsedDataType
    : `${parsedDataType} | undefined`;
  const functionSignatures = buildHttpResourceFunctionSignatures(
    resourceName,
    signalProps,
    parsedDataType,
    rawType,
    resourceOptions.hasDefaultValue,
    omitParse,
    isZodOutput,
  );
  const implementationArgs = appendArgument(
    args,
    buildHttpResourceOptionsArgument(
      parsedDataType,
      rawType,
      {
        requiresDefaultValue: false,
      },
      omitParse,
      isZodOutput,
    ),
  );
  const optionsExpression = buildOptionsExpression(resourceOptions.entries);
  const resourceCallOptions = optionsExpression ? `, ${optionsExpression}` : '';

  if (isUrlOnly && !isResourceCompatibleMutator) {
    const extendedRequest = `applyOrvalRequestExtension(${request}, options)`;
    const urlOnlyFactory =
      idleInputs.length > 0
        ? `(${idleInputs.map((input) => buildIdleCondition(input, contextName)).join(' || ')} ? undefined : ${extendedRequest})`
        : extendedRequest;
    return {
      implementation: `${functionSignatures};
export function ${resourceName}(${implementationArgs}): HttpResourceRef<${resourceValueType}> {
  ${baseUrlDeclaration}return ${resourceFactory}<${parsedDataType}>((${contextName}) => ${urlOnlyFactory}${resourceCallOptions});
}
`,
      resourceAlias,
    };
  }

  return {
    implementation: `${functionSignatures};
export function ${resourceName}(${implementationArgs}): HttpResourceRef<${resourceValueType}> {
  ${baseUrlDeclaration}return ${resourceFactory}<${parsedDataType}>((${contextName}) => {
    ${factoryPrelude}
    const ${requestName} = ${request};
    return applyOrvalRequestExtension(${baseRequest}, options);
  }${resourceCallOptions});
}
`,
    resourceAlias,
  };
};

const getCopyResourceOptionsHelper = (name: string) => `
function ${name}<T extends object>(options: T | undefined) {
  if (!options) return options;
  const copy: Record<string, unknown> = {};
  // Copy own enumerable data properties without invoking getters, so a caller's
  // headers or context getter is not read before Angular creates the resource.
  for (const key of Object.keys(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (descriptor && 'value' in descriptor) {
      copy[key] = descriptor.value;
    }
  }
  // Preserve inherited or non-enumerable properties for known option keys.
  for (const key of ['injector', 'defaultValue', 'debugName', 'parse', 'equal']) {
    if (key in options && !(key in copy)) {
      Reflect.set(copy, key, Reflect.get(options, key));
    }
  }
  // An undefined debugName must not suppress the generated default.
  if (copy['debugName'] === undefined) {
    delete copy['debugName'];
  }
  return copy;
}
`;

// Header names are case-insensitive but object keys are not, so the helper drops
// an `accept` key from a mutator or the caller before it sets `Accept`.
const buildAcceptHeaderHelper = (name: string): string => `
function ${name}(
  request: HttpResourceRequest,
  accept: string,
): HttpResourceRequest {
  const { headers } = request;
  if (headers instanceof HttpHeaders) {
    return { ...request, headers: headers.set('Accept', accept) };
  }
  const otherHeaders = Object.entries(headers ?? {}).filter(
    ([key]) => key.toLowerCase() !== 'accept',
  );
  return {
    ...request,
    headers: { ...Object.fromEntries(otherHeaders), Accept: accept },
  };
}
`;

// The config, the generated `Content-Type`, a mutator and the caller can each
// spell one header their own way. In a plain object the last key wins, and a
// repeated key keeps its first position, so the merge drops the spellings it
// replaces.
const mergePlainHeadersIgnoringCase = `const replaced = new Set(Object.keys(extra).map((key) => key.toLowerCase()));
  return {
    ...Object.fromEntries(
      Object.entries(base).filter(([key]) => !replaced.has(key.toLowerCase())),
    ),
    ...extra,
  };`;

const hasJsonBody = ({
  body,
  override: { useBigInt },
}: GeneratorVerbOptions): boolean =>
  getAngularJsonBody({ body, useBigInt }) !== undefined;

const buildHttpResourceOptionsUtilities = (
  omitParse: boolean,
  resources: string,
  retrievals: readonly GeneratorVerbOptions[],
  headerHelperNames: HeaderHelperNames,
  context: GlobalTypeContext,
): string => `
export interface ${HTTP_RESOURCE_REQUEST_EXTENSION_TYPE_NAME} {
  /** Extra headers merged over generated headers. Pass a function to read signals reactively. */
  headers?: HttpResourceRequest['headers'] | (() => HttpResourceRequest['headers']);
  /** Angular HttpContext forwarded to the underlying request. Pass a function to derive it reactively. */
  context?: HttpContext | (() => HttpContext);
  /** Last-resort escape hatch: transform the final request descriptor. Runs inside the resource's reactive context. */
  request?: (request: HttpResourceRequest) => HttpResourceRequest;
}

export type ${HTTP_RESOURCE_OPTIONS_TYPE_NAME}<TValue, TRaw = unknown, TOmitParse extends boolean = ${omitParse}> =
  (TOmitParse extends true
    ? Omit<HttpResourceOptions<TValue, TRaw>, 'parse'>
    : HttpResourceOptions<TValue, TRaw>) &
  ${HTTP_RESOURCE_REQUEST_EXTENSION_TYPE_NAME};
${resources.includes(`${headerHelperNames.copyOptions}(`) ? qualifyTemplate(getCopyResourceOptionsHelper(headerHelperNames.copyOptions), context) : ''}
function ${headerHelperNames.merge}(
  base: HttpResourceRequest['headers'],
  extra: NonNullable<HttpResourceRequest['headers']>,
): NonNullable<HttpResourceRequest['headers']> {
  if (!base) return extra;
  if (base instanceof HttpHeaders || extra instanceof HttpHeaders) {
    const toHeaderValue = (
      value: string | readonly string[],
    ): string | string[] =>
      ${getGlobalTypeNames(context).array}.isArray(value) ? ${getGlobalTypeNames(context).array}.from(value, String) : String(value);
    let merged =
      base instanceof HttpHeaders
        ? base
        : Object.entries(base).reduce(
            (headers, [key, value]) => headers.set(key, toHeaderValue(value)),
            new HttpHeaders(),
          );
    const extraRecord =
      extra instanceof HttpHeaders
        ? extra.keys().reduce<${getGlobalTypeNames(context).record}<string, string[]>>((record, key) => {
            const values = extra.getAll(key);
            if (values) record[key] = values;
            return record;
          }, {})
        : extra;
    for (const [key, value] of Object.entries(extraRecord)) {
      merged = merged.set(key, toHeaderValue(value));
    }
    return merged;
  }
  ${retrievals.some((verbOption) => hasStaticHeaders(verbOption) || hasJsonBody(verbOption)) ? mergePlainHeadersIgnoringCase : 'return { ...base, ...extra };'}
}

export function ${APPLY_REQUEST_EXTENSION_FUNCTION_NAME}(
  request: string | HttpResourceRequest,
  options?: ${HTTP_RESOURCE_REQUEST_EXTENSION_TYPE_NAME},
): HttpResourceRequest {
  const base: HttpResourceRequest = typeof request === 'string' ? { url: request } : request;
  if (
    !options ||
    (options.headers === undefined &&
      options.context === undefined &&
      options.request === undefined)
  ) {
    return base;
  }
  let next: HttpResourceRequest = { ...base };
  const extraHeaders =
    typeof options.headers === 'function' ? options.headers() : options.headers;
  if (extraHeaders) {
    next = { ...next, headers: ${headerHelperNames.merge}(next.headers, extraHeaders) };
  }
  const context =
    typeof options.context === 'function' ? options.context() : options.context;
  if (context !== undefined) {
    next = { ...next, context };
  }
  return options.request ? options.request(next) : next;
}
${retrievals.some(hasSeveralContentTypes) ? buildAcceptHeaderHelper(headerHelperNames.setAccept) : ''}`;

const getContentTypeReturnType = (
  contentType: string | undefined,
  value: string,
  blobTypeName = 'Blob',
): string => {
  if (!contentType) return value;
  // Follows the multi-content dispatch, so each branch's value type matches
  // the factory that serves it.
  switch (getDispatchFactory(contentType)) {
    case 'httpResource': {
      return value;
    }
    case 'httpResource.text': {
      return 'string';
    }
    case 'httpResource.arrayBuffer': {
      return 'ArrayBuffer';
    }
    default: {
      return blobTypeName;
    }
  }
};

const getHttpResourceGeneratedResponseType = (
  value: string,
  contentType: string | undefined,
  responseImports: readonly { name: string }[],
  output: NormalizedOutputOptions,
  blobTypeName?: string,
): string => {
  if (
    isZodSchemaOutput(output) &&
    output.override.angular.runtimeValidation.enabled &&
    !!contentType &&
    isJsonContentType(contentType)
  ) {
    return (
      resolveValidatableSchema(responseImports, value, output)?.outputTypeRef ??
      value
    );
  }

  return getContentTypeReturnType(contentType, value, blobTypeName);
};

const buildBranchOptionsType = (
  valueType: string,
  rawType: string,
  omitParse: boolean,
  omitsParseByDefault: boolean,
) =>
  `${HTTP_RESOURCE_OPTIONS_TYPE_NAME}<${valueType}, ${rawType}${omitParse ? ', true' : omitsParseByDefault ? ', false' : ''}>`;

const buildResourceStateUtilities = (): string => `
/**
 * Utility type for resource results with status tracking.
 *
 * Uses \`globalThis.Error\` to avoid collision with API model types named \`Error\`.
 */
export interface ${RESOURCE_STATE_TYPE_NAME}<T> {
  readonly value: Signal<T | undefined>;
  readonly status: Signal<ResourceStatus>;
  readonly error: Signal<globalThis.Error | undefined>;
  readonly isLoading: Signal<boolean>;
  /** Guard reads of \`value()\` with this call: \`value()\` throws in the error state. */
  readonly hasValue: () => this is ${RESOLVED_RESOURCE_STATE_TYPE_NAME}<T>;
  readonly reload: () => boolean;
}

export interface ${RESOLVED_RESOURCE_STATE_TYPE_NAME}<T> extends ${RESOURCE_STATE_TYPE_NAME}<T> {
  readonly value: Signal<Exclude<T, undefined>>;
}

/**
 * Wraps an HttpResourceRef to expose a consistent ResourceState interface.
 */
export function ${TO_RESOURCE_STATE_FUNCTION_NAME}<T>(ref: HttpResourceRef<T>): ${RESOURCE_STATE_TYPE_NAME}<T> {
  return {
    value: ref.value,
    status: ref.status,
    error: ref.error,
    isLoading: ref.isLoading,
    hasValue(this: ${RESOURCE_STATE_TYPE_NAME}<T>): this is ${RESOLVED_RESOURCE_STATE_TYPE_NAME}<T> {
      return ref.hasValue();
    },
    reload: () => ref.reload(),
  };
}
`;

/**
 * The date helpers `clientImplementation` declares for an operation. The
 * header has no `ContextSpec` to build them with, so
 * `generateHttpResourceClient` returns them as the operation's code.
 */
const getDeclaredDateHelpers = (
  verbOption: GeneratorVerbOptions,
  clientImplementation: string,
  route: string,
): ResourceDateHelperNames => {
  const { deserializer, serializer } = getDateHelperNames(
    verbOption.operationName,
    verbOption.props,
  );
  const declared = (name: string) => {
    const declaration = clientImplementation
      .split('\n')
      .find((line) => line.startsWith(`const ${name} = `));
    return declaration
      ? {
          name,
          takesContentType: declaration.includes(', contentType?: unknown)'),
        }
      : undefined;
  };
  return {
    deserializer: declared(deserializer),
    serializer: declared(serializer),
    jsonDeserializers: new Map(
      getJsonDeserializerGroups(verbOption, route).flatMap(
        ({ name, contentTypes }) => {
          const helper = declared(name);
          return helper
            ? contentTypes.map((contentType) => [contentType, helper] as const)
            : [];
        },
      ),
    ),
  };
};

/**
 * Generates the header section for Angular `httpResource` output.
 *
 * @remarks
 * Resource functions are emitted in the header phase because their final shape
 * depends on the full set of operations in scope, including generated `Accept`
 * helpers and any shared mutation service methods.
 *
 * @returns The generated header, resource helpers, optional mutation service class, and resource result aliases.
 */
export const generateHttpResourceHeader = ({
  title,
  isRequestOptions,
  isMutator,
  isGlobalMutator,
  provideIn,
  output,
  spec,
  verbOptions,
  tag,
  clientImplementation,
}: Parameters<ClientHeaderBuilder>[0]): string => {
  const context = { spec, output };
  // When the output is emitted per-tag (modes: `tags`, `tags-split`) each file
  // must only reference operations that belong to the current tag — otherwise
  // the shared header duplicates helpers across every tag file and pulls in
  // type names the file-local `imports` filter never sees, producing missing
  // schema imports in the generated output.
  const relevantVerbOptions = getRelevantVerbOptionsForTag(verbOptions, tag);

  const retrievals = relevantVerbOptions.filter((verbOption) =>
    isRetrievalVerb(
      verbOption.verb,
      verbOption.operationName,
      getClientOverride(verbOption),
    ),
  );
  // Emit the shared `filterParams` helper only when at least one retrieval
  // with query params has neither a `paramsFilter` nor a `paramsSerializer`,
  // otherwise the helper would be dead code.
  const hasBuiltInFilteredQueryParams = retrievals.some(
    (verbOption) =>
      !!verbOption.queryParams &&
      !verbOption.paramsFilter &&
      !verbOption.paramsSerializer,
  );
  const getRoute = ({ operationName, route }: GeneratorVerbOptions) =>
    routeRegistry.get(operationName, route);
  const headerHelperNames = getHeaderHelperNames(
    relevantVerbOptions,
    getRoute,
    output.override,
  );
  const builtResources = retrievals.map((verbOption) => {
    const route = getRoute(verbOption);
    return buildHttpResourceFunction(
      withExportedHelperMutatorAliases(verbOption, output.override, route),
      route,
      context,
      headerHelperNames,
      getDeclaredDateHelpers(verbOption, clientImplementation, route),
      getHttpResourceErrorAlias(
        verbOption,
        route,
        undefined,
        relevantVerbOptions,
      ),
    );
  });
  const resources = builtResources.map((r) => r.implementation).join('\n');
  const resourceTypes = builtResources.map((r) => r.resourceAlias).join('\n');

  const mutations = relevantVerbOptions.filter((verbOption) =>
    isMutationVerb(
      verbOption.verb,
      verbOption.operationName,
      getClientOverride(verbOption),
    ),
  );
  const acceptHelpers = buildAcceptHelpers(
    [...retrievals, ...mutations],
    output,
  );
  // Mutations need the built-in helper only when at least one mutation lacks
  // its own `paramsFilter`. If the resource section already emits the helper
  // for retrievals, we suppress the mutation-side emission to avoid duplication.
  const hasMutationBuiltInFilteredQueryParams = mutations.some(
    (verbOption) =>
      !!verbOption.queryParams &&
      !verbOption.paramsFilter &&
      (!verbOption.paramsSerializer || !!verbOption.mutator),
  );
  // The single shared helper emitted below is used by both retrievals and
  // mutations, so its object-serialization overload (issue #3705) must be
  // gated across both groups.
  const hasObjectParams = [...retrievals, ...mutations].some(
    hasGatedObjectQueryParamStrategies,
  );
  const filterParamsHelper = hasBuiltInFilteredQueryParams
    ? `\n${qualifyTemplate(
        getAngularFilteredParamsHelperBody({
          hasObjectParams,
          hasArrayDelimiters: [...retrievals, ...mutations].some(
            hasAngularArrayQueryParamDelimiters,
          ),
          useBigInt: output.override.useBigInt,
          name: headerHelperNames.filterParams,
        }),
        context,
      )}\n`
    : '';

  const mutationImplementation = mutations
    .map((verbOption) => {
      const fullRoute = routeRegistry.get(
        verbOption.operationName,
        verbOption.route,
      );
      const generatorOptions: HttpClientGeneratorContext = {
        route: fullRoute,
        context: {
          ...context,
          reservedSchemaNames: verbOption.reservedSchemaNames,
        },
        dateHelpers: getDeclaredDateHelpers(
          verbOption,
          clientImplementation,
          fullRoute,
        ),
        fileHelperNames: {
          filterParams: headerHelperNames.filterParams,
          paramsToObject: headerHelperNames.paramsToObject,
        },
      };

      return generateHttpClientImplementation(
        withExportedHelperMutatorAliases(
          verbOption,
          output.override,
          fullRoute,
        ),
        generatorOptions,
      );
    })
    .join('\n');

  const baseUrlOption = output.override.angular.baseUrl;
  const classImplementation = mutationImplementation
    ? `
${buildServiceClassOpen({
  context,
  title,
  isRequestOptions,
  isMutator,
  isGlobalMutator,
  provideIn,
  hasQueryParams:
    hasMutationBuiltInFilteredQueryParams && !hasBuiltInFilteredQueryParams,
  baseUrlFieldInitializer: baseUrlOption
    ? `private readonly baseUrl = inject(${getBaseUrlTokenName(baseUrlOption.apiId)});`
    : undefined,
  hasObjectParams: mutations.some(hasGatedObjectQueryParamStrategies),
  hasArrayDelimiters: mutations.some(hasAngularArrayQueryParamDelimiters),
  useBigInt: output.override.useBigInt,
  filterParamsName: headerHelperNames.filterParams,
  paramsToObjectName: headerHelperNames.paramsToObject,
  ...getHttpClientObserveOptions(mutations),
  packageJson: output.packageJson,
})}
${mutationImplementation}
};
`
    : '';

  return `${buildHttpResourceOptionsUtilities(isZodSchemaOutput(output), resources, retrievals, headerHelperNames, context)}${filterParamsHelper}${acceptHelpers ? `${acceptHelpers}\n\n` : ''}${resources}${classImplementation}${resourceTypes ? `\n${resourceTypes}\n` : ''}`;
};

/**
 * The header with the shared exports that the `tags-split` barrel needs. Every
 * tag file declares them, so the barrel names each one from a single tag.
 */
export const generateHttpResourceHeaderResult: ClientHeaderBuilder = (
  params,
) => ({
  implementation: generateHttpResourceHeader(params),
  sharedExports: HTTP_RESOURCE_SHARED_EXPORTS,
});

/**
 * Generates the footer for Angular `httpResource` output.
 *
 * The footer appends the `*ClientResult` aliases carried on mutation
 * operations (`GeneratorOperation.types.result`) and the resource-state
 * helper utilities emitted for generated Angular resources.
 *
 * @returns The footer text for the generated Angular resource file.
 */
export const generateHttpResourceFooter: ClientFooterBuilder = ({
  operations,
}) => {
  const clientTypes = getClientResultAliases(operations);
  const utilities = buildResourceStateUtilities();

  return `${clientTypes ? `${clientTypes}\n` : ''}${utilities}`;
};

/**
 * Per-operation builder used during Angular `httpResource` generation.
 *
 * Unlike the `HttpClient` builder, the actual implementation body is emitted in
 * the header phase after all operations are known. This function mainly records
 * the resolved route and returns the imports required by the current operation.
 *
 * @returns An empty implementation plus the imports required by the operation.
 */
export const generateHttpResourceClient: ClientBuilder = (
  verbOptions,
  options,
) => {
  routeRegistry.set(verbOptions.operationName, options.route);
  const baseUrlOption = options.context.output.override.angular.baseUrl;
  // Mutation verbs render through the HttpClient generator (see
  // `generateHttpResourceHeader`), so one that narrows events needs
  // `HttpResponse` as a value. `HttpHeaders` is already a value import in
  // `ANGULAR_HTTP_RESOURCE_DEPENDENCIES`.
  const isMutation = isMutationVerb(
    verbOptions.verb,
    verbOptions.operationName,
    getClientOverride(verbOptions),
  );
  // Mutations render in the header phase, but their ClientResult alias
  // travels on the operation from here — footers emit it from `operations`
  // regardless of builder order.
  const returnType = isMutation
    ? () => buildClientResultAlias(verbOptions, options.context.output)
    : undefined;
  // Only the HttpClient method parses its request body; a retrieval rendered
  // as `httpResource` sends it unchanged.
  const validatedBody = isMutation
    ? getRequestBodySchema(verbOptions, options.context.output)
    : undefined;
  const dateHelpers = isMutation
    ? getDateHelpers(verbOptions, options.context, {
        parsesBody: !!validatedBody,
      })
    : getResourceDateHelpers(verbOptions, options.context, options.route);
  const mutationImports =
    isMutation &&
    narrowsResponseEvents(verbOptions, options.context.output, dateHelpers)
      ? [getAngularHttpResponseImport(true)]
      : [];
  const bodyValidationImports = validatedBody
    ? [
        DEFER_IMPORT,
        ...(composesArraySchema(
          validatedBody.schemaRef,
          getSchemaLibrary(options.context.output),
        ) || verbOptions.body.formatTypeCodecs
          ? [getSchemaNamespaceImport(options.context.output)]
          : []),
      ]
    : [];
  const errorAlias = isMutation
    ? resolveErrorSchemaAlias(options.context)
    : getHttpResourceErrorAlias(verbOptions, options.route, options.context);
  const imports = [
    ...getHttpResourceVerbImports(
      validatedBody
        ? withValueBodyImport(
            verbOptions,
            validatedBody.importNames,
            errorAlias,
          )
        : verbOptions,
      options.context.output,
      dateHelpers.implementation,
      errorAlias,
    ),
    ...bodyValidationImports,
    ...mutationImports,
    // The header calls these, so `generateOperations` doesn't see the calls.
    ...getFormatTypeFunctionImports(
      getCalledFormatTypeFunctions(
        verbOptions,
        isMutation,
        options.context.output.override.formatType,
      ).join('\n'),
      options.context.output.override,
    ),
    ...(baseUrlOption
      ? [
          {
            name: getBaseUrlTokenName(baseUrlOption.apiId),
            values: true,
            importPath: getAngularBaseUrlImportSpecifier(
              options.context.output,
            ),
          },
        ]
      : []),
  ];

  const mutatorOverrides = getExportedHelperMutatorOverrides(
    verbOptions,
    options.context.output.override,
    options.route,
  );
  // The header calls the date helpers declared here, see
  // `getDeclaredDateHelpers`. They are not the operation, so they don't take
  // its doc comment.
  return {
    implementation: dateHelpers.implementation || '\n',
    docComment: '',
    imports,
    returnType,
    ...(Object.keys(mutatorOverrides).length > 0 ? { mutatorOverrides } : {}),
  };
};

const buildHttpResourceFile = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
): { implementation: string; dateHelpers: string } => {
  const retrievals = Object.values(verbOptions).filter((verbOption) =>
    isRetrievalVerb(
      verbOption.verb,
      verbOption.operationName,
      getClientOverride(verbOption),
    ),
  );

  // Emit the shared `filterParams` helper only when at least one retrieval
  // with query params has neither a `paramsFilter` nor a `paramsSerializer`,
  // otherwise the helper would be dead code.
  const hasBuiltInFilteredQueryParams = retrievals.some(
    (verbOption) =>
      !!verbOption.queryParams &&
      !verbOption.paramsFilter &&
      !verbOption.paramsSerializer,
  );
  const hasObjectParams = retrievals.some(hasGatedObjectQueryParamStrategies);

  const getRoute = (verbOption: GeneratorVerbOptions) =>
    getFullRoute(
      verbOption.route,
      getOperationServers(verbOption, context),
      output.baseUrl,
    );
  const headerHelperNames = getHeaderHelperNames(
    retrievals,
    getRoute,
    output.override,
  );
  const filterParamsHelper = hasBuiltInFilteredQueryParams
    ? `\n${qualifyTemplate(
        getAngularFilteredParamsHelperBody({
          hasObjectParams,
          hasArrayDelimiters: retrievals.some(
            hasAngularArrayQueryParamDelimiters,
          ),
          useBigInt: output.override.useBigInt,
          name: headerHelperNames.filterParams,
        }),
        context,
      )}\n`
    : '';
  const builtResources = retrievals.map((verbOption) => {
    const route = getRoute(verbOption);
    const errorAlias = getHttpResourceErrorAlias(verbOption, route, context);
    const dateHelpers = getResourceDateHelpers(verbOption, context, route);
    return {
      ...buildHttpResourceFunction(
        withExportedHelperMutatorAliases(verbOption, output.override, route),
        route,
        context,
        headerHelperNames,
        dateHelpers,
        errorAlias,
      ),
      dateHelpers: dateHelpers.implementation,
    };
  });
  const resources = builtResources.map((r) => r.implementation).join('\n');
  const dateHelpers = builtResources.map((r) => r.dateHelpers).join('');
  const resourceTypes = builtResources.map((r) => r.resourceAlias).join('\n');
  const utilities = buildResourceStateUtilities();

  // The `Accept` helpers are not declared here: the service sibling already
  // exports them, and the resource file imports them (see
  // `buildAcceptHelperImports`).
  return {
    implementation: `${buildHttpResourceOptionsUtilities(isZodSchemaOutput(output), resources, retrievals, headerHelperNames, context)}${filterParamsHelper}${resources}${dateHelpers}\n${resourceTypes ? `${resourceTypes}\n` : ''}${utilities}`,
    dateHelpers,
  };
};

/**
 * Names of the `Accept` helpers the resource file uses but does not declare.
 *
 * @remarks
 * In `both` mode the service sibling (`HttpClient` output) covers every
 * operation of the same scope and already exports one `<Op>Accept` helper per
 * multi-content-type operation. The resource file must not redeclare them:
 * the `tags-split` barrel does `export *` from both siblings, and two
 * declarations of one name make that ambiguous (TS2308). One declaration,
 * one owner — the resource file imports the helper instead.
 *
 * @returns The helper names to import from the service sibling.
 */
const buildAcceptHelperImports = (
  retrievals: readonly GeneratorVerbOptions[],
): GeneratorImport[] =>
  retrievals
    .filter(hasSeveralContentTypes)
    .map((verbOption) => ({ name: getAcceptHelperName(verbOption.typeName) }));

/**
 * Resolves the schema imports of a generated `*.resource.ts` file. Uses core's
 * {@link resolveSchemaImportDependencies} so a resource file and its sibling
 * service file agree on the module that exports each schema.
 */
const buildSchemaImportDependencies = (
  output: NormalizedOutputOptions,
  imports: GeneratorImport[],
  relativeSchemasPath: string,
  schemaTagMap?: Map<string, string>,
  schemaOutputPlan?: SchemaOutputPlan,
): GeneratorDependency[] => {
  // Without a schemas directory, all models come from one module, so
  // per-schema routing does not apply.
  //
  // Imports arrive already tagged: an operation that parses a schema at runtime
  // sets `values: true` (see `getHttpResourceVerbImports`); everything else —
  // params, headers, body, `<Name>Output` aliases — stays type-only even in Zod
  // mode (#3937). `dedupeSchemaImports` merges a type-only entry into its value
  // twin, so the tag wins for the whole binding.
  return output.schemas
    ? resolveSchemaImportDependencies(output, imports, relativeSchemasPath, {
        schemaTagMap,
        schemaOutputPlan,
      })
    : [
        {
          exports: dedupeSchemaImports(imports),
          dependency: relativeSchemasPath,
        },
      ];
};

const getHttpResourceExtraFilePath = (
  output: NormalizedOutputOptions,
  tag?: string,
): string => {
  const { extension, dirname, filename } = getFileInfo(output.target, {
    extension: output.fileExtension,
  });

  switch (output.mode) {
    case OutputMode.TAGS: {
      const normalizedTag = getTagKey(tag);
      return upath.joinSafe(dirname, `${normalizedTag}.resource${extension}`);
    }
    case OutputMode.TAGS_SPLIT: {
      const normalizedTag = getTagKey(tag);
      return upath.joinSafe(
        dirname,
        normalizedTag,
        `${normalizedTag}.resource${extension}`,
      );
    }
    default: {
      return upath.joinSafe(dirname, `${filename}.resource${extension}`);
    }
  }
};

/**
 * Path of the `HttpClient` service file that sits next to the resource file
 * produced by {@link getHttpResourceExtraFilePath}.
 *
 * @remarks
 * Mirrors the core writers: `split` and `tags-split` add a `.service` suffix
 * for the Angular client, `single` and `tags` do not.
 */
const getHttpResourceServiceFilePath = (
  output: NormalizedOutputOptions,
  tag?: string,
): string => {
  const { extension, dirname, filename, path } = getFileInfo(output.target, {
    extension: output.fileExtension,
  });

  switch (output.mode) {
    case OutputMode.TAGS: {
      return upath.joinSafe(dirname, `${getTagKey(tag)}${extension}`);
    }
    case OutputMode.TAGS_SPLIT: {
      const normalizedTag = getTagKey(tag);
      return upath.joinSafe(
        dirname,
        normalizedTag,
        `${normalizedTag}.service${extension}`,
      );
    }
    case OutputMode.SPLIT: {
      return upath.joinSafe(dirname, `${filename}.service${extension}`);
    }
    default: {
      // Single mode writes the target as given, also without `fileExtension`.
      return path;
    }
  }
};

const getHttpResourceSchemasModule = (
  output: NormalizedOutputOptions,
  outputPath: string,
  spec: ContextSpec['spec'],
): string => {
  const contentMapperImportPath = getContentMapperSchemasImportPath(
    output,
    outputPath,
  );
  if (contentMapperImportPath) return contentMapperImportPath;

  // `schemas.importPath` is a package specifier (e.g. `@acme/models`), not a
  // filesystem path, so emit it as it is. This mirrors the split-mode writers.
  const customImportPath = getSchemasImportPath(output.schemas);
  if (customImportPath) {
    return customImportPath;
  }

  const schemasPath =
    typeof output.schemas === 'string' ? output.schemas : output.schemas?.path;

  if (schemasPath) {
    // Mirror the split-mode writers: resolve the import directly to the schemas
    // directory (extension kept) so a dotted name like `*.schemas` is not
    // collapsed to `./.` for the `both`-mode resource files (#3624).
    return upath.getRelativeImportPath(outputPath, schemasPath, true);
  }

  const { dirname, filename, path } = getTargetFileInfo(spec, output);
  if (output.mode === OutputMode.SINGLE) {
    // Single mode writes the models into the service file itself, whose name
    // is the target as given, also without `fileExtension`.
    return (
      upath.getRelativeImportPath(outputPath, path) +
      getImportExtension(nodePath.extname(path), output.tsconfig)
    );
  }
  return upath.getRelativeImportPath(
    outputPath,
    upath.joinSafe(
      dirname,
      `${filename}.schemas${getImportExtension(output.schemaFileExtension, output.tsconfig)}`,
    ),
    true,
  );
};

const buildHttpResourceExtraFile = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  outputPath: string,
  servicePath: string,
  output: NormalizedOutputOptions,
  context: ContextSpec,
  header: string,
  schemaTagMap?: Map<string, string>,
  schemaOutputPlan?: SchemaOutputPlan,
) => {
  const { implementation, dateHelpers } = buildHttpResourceFile(
    verbOptions,
    output,
    context,
  );
  const retrievals = Object.values(verbOptions).filter((verbOption) =>
    isRetrievalVerb(
      verbOption.verb,
      verbOption.operationName,
      getClientOverride(verbOption),
    ),
  );
  const verbImports = [
    ...retrievals.flatMap((verbOption) =>
      getHttpResourceVerbImports(
        verbOption,
        output,
        dateHelpers,
        getHttpResourceErrorAlias(
          verbOption,
          getFullRoute(
            verbOption.route,
            getOperationServers(verbOption, context),
            output.baseUrl,
          ),
          context,
        ),
      ),
    ),
    // `useDatesTransform` calls these.
    ...getFormatTypeFunctionImports(implementation, output.override),
    ...getBaseUrlRuntimeImports(output.baseUrl),
  ];
  // Type-only (no `values`): the helpers appear in parameter annotations
  // only. Extension handling mirrors the base-URL dependency below.
  const acceptHelperImports = buildAcceptHelperImports(retrievals);
  const serviceDependency =
    acceptHelperImports.length > 0
      ? [
          {
            exports: acceptHelperImports,
            dependency: upath.getRelativeImportPath(
              outputPath,
              servicePath,
              output.fileExtension !== '.ts',
            ),
          },
        ]
      : [];

  // Imports that declare an explicit `importPath` (e.g. rxjs's `map`
  // operator, pulled in by `getHttpResourceVerbImports`) come from an
  // external package, not the generated schemas module.
  // `buildSchemaImportDependencies` has no concept of `importPath` and would
  // otherwise bucket every import — including these — under the schemas
  // dependency alongside real model types. Route them through the standard
  // dependency merge instead, which resolves each import from its own path.
  const schemaVerbImports = verbImports.filter((imp) => !imp.importPath);
  // A relative path, such as a `formatType` import's, is written for the
  // target's directory, which a `tags-split` resource file sits below. The
  // mode writers re-resolve it for their files the same way.
  const targetDirname = getFileInfo(output.target).dirname;
  const externalVerbImports = mergeDependencies(
    verbImports
      .filter(
        (imp): imp is GeneratorImport & { importPath: string } =>
          !!imp.importPath,
      )
      .map((imp) => ({
        exports: [imp],
        dependency: imp.importPath.startsWith('.')
          ? upath.getRelativeImportPath(
              outputPath,
              upath.joinSafe(targetDirname, imp.importPath),
              true,
            )
          : imp.importPath,
      })),
  );

  const schemaImports = buildSchemaImportDependencies(
    output,
    schemaVerbImports,
    getHttpResourceSchemasModule(output, outputPath, context.spec),
    schemaTagMap,
    schemaOutputPlan,
  );

  const dependencies = dropUnusedExports(
    getAngularHttpResourceOnlyDependencies(false, false),
    implementation,
  );
  const baseUrlOption = output.override.angular.baseUrl;
  const baseUrlDependency = baseUrlOption
    ? [
        {
          exports: [
            { name: getBaseUrlTokenName(baseUrlOption.apiId), values: true },
          ],
          // Only include a literal extension for non-`.ts` output (mirrors
          // `getHttpResourceRelativeSchemasPath` above): TS5097 forbids a
          // `.ts` import specifier unless `allowImportingTsExtensions` is set.
          dependency: upath.getRelativeImportPath(
            outputPath,
            getAngularBaseUrlFilePath(output),
            output.fileExtension !== '.ts',
          ),
        },
      ]
    : [];
  const importImplementation = generateDependencyImports(
    implementation,
    [
      ...schemaImports,
      ...externalVerbImports,
      ...serviceDependency,
      ...dependencies,
      ...baseUrlDependency,
    ],
    context.projectName,
    !!output.schemas,
    isSyntheticDefaultImportsAllow(output.tsconfig),
  );

  const candidateMutators = Object.values(verbOptions)
    .filter((verbOption) =>
      isRetrievalVerb(
        verbOption.verb,
        verbOption.operationName,
        getClientOverride(verbOption),
      ),
    )
    .flatMap((verbOption) => {
      const route = getFullRoute(
        verbOption.route,
        getOperationServers(verbOption, context),
        output.baseUrl,
      );
      const aliasedVerbOption = withExportedHelperMutatorAliases(
        verbOption,
        output.override,
        route,
      );
      // Only include mutators that are compatible with httpResource (single-arg).
      // HttpClient mutators that require (config, httpClient) are skipped.
      const resourceMutator =
        aliasedVerbOption.mutator && !aliasedVerbOption.mutator.hasSecondArg
          ? aliasedVerbOption.mutator
          : undefined;

      return [
        resourceMutator,
        aliasedVerbOption.formData,
        aliasedVerbOption.formUrlEncoded,
        aliasedVerbOption.mutator
          ? undefined
          : aliasedVerbOption.paramsSerializer,
        aliasedVerbOption.paramsFilter,
      ].filter(
        (value): value is NonNullable<typeof value> => value !== undefined,
      );
    });

  // Only the mutators the file references are imported. A configured
  // `paramsSerializer` or `paramsFilter` is attached to every operation, so a
  // resource file without query params would otherwise import it unused; the
  // same filter covers the resource mutator, `formData` and `formUrlEncoded`.
  const mutators = filterUsedMutators(candidateMutators, implementation);

  const mutatorImports =
    mutators.length > 0
      ? generateMutatorImports({
          mutators,
          oneMore: output.mode === OutputMode.TAGS_SPLIT,
        })
      : '';

  // The sibling file has no generated client header, so it declares the
  // helper its own parse calls need.
  const standardSchemaHelper = getStandardSchemaHelper(implementation);

  return {
    content: `${header}${importImplementation}${mutatorImports}${standardSchemaHelper ? `${standardSchemaHelper}\n` : ''}${implementation}`,
    path: outputPath,
    // Part of the public client surface, so the `tags-split` barrel re-exports
    // it.
    barrelExport: true,
    sharedExports: HTTP_RESOURCE_SHARED_EXPORTS,
  };
};

/**
 * Generates the extra sibling resource files used by Angular `both` mode.
 *
 * @remarks
 * The main generated file keeps the `HttpClient` service class while retrieval
 * resources are emitted into `*.resource.ts` so consumers can opt into both
 * access patterns without mixing the generated surfaces. In tag-based output
 * modes this emits one sibling resource file per generated tag file.
 *
 * @returns One or more extra file descriptors representing generated resource files.
 */
export const generateHttpResourceExtraFiles: ClientExtraFilesBuilder = (
  serviceVerbOptions,
  output,
  context,
  schemaTagMap,
  schemaOutputPlan,
) => {
  const header = getHeader(output.override.header, context.spec.info);
  const verbOptions = Object.fromEntries(
    Object.entries(serviceVerbOptions).map(([operationId, verbOption]) => [
      operationId,
      {
        ...verbOption,
        mutator: verbOption.httpResourceMutator ?? verbOption.mutator,
      },
    ]),
  );

  if (!hasRetrievalOperations(verbOptions)) {
    return Promise.resolve([]);
  }

  if (
    output.mode === OutputMode.TAGS ||
    output.mode === OutputMode.TAGS_SPLIT
  ) {
    const groupedVerbOptions = new Map<
      string,
      Record<string, GeneratorVerbOptions>
    >();

    for (const verbOption of Object.values(verbOptions)) {
      const tag = getPrimaryTag(verbOption);
      const currentGroup = groupedVerbOptions.get(tag) ?? {};
      currentGroup[verbOption.operationId] = verbOption;
      groupedVerbOptions.set(tag, currentGroup);
    }

    return Promise.resolve(
      [...groupedVerbOptions.entries()]
        .filter(([, tagVerbOptions]) => hasRetrievalOperations(tagVerbOptions))
        .map(([tag, tagVerbOptions]) =>
          buildHttpResourceExtraFile(
            tagVerbOptions,
            getHttpResourceExtraFilePath(output, tag),
            getHttpResourceServiceFilePath(output, tag),
            output,
            context,
            header,
            schemaTagMap,
            schemaOutputPlan,
          ),
        ),
    );
  }

  return Promise.resolve([
    buildHttpResourceExtraFile(
      getVerbOptionsRecord(getRelevantVerbOptionsForTag(verbOptions)),
      getHttpResourceExtraFilePath(output),
      getHttpResourceServiceFilePath(output),
      output,
      context,
      header,
      schemaTagMap,
      schemaOutputPlan,
    ),
  ]);
};

export { generateAngularTitle } from './utils';
