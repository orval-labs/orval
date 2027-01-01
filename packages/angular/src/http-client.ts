import {
  buildAngularParamsFilterExpression,
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientFooterBuilder,
  type ClientHeaderBuilder,
  type ContextSpec,
  type GeneratorImport,
  type GeneratorOperation,
  getGlobalTypeNames,
  type GlobalTypeContext,
  type NormalizedOutputOptions,
  emitRequestBodyValidation,
  emitResponseValidation,
  composesArraySchema,
  encodeDateRouteParameters,
  getSchemaLibrary,
  getUniqueName,
  getSchemaNamespaceImport,
  getStandardSchemaLibrary,
  resolveStandardSchema,
  rewriteImportsForResponseValidation,
  getSchemaValueRef,
  resolveErrorSchemaAlias,
  generateFormDataAndUrlEncodedFunction,
  generateMutatorConfig,
  generateMutatorRequestOptions,
  generateOptions,
  generateVerbImports,
  type GeneratorVerbOptions,
  getAngularHeadersExpression,
  getAngularHttpHeadersExpression,
  getAngularJsonBody,
  getAngularJsonParamsExpression,
  getAngularArrayQueryParamDelimiters,
  getAngularObjectParamStrategies,
  hasAngularArrayQueryParamDelimiters,
  getDefaultContentType,
  type GeneratedDateDeserializer,
  type GeneratedDateSerializer,
  generateRequestDateSerializer,
  generateResponseDateDeserializer,
  getEnumImplementation,
  getFormatTypeFunctionImports,
  getIsBodyVerb,
  getQueryParamsEncoding,
  type GetterProp,
  isBinaryResponseType,
  isBodylessResponse,
  isStringNextToBodyless,
  isTextContentType,
  dedupeUnionType,
  isObject,
  omitBy,
  GetterPropType,
  jsStringLiteralEscape,
  pascal,
  stringify,
  toObjectString,
  type EnumMember,
  EnumGeneration,
  Verbs,
  stripComments,
} from '@orval/core';

import {
  getAngularBaseUrlImportSpecifier,
  getBaseUrlTokenName,
} from './base-url';
import { ANGULAR_HTTP_CLIENT_DEPENDENCIES } from './constants';
import { logger } from './logger';
import {
  getHttpClientResponseSchemas,
  getJsonBranchSchemas,
  getJsonSuccessValues,
  aliasAddsType,
  getSuccessTypes,
  resolveValidatableSchema,
  withDefaultSuccess,
} from './response';
import { HTTP_CLIENT_BODY_OPTIONS_TEMPLATE } from './types';
import { dropUnusedExports } from './unused-exports';
import {
  type AngularFileHelperNames,
  buildAcceptJsonCondition,
  buildAcceptTextCondition,
  getAngularFileHelperNames,
  getReservedNames,
  buildServiceClassOpen,
  getRelevantVerbOptionsForTag,
  hasGatedObjectQueryParamStrategies,
  isJsonContentType,
  isZodSchemaOutput,
} from './utils';

/**
 * Narrowed context for `generateHttpClientImplementation`.
 *
 * The implementation only reads `context.output`, so callers don't need
 * to supply a full `ContextSpec` (which also requires `target`, `workspace`,
 * `spec`, etc.).
 *
 * @remarks
 * This keeps the call sites lightweight when `http-resource.ts` delegates
 * mutation generation back to the shared `HttpClient` implementation builder.
 */
export interface HttpClientGeneratorContext {
  route: string;
  context: GlobalTypeContext & Pick<ContextSpec, 'reservedSchemaNames'>;
  /** The `useDatesTransform` helpers the method calls, see `getDateHelpers`. */
  dateHelpers?: DateHelperNames;
  /** Collision-free names for file-level helpers (`filterParams`, `paramsToObject`). */
  fileHelperNames?: AngularFileHelperNames;
}

/** The `useDatesTransform` helpers generated code calls, by name. */
export interface DateHelperNames {
  deserializer?: Pick<GeneratedDateDeserializer, 'name' | 'takesContentType'>;
  serializer?: Pick<GeneratedDateSerializer, 'name'>;
}

const NON_READONLY_PATTERN = /^NonReadonly<(.+)>$/;

/**
 * One success response's generated return type: the Zod output type when
 * runtime validation applies to that content type, else the content-type
 * adjusted type.
 */
const getGeneratedResponseType = (
  { response, override }: Pick<GeneratorVerbOptions, 'response' | 'override'>,
  output: ContextSpec['output'],
  value: string,
  contentType: string | undefined,
): string => {
  if (
    override.angular.runtimeValidation.enabled &&
    isZodSchemaOutput(output) &&
    !!contentType &&
    isJsonContentType(contentType)
  ) {
    const resolved = resolveValidatableSchema(response.imports, value, output);
    if (resolved) return resolved.outputTypeRef;
  }

  return getContentTypeReturnType(contentType, value, response.blobTypeName);
};

/**
 * The type referenced by an operation's `*ClientResult` alias: the raw
 * response type (mutators), the Zod-parsed type (single success response) or
 * the deduplicated union across success content types.
 */
const getClientResultType = (
  {
    response,
    mutator,
    override,
  }: Pick<GeneratorVerbOptions, 'response' | 'mutator' | 'override'>,
  output: ContextSpec['output'],
): string => {
  const dataType = response.definition.success || 'unknown';
  if (mutator) return dataType;

  const successTypes = getSuccessTypes(response);
  if (successTypes.length <= 1) {
    const schema =
      override.angular.runtimeValidation.enabled && isZodSchemaOutput(output)
        ? resolveValidatableSchema(response.imports, dataType, output)
        : undefined;
    return schema?.outputTypeRef ?? dataType;
  }

  // Several JSON schemas that no branch parser can tell apart are returned
  // unparsed, so the alias declares their raw types, not schema outputs.
  const unparsedJson =
    getUniqueContentTypes(response).length > 1
      ? getJsonSuccessValues(response).length > 1 &&
        getJsonBranchSchemas(response, override, output).length === 0
      : !resolveValidatableSchema(response.imports, dataType, output);
  return (
    dedupeUnionType(
      successTypes
        .map(({ value, contentType }) =>
          unparsedJson && !!contentType && isJsonContentType(contentType)
            ? getContentTypeReturnType(
                contentType,
                value,
                response.blobTypeName,
              )
            : getGeneratedResponseType(
                { response, override },
                output,
                value,
                contentType,
              ),
        )
        .join(' | '),
    ) || dataType
  );
};

/**
 * The full `*ClientResult` alias declaration for one operation. Returned as
 * `GeneratorClient.returnType` so it travels on the operation
 * (`GeneratorOperation.types.result`) and footers emit it from `operations`
 * — order-independent, no module state (same shape as the axios client).
 */
export const buildClientResultAlias = (
  verbOption: Pick<
    GeneratorVerbOptions,
    'typeName' | 'response' | 'mutator' | 'override'
  >,
  output: ContextSpec['output'],
): string =>
  `export type ${pascal(
    verbOption.typeName,
  )}ClientResult = NonNullable<${getClientResultType(verbOption, output)}>`;

/**
 * The schema a request body is parsed with under
 * `runtimeValidation.requestBodies` (#4145), or `undefined` when the body is
 * sent as-is: the option is off, the output has no Zod schemas, a custom
 * mutator owns the request, the body is not JSON (form data, url-encoded,
 * binary and text bodies are skipped), or `namingConvention.properties`
 * renames a key in the body. The Zod schema of such a body renames keys when
 * it parses, so its output would put the wrong keys on the wire.
 *
 * `importNames` are the schema bindings that have to become value imports.
 */
export const getRequestBodySchema = (
  {
    body,
    mutator,
    override,
  }: Pick<GeneratorVerbOptions, 'body' | 'mutator' | 'override'>,
  output: NormalizedOutputOptions,
  errorAlias = getSchemaValueRef('Error'),
): { importNames: string[]; schemaRef: string } | undefined => {
  const { runtimeValidation } = override.angular;
  if (
    !runtimeValidation.enabled ||
    !runtimeValidation.requestBodies ||
    mutator ||
    body.renamesKeys ||
    !isZodSchemaOutput(output) ||
    !body.implementation ||
    !isJsonContentType(body.contentType)
  ) {
    return undefined;
  }

  const standardLibrary = getStandardSchemaLibrary(output);
  if (standardLibrary && (override.useDates || override.useDatesTransform)) {
    throw new Error(
      `\`runtimeValidation.requestBodies\` cannot be used with \`useDates\` and \`schemas.type: "${standardLibrary}"\`: the parsed body is what gets sent, and the schema turns its date strings into \`Date\`.`,
    );
  }

  // Under `preserveReadonlyRequestBodies: 'strip'` (the default) a body whose
  // spec has readOnly properties is typed `NonReadonly<Pet>`. Zod schemas carry
  // no readonly markers, so that is structurally `Pet` and parses with it.
  const definition =
    NON_READONLY_PATTERN.exec(body.definition)?.[1] ?? body.definition;
  const schema = resolveValidatableSchema(
    body.imports,
    definition,
    output,
    (name: string) => getSchemaValueRef(name, errorAlias),
  );
  if (!schema) return undefined;

  return {
    importNames: schema.importNames,
    schemaRef: schema.schemaRef,
  };
};

/**
 * Whether generated code converts the dates of an operation. A Valibot or
 * Effect schema converts the date strings itself and rejects a `Date`.
 */
export const convertsDates = (
  { override }: Pick<GeneratorVerbOptions, 'override'>,
  output: NormalizedOutputOptions,
): boolean => !!override.useDatesTransform && !getStandardSchemaLibrary(output);

/**
 * The `useDatesTransform` helpers of an operation, and their declarations:
 * `deserialize{Op}Response` for its JSON success body and
 * `serialize{Op}Request` for its JSON request body, each only when there is
 * something to convert. A body parsed under
 * `runtimeValidation.requestBodies` is sent as the schema returns it, and one
 * typed through a mutator's `BodyType` need not have the schema's shape.
 */
export const getDateHelpers = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
  { parsesBody }: { parsesBody: boolean },
): DateHelperNames & {
  implementation: string;
  deserializer?: GeneratedDateDeserializer;
  serializer?: GeneratedDateSerializer;
} => {
  const { operationName, response, body, verb, props, mutator } = verbOptions;
  if (!convertsDates(verbOptions, context.output)) {
    return { implementation: '' };
  }

  const deserializer = generateResponseDateDeserializer({
    operationName,
    response: withDefaultSuccess(response),
    context,
    props,
    // The `accept` dispatch parses the JSON branch as JSON, in any order.
    parsesJsonBranch: true,
  });
  const serializer =
    getIsBodyVerb(verb) && !parsesBody && !mutator?.bodyTypeName
      ? generateRequestDateSerializer({
          operationName,
          body,
          context,
          props,
          // `HttpClient` sends a string body as it is, not as JSON.
          wrapValueBody: true,
        })
      : undefined;

  return {
    deserializer,
    serializer,
    implementation: [deserializer, serializer]
      .filter((helper) => helper !== undefined)
      .map(({ implementation }) => `\n${implementation}`)
      .join(''),
  };
};

/** `rxjs`'s `defer`, which a method that parses its request body returns. */
export const DEFER_IMPORT: GeneratorImport = {
  name: 'defer',
  values: true,
  importPath: 'rxjs',
};

/**
 * Promotes parsed schemas to value imports. A schema named `Error` keeps a
 * type import and gets its value aliased to `errorAlias`, so it does not
 * shadow the global `Error`. Resource response imports use their own alias.
 */
export const withValueImports = (
  imports: readonly GeneratorImport[],
  isParsed: (name: string) => boolean,
  errorAlias = getSchemaValueRef('Error'),
): GeneratorImport[] =>
  imports.flatMap((imp) => {
    if (!isParsed(imp.name)) return [imp];
    if (imp.name !== 'Error') return [{ ...imp, values: true }];
    return [imp, { ...imp, alias: errorAlias, values: true }];
  });

/** Promotes the parsed request-body schema with {@link withValueImports}. */
export const withValueBodyImport = (
  verbOptions: GeneratorVerbOptions,
  importNames: readonly string[],
  errorAlias = getSchemaValueRef('Error'),
): GeneratorVerbOptions => ({
  ...verbOptions,
  body: {
    ...verbOptions.body,
    imports: withValueImports(
      verbOptions.body.imports,
      (name) => importNames.includes(name),
      errorAlias,
    ),
  },
});

/**
 * Partition props into the three buckets used by per-content-type overload
 * rendering: required non-body params, body params, and optional non-body
 * params. The body always sits between the required and optional non-body
 * params so that the per-content-type overloads can insert a required
 * `accept` literal immediately after the body without violating TS1016
 * (required parameter cannot follow an optional one).
 */
const partitionPropsForMultiContent = (
  props: readonly GetterProp[],
): {
  requiredNonBody: GetterProp[];
  body: GetterProp[];
  optionalNonBody: GetterProp[];
} => {
  const requiredNonBody: GetterProp[] = [];
  const body: GetterProp[] = [];
  const optionalNonBody: GetterProp[] = [];
  for (const p of props) {
    if (p.type === GetterPropType.BODY) {
      body.push(p);
    } else if (p.required && p.default === undefined) {
      requiredNonBody.push(p);
    } else {
      optionalNonBody.push(p);
    }
  }
  return { requiredNonBody, body, optionalNonBody };
};

const getContentTypeReturnType = (
  contentType: string | undefined,
  value: string,
  blobTypeName = 'Blob',
): string => {
  if (!contentType) return value;
  if (isJsonContentType(contentType)) {
    return value;
  }
  if (isTextContentType(contentType)) {
    return 'string';
  }
  return blobTypeName;
};

/**
 * Returns the dependency list required by the Angular `HttpClient` generator.
 *
 * These imports are consumed by Orval's generic dependency-import emitter when
 * composing the generated Angular client file.
 *
 * @returns The Angular `HttpClient` dependency descriptors used during import generation.
 */
export const getAngularDependencies: ClientDependenciesBuilder = (
  _hasGlobalMutator,
  _hasParamsSerializerOptions,
  _packageJson,
  _httpClient,
  _hasTagsMutator,
  _override,
  implementation,
) => dropUnusedExports(ANGULAR_HTTP_CLIENT_DEPENDENCIES, implementation);

/**
 * Builds the generated TypeScript helper name used for multi-content-type
 * `Accept` header unions.
 *
 * Example: `listPets` -> `ListPetsAccept`.
 *
 * @returns A PascalCase helper type/const name for the operation's `Accept` values.
 */
export const getAcceptHelperName = (typeName: string) =>
  `${pascal(typeName)}Accept`;

/**
 * Whether a response type is the built-in `Blob`. A binary response component
 * named `Blob` is an alias of it, while a JSON schema of that name is not. Two
 * statuses can give a union of both names.
 */
const isBlobType = (
  value: string,
  {
    blobTypeName = 'Blob',
    isBlob,
  }: Pick<GeneratorVerbOptions['response'], 'blobTypeName' | 'isBlob'>,
) =>
  value
    .split(' | ')
    .every((type) => type === blobTypeName || (isBlob && type === 'Blob'));

/**
 * Collects the distinct successful response content types for a single
 * operation.
 *
 * The Angular generators use this to decide whether they need `Accept`
 * overloads or content-type-specific branching logic.
 *
 * Core records a 204 without `content` as `application/json`. It doesn't count
 * next to a single media type with a text `string` or a binary body. Other
 * operations keep it, because removing their `accept` parameter breaks callers.
 * For the same reason, a 201, 205 or `2XX` without `content` still counts here,
 * while core's `isStringNextToBodyless` covers every bodyless success status.
 *
 * @returns A de-duplicated list of response content types, excluding empty entries.
 */
export const getUniqueContentTypes = (
  response: GeneratorVerbOptions['response'],
) => {
  const successTypes = getSuccessTypes(response);
  const getContentTypes = (types: typeof successTypes) => [
    ...new Set(types.map((t) => t.contentType).filter(Boolean)),
  ];
  const bodies = successTypes.filter(
    (type) => type.key !== '204' || !isBodylessResponse(type),
  );
  const bodyContentTypes = getContentTypes(bodies);
  const hasRawBodies =
    (!response.isBlob && isStringNextToBodyless(response)) ||
    bodies.every(
      (type) =>
        isBlobType(type.value, response) &&
        isBinaryResponseType(type) &&
        !isJsonContentType(type.contentType) &&
        !isTextContentType(type.contentType),
    );

  return bodyContentTypes.length === 1 &&
    hasRawBodies &&
    !response.hasUntypedJson
    ? bodyContentTypes
    : getContentTypes(successTypes);
};

/**
 * The type of the success body. A named string next to a bodyless 204 is
 * `string` with branded types, because a brand does not accept the string that
 * `HttpClient` returns. A mutator returns the declared type.
 */
export const getSuccessDataType = (
  {
    response,
    mutator,
  }: Pick<GeneratorVerbOptions, 'response'> &
    Partial<Pick<GeneratorVerbOptions, 'mutator'>>,
  output: ContextSpec['output'],
): string =>
  output.override.useBrandedTypes &&
  !mutator &&
  isStringNextToBodyless(response) &&
  getUniqueContentTypes(response).length === 1
    ? 'string | void'
    : response.definition.success || 'unknown';

const toAcceptHelperKey = (contentType: string): string =>
  contentType
    .replaceAll(/[^A-Za-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .toLowerCase();

const buildAcceptHelper = (
  typeName: string,
  contentTypes: string[],
  output: ContextSpec['output'],
): string => {
  const acceptHelperName = getAcceptHelperName(typeName);

  const enumMembers: EnumMember[] = contentTypes.map((contentType) => ({
    value: contentType,
    name: toAcceptHelperKey(contentType),
  }));

  const implementation = getEnumImplementation(enumMembers, {
    enumNamingConvention: output.override.namingConvention.enum,
    enumGenerationType: EnumGeneration.CONST,
  });

  return `export type ${acceptHelperName} = typeof ${acceptHelperName}[keyof typeof ${acceptHelperName}];
  
export const ${acceptHelperName} = {
${implementation}} as const;`;
};

/**
 * Builds the shared `Accept` helper declarations for all operations in the
 * current Angular generation scope.
 *
 * @remarks
 * Helpers are emitted only for operations with more than one successful
 * response content type.
 *
 * @returns Concatenated type/const declarations or an empty string when no helpers are needed.
 */
export const buildAcceptHelpers = (
  verbOptions: readonly GeneratorVerbOptions[],
  output: ContextSpec['output'],
): string =>
  verbOptions
    .flatMap((verbOption) => {
      const contentTypes = getUniqueContentTypes(verbOption.response);
      if (contentTypes.length <= 1) return [];

      return [buildAcceptHelper(verbOption.typeName, contentTypes, output)];
    })
    .join('\n\n');

const separateObserveMethods = [
  { observe: 'body', suffix: '' },
  { observe: 'events', suffix: 'Event' },
  { observe: 'response', suffix: 'Response' },
] as const;

type Observe = (typeof separateObserveMethods)[number]['observe'];

export const getHttpClientObserveOptions = (
  verbs: readonly GeneratorVerbOptions[],
) => {
  const operationNames = new Set(
    verbs.map((v) => v.methodName ?? v.operationName),
  );
  for (const verb of verbs) {
    if (verb.mutator || verb.override.angular.observeMode !== 'separate')
      continue;
    const name = verb.methodName ?? verb.operationName;
    for (const { suffix } of separateObserveMethods.slice(1)) {
      const generatedName = name + suffix;
      if (operationNames.has(generatedName)) {
        throw new Error(
          `Angular observeMode 'separate' for "${name}" conflicts with the service method "${generatedName}". Use operationName to rename one of the operations.`,
        );
      }
      operationNames.add(generatedName);
    }
  }

  // Mutators take their own options type, even in a mixed service.
  const withOptions = verbs.filter((v) => v.override.requestOptions !== false);
  const clientVerbs = withOptions.filter((v) => !v.mutator);
  // Methods with several response content types take `HttpClientOptions` instead.
  const observeVerbs = clientVerbs.filter(
    (verb) => getUniqueContentTypes(verb.response).length <= 1,
  );
  const hasObserveOverloads = observeVerbs.some(
    ({ override }) =>
      override.angular.observeMode === 'overloads' ||
      (override.angular.observeMode === undefined &&
        override.angular.observeOverloads !== false),
  );
  const hasLegacyObserveOptions = observeVerbs.some(
    ({ override }) =>
      override.angular.observeMode === undefined ||
      override.angular.observeMode === 'overloads',
  );

  return {
    ...(verbs.length > 0 && {
      isRequestOptions: clientVerbs.length > 0,
      hasMutatorOptions: withOptions.some((v) => v.mutator?.hasThirdArg),
    }),
    hasRequestOptionsQueryParams: clientVerbs.some((v) => v.queryParams),
    hasObserveOverloads,
    ...(!verbs.length || hasLegacyObserveOptions
      ? {}
      : {
          observeOptionsTemplate: observeVerbs.length
            ? HTTP_CLIENT_BODY_OPTIONS_TEMPLATE
            : '',
        }),
  };
};

/**
 * Generates the static header section for Angular `HttpClient` output.
 *
 * Depending on the current generation options this may include:
 * - reusable request option helper types
 * - filtered query-param helper utilities
 * - mutator support types
 * - `Accept` helper unions/constants for multi-content-type operations
 * - the `@Injectable()` service class shell
 *
 * @returns A string containing the prelude and service class opening for the generated file.
 */
export const generateAngularHeader: ClientHeaderBuilder = ({
  title,
  isRequestOptions,
  isMutator,
  isGlobalMutator,
  provideIn,
  verbOptions,
  tag,
  output,
  spec,
}) => {
  const relevantVerbs = getRelevantVerbOptionsForTag(verbOptions, tag);
  // Only emit the shared `filterParams` helper when at least one operation in
  // this file will actually call it. If every operation with queryParams has
  // its own `paramsFilter` or `paramsSerializer`, the helper would be dead code.
  const hasBuiltInFilteredQueryParams = relevantVerbs.some(
    // A mutator call still filters the params of a `paramsSerializer` operation.
    (v) =>
      v.queryParams && !v.paramsFilter && (!v.paramsSerializer || v.mutator),
  );
  // The helper only needs the object-serialization overload (issue #3705)
  // when at least one relevant operation actually has a gated strategy to
  // apply — keeping the base helper byte-identical everywhere else.
  const hasObjectParams = relevantVerbs.some(
    hasGatedObjectQueryParamStrategies,
  );
  const acceptHelpers = buildAcceptHelpers(relevantVerbs, output);
  const fileHelperNames = getAngularFileHelperNames(output.override);

  return buildServiceClassOpen({
    context: { spec, output },
    title,
    isRequestOptions,
    isMutator,
    isGlobalMutator,
    provideIn,
    hasQueryParams: hasBuiltInFilteredQueryParams,
    baseUrlFieldInitializer: output.override.angular.baseUrl
      ? `private readonly baseUrl = inject(${getBaseUrlTokenName(output.override.angular.baseUrl.apiId)});`
      : undefined,
    hasObjectParams,
    hasArrayDelimiters: relevantVerbs.some(hasAngularArrayQueryParamDelimiters),
    useBigInt: output.override.useBigInt,
    ...getHttpClientObserveOptions(relevantVerbs),
    filterParamsName: fileHelperNames.filterParams,
    paramsToObjectName: fileHelperNames.paramsToObject,
    acceptHelpers: `${acceptHelpers}\n\n`,
    packageJson: output.packageJson,
  });
};

/**
 * Generates the closing section for Angular `HttpClient` output.
 *
 * @remarks
 * Besides closing the generated service class, this appends the
 * `*ClientResult` aliases carried on the footer's operations
 * (`GeneratorOperation.types.result`).
 *
 * @returns The footer text for the generated Angular client file.
 */
export const generateAngularFooter: ClientFooterBuilder = ({ operations }) => {
  let footer = '};\n\n';

  const returnTypes = getClientResultAliases(operations);
  if (returnTypes) {
    footer += `${returnTypes}\n`;
  }

  return footer;
};

/**
 * Generates the Angular `HttpClient` method implementation for a single
 * OpenAPI operation.
 *
 * This function is responsible for:
 * - method signatures and overloads
 * - observe-mode branching
 * - multi-content-type `Accept` handling
 * - mutator integration
 * - runtime Zod validation hooks for Angular output
 * - registering the operation's `ClientResult` alias for footer emission
 *
 * @remarks
 * This is the central implementation builder shared by the dedicated
 * `httpClient` mode and the mutation side of Angular `both` / `httpResource`
 * generation.
 *
 * @returns The complete TypeScript method declaration and implementation for the operation.
 */
export const generateHttpClientImplementation = (
  {
    headers,
    queryParams,
    operationName: reservedOperationName,
    methodName,
    doc,
    typeName,
    response,
    mutator,
    body,
    props,
    verb,
    override,
    formData,
    formUrlEncoded,
    paramsSerializer,
    paramsFilter,
    params,
  }: GeneratorVerbOptions,
  {
    route: _route,
    context,
    dateHelpers = {},
    fileHelperNames: providedFileHelperNames,
  }: HttpClientGeneratorContext,
) => {
  const fileHelperNames =
    providedFileHelperNames ??
    getAngularFileHelperNames(context.output.override);
  // Class-local spelling for Angular tag-scoped classes; see
  // GeneratorVerbOptions.methodName.
  const operationName = methodName ?? reservedOperationName;
  // Opt-in URL-encoding of path parameters (`urlEncodeParameters`), applied once
  // at the single point the route enters this builder so the mutator config and
  // every inline interpolation below stay consistent. `encodeDateRouteParameters` is
  // not idempotent — applying it more than once double-encodes — so it must run
  // here exactly once and nowhere downstream.
  let route = encodeDateRouteParameters(
    _route,
    params.map((param) =>
      param.localName ? { ...param, name: param.localName } : param,
    ),
    context,
  );
  // MUST run after the urlEncodeParameters/makeRouteSafe step above:
  // wrapRouteParameters (invoked by makeRouteSafe) rewrites every `${...}`
  // segment of the route, so prefixing before it would wrap `this.baseUrl`
  // in `encodeURIComponent(String(...))`.
  if (context.output.override.angular.baseUrl) {
    route = '${this.baseUrl}' + route;
  }

  const isRequestOptions = override.requestOptions !== false;
  const isFormData = !override.formData.disabled;
  const isFormUrlEncoded = override.formUrlEncoded !== false;
  const isExactOptionalPropertyTypes =
    !!context.output.tsconfig?.compilerOptions?.exactOptionalPropertyTypes;
  const bodyForm = generateFormDataAndUrlEncodedFunction({
    formData,
    formUrlEncoded,
    body,
    isFormData,
    isFormUrlEncoded,
  });
  const { deserializer, serializer } = dateHelpers;
  const serializedBody = serializer
    ? { ...body, implementation: `${serializer.name}(${body.implementation})` }
    : body;

  const { array: arrayTypeName, record: recordTypeName } =
    getGlobalTypeNames(context);
  const errorAlias = resolveErrorSchemaAlias(context);
  const toValueRef = (name: string) => getSchemaValueRef(name, errorAlias);
  const dataType = getSuccessDataType({ response, mutator }, context.output);
  const isZodOutput = isZodSchemaOutput(context.output);
  const schema =
    override.angular.runtimeValidation.enabled && isZodOutput
      ? resolveValidatableSchema(
          response.imports,
          dataType,
          context.output,
          toValueRef,
        )
      : undefined;
  const shouldValidateResponse = !!schema;
  const parsedDataType = schema?.outputTypeRef ?? dataType;
  const schemaValueRef = schema?.schemaRef ?? dataType;
  // When Zod runtime validation is enabled the emitted method signature exposes
  // `parsedDataType` (e.g. `PetsOutput`) directly instead of a caller-overridable
  // `TData` generic. Casting `Schema.parse(data)` to `TData` is unsound because
  // `TData` can be widened/narrowed by callers while the runtime value is always
  // `PetsOutput`. We therefore drop the cast on the validation path and let the
  // inferred return type flow naturally.
  const validationStrategy = override.angular.runtimeValidation.strategy;
  const standardSchema = resolveStandardSchema(
    context.output,
    override.angular.runtimeValidation,
  );
  const validationPipe = shouldValidateResponse
    ? emitResponseValidation({
        schemaRef: schemaValueRef,
        operationName,
        strategy: validationStrategy,
        context: 'rxjs-map',
        standardSchema,
      })
    : '';
  const wrappedValidation = (
    schemaRef: string,
    observe: 'events' | 'response',
  ) => {
    const value = observe === 'events' ? 'event' : 'response';
    const body = emitResponseValidation({
      schemaRef,
      operationName,
      strategy: validationStrategy,
      context: 'clone-expression',
      inputExpression: `${value}.body`,
      standardSchema,
    });
    const clone = `${value}.clone({ body: ${body} })`;
    return observe === 'events'
      ? `.pipe(map(event => event instanceof AngularHttpResponse ? ${clone} : event))`
      : `.pipe(map(response => ${clone}))`;
  };
  const responseValidationPipe = shouldValidateResponse
    ? wrappedValidation(schemaValueRef, 'response')
    : '';
  const eventValidationPipe = shouldValidateResponse
    ? wrappedValidation(schemaValueRef, 'events')
    : '';

  // A path or body parameter may have the name of an argument or a variable
  // that the method declares.
  const reservedNames = getReservedNames(
    {
      props,
      params,
      queryParams,
      body,
      mutator,
      formData,
      formUrlEncoded,
      paramsSerializer,
      paramsFilter,
    },
    route,
  );
  const acceptName = getUniqueName('accept', reservedNames);
  const requestHeadersName = getUniqueName('requestHeaders', reservedNames);
  const filteredParamsName = getUniqueName('filteredParams', reservedNames);
  const successContentTypes = getUniqueContentTypes(response);
  const mutatorAcceptTypeName =
    mutator && successContentTypes.length > 1
      ? getAcceptHelperName(typeName)
      : undefined;
  const defaultMutatorAccept = mutatorAcceptTypeName
    ? (successContentTypes.find(isJsonContentType) ??
      getDefaultContentType(successContentTypes))
    : undefined;

  if (mutator) {
    // A `paramsFilter` takes the values as they are.
    const paramsEncoding = paramsFilter
      ? undefined
      : getQueryParamsEncoding(queryParams, 'params');
    let mutatorResponseType: string | undefined;
    if (mutatorAcceptTypeName) {
      const hasMutatorTextSuccess = getSuccessTypes(response).some(
        ({ contentType, value }) =>
          !!contentType &&
          (isTextContentType(contentType) || value === 'string'),
      );
      const hasMutatorBlobSuccess = getSuccessTypes(response).some(
        ({ contentType }) =>
          !!contentType &&
          !isJsonContentType((contentType.split(';')[0] ?? '').trim()) &&
          !isTextContentType(contentType),
      );
      const hasParamJson = successContentTypes.some(
        (ct) =>
          ct.includes(';') &&
          !isJsonContentType((ct.split(';')[0] ?? '').trim()) &&
          ct.toLowerCase().includes('json'),
      );
      const acceptJsonCondition = hasParamJson
        ? `${acceptName}.split(';')[0].trim().toLowerCase().includes('json')`
        : buildAcceptJsonCondition(successContentTypes, acceptName);
      if (hasMutatorTextSuccess && hasMutatorBlobSuccess) {
        mutatorResponseType = `${acceptJsonCondition} ? 'json' : ${buildAcceptTextCondition(successContentTypes, acceptName)} ? 'text' : 'blob'`;
      } else if (hasMutatorTextSuccess) {
        mutatorResponseType = `${acceptJsonCondition} ? 'json' : 'text'`;
      } else if (hasMutatorBlobSuccess) {
        mutatorResponseType = `${acceptJsonCondition} ? 'json' : 'blob'`;
      }
    }
    const mutatorConfig = generateMutatorConfig({
      route,
      body: serializedBody,
      headers,
      queryParams,
      response,
      verb,
      isFormData,
      isFormUrlEncoded,
      hasSignal: false,
      isExactOptionalPropertyTypes,
      isAngular: true,
      paramsFilter,
      accept: mutatorAcceptTypeName ? acceptName : undefined,
      paramsExpression: paramsEncoding ? 'encodedParams' : undefined,
      responseType: mutatorResponseType,
      filterParamsName: fileHelperNames.filterParams,
      arrayTypeName,
    });

    const requestOptions = isRequestOptions
      ? generateMutatorRequestOptions(
          override.requestOptions,
          mutator.hasThirdArg,
        )
      : '';

    const propsImplementation = toObjectString(
      props.map((prop) =>
        mutator.bodyTypeName &&
        body.definition &&
        prop.type === GetterPropType.BODY &&
        prop.implementation.endsWith(`: ${body.definition}`)
          ? {
              ...prop,
              implementation: `${prop.implementation.slice(
                0,
                -body.definition.length,
              )}${mutator.bodyTypeName}<${body.definition}>`,
            }
          : prop,
      ),
      'implementation',
    );

    const extraParams = [
      ...(mutatorAcceptTypeName && defaultMutatorAccept
        ? [
            `${acceptName}: ${mutatorAcceptTypeName} = '${jsStringLiteralEscape(defaultMutatorAccept)}'`,
          ]
        : []),
      ...(isRequestOptions && mutator.hasThirdArg
        ? [
            `options?: ThirdParameter<typeof ${mutator.localAlias ?? mutator.name}>`,
          ]
        : []),
    ];

    const cleanPropsImplementation = propsImplementation.replace(/,\s*$/, '');
    const allParams = [cleanPropsImplementation, ...extraParams].filter(
      Boolean,
    );

    const implementationParams =
      allParams.length > 0 ? `${allParams.join(',\n    ')},` : '';

    // An Angular mutator returns the `Observable` of the body.
    const datesPipe = deserializer
      ? `.pipe(map((data) => ${deserializer.name}(data as ${dataType}${
          deserializer.takesContentType && mutatorAcceptTypeName
            ? `, ${acceptName}`
            : ''
        }) as TData))`
      : '';

    return ` ${operationName}<TData = ${dataType}>(\n    ${implementationParams}\n    ) {${bodyForm}${paramsEncoding ? `\n      ${paramsEncoding}` : ''}
      return ${mutator.localAlias ?? mutator.name}<TData>(
      ${mutatorConfig},
      this.http,
      ${requestOptions})${datesPipe};
    }
  `;
  }

  // Object-typed query param serialization (issue #3705), already gated for
  // `override.angular.queryObjectSerialization`, `paramsFilter`, and
  // `paramsSerializer` — computed once and forwarded verbatim everywhere a
  // filter expression is built below.
  const objectParamStrategies = getAngularObjectParamStrategies({
    queryParams,
    paramsSerializer,
    paramsFilter,
    queryObjectSerialization: override.angular.queryObjectSerialization,
  });

  // With `runtimeValidation.requestBodies`, the body is parsed inside `defer`
  // so a failure errors the returned observable and no request goes out. The
  // parsed value is bound to a new name because redeclaring the parameter's
  // name there would read it in its temporal dead zone. That name must not
  // shadow a parameter, a local the method body declares, or the serializer
  // it calls, or the statements inside `defer` would read the wrong value.
  const validatedBody = getRequestBodySchema(
    { body, mutator, override },
    context.output,
    errorAlias,
  );
  // Report a request-body warning once for the operation.
  if (
    !validatedBody &&
    body.renamesKeys &&
    getRequestBodySchema(
      { body: { ...body, renamesKeys: false }, mutator, override },
      context.output,
    )
  ) {
    logger.warn(
      `${operationName}: the request body is sent unparsed. \`namingConvention.properties\` renames its keys, so the parsed body would not have the keys the server expects.`,
    );
  }
  const takenNames = new Set([
    ...props.map((prop) => prop.name),
    'options',
    requestHeadersName,
    acceptName,
    filteredParamsName,
    ...(paramsSerializer
      ? [paramsSerializer.localAlias ?? paramsSerializer.name]
      : []),
  ]);
  const baseParsedBodyName = `parsed${pascal(body.implementation)}`;
  let parsedBodyName = baseParsedBodyName;
  for (let suffix = 1; takenNames.has(parsedBodyName); suffix++) {
    parsedBodyName = `${baseParsedBodyName}${suffix}`;
  }
  const bodyValue = validatedBody
    ? parsedBodyName
    : serializedBody.implementation;
  const jsonBody = getIsBodyVerb(verb)
    ? getAngularJsonBody({
        body,
        implementation: bodyValue,
        useBigInt: override.useBigInt,
      })
    : undefined;
  const sentBody = {
    ...body,
    implementation: jsonBody?.implementation ?? bodyValue,
  };
  const withBodyValidation = (statements: string) =>
    validatedBody
      ? `return defer(() => {
      const ${parsedBodyName} = ${emitRequestBodyValidation({
        schemaRef: validatedBody.schemaRef,
        operationName,
        strategy: override.angular.runtimeValidation.strategy,
        standardSchema: resolveStandardSchema(
          context.output,
          override.angular.runtimeValidation,
        ),
        inputExpression: body.implementation,
        isOptional: body.isOptional,
        encode: body.formatTypeCodecs,
      })};
    ${statements}
    });`
      : statements;

  const { observeMode } = override.angular;
  const fixedObserve = observeMode === 'separate' || observeMode === 'body';
  const isQueryVerb = verb === Verbs.QUERY;
  const takesBodyOption = isQueryVerb || verb === Verbs.DELETE;
  // A static config cannot supply an HttpContext instance.
  const requestOptions = isObject(override.requestOptions)
    ? omitBy(
        override.requestOptions,
        (_, key) =>
          key === 'context' ||
          (key === 'body' && !takesBodyOption) ||
          (key === 'observe' && fixedObserve),
      )
    : override.requestOptions;
  const optionsBase = {
    route,
    body: sentBody,
    angularJsonBody: jsonBody,
    headers,
    queryParams,
    objectQueryParamStrategies: objectParamStrategies,
    response,
    verb,
    requestOptions,
    isFormData,
    isFormUrlEncoded,
    paramsSerializer,
    paramsSerializerOptions: override.paramsSerializerOptions,
    paramsFilter,
    isAngular: true,
    isExactOptionalPropertyTypes,
    hasSignal: false,
  } as const;

  const propsDefinition = toObjectString(props, 'definition');

  const successTypes = getSuccessTypes(response);
  const blobTypeName = response.blobTypeName ?? 'Blob';
  const uniqueContentTypes = getUniqueContentTypes(response);
  const hasMultipleContentTypes = uniqueContentTypes.length > 1;
  const acceptTypeName = hasMultipleContentTypes
    ? getAcceptHelperName(typeName)
    : undefined;

  const needsObserveBranching = isRequestOptions && !hasMultipleContentTypes;
  const angularParamsRef = queryParams ? filteredParamsName : undefined;

  let paramsDeclaration = '';
  if (angularParamsRef && queryParams) {
    // A `paramsFilter` or `paramsSerializer` takes the values as they are.
    const paramsEncoding =
      paramsFilter || paramsSerializer
        ? undefined
        : getQueryParamsEncoding(queryParams, 'params');
    const operationParams = getAngularJsonParamsExpression({
      paramsExpression: paramsEncoding
        ? 'encodedParams'
        : isRequestOptions
          ? 'params'
          : 'params ?? {}',
      queryParams,
      paramsSerializer,
      paramsFilter,
      queryObjectSerialization: override.angular.queryObjectSerialization,
      useBigInt: override.useBigInt,
    });
    // Multi-content methods explicitly ignore static params when the
    // operation declares query parameters (#5057).
    const staticParams =
      !hasMultipleContentTypes &&
      isObject(requestOptions) &&
      isObject(requestOptions.params)
        ? `...${stringify(requestOptions.params)}, `
        : '';
    const filterExpr = buildAngularParamsFilterExpression({
      paramsExpression: isRequestOptions
        ? `{${staticParams}...${operationParams}, ...${fileHelperNames.paramsToObject}(options?.params)}`
        : operationParams,
      requiredNullableParamKeys: queryParams.requiredNullableKeys ?? [],
      preserveRequiredNullables: !!paramsSerializer,
      objectParamStrategies,
      arrayDelimiters: getAngularArrayQueryParamDelimiters({
        queryParams,
        paramsSerializer,
        paramsFilter,
      }),
      paramsFilter,
      useSharedHelper: true,
      filterParamsName: fileHelperNames.filterParams,
    });
    paramsDeclaration = paramsSerializer
      ? `const ${angularParamsRef} = params ? ${paramsSerializer.localAlias ?? paramsSerializer.name}(${filterExpr} as any) : undefined;

    `
      : `${paramsEncoding ? `${paramsEncoding}\n    ` : ''}const ${angularParamsRef} = ${filterExpr};\n\n    `;
  }

  const optionsInput = {
    ...optionsBase,
    recordTypeName,
    arrayTypeName,
    filterParamsName: fileHelperNames.filterParams,
    ...(angularParamsRef ? { angularParamsRef } : {}),
  } as const;

  const options = generateOptions(optionsInput);

  const defaultContentType = hasMultipleContentTypes
    ? (successTypes.find(
        ({ contentType }) => !!contentType && isJsonContentType(contentType),
      )?.contentType ?? getDefaultContentType(uniqueContentTypes))
    : (uniqueContentTypes[0] ?? 'application/json');

  const jsonSuccessValues = getJsonSuccessValues(response);

  const jsonReturnType =
    jsonSuccessValues.length > 0 ? jsonSuccessValues.join(' | ') : 'unknown';
  // The declared JSON type and the pipe that parses it have to agree, so both
  // resolve through one lookup. Splitting them is what let the multi-content
  // overload declare `ItemOutput[]` while nothing parsed it.
  const jsonSchema =
    jsonSuccessValues.length === 1 &&
    override.angular.runtimeValidation.enabled &&
    isZodOutput
      ? resolveValidatableSchema(
          response.imports,
          jsonSuccessValues[0],
          context.output,
          toValueRef,
        )
      : undefined;
  // Several JSON schemas have no single parser, and the alias union would
  // strip another branch's fields, so the dispatch parses each branch with
  // its own schema and declares that schema's output type (#5053).
  const jsonBranches = hasMultipleContentTypes
    ? getJsonBranchSchemas(response, override, context.output, toValueRef).map(
        (branch) => ({
          ...branch,
          returnType: getGeneratedResponseType(
            { response, override },
            context.output,
            branch.value,
            branch.contentType,
          ),
        }),
      )
    : [];
  // Where no branch parser runs (inline responses under
  // `useDatesTransform`, schemas sharing one media type), the body is
  // returned unparsed, so the declared type is the raw schema type, not
  // the output type whose defaults and transforms never ran (#5053).
  const parsedJsonReturnType =
    jsonSuccessValues.length > 1
      ? jsonBranches.length === 0 && (hasMultipleContentTypes || !schema)
        ? dedupeUnionType(jsonSuccessValues.join(' | '))
        : dedupeUnionType(
            jsonSuccessValues
              .map((value) =>
                getGeneratedResponseType(
                  { response, override },
                  context.output,
                  value,
                  successTypes.find(
                    (type) =>
                      type.value === value &&
                      !!type.contentType &&
                      isJsonContentType(type.contentType),
                  )?.contentType,
                ),
              )
              .join(' | '),
          )
      : (jsonSchema?.outputTypeRef ?? jsonReturnType);

  const jsonSchemaRef = !hasMultipleContentTypes
    ? shouldValidateResponse
      ? schemaValueRef
      : undefined
    : jsonSuccessValues.length === 1
      ? (jsonSchema?.schemaRef ??
        (shouldValidateResponse && !aliasAddsType(response)
          ? schemaValueRef
          : undefined))
      : undefined;
  const jsonValidationPipeFor = (schemaRef: string | undefined) =>
    schemaRef
      ? emitResponseValidation({
          schemaRef,
          operationName,
          strategy: validationStrategy,
          context: 'rxjs-map',
          standardSchema,
        })
      : '';

  const textSuccessTypes = successTypes.filter(
    ({ contentType, value }) =>
      !!contentType && (isTextContentType(contentType) || value === 'string'),
  );
  const blobSuccessTypes = successTypes.filter(
    ({ contentType }) =>
      !!contentType &&
      !isJsonContentType(contentType) &&
      !isTextContentType(contentType),
  );
  // A bodyless sibling is an inline `void` or a referenced response with
  // no content type; either answers with an empty body.
  const hasBodylessSuccess = successTypes.some(
    (type) => isBodylessResponse(type) || !type.contentType,
  );
  const multiReturnMembers = [
    // No JSON branch: `unknown` would swallow the text/Blob members.
    ...(jsonSuccessValues.length > 0 ? [parsedJsonReturnType] : []),
    ...(textSuccessTypes.length > 0 ? ['string'] : []),
    ...(blobSuccessTypes.length > 0 ? [blobTypeName] : []),
    ...(hasBodylessSuccess ? ['void'] : []),
  ];
  const multiReturnType = dedupeUnionType(multiReturnMembers.join(' | '));
  const refinedMultiImplementationReturnType = `Observable<${multiReturnType}>`;

  const observeOptions =
    needsObserveBranching && !fixedObserve
      ? {
          body: generateOptions({ ...optionsInput, angularObserve: 'body' }),
          events: generateOptions({
            ...optionsInput,
            angularObserve: 'events',
          }),
          response: generateOptions({
            ...optionsInput,
            angularObserve: 'response',
          }),
        }
      : undefined;

  const isModelType =
    !isBlobType(dataType, response) &&
    dataType !== 'string' &&
    dataType !== 'ArrayBuffer';
  // When the response goes through a Zod runtime validation pipe the runtime
  // value is fixed to `parsedDataType` (e.g. `PetsOutput`), so we avoid
  // exposing a caller-overridable `<TData>` generic on that path.
  const hasTDataGeneric =
    isModelType && !hasMultipleContentTypes && !shouldValidateResponse;
  const typeParameters = hasTDataGeneric ? `<TData = ${parsedDataType}>` : '';
  const functionName = operationName + typeParameters;

  let contentTypeOverloads = '';
  if (
    hasMultipleContentTypes &&
    isRequestOptions &&
    observeMode !== 'separate'
  ) {
    const {
      requiredNonBody: requiredNonBodyProps,
      body: bodyProps,
      optionalNonBody: optionalNonBodyProps,
    } = partitionPropsForMultiContent(props);
    const requiredNonBodyPart = requiredNonBodyProps
      .map((p) => p.definition)
      .join(',\n    ');
    const bodyPart = bodyProps.map((p) => p.definition).join(',\n    ');
    // Per-content-type overloads have a required `accept` literal after the body.
    // TS1016 forbids required params after optional ones, so optional body params
    // are rendered as positionally required (`name: Type | undefined`) here.
    // The `?` is removed via an identifier-anchored replacement so we only
    // affect the parameter's own optional marker, never a `?:` that may appear
    // elsewhere in the type (e.g. mapped or conditional types).
    const bodyOverloadPart = bodyProps
      .map((p) => {
        const optionalMarker = `${p.name}?:`;
        if (!p.required && p.definition.startsWith(optionalMarker)) {
          const required = `${p.name}:${p.definition.slice(optionalMarker.length)}`;
          return /\bundefined\b/.test(required)
            ? required
            : `${required} | undefined`;
        }
        return p.definition;
      })
      .join(',\n    ');
    const optionalNonBodyPart = optionalNonBodyProps
      .map((p) => p.definition)
      .join(',\n    ');
    const branchOverloads = successTypes
      .filter(({ contentType }) => !!contentType)
      .map(({ contentType, value }) => {
        const returnType =
          jsonSuccessValues.length > 1 &&
          jsonBranches.length === 0 &&
          !!contentType &&
          isJsonContentType(contentType)
            ? getContentTypeReturnType(
                contentType,
                value,
                response.blobTypeName,
              )
            : getGeneratedResponseType(
                { response, override },
                context.output,
                value,
                contentType,
              );
        const overloadParams = [
          requiredNonBodyPart,
          bodyOverloadPart,
          // oxlint-disable-next-line typescript/no-unnecessary-condition
          `${acceptName}: '${jsStringLiteralEscape(contentType ?? '')}'`,
          optionalNonBodyPart,
        ]
          .filter(Boolean)
          .join(',\n    ');

        return `${operationName}(${overloadParams}, options?: HttpClientOptions): Observable<${returnType}>;`;
      })
      .join('\n  ');
    const allParams = [
      requiredNonBodyPart,
      bodyPart,
      `${acceptName}?: ${acceptTypeName ?? 'string'}`,
      optionalNonBodyPart,
    ]
      .filter(Boolean)
      .join(',\n    ');
    contentTypeOverloads = `${branchOverloads}\n  ${operationName}(${allParams}, options?: HttpClientOptions): ${refinedMultiImplementationReturnType};`;
  }

  // `override.angular.observeOverloads: false` keeps only the body signature so
  // generated services stay easy to mock (#4289).
  const bodyOverload = `${functionName}(${propsDefinition} options?: HttpClientBodyOptions): Observable<${hasTDataGeneric ? 'TData' : parsedDataType}>;`;
  const observeOverloads =
    isRequestOptions && !hasMultipleContentTypes
      ? observeMode === 'overloads' ||
        override.angular.observeOverloads !== false
        ? `${bodyOverload}\n ${functionName}(${propsDefinition} options?: HttpClientEventOptions): Observable<HttpEvent<${hasTDataGeneric ? 'TData' : parsedDataType}>>;\n ${functionName}(${propsDefinition} options?: HttpClientResponseOptions): Observable<AngularHttpResponse<${hasTDataGeneric ? 'TData' : parsedDataType}>>;`
        : bodyOverload
      : '';

  const overloads = contentTypeOverloads || observeOverloads;

  const observableDataType = hasTDataGeneric ? 'TData' : parsedDataType;
  // Dates are converted before the validation pipes run, since `zod.date()`
  // rejects the wire string. A validated call is typed as the schema output,
  // which need not overlap the type the deserializer takes.
  const decode =
    deserializer &&
    ((input: string, response?: string) => {
      const contentType =
        deserializer.takesContentType && response
          ? `, ${response}.headers.get('content-type')`
          : '';
      return shouldValidateResponse
        ? `${deserializer.name}(${input} as unknown as ${dataType}${contentType})`
        : `${deserializer.name}(${input} as ${dataType}${contentType}) as ${observableDataType}`;
    });
  const datesPipe = decode ? `.pipe(map(data => ${decode('data')}))` : '';
  const responseDatesPipe = decode
    ? `.pipe(map(response => response.clone({ body: ${decode('response.body', 'response')} })))`
    : '';
  const eventDatesPipe = decode
    ? `.pipe(map(event => event instanceof AngularHttpResponse ? event.clone({ body: ${decode('event.body', 'event')} }) : event))`
    : '';
  const singleImplementationReturnType = isRequestOptions
    ? `Observable<${observableDataType} | HttpEvent<${observableDataType}> | AngularHttpResponse<${observableDataType}>>`
    : `Observable<${observableDataType}>`;

  const wrapObserveType = (observe: Observe, data: string) =>
    observe === 'events'
      ? `HttpEvent<${data}>`
      : observe === 'response'
        ? `AngularHttpResponse<${data}>`
        : data;
  const renderFixedMethods = (
    parameters: string,
    render: (observe: Observe) => string,
    bodyOptions: string,
  ) =>
    (observeMode === 'separate'
      ? separateObserveMethods
      : separateObserveMethods.slice(0, 1)
    )
      .map(({ observe, suffix }) => {
        const optionsType =
          observe === 'body'
            ? bodyOptions
            : `HttpClientOptions & { readonly observe?: '${observe}' }`;
        const optionsParam = isRequestOptions ? `options?: ${optionsType}` : '';
        const name = operationName + suffix + typeParameters;
        return `${suffix ? doc : ''} ${name}(${parameters}${optionsParam})${render(observe)}`;
      })
      .join('\n');

  // `HttpClient.query()` exists from Angular 22.3 on; `request()` sends the
  // same request on every version.
  const httpMethod = isQueryVerb ? 'request' : verb;
  const methodArgument = isQueryVerb ? "'QUERY', " : '';

  if (hasMultipleContentTypes) {
    const buildHttpClientCall = (
      typeArg: string,
      responseType: 'json' | 'text' | 'blob',
      observe: Observe,
    ) =>
      `this.http.${httpMethod}${typeArg}(${methodArgument}${generateOptions({
        ...optionsInput,
        angularObserve: observe,
        angularDispatch: { responseType, headersRef: requestHeadersName },
      })})`;

    const {
      requiredNonBody: requiredNonBodyImplProps,
      body: bodyImplProps,
      optionalNonBody: optionalNonBodyImplProps,
    } = partitionPropsForMultiContent(props);
    const requiredNonBodyImplPart = requiredNonBodyImplProps
      .map((p) => p.implementation)
      .join(',\n    ');
    const bodyImplPart = bodyImplProps
      .map((p) => p.implementation)
      .join(',\n    ');
    const optionalNonBodyImplPart = optionalNonBodyImplProps
      .map((p) => p.implementation)
      .join(',\n    ');
    const allParams = [
      requiredNonBodyImplPart,
      bodyImplPart,
      `${acceptName}: ${acceptTypeName ?? 'string'} = '${jsStringLiteralEscape(
        defaultContentType,
      )}'`,
      optionalNonBodyImplPart,
    ]
      .filter(Boolean)
      .join(',\n    ');

    // A bodyless sibling answers with an empty body, which the branch
    // schema would reject; it passes through as the `void` it is typed as.
    const jsonPipeFor = (
      observe: Observe,
      schemaRef: string | undefined = jsonSchemaRef,
    ) => {
      if (!schemaRef) return '';
      if (!hasBodylessSuccess) {
        return observe !== 'body'
          ? wrappedValidation(schemaRef, observe)
          : jsonValidationPipeFor(schemaRef);
      }
      const parse = (input: string) =>
        emitResponseValidation({
          schemaRef,
          operationName,
          strategy: validationStrategy,
          context: 'clone-expression',
          inputExpression: input,
          standardSchema,
        });
      // Where the status is visible, only a bodyless status skips the
      // parse; a JSON `null` on a body-bearing status still goes through
      // its schema. Body observe cannot tell the two apart.
      const bodylessStatus = (value: string) => {
        const conditions = successTypes
          .filter((type) => isBodylessResponse(type) || !type.contentType)
          .map(({ key }) => {
            if (/^\d{3}$/.test(key)) return `${value}.status === ${key}`;
            if (!/^[1-5]XX$/i.test(key)) return undefined;
            // An explicit body-bearing status inside the range still
            // parses, even when its body is null.
            const excluded = [
              ...new Set(
                successTypes
                  .filter(
                    (type) =>
                      /^\d{3}$/.test(type.key) &&
                      type.key[0] === key[0] &&
                      !!type.contentType &&
                      !isBodylessResponse(type),
                  )
                  .map((type) => type.key),
              ),
            ]
              .map((key) => ` && ${value}.status !== ${key}`)
              .join('');
            return `(${value}.status >= ${key[0]}00 && ${value}.status < ${Number(key[0]) + 1}00${excluded})`;
          });
        return conditions.length && conditions.every(Boolean)
          ? `(${conditions.join(' || ')})`
          : undefined;
      };
      const eventStatus = bodylessStatus('event');
      const responseStatus = bodylessStatus('response');
      // The skipped body is still typed as the schema input the date pipe
      // produced, so the result is cast to the declared output union.
      return observe === 'events'
        ? `.pipe(map(event => (event instanceof AngularHttpResponse && !(event.body == null${eventStatus ? ` && ${eventStatus}` : ''}) ? event.clone({ body: ${parse('event.body')} }) : event) as HttpEvent<${parsedJsonReturnType}>))`
        : observe === 'response'
          ? `.pipe(map(response => (response.body == null${responseStatus ? ` && ${responseStatus}` : ''} ? response : response.clone({ body: ${parse('response.body')} })) as AngularHttpResponse<${parsedJsonReturnType}>))`
          : `.pipe(map(data => (data == null ? data : ${parse('data')}) as ${parsedJsonReturnType}))`;
    };
    // The deserializer of a referenced response converts its JSON media
    // types; `accept` tells it which one arrived.
    const jsonDatesPipeFor = (
      observe: Observe,
      parses: boolean = !!jsonSchemaRef,
      branchContentType?: string,
    ) => {
      if (!deserializer) return '';
      const decodeBody = (input: string, response?: string) =>
        `${deserializer.name}(${input} as ${shouldValidateResponse ? 'unknown as ' : ''}${dataType}${
          deserializer.takesContentType
            ? `, ${
                branchContentType
                  ? `'${jsStringLiteralEscape(branchContentType)}'`
                  : response
                    ? `(${response}.headers.get('content-type')?.trim() || ${acceptName})`
                    : acceptName
              }`
            : ''
        })${parses ? '' : ` as ${parsedJsonReturnType}`}`;
      return observe === 'events'
        ? `.pipe(map(event => event instanceof AngularHttpResponse ? event.clone({ body: ${decodeBody('event.body', 'event')} }) : event))`
        : observe === 'response'
          ? `.pipe(map(response => response.clone({ body: ${decodeBody('response.body', 'response')} })))`
          : `.pipe(map(data => ${decodeBody('data')}))`;
    };
    const jsonReturnFor = (
      observe: Observe,
      branch?: (typeof jsonBranches)[number],
    ) =>
      `return ${buildHttpClientCall(
        `<${branch?.returnType ?? parsedJsonReturnType}>`,
        'json',
        observe,
      )}${jsonDatesPipeFor(observe, branch ? !!branch.schema : undefined, branch?.schema ? branch.contentType : undefined)}${jsonPipeFor(observe, branch ? branch.schema?.schemaRef : jsonSchemaRef)};`;
    const requestHeaders = getAngularHttpHeadersExpression({
      recordTypeName,
      arrayTypeName,
      jsonBody,
      declaredHeaders:
        headers &&
        getAngularHeadersExpression(
          'headers ?? {}',
          headers.requiredNullableKeys,
          arrayTypeName,
        ),
      staticHeaders:
        isObject(override.requestOptions) &&
        isObject(override.requestOptions.headers)
          ? stringify(override.requestOptions.headers)
          : undefined,
      hasOptions: isRequestOptions,
    });
    const acceptDispatch = (observe: Observe) => {
      const defaultBranch =
        jsonBranches.find(
          ({ contentType }) => contentType === defaultContentType,
        ) ?? jsonBranches[0];
      // Media type names are case-insensitive and parameters do not change
      // the schema, so branches match on the base type. A cast `accept`
      // that matches no branch falls back to the default branch.
      const branchCondition = (branch: (typeof jsonBranches)[number]) =>
        `(${acceptName}.split(';')[0] ?? '').trim().toLowerCase() === '${jsStringLiteralEscape((branch.contentType.split(';')[0] ?? '').trim().toLowerCase())}'`;
      // When the JSON branches cover every media type, `accept` narrows to
      // `never` after them, so no further check on it can be emitted.
      const branchesCoverAll =
        jsonBranches.length > 0 &&
        uniqueContentTypes.every((contentType) =>
          jsonBranches.some((branch) => branch.contentType === contentType),
        );
      // No JSON success type: a JSON branch would return
      // `Observable<unknown>`, which the declared text/Blob union rejects.
      if (
        jsonSuccessValues.length === 0 &&
        (textSuccessTypes.length > 0 || blobSuccessTypes.length > 0)
      ) {
        const textReturn = `return ${buildHttpClientCall('', 'text', observe)}${fixedObserve ? '' : ' as Observable<string>'};`;
        const blobReturn = `return ${buildHttpClientCall('', 'blob', observe)}${fixedObserve ? '' : ` as Observable<${blobTypeName}>`};`;
        const dispatch =
          textSuccessTypes.length > 0 && blobSuccessTypes.length > 0
            ? `if (${buildAcceptTextCondition(uniqueContentTypes, acceptName)}) {\n      ${textReturn}\n    } else {\n      ${blobReturn}\n    }`
            : textSuccessTypes.length > 0
              ? textReturn
              : blobReturn;
        return `${paramsDeclaration}const ${requestHeadersName} = ${requestHeaders}.set('Accept', ${acceptName});

    ${dispatch}`;
      }
      const jsonDispatch = jsonBranches.length
        ? [
            ...jsonBranches.map(
              (branch) =>
                `if (${branchCondition(branch)}) {\n      ${jsonReturnFor(observe, branch)}\n    }`,
            ),
            ...(branchesCoverAll
              ? []
              : [
                  `if (${buildAcceptJsonCondition(uniqueContentTypes, acceptName)}) {\n      ${jsonReturnFor(observe, defaultBranch)}\n    }`,
                ]),
          ].join(' else ')
        : `if (${buildAcceptJsonCondition(uniqueContentTypes, acceptName)}) {\n      ${jsonReturnFor(observe)}\n    }`;
      return `${paramsDeclaration}const ${requestHeadersName} = ${requestHeaders}.set('Accept', ${acceptName});

    ${jsonDispatch}${
      branchesCoverAll
        ? `\n\n    ${jsonReturnFor(observe, defaultBranch)}`
        : `${
            textSuccessTypes.length > 0
              ? ` else if (${buildAcceptTextCondition(uniqueContentTypes, acceptName)}) {
      return ${buildHttpClientCall('', 'text', observe)}${fixedObserve ? '' : ' as Observable<string>'};
    }`
              : ''
          }${
            blobSuccessTypes.length > 0
              ? ` else {
      return ${buildHttpClientCall('', 'blob', observe)}${fixedObserve ? '' : ` as Observable<${blobTypeName}>`};
    }`
              : `\n\n    ${jsonReturnFor(observe, defaultBranch)}`
          }`
    }`;
    };
    if (observeMode === 'separate') {
      return renderFixedMethods(
        `${allParams}${isRequestOptions ? ', ' : ''}`,
        (
          observe,
        ) => `: Observable<${wrapObserveType(observe, multiReturnType)}> {${bodyForm}
    ${withBodyValidation(acceptDispatch(observe))}
  }`,
        "HttpClientOptions & { readonly observe?: 'body' }",
      );
    }

    return ` ${overloads}
  ${operationName}(
    ${allParams},
    ${isRequestOptions ? 'options?: HttpClientOptions' : ''}
  ): ${refinedMultiImplementationReturnType} {${bodyForm}
    ${withBodyValidation(acceptDispatch('body'))}
  }
`;
  }

  // Angular's HttpClient overloads conflict when both a type generic and an
  // injected `responseType` (e.g. `'blob'` / `'text'`) are present — omit the
  // generic and cast instead. JSON primitives still need `<string>` (etc.) because
  // they use the default JSON overload without a custom `responseType`.
  const hasInjectedResponseType = (optionsArgument: string) =>
    typeof optionsArgument === 'string' &&
    /\bresponseType:\s*['"]/.test(optionsArgument);
  const httpCallExpr = (
    optionsArgument: string,
    observeKind: Observe,
    pipes: string,
  ) => {
    if (hasInjectedResponseType(optionsArgument)) {
      const callExpression = `this.http.${httpMethod}(${methodArgument}${optionsArgument})`;
      if (
        fixedObserve &&
        ((observableDataType === 'string' &&
          optionsArgument.includes("responseType: 'text'")) ||
          (isBlobType(observableDataType, response) &&
            optionsArgument.includes("responseType: 'blob'")))
      )
        return callExpression + pipes;
      // XML that has an object schema arrives as a string, which does not overlap
      // the validated type.
      const cast =
        shouldValidateResponse &&
        observableDataType !== 'string' &&
        optionsArgument.includes("responseType: 'text'")
          ? 'as unknown as'
          : 'as';
      const call = `${callExpression} ${cast} Observable<${wrapObserveType(observeKind, observableDataType)}>`;
      // Parenthesized, the pipes apply to the call rather than to the type.
      return pipes ? `(${call})${pipes}` : call;
    }

    return `this.http.${httpMethod}<${observableDataType}>(${methodArgument}${optionsArgument})${pipes}`;
  };
  if (fixedObserve) {
    const pipes = {
      body: datesPipe + validationPipe,
      events: eventDatesPipe + eventValidationPipe,
      response: responseDatesPipe + responseValidationPipe,
    };
    return renderFixedMethods(
      toObjectString(props, 'implementation'),
      (observe) => {
        const args = generateOptions({
          ...optionsInput,
          angularObserve: observe,
        });
        const statements = `${paramsDeclaration}return ${httpCallExpr(args, observe, pipes[observe])};`;
        return `: Observable<${wrapObserveType(observe, observableDataType)}> {${bodyForm}
    ${withBodyValidation(statements)}
  }`;
      },
      'HttpClientBodyOptions',
    );
  }

  const observeImplementation = isRequestOptions
    ? `if (options?.observe === 'events') {
      return ${httpCallExpr(observeOptions?.events ?? options, 'events', eventDatesPipe + eventValidationPipe)};
    }

    if (options?.observe === 'response') {
      return ${httpCallExpr(observeOptions?.response ?? options, 'response', responseDatesPipe + responseValidationPipe)};
    }

    return ${httpCallExpr(observeOptions?.body ?? options, 'body', datesPipe + validationPipe)};`
    : `return ${httpCallExpr(options, 'body', datesPipe + validationPipe)};`;

  return ` ${overloads}
  ${functionName}(
    ${toObjectString(props, 'implementation')} ${
      isRequestOptions ? `options?: HttpClientObserveOptions` : ''
    }): ${singleImplementationReturnType} {${bodyForm}
    ${withBodyValidation(paramsDeclaration + observeImplementation)}
  }
`;
};

const ANGULAR_HTTP_IMPORT_PATH = '@angular/common/http';

/**
 * Whether the rendered HttpClient method narrows `HttpEvent`s with
 * `instanceof AngularHttpResponse`. Mirrors `generateHttpClientImplementation`:
 * event methods narrow when runtime validation or date conversion needs
 * the final response body.
 * Lets callers decide the `HttpResponse` import without rendering the method,
 * which would also register its `ClientResult` alias ahead of the footer.
 */
export const narrowsResponseEvents = (
  {
    response,
    override,
    mutator,
  }: Pick<GeneratorVerbOptions, 'response' | 'override' | 'mutator'>,
  output: NormalizedOutputOptions,
  { deserializer }: DateHelperNames = {},
): boolean => {
  const { observeMode, runtimeValidation } = override.angular;
  if (observeMode === 'body') return false;

  const dataType = response.definition.success || 'unknown';
  const validate = runtimeValidation.enabled && isZodSchemaOutput(output);
  const validatesResponse =
    validate && !!resolveValidatableSchema(response.imports, dataType, output);
  if (getUniqueContentTypes(response).length <= 1) {
    return (
      (observeMode === 'separate' || override.requestOptions !== false) &&
      (!!deserializer || validatesResponse)
    );
  }

  if (observeMode !== 'separate') return false;
  if (deserializer) return true;
  if (!validate) return false;
  if (!mutator && getJsonBranchSchemas(response, override, output).length) {
    return true;
  }
  const jsonValues = getJsonSuccessValues(response);
  return (
    jsonValues.length === 1 &&
    ((validatesResponse && !aliasAddsType(response)) ||
      !!resolveValidatableSchema(response.imports, jsonValues[0], output))
  );
};

/**
 * An `@angular/common/http` import that is a value only when `isValue`,
 * otherwise type-only. A value import of a binding that is only used as a
 * type fails `consistent-type-imports` in a consumer's lint setup (#3932).
 */
const angularHttpImport = (
  binding: Pick<GeneratorImport, 'name' | 'alias'>,
  isValue: boolean,
): GeneratorImport => ({
  ...binding,
  importPath: ANGULAR_HTTP_IMPORT_PATH,
  ...(isValue ? { values: true } : {}),
});

/** `HttpResponse` (aliased `AngularHttpResponse`), a value only where events are narrowed. */
export const getAngularHttpResponseImport = (
  narrowsEvents: boolean,
): GeneratorImport =>
  angularHttpImport(
    { name: 'HttpResponse', alias: 'AngularHttpResponse' },
    narrowsEvents,
  );

/**
 * The `@angular/common/http` bindings that the operation uses as a value:
 * `HttpHeaders` (the rendered body narrows on it, or builds one for
 * multi-content `Accept` dispatch) and `HttpResponse` (see
 * `narrowsResponseEvents`). `ANGULAR_HTTP_CLIENT_DEPENDENCIES` has the types.
 */
export const getAngularHttpImports = (
  implementation: string,
  narrowsEvents: boolean,
): GeneratorImport[] =>
  [
    angularHttpImport(
      { name: 'HttpHeaders' },
      implementation.includes('HttpHeaders') &&
        /\b(?:instanceof|new) HttpHeaders\b/.test(
          stripComments(implementation, { keepTemplateExpressions: true }),
        ),
    ),
    getAngularHttpResponseImport(narrowsEvents),
  ].filter(({ values }) => values);

/**
 * Orval client builder entry point for Angular `HttpClient` output.
 *
 * It normalizes imports needed for runtime validation, delegates the actual
 * method implementation to `generateHttpClientImplementation`, and returns the
 * generated code plus imports for the current operation.
 *
 * @returns The generated implementation fragment and imports for one operation.
 */
export const generateAngular: ClientBuilder = (verbOptions, options) => {
  const { mutator, operationName } = verbOptions;
  if (mutator?.rejectsSecondArg) {
    throw new Error(
      `${operationName}: the mutator ${mutator.name} from '${mutator.path}' takes one argument, but the HttpClient service calls it with the request config and HttpClient. To change httpResource requests, set it as \`override.angular.httpResource.mutator\`. To send the requests of the service, add an HttpClient parameter to it.`,
    );
  }

  const validatedBody = getRequestBodySchema(
    verbOptions,
    options.context.output,
  );
  const dateHelpers = getDateHelpers(verbOptions, options.context, {
    parsesBody: !!validatedBody,
  });

  const implementation = generateHttpClientImplementation(verbOptions, {
    ...options,
    dateHelpers,
  });
  const { imports: responseImports, parsedSchemas } =
    getHttpClientResponseSchemas(
      verbOptions,
      options.context.output,
      getUniqueContentTypes(verbOptions.response).length > 1,
    );
  const errorAlias = resolveErrorSchemaAlias(options.context);
  const importedVerbOptions = {
    ...verbOptions,
    response: {
      ...verbOptions.response,
      imports: parsedSchemas.length
        ? rewriteImportsForResponseValidation(
            responseImports,
            parsedSchemas.flatMap((schema) => schema.importNames),
          )
        : responseImports,
    },
  };
  const verbImports = generateVerbImports(
    validatedBody
      ? withValueBodyImport(
          importedVerbOptions,
          validatedBody.importNames,
          errorAlias,
        )
      : importedVerbOptions,
    errorAlias,
  );

  const baseUrl = options.context.output.override.angular.baseUrl;

  const imports = [
    ...verbImports,
    ...getAngularHttpImports(
      implementation,
      narrowsResponseEvents(verbOptions, options.context.output, dateHelpers),
    ),
    ...getFormatTypeFunctionImports(
      dateHelpers.implementation,
      options.context.output.override,
    ),
    ...(implementation.includes('.pipe(map(')
      ? [{ name: 'map', values: true, importPath: 'rxjs' }]
      : []),
    ...(validatedBody ? [DEFER_IMPORT] : []),
    // Only a composed array expression and `zod.encode` reference the schema
    // namespace; a named schema calls `Schema.parse` on its own binding.
    // `zod.encode` needs `formatType`, which `schemas.type: 'valibot' | 'effect'` rejects.
    ...(composesArraySchema(
      implementation,
      getSchemaLibrary(options.context.output),
    ) || implementation.includes('zod.encode(')
      ? [getSchemaNamespaceImport(options.context.output)]
      : []),
    ...(baseUrl
      ? [
          {
            name: getBaseUrlTokenName(baseUrl.apiId),
            values: true,
            importPath: getAngularBaseUrlImportSpecifier(
              options.context.output,
            ),
          },
        ]
      : []),
  ];

  return {
    implementation,
    imports,
    // Module-level code can't sit inside the service class, so the date
    // helpers travel to the footer with the `ClientResult` alias.
    returnType: () =>
      buildClientResultAlias(verbOptions, options.context.output) +
      (dateHelpers.implementation && `\n${dateHelpers.implementation}`),
  };
};

/**
 * The `*ClientResult` alias declarations carried on the given operations
 * (`GeneratorOperation.types.result`), newline-joined for footer emission.
 */
export const getClientResultAliases = (
  operations: readonly GeneratorOperation[] | undefined,
): string =>
  (operations ?? [])
    .flatMap((operation) =>
      operation.types?.result ? [operation.types.result()] : [],
    )
    .join('\n');

export { generateAngularTitle } from './utils';
