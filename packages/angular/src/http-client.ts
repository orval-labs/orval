import {
  buildAngularParamsFilterExpression,
  type ClientBuilder,
  type ClientDependenciesBuilder,
  type ClientFooterBuilder,
  type ClientHeaderBuilder,
  type ContextSpec,
  type GeneratorImport,
  type GeneratorOperation,
  type NormalizedOutputOptions,
  emitRequestBodyValidation,
  emitResponseValidation,
  composesArraySchema,
  encodeRouteParameters,
  getSchemaLibrary,
  getUniqueName,
  getSchemaNamespaceImport,
  getStandardSchemaLibrary,
  resolveStandardSchema,
  getArrayResponseSchema,
  getSchemaValueRef,
  generateBodyOptions,
  generateFormDataAndUrlEncodedFunction,
  generateMutatorConfig,
  generateMutatorRequestOptions,
  generateOptions,
  generateVerbImports,
  type GeneratorVerbOptions,
  getAngularHeadersExpression,
  getAngularContentTypeMember,
  getAngularJsonBody,
  getAngularJsonHttpHeadersExpression,
  getAngularJsonParamsExpression,
  getAngularObjectParamStrategies,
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
  omitSuccessImports,
  isTextContentType,
  isObject,
  omitBy,
  GetterPropType,
  jsStringLiteralEscape,
  pascal,
  toObjectString,
  type EnumMember,
  EnumGeneration,
  Verbs,
} from '@orval/core';

import {
  getAngularBaseUrlImportSpecifier,
  getBaseUrlTokenName,
} from './base-url';
import { ANGULAR_HTTP_CLIENT_DEPENDENCIES } from './constants';
import { logger } from './logger';
import { HTTP_CLIENT_BODY_OPTIONS_TEMPLATE } from './types';
import {
  buildAcceptJsonCondition,
  buildAcceptTextCondition,
  getReservedNames,
  buildServiceClassOpen,
  getRelevantVerbOptionsForTag,
  getSchemaOutputTypeRef,
  hasGatedObjectQueryParamStrategies,
  isJsonContentType,
  isPrimitiveType,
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
  context: Pick<ContextSpec, 'output'>;
  /** The `useDatesTransform` helpers the method calls, see `getDateHelpers`. */
  dateHelpers?: DateHelperNames;
}

/** The `useDatesTransform` helpers generated code calls, by name. */
export interface DateHelperNames {
  deserializer?: Pick<GeneratedDateDeserializer, 'name' | 'takesContentType'>;
  serializer?: Pick<GeneratedDateSerializer, 'name'>;
}

const hasSchemaImport = (
  imports: readonly { name: string }[],
  typeName: string | undefined,
): boolean =>
  typeName != undefined && imports.some((imp) => imp.name === typeName);

/**
 * How a single response type is validated, or `undefined` when it cannot be.
 *
 * A value is validatable either as a named schema (`Item` → `Item.parse`) or as
 * an inline array of one (`Item[]` → `zod.array(Item).parse`, #3718). Callers
 * need the declared type and the parse expression to agree, so both come from
 * one lookup rather than two parallel checks.
 */
const resolveValidatableSchema = (
  imports: readonly { name: string }[],
  value: string,
  output: NormalizedOutputOptions,
):
  | { outputTypeRef: string; schemaRef: string; elementNames?: string[] }
  | undefined => {
  if (isPrimitiveType(value)) return undefined;
  if (hasSchemaImport(imports, value)) {
    return {
      outputTypeRef: getSchemaOutputTypeRef(value),
      schemaRef: getSchemaValueRef(value),
    };
  }
  return getArrayResponseSchema(imports, value, getSchemaValueRef, output);
};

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

  return getContentTypeReturnType(contentType, value);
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

  // An inline `type: array` response is `Item[]`, which the exact-name checks
  // below never match; it validates through its element schema (#3718).
  const arraySchema = getArrayResponseSchema(
    response.imports,
    dataType,
    getSchemaValueRef,
    output,
  );
  const shouldValidateResponse =
    override.angular.runtimeValidation.enabled &&
    isZodSchemaOutput(output) &&
    !isPrimitiveType(dataType) &&
    (hasSchemaImport(response.imports, dataType) || !!arraySchema);
  const parsedDataType = shouldValidateResponse
    ? (arraySchema?.outputTypeRef ?? getSchemaOutputTypeRef(dataType))
    : dataType;
  const successTypes = response.types.success;
  if (successTypes.length <= 1) return parsedDataType;

  return (
    [
      ...new Set(
        successTypes.map(({ value, contentType }) =>
          getGeneratedResponseType(
            { response, override },
            output,
            value,
            contentType,
          ),
        ),
      ),
    ].join(' | ') || parsedDataType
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
  const schema = resolveValidatableSchema(body.imports, definition, output);
  if (!schema) return undefined;

  return {
    importNames: schema.elementNames ?? [definition],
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
): DateHelperNames & { implementation: string } => {
  const { operationName, response, body, verb, props, mutator } = verbOptions;
  if (!convertsDates(verbOptions, context.output)) {
    return { implementation: '' };
  }

  const deserializer = generateResponseDateDeserializer({
    operationName,
    response,
    context,
    props,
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
 * shadow the global `Error` (the httpResource path does not go through
 * `generateVerbImports`, which does the same).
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
): GeneratorVerbOptions => ({
  ...verbOptions,
  body: {
    ...verbOptions.body,
    imports: withValueImports(verbOptions.body.imports, (name) =>
      importNames.includes(name),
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
): string => {
  if (!contentType) return value;
  if (isJsonContentType(contentType)) {
    return value;
  }
  if (isTextContentType(contentType)) {
    return 'string';
  }
  return 'Blob';
};

/**
 * Returns the dependency list required by the Angular `HttpClient` generator.
 *
 * These imports are consumed by Orval's generic dependency-import emitter when
 * composing the generated Angular client file.
 *
 * @returns The Angular `HttpClient` dependency descriptors used during import generation.
 */
export const getAngularDependencies: ClientDependenciesBuilder = () => [
  ...ANGULAR_HTTP_CLIENT_DEPENDENCIES,
];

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
  const successTypes = response.types.success;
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
        type.value === 'Blob' &&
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

  // Only these methods use the observe option types. Methods with several
  // response content types take `HttpClientOptions` instead.
  const observeVerbs = verbs.filter(
    (verb) =>
      !verb.mutator &&
      verb.override.requestOptions !== false &&
      getUniqueContentTypes(verb.response).length <= 1,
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

  return buildServiceClassOpen({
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
    useBigInt: output.override.useBigInt,
    hasRequestOptionsQueryParams: relevantVerbs.some(
      (v) => !!v.queryParams && !v.mutator,
    ),
    ...getHttpClientObserveOptions(relevantVerbs),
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
  { route: _route, context, dateHelpers = {} }: HttpClientGeneratorContext,
) => {
  // Class-local spelling for Angular tag-scoped classes; see
  // GeneratorVerbOptions.methodName.
  const operationName = methodName ?? reservedOperationName;
  // Opt-in URL-encoding of path parameters (`urlEncodeParameters`), applied once
  // at the single point the route enters this builder so the mutator config and
  // every inline interpolation below stay consistent. `encodeRouteParameters` is
  // not idempotent — applying it more than once double-encodes — so it must run
  // here exactly once and nowhere downstream.
  let route = encodeRouteParameters(
    _route,
    params,
    context.output.urlEncodeParameters,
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

  const dataType = getSuccessDataType({ response, mutator }, context.output);
  const isPrimitive = isPrimitiveType(dataType);
  const hasSchema = hasSchemaImport(response.imports, dataType);
  // An inline `type: array` response is `Item[]`, which the exact-name checks
  // above never match; it validates through its element schema instead (#3718).
  const arraySchema = getArrayResponseSchema(
    response.imports,
    dataType,
    getSchemaValueRef,
    context.output,
  );
  const isZodOutput = isZodSchemaOutput(context.output);
  const shouldValidateResponse =
    override.angular.runtimeValidation.enabled &&
    isZodOutput &&
    !isPrimitive &&
    (hasSchema || !!arraySchema);
  const parsedDataType = shouldValidateResponse
    ? (arraySchema?.outputTypeRef ?? getSchemaOutputTypeRef(dataType))
    : dataType;
  const schemaValueRef = shouldValidateResponse
    ? (arraySchema?.schemaRef ?? getSchemaValueRef(dataType))
    : dataType;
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

  // A path or body parameter may be named `accept` too.
  const acceptName = getUniqueName(
    'accept',
    getReservedNames(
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
    ),
  );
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
      const hasMutatorTextSuccess = response.types.success.some(
        ({ contentType, value }) =>
          !!contentType &&
          (isTextContentType(contentType) || value === 'string'),
      );
      const hasMutatorBlobSuccess = response.types.success.some(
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
        ? `accept.split(';')[0].trim().toLowerCase().includes('json')`
        : buildAcceptJsonCondition(successContentTypes);
      if (hasMutatorTextSuccess && hasMutatorBlobSuccess) {
        mutatorResponseType = `${acceptJsonCondition} ? 'json' : ${buildAcceptTextCondition(successContentTypes)} ? 'text' : 'blob'`;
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
        ? [`options?: ThirdParameter<typeof ${mutator.name}>`]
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
      ? `.pipe(map((data) => ${deserializer.name}(data as ${dataType}) as TData))`
      : '';

    return ` ${operationName}<TData = ${dataType}>(\n    ${implementationParams}\n    ) {${bodyForm}${paramsEncoding ? `\n      ${paramsEncoding}` : ''}
      return ${mutator.name}<TData>(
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
    'headers',
    acceptName,
    'filteredParams',
    ...(paramsSerializer ? [paramsSerializer.name] : []),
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
  const optionsBase = {
    route,
    body: sentBody,
    angularJsonBody: jsonBody,
    headers,
    queryParams,
    objectQueryParamStrategies: objectParamStrategies,
    response,
    verb,
    requestOptions:
      fixedObserve && isObject(override.requestOptions)
        ? omitBy(override.requestOptions, (_, key) => key === 'observe')
        : override.requestOptions,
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

  const successTypes = response.types.success;
  const uniqueContentTypes = getUniqueContentTypes(response);
  const hasMultipleContentTypes = uniqueContentTypes.length > 1;
  const acceptTypeName = hasMultipleContentTypes
    ? getAcceptHelperName(typeName)
    : undefined;

  const needsObserveBranching = isRequestOptions && !hasMultipleContentTypes;
  const angularParamsRef = queryParams ? 'filteredParams' : undefined;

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
    const filterExpr = buildAngularParamsFilterExpression({
      paramsExpression: isRequestOptions
        ? `{...${operationParams}, ...paramsToObject(options?.params)}`
        : operationParams,
      requiredNullableParamKeys: queryParams.requiredNullableKeys ?? [],
      preserveRequiredNullables: !!paramsSerializer,
      objectParamStrategies,
      paramsFilter,
      // Request-options path uses the shared `filterParams` helper emitted in
      // the file header; the non-request-options path inlines an IIFE.
      useSharedHelper: isRequestOptions,
      useBigInt: override.useBigInt,
    });
    paramsDeclaration = paramsSerializer
      ? `const ${angularParamsRef} = ${paramsSerializer.name}(${filterExpr});\n\n    `
      : `${paramsEncoding ? `${paramsEncoding}\n    ` : ''}const ${angularParamsRef} = ${filterExpr};\n\n    `;
  }

  const optionsInput = {
    ...optionsBase,
    ...(angularParamsRef ? { angularParamsRef } : {}),
  } as const;

  const options = generateOptions(optionsInput);

  const defaultContentType = hasMultipleContentTypes
    ? (successTypes.find(
        ({ contentType }) => !!contentType && isJsonContentType(contentType),
      )?.contentType ?? getDefaultContentType(uniqueContentTypes))
    : (uniqueContentTypes[0] ?? 'application/json');

  const jsonSuccessValues = [
    ...new Set(
      successTypes
        .filter(
          ({ contentType }) => !!contentType && isJsonContentType(contentType),
        )
        .map(({ value }) => value),
    ),
  ];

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
        )
      : undefined;
  const parsedJsonReturnType = jsonSchema?.outputTypeRef ?? jsonReturnType;

  let jsonValidationPipe = shouldValidateResponse
    ? emitResponseValidation({
        schemaRef: schemaValueRef,
        operationName,
        strategy: validationStrategy,
        context: 'rxjs-map',
        standardSchema,
      })
    : '';
  if (hasMultipleContentTypes && !shouldValidateResponse && jsonSchema) {
    jsonValidationPipe = emitResponseValidation({
      schemaRef: jsonSchema.schemaRef,
      operationName,
      strategy: validationStrategy,
      context: 'rxjs-map',
      standardSchema,
    });
  }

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
  const multiReturnMembers = [
    parsedJsonReturnType,
    ...(textSuccessTypes.length > 0 ? ['string'] : []),
    ...(blobSuccessTypes.length > 0 ? ['Blob'] : []),
  ];
  const uniqueMultiReturnMembers = [...new Set(multiReturnMembers)];
  const refinedMultiImplementationReturnType = `Observable<${uniqueMultiReturnMembers.join(' | ')}>`;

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
    dataType !== 'Blob' && dataType !== 'string' && dataType !== 'ArrayBuffer';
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
        const returnType = getGeneratedResponseType(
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
  const isQueryVerb = verb === Verbs.QUERY;
  const httpMethod = isQueryVerb ? 'request' : verb;
  const methodArgument = isQueryVerb ? "'QUERY', " : '';
  const sendsBodyAsOption = isQueryVerb || verb === Verbs.DELETE;

  if (hasMultipleContentTypes) {
    const bodyIdentifier = generateBodyOptions(
      sentBody,
      isFormData,
      isFormUrlEncoded,
    );
    const bodyOption =
      sendsBodyAsOption && bodyIdentifier ? `body: ${bodyIdentifier}` : '';
    const buildOptionsObject = (responseType: string, observe?: Observe) => `{
        ${!fixedObserve || isRequestOptions ? '...options,' : ''}${observe ? `\n        observe: '${observe}',` : ''}
        responseType: '${responseType}',
        ${fixedObserve && (!isRequestOptions || headers) ? 'headers: requestHeaders,' : 'headers,'}
        ${angularParamsRef ? `params: ${angularParamsRef},` : ''}
        ${bodyOption ? `${bodyOption},` : ''}
      }`;
    const buildHttpClientCall = (typeArg: string, optionsObject: string) =>
      getIsBodyVerb(verb) && !sendsBodyAsOption
        ? `this.http.${verb}${typeArg}(\`${route}\`, ${bodyIdentifier ?? 'undefined'}, ${optionsObject})`
        : `this.http.${httpMethod}${typeArg}(${methodArgument}\`${route}\`, ${optionsObject})`;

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

    const jsonSchemaRef = shouldValidateResponse
      ? schemaValueRef
      : jsonSchema?.schemaRef;
    const jsonPipeFor = (observe?: Observe) =>
      observe && observe !== 'body' && jsonSchemaRef
        ? wrappedValidation(jsonSchemaRef, observe)
        : jsonValidationPipe;
    const acceptHeaders = jsonBody
      ? `const headers = ${getAngularJsonHttpHeadersExpression(jsonBody)}.set('Accept', ${acceptName});`
      : `const headers = options?.headers instanceof HttpHeaders
      ? options.headers.set('Accept', ${acceptName})
      : { ...(options?.headers ?? {}), Accept: ${acceptName} };`;
    const declaredHeaders = headers
      ? getAngularHeadersExpression(
          'headers ?? {}',
          headers.requiredNullableKeys,
        )
      : undefined;
    const fixedAcceptHeaders = !isRequestOptions
      ? `const requestHeaders = { ${jsonBody ? `${getAngularContentTypeMember(jsonBody)}, ` : ''}${declaredHeaders ? `...${declaredHeaders}, ` : ''}Accept: ${acceptName} };`
      : declaredHeaders
        ? jsonBody
          ? `const requestHeaders = ${getAngularJsonHttpHeadersExpression(jsonBody, { declaredHeaders })}.set('Accept', ${acceptName});`
          : `const declaredHeaders = ${declaredHeaders};
    const requestHeaders = options?.headers instanceof HttpHeaders
      ? Object.entries(declaredHeaders).reduce((merged, [key, value]) => merged.has(key) ? merged : merged.set(key, value), options.headers).set('Accept', ${acceptName})
      : { ...declaredHeaders, ...(options?.headers ?? {}), Accept: ${acceptName} };`
        : acceptHeaders;
    const acceptDispatch = (
      observe?: Observe,
    ) => `${paramsDeclaration}${fixedObserve ? fixedAcceptHeaders : acceptHeaders}

    if (${buildAcceptJsonCondition(uniqueContentTypes, acceptName)}) {
      return ${buildHttpClientCall(`<${parsedJsonReturnType}>`, buildOptionsObject('json', observe))}${jsonPipeFor(observe)};
    }${
      textSuccessTypes.length > 0
        ? ` else if (${buildAcceptTextCondition(uniqueContentTypes, acceptName)}) {
      return ${buildHttpClientCall('', buildOptionsObject('text', observe))}${fixedObserve ? '' : ' as Observable<string>'};
    }`
        : ''
    }${
      blobSuccessTypes.length > 0
        ? ` else {
      return ${buildHttpClientCall('', buildOptionsObject('blob', observe))}${fixedObserve ? '' : ' as Observable<Blob>'};
    }`
        : `

    return ${buildHttpClientCall(`<${parsedJsonReturnType}>`, buildOptionsObject('json', observe))}${jsonPipeFor(observe)};`
    }`;

    if (observeMode === 'separate') {
      return renderFixedMethods(
        `${allParams}${isRequestOptions ? ', ' : ''}`,
        (
          observe,
        ) => `: Observable<${wrapObserveType(observe, uniqueMultiReturnMembers.join(' | '))}> {${bodyForm}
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
    ${withBodyValidation(acceptDispatch(fixedObserve ? 'body' : undefined))}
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
          (observableDataType === 'Blob' &&
            optionsArgument.includes("responseType: 'blob'")))
      )
        return callExpression + pipes;
      const call = `${callExpression} as Observable<${wrapObserveType(observeKind, observableDataType)}>`;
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
    ? `${paramsDeclaration}if (options?.observe === 'events') {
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
    ${withBodyValidation(observeImplementation)}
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
  { response, override }: Pick<GeneratorVerbOptions, 'response' | 'override'>,
  output: NormalizedOutputOptions,
  { deserializer }: DateHelperNames = {},
): boolean => {
  const { observeMode, runtimeValidation } = override.angular;
  if (observeMode === 'body') return false;

  const dataType = response.definition.success || 'unknown';
  const validate = runtimeValidation.enabled && isZodSchemaOutput(output);
  const validatesResponse =
    validate && !!resolveValidatableSchema(response.imports, dataType, output);
  const successTypes = response.types.success;
  if (getUniqueContentTypes(response).length <= 1) {
    return (
      (observeMode === 'separate' || override.requestOptions !== false) &&
      (!!deserializer || validatesResponse)
    );
  }

  if (observeMode !== 'separate' || !validate) return false;
  const jsonValues = new Set(
    successTypes
      .filter(
        ({ contentType }) => !!contentType && isJsonContentType(contentType),
      )
      .map(({ value }) => value),
  );
  return (
    validatesResponse ||
    (jsonValues.size === 1 &&
      [...jsonValues].some((value) =>
        resolveValidatableSchema(response.imports, value, output),
      ))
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
 * The `@angular/common/http` bindings whose value-or-type status depends on
 * the operation: `HttpHeaders` (multi-content `Accept` dispatch narrows on it
 * in the rendered body) and `HttpResponse` (see `narrowsResponseEvents`).
 */
export const getAngularHttpImports = (
  implementation: string,
  narrowsEvents: boolean,
): GeneratorImport[] => [
  angularHttpImport(
    { name: 'HttpHeaders' },
    implementation.includes('instanceof HttpHeaders'),
  ),
  getAngularHttpResponseImport(narrowsEvents),
];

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
  const isZodOutput = isZodSchemaOutput(options.context.output);
  const responseType = verbOptions.response.definition.success;
  const isPrimitiveResponse = isPrimitiveType(responseType);
  const shouldUseRuntimeValidation =
    verbOptions.override.angular.runtimeValidation.enabled && isZodOutput;

  const normalizedVerbOptions = (() => {
    if (!shouldUseRuntimeValidation) return verbOptions;

    let result: GeneratorVerbOptions = {
      ...verbOptions,
      response: {
        ...verbOptions.response,
        imports: verbOptions.response.imports.map((imp) => ({
          ...imp,
          values: true,
        })),
      },
    };

    // A validated array response is parsed through its element schema, so it is
    // the element that has to become a value import and contribute the `Output`
    // alias — `Item[]` is not an import name at all (#3718).
    const responseArraySchema = getArrayResponseSchema(
      result.response.imports,
      responseType,
    );
    const schemaImportNames = hasSchemaImport(
      result.response.imports,
      responseType,
    )
      ? [responseType]
      : responseArraySchema?.elementNames;

    if (!isPrimitiveResponse && schemaImportNames !== undefined) {
      result = {
        ...result,
        response: {
          ...result.response,
          imports: [
            ...result.response.imports.map((imp) =>
              schemaImportNames.includes(imp.name)
                ? { ...imp, values: true }
                : imp,
            ),
            ...schemaImportNames.map((name) => ({
              name: getSchemaOutputTypeRef(name),
              zodBaseName: name,
            })),
          ],
        },
      };
    }

    const successTypes = result.response.types.success;
    const uniqueContentTypes = [
      ...new Set(successTypes.map((t) => t.contentType).filter(Boolean)),
    ];
    if (uniqueContentTypes.length > 1) {
      const jsonSchemaNames = [
        ...new Set(
          successTypes
            .filter(
              ({ contentType }) =>
                !!contentType && isJsonContentType(contentType),
            )
            .map(({ value }) => value),
        ),
      ];
      if (jsonSchemaNames.length === 1) {
        const jsonType = jsonSchemaNames[0];
        const jsonIsPrimitive = isPrimitiveType(jsonType);
        // As above: an inline array is imported and aliased by its element.
        const jsonImportNames = hasSchemaImport(
          result.response.imports,
          jsonType,
        )
          ? [jsonType]
          : getArrayResponseSchema(result.response.imports, jsonType)
              ?.elementNames;
        if (!jsonIsPrimitive && jsonImportNames !== undefined) {
          result = {
            ...result,
            response: {
              ...result.response,
              imports: [
                ...result.response.imports.map((imp) =>
                  jsonImportNames.includes(imp.name)
                    ? { ...imp, values: true }
                    : imp,
                ),
                ...jsonImportNames.map((name) => ({
                  name: getSchemaOutputTypeRef(name),
                  zodBaseName: name,
                })),
              ],
            },
          };
        }
      }
    }

    return result;
  })();

  const validatedBody = getRequestBodySchema(
    verbOptions,
    options.context.output,
  );
  const dateHelpers = getDateHelpers(verbOptions, options.context, {
    parsesBody: !!validatedBody,
  });

  const implementation = generateHttpClientImplementation(
    normalizedVerbOptions,
    { ...options, dateHelpers },
  );
  const { response, mutator } = normalizedVerbOptions;
  const omitsSchemaName =
    !mutator &&
    isStringNextToBodyless(response) &&
    (options.context.output.override.useBrandedTypes ||
      getUniqueContentTypes(response).length > 1);
  const importedVerbOptions = omitsSchemaName
    ? { ...normalizedVerbOptions, response: omitSuccessImports(response) }
    : normalizedVerbOptions;
  const verbImports = generateVerbImports(
    validatedBody
      ? withValueBodyImport(importedVerbOptions, validatedBody.importNames)
      : importedVerbOptions,
  );

  const baseUrl = options.context.output.override.angular.baseUrl;

  const imports = [
    ...verbImports,
    ...getAngularHttpImports(
      implementation,
      narrowsResponseEvents(
        normalizedVerbOptions,
        options.context.output,
        dateHelpers,
      ),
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
      buildClientResultAlias(normalizedVerbOptions, options.context.output) +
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
