import {
  camelPathParamName,
  getBodiesByContentType,
  getBody,
  getOperationId,
  getParameters,
  getParams,
  getProps,
  getQueryParams,
  getResponse,
  renameBody,
  RESERVED_PARAM_NAMES,
} from '../getters';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GeneratorVerbOptions,
  GeneratorVerbsOptions,
  GetterBody,
  GetterParams,
  NormalizedInputOptions,
  NormalizedMutator,
  NormalizedOperationOptions,
  NormalizedOutputOptions,
  NormalizedOverrideOutput,
  OpenApiComponentsObject,
  OpenApiOperationObject,
  OpenApiPathItemObject,
  OpenApiRequestBodyObject,
  OpenApiResponseObject,
  OpenApiResponsesObject,
  Verbs,
} from '../types';
import {
  asyncReduce,
  camel,
  combineMutationInvalidates,
  dynamicImport,
  escapeRegExp,
  getOperationTagKey,
  getUniqueName,
  isFunction,
  isInlineSchema,
  isObject,
  isString,
  isVerb,
  mapTemplateExpressions,
  operationJsDoc,
  mergeDeep,
  sanitize,
  warnOncePerOutput,
} from '../utils';
import { getDateHeaderMembers } from './date-header-params';
import { getDateOnlyQueryParams } from './date-query-params';
import { getQueryParamsFormatTypeEncoding } from './date-transform';
import { getReferencedIdentifiers } from './imports';
import { filteredVerbs } from './input-filters';
import { generateMutator } from './mutator';
import {
  getLockedRequestOptionsUnsupportedReason,
  combineLockedHeaders,
  getGeneratedRequestOptionKeys,
  isFetchBasedHttpClient,
  usesFetchRequestBuilder,
} from './options';
import {
  getSchemaLibrary,
  getStandardSchemaLibrary,
} from './runtime-validation';

export interface GenerateVerbOptionsParams {
  verb: Verbs;
  output: NormalizedOutputOptions;
  operation: OpenApiOperationObject;
  route: string;
  pathRoute: string;
  verbParameters?: OpenApiPathItemObject['parameters'];
  components?: OpenApiComponentsObject;
  context: ContextSpec;
  // Names already taken by another operation of the same output. Colliding
  // names used to be emitted verbatim, which produces uncompilable output
  // (TS2451/TS2300 within a file, TS2308 through a barrel). #2685
  reservedOperationNames?: Set<string>;
  reservedTypeNames?: Set<string>;
  /**
   * Final names by reserved name, for a name that turned out to collide with
   * another operation's generated helpers. Applied after the reservation, so
   * that no other operation gets a different name. #4828
   */
  renamedOperationNames?: ReadonlyMap<string, string>;
  renamedTypeNames?: ReadonlyMap<string, string>;
  /**
   * Results of the `operationName` overrides by verb and path. Passed when the
   * operations can be resolved more than once, since a callback may keep state,
   * such as the names it already returned.
   */
  operationNameResults?: Map<string, string | [string, string]>;
  /**
   * Per-tag method-name reservation sets. Provided only when the output
   * renders one class per tag bucket and methods therefore only need to be
   * unique within their tag (built-in Angular `httpClient` in `tags` /
   * `tags-split` modes). Keyed by the canonical `getOperationTagKey` bucket.
   */
  reservedMethodNamesByTag?: Map<string, Set<string>>;
}

const renameFormIdentifier = (form: string, from: string, to: string) =>
  form.replace(
    new RegExp(`(?<![.\\w$'"\`])${escapeRegExp(from)}(?![\\w$])`, 'g'),
    to,
  );

// A body parameter named like the generated function shadows it inside hooks
// that reference `typeof <operationName>`. One named like an argument the
// clients declare themselves, or like a path parameter, is a duplicate
// identifier (#4855).
const resolveBodyNameShadowing = (
  body: GetterBody,
  operationName: string,
  params: GetterParams,
  bindings?: ReadonlySet<string>,
): GetterBody => {
  if (
    RESERVED_PARAM_NAMES.has(body.implementation) ||
    bindings?.has(body.implementation) ||
    params.some(({ name }) => name === body.implementation)
  ) {
    const takenNames = new Set([
      operationName,
      ...params.map(({ name }) => name),
    ]);
    let implementation = `_${body.implementation}`;
    while (takenNames.has(implementation)) {
      implementation = `_${implementation}`;
    }
    return renameBody(body, implementation);
  }

  if (!body.implementation || body.implementation !== operationName) {
    return body;
  }

  const reservedNames = new Set([
    operationName,
    'params',
    'headers',
    ...params.map(({ name }) => name),
  ]);
  let implementation = camel(`${operationName}-body`);
  let index = 2;
  while (reservedNames.has(implementation)) {
    implementation = camel(`${operationName}-body-${index}`);
    index += 1;
  }

  return renameBody(body, implementation);
};

async function buildVerbOption({
  verb,
  output,
  operation,
  route,
  pathRoute,
  verbParameters = [],
  context,
  body: rawBody,
  operationName,
  methodName,
  reservedMethodNamesByTag,
  typeName,
  operationId,
  override,
  tags,
  deprecated,
  description,
  summary,
}: {
  verb: Verbs;
  output: NormalizedOutputOptions;
  operation: OpenApiOperationObject;
  route: string;
  pathRoute: string;
  verbParameters: OpenApiPathItemObject['parameters'];
  context: ContextSpec;
  body: GetterBody;
  operationName: string;
  methodName?: string;
  reservedMethodNamesByTag?: Map<string, Set<string>>;
  typeName: string;
  operationId: string;
  override: NormalizedOverrideOutput;
  tags: string[];
  deprecated: boolean | undefined;
  description: string | undefined;
  summary: string | undefined;
}): Promise<GeneratorVerbOptions> {
  const response = getResponse({
    responses: operation.responses ?? {},
    operationName: typeName,
    context,
    contentType: override.contentType,
    generatePrimitiveSchemas:
      !override.mutator &&
      getSchemaLibrary(output) !== undefined &&
      (output.client === 'angular'
        ? override.angular.runtimeValidation.enabled
        : output.client === 'angular-query'
          ? override.query.runtimeValidation?.enabled
          : (output.client === 'fetch' ||
              isFetchBasedHttpClient(output.httpClient)) &&
            override.fetch.runtimeValidation.enabled),
    // A date deserializer and the Angular `accept` branches use them. MCP
    // and a Valibot or Effect schema output have no deserializer, and MCP
    // imports all of `response.imports`.
    // A Valibot or Effect schema output has no type for a single
    // representation, so its branches keep the alias type. angular-query only
    // validates with the schema that a representation names.
    resolveRepresentations:
      (output.client === 'angular-query' &&
        !override.mutator &&
        getSchemaLibrary(output) !== undefined &&
        !!override.query.runtimeValidation?.enabled) ||
      (!getStandardSchemaLibrary(output) &&
        (output.client === 'angular' ||
          (!!override.useDatesTransform && output.client !== 'mcp'))),
  });

  const parameters = getParameters({
    parameters: [...verbParameters, ...(operation.parameters ?? [])],
    context,
    operationContext: {
      route: pathRoute,
      verb,
      operationId: operation.operationId,
    },
  });

  const queryParamsTypes = getQueryParams({
    queryParams: parameters.query,
    operationName: typeName,
    context,
  });
  const formatTypeEncoding = getQueryParamsFormatTypeEncoding({
    parameters: parameters.query,
    operationName: typeName,
    context,
  });
  const dateOnlyParams = getDateOnlyQueryParams(parameters.query, context);
  const queryParams = queryParamsTypes && {
    ...queryParamsTypes,
    ...(formatTypeEncoding ? { formatTypeEncoding } : {}),
    ...(dateOnlyParams.length > 0 ? { dateOnlyParams } : {}),
  };

  const headerTypes = output.headers
    ? getQueryParams({
        queryParams: parameters.header,
        operationName: typeName,
        context,
        suffix: 'headers',
      })
    : undefined;
  const dateHeaderMembers = getDateHeaderMembers(
    parameters.header.map(({ parameter }) => parameter),
    context,
  );
  const headers =
    headerTypes && dateHeaderMembers.length > 0
      ? { ...headerTypes, dateHeaderMembers }
      : headerTypes;

  // Reserve only names this operation declares. Renaming a named path
  // parameter also changes the key its callers pass (#5051).
  const bindings = new Set<string>();
  if (
    output.target &&
    isString(output.client) &&
    !['hono', 'zod', 'valibot', 'effect'].includes(output.client)
  ) {
    if (headers) bindings.add('headers');
    // A custom serializer or filter can replace the built-in query encoding.
    const angularFilter =
      queryParams &&
      (output.client === 'angular' ||
        (output.client === 'angular-query' &&
          output.httpClient === 'angular')) &&
      !override.paramsFilter &&
      (!override.paramsSerializer || override.mutator);
    if (angularFilter) bindings.add('filterParams');
    if (
      formatTypeEncoding &&
      ((output.client === 'solid-start' && !override.mutator) ||
        (usesFetchRequestBuilder(output) && !override.paramsSerializer) ||
        angularFilter)
    ) {
      bindings.add('encodedParams');
    }
  }
  const renamedParams = new Map<string, string>();
  if (bindings.size && parameters.path.length) {
    const names = parameters.path.map(({ parameter }) =>
      camelPathParamName(parameter.name),
    );
    const taken = new Set([...names, operationName, rawBody.implementation]);
    // A suffix must not turn a runtime URL expression into a path argument.
    const { baseUrl } = output;
    if (baseUrl && !isString(baseUrl)) {
      const values =
        'runtime' in baseUrl
          ? [baseUrl]
          : Object.values(baseUrl.variables ?? {});
      for (const value of values) {
        if (isString(value)) continue;
        for (const id of getReferencedIdentifiers(value.runtime)) taken.add(id);
      }
    }
    for (const name of names) {
      if (bindings.has(name)) {
        renamedParams.set(name, getUniqueName(name, taken));
      }
    }
  }
  const params = getParams({
    pathRoute,
    pathParams: parameters.path,
    renamedParams,
    includeDescriptions: output.client === 'react-query',
    operationId,
    context,
    output,
  });

  // A body parameter named like the generated method shadows it inside hooks
  // that reference `typeof <operationName>`. The shadow check runs against the
  // class-local method name when one is assigned (Angular tag-scoped classes):
  // that is the identifier the generated method actually declares.
  const body = resolveBodyNameShadowing(
    rawBody,
    methodName ?? operationName,
    params,
    bindings,
  );

  const props = getProps({
    body,
    queryParams,
    params,
    headers,
    operationName: typeName,
    context,
  });

  const mutator = await generateMutator({
    output: output.target,
    name: typeName,
    mutator: override.mutator,
    workspace: context.workspace,
    tsconfig: context.output.tsconfig,
    // `@orval/fetch` calls the mutator as `mutator(url, options)`.
    contractNumberOfParams: usesFetchRequestBuilder(output) ? 2 : undefined,
  });

  if (override.lockedRequestOptions && mutator && !mutator.hasSecondArg) {
    warnOncePerOutput(
      output,
      '`override.lockedRequestOptions` has no effect on a mutator without a second argument. Ignoring.',
    );
    delete override.lockedRequestOptions;
  }

  const formData =
    !override.formData.disabled && body.formData
      ? await generateMutator({
          output: output.target,
          name: typeName,
          mutator: override.formData.mutator,
          workspace: context.workspace,
          tsconfig: context.output.tsconfig,
        })
      : undefined;

  const formUrlEncoded =
    isString(override.formUrlEncoded) || isObject(override.formUrlEncoded)
      ? await generateMutator({
          output: output.target,
          name: typeName,
          mutator: override.formUrlEncoded as NormalizedMutator,
          workspace: context.workspace,
          tsconfig: context.output.tsconfig,
        })
      : undefined;

  const paramsSerializer =
    isString(override.paramsSerializer) || isObject(override.paramsSerializer)
      ? await generateMutator({
          output: output.target,
          name: 'paramsSerializer',
          mutator: override.paramsSerializer as NormalizedMutator,
          workspace: context.workspace,
          tsconfig: context.output.tsconfig,
        })
      : undefined;

  const paramsFilter =
    isString(override.paramsFilter) || isObject(override.paramsFilter)
      ? await generateMutator({
          output: output.target,
          name: 'paramsFilter',
          mutator: override.paramsFilter as NormalizedMutator,
          workspace: context.workspace,
          tsconfig: context.output.tsconfig,
        })
      : undefined;

  const fetchReviver =
    isString(override.fetch.jsonReviver) || isObject(override.fetch.jsonReviver)
      ? await generateMutator({
          output: output.target,
          name: 'fetchReviver',
          mutator: override.fetch.jsonReviver as NormalizedMutator,
          workspace: context.workspace,
          tsconfig: context.output.tsconfig,
        })
      : undefined;
  const doc = operationJsDoc({
    description,
    deprecated,
    summary,
    params: output.override.useNamedParameters ? undefined : params,
  });

  const verbOption: GeneratorVerbOptions = {
    verb,
    tags,
    route: renamedParams.size
      ? mapTemplateExpressions(route, (name) => renamedParams.get(name) ?? name)
      : route,
    pathRoute,
    summary,
    description,
    operationId,
    operationName,
    ...(methodName && methodName !== operationName ? { methodName } : {}),
    typeName,
    response,
    body,
    headers,
    queryParams,
    params,
    props,
    mutator,
    formData,
    formUrlEncoded,
    paramsSerializer,
    paramsFilter,
    fetchReviver,
    override,
    doc,
    deprecated,
    originalOperation: operation,
  };

  const transformer = await dynamicImport(
    override.transformer,
    context.workspace,
  );

  const { success } = response.definition;
  let transformed = transformer ? transformer(verbOption) : verbOption;
  if (transformed.response.definition.success !== success) {
    transformed = {
      ...transformed,
      response: { ...transformed.response, hasCustomDefinition: true },
    };
  }
  if (
    reservedMethodNamesByTag &&
    (!transformed.deprecated ||
      output.override.useDeprecatedOperations !== false)
  ) {
    // Reserve against the writer's final bucket, after both in-place and
    // returned-object transformers have had a chance to change names/tags.
    const candidate =
      transformed.operationName !== operationName
        ? transformed.operationName
        : (transformed.methodName ?? methodName ?? transformed.operationName);
    const tagKey = getOperationTagKey(transformed);
    let names = reservedMethodNamesByTag.get(tagKey);
    if (!names) {
      names = new Set();
      reservedMethodNamesByTag.set(tagKey, names);
    }
    const finalMethodName = getUniqueName(candidate, names);
    names.add(finalMethodName);
    if (finalMethodName !== transformed.operationName) {
      transformed.methodName = finalMethodName;
    } else {
      delete transformed.methodName;
    }

    // A suffix or transformer rename can introduce a new body-name shadow.
    const finalBody = resolveBodyNameShadowing(
      transformed.body,
      finalMethodName,
      transformed.params,
    );
    if (finalBody !== transformed.body) {
      const previousName = transformed.body.implementation;
      transformed.body = finalBody;
      transformed.props = transformed.props.map((prop) =>
        prop.name === previousName
          ? {
              ...prop,
              name: finalBody.implementation,
              definition: renameFormIdentifier(
                prop.definition,
                previousName,
                finalBody.implementation,
              ),
              implementation: renameFormIdentifier(
                prop.implementation,
                previousName,
                finalBody.implementation,
              ),
            }
          : prop,
      );
    }
  }
  return transformed;
}

function getMutatorResponses(
  responses: OpenApiResponsesObject,
  context: ContextSpec,
) {
  const result: Record<string, OpenApiResponseObject> = {};
  for (const status of Object.keys(responses)) {
    if (status.startsWith('x-')) continue;
    const response = responses[status];
    result[status] = isInlineSchema(response)
      ? response
      : resolveRef<OpenApiResponseObject>(response, context).schema;
  }
  return result;
}

export async function generateVerbOptions({
  verb,
  output,
  operation,
  route,
  pathRoute,
  verbParameters = [],
  context,
  reservedOperationNames,
  reservedTypeNames,
  renamedOperationNames,
  renamedTypeNames,
  operationNameResults,
  reservedMethodNamesByTag,
}: GenerateVerbOptionsParams): Promise<GeneratorVerbOptions[]> {
  const {
    requestBody,
    tags: rawTags,
    deprecated: rawDeprecated,
    description: rawDescription,
    summary: rawSummary,
  } = operation;

  const tags = rawTags ?? [];
  const deprecated = rawDeprecated;
  const description = rawDescription;
  const summary = rawSummary;
  const operationId = getOperationId(operation, route, verb);
  const overrideOperation = output.override.operations[operationId];
  let overrideTag: NormalizedOperationOptions = {};
  const tagInvalidates: NormalizedOperationOptions[] = [];
  for (const [tag, options] of Object.entries(output.override.tags)) {
    if (tags.includes(tag) && options) {
      overrideTag = mergeDeep(overrideTag, options);
      tagInvalidates.push(options);
    }
  }

  const override = mergeDeep(
    mergeDeep(output.override, overrideTag),
    overrideOperation ?? {},
  ) as NormalizedOverrideOutput;

  // `mergeDeep` mixes the fields of two mutators, so take the last one whole.
  const httpResourceMutator = [
    output.override,
    ...tagInvalidates,
    overrideOperation,
  ]
    .map((level) => level?.angular?.httpResource?.mutator)
    .filter((mutator) => mutator !== undefined)
    .at(-1);
  if (httpResourceMutator) {
    override.angular = {
      ...override.angular,
      httpResource: {
        ...override.angular.httpResource,
        mutator: httpResourceMutator,
      },
    };
  }

  // ky throws on an error response, so a request only returns the success types.
  if (output.httpClient === 'ky') {
    override.fetch = { ...override.fetch, forceSuccessResponse: true };
  }

  const included =
    !deprecated || output.override.useDeprecatedOperations !== false;
  if (
    override.mutatorForOperation &&
    output.target &&
    (included || override.transformer) &&
    !overrideOperation?.mutator &&
    !overrideTag.mutator
  ) {
    override.mutator =
      override.mutatorForOperation({
        operationId,
        verb,
        path: pathRoute,
        tags,
        responses: getMutatorResponses(operation.responses ?? {}, context),
      }) ?? override.mutator;
  }

  // `mergeDeep` keeps every spelling of a header name. A name with more than one
  // takes the spelling and the whole value of the most specific level.
  if (
    isObject(override.requestOptions) &&
    isObject(override.requestOptions.headers)
  ) {
    const headers = { ...override.requestOptions.headers };
    const mostSpecific = combineLockedHeaders(
      [output.override, ...tagInvalidates, overrideOperation].map((level) =>
        isObject(level?.requestOptions)
          ? level.requestOptions.headers
          : undefined,
      ),
    );
    for (const [name, value] of Object.entries(mostSpecific)) {
      for (const other of Object.keys(headers)) {
        if (other !== name && other.toLowerCase() === name.toLowerCase()) {
          delete headers[other];
          headers[name] = value;
        }
      }
    }
    override.requestOptions = { ...override.requestOptions, headers };
  }

  if (override.lockedRequestOptions?.headers) {
    const { headers: _ignored, ...rest } = override.lockedRequestOptions;
    const headers = combineLockedHeaders(
      [output.override, ...tagInvalidates, overrideOperation].map(
        (level) => level?.lockedRequestOptions?.headers,
      ),
    );
    override.lockedRequestOptions =
      Object.keys(headers).length > 0 ? { ...rest, headers } : rest;
  }

  const lockedBlocker = override.lockedRequestOptions
    ? getLockedRequestOptionsUnsupportedReason(output, override)
    : undefined;
  if (lockedBlocker) {
    // Without request options there is nothing to lock, which needs no warning.
    if (override.requestOptions !== false) {
      warnOncePerOutput(
        output,
        `\`override.lockedRequestOptions\` has no effect: ${lockedBlocker}. Ignoring.`,
      );
    }
    delete override.lockedRequestOptions;
  } else if (override.lockedRequestOptions) {
    // Keys the generated code writes itself cannot be locked.
    const generatedKeys = getGeneratedRequestOptionKeys(output, override);
    const skipped = Object.keys(override.lockedRequestOptions).filter((key) =>
      generatedKeys.includes(key),
    );
    if (skipped.length > 0) {
      warnOncePerOutput(
        output,
        `\`override.lockedRequestOptions\` cannot lock ${skipped.join(', ')}: the generated code sets ${skipped.length > 1 ? 'them' : 'it'} itself. Skipping.`,
      );
    }
    override.lockedRequestOptions = Object.fromEntries(
      Object.entries(override.lockedRequestOptions).filter(
        ([key]) => !generatedKeys.includes(key),
      ),
    );
  }

  // `mergeDeep` lets a function replace an array, so combine the levels here.
  const invalidatesLevels = [
    output.override.query.mutationInvalidates,
    ...tagInvalidates.map(({ query }) => query?.mutationInvalidates),
    overrideOperation?.query?.mutationInvalidates,
  ];
  if (invalidatesLevels.some((level) => isFunction(level))) {
    override.query = {
      ...override.query,
      mutationInvalidates: combineMutationInvalidates(invalidatesLevels),
    };
  }
  // `mergeDeep` concatenates arrays, but the most specific allowlist replaces the others.
  const queryKeyHeaders = [
    output.override.query.queryKeyHeaders,
    ...tagInvalidates.map(({ query }) => query?.queryKeyHeaders),
    overrideOperation?.query?.queryKeyHeaders,
  ].findLast((level) => level !== undefined);
  if (queryKeyHeaders) {
    override.query = { ...override.query, queryKeyHeaders };
  }
  if (overrideOperation?.zod?.schemaExtension !== undefined) {
    override.zod.schemaExtension = overrideOperation.zod.schemaExtension;
  }
  const overrideOperationName =
    overrideOperation?.operationName ?? output.override.operationName;
  let operationName: string;
  let typeName: string;
  if (overrideOperationName) {
    // ponytail: user-provided override is authoritative; sanitize would strip
    // intentional `_` and `$` (regression introduced in #3693, fixed per #3775).
    const resultKey = `${verb} ${pathRoute}`;
    const result =
      operationNameResults?.get(resultKey) ??
      overrideOperationName(operation, route, verb);
    operationNameResults?.set(resultKey, result);
    if (Array.isArray(result)) {
      operationName = result[0];
      typeName = result[1];
    } else {
      operationName = result;
      typeName = operationName;
    }
  } else {
    operationName = sanitize(camel(operationId), { es5keyword: true });
    typeName = operationName;
  }

  // Two operations can resolve to the same name (a `operationName` override
  // returning a constant, or ids that sanitize together). They used to be
  // emitted verbatim, so a file got two `export const update` declarations
  // (TS2451) and a barrel re-exported the same name twice (TS2308). Reserve
  // the first spelling and suffix the rest. The base name is reserved before
  // the `splitByContentType` fan-out so a suffixed base stays consistent
  // across its variants, and each emitted variant name is reserved as well so
  // a later operation cannot reuse it. An operation that
  // `useDeprecatedOperations: false` drops afterwards reserves nothing, so it
  // cannot push a suffix onto an active one. #2685
  const reserve = (
    name: string,
    reservedNames?: Set<string>,
    renamedNames?: ReadonlyMap<string, string>,
  ) => {
    if (!included || !reservedNames) {
      return name;
    }
    const uniqueName = getUniqueName(name, reservedNames);
    reservedNames.add(uniqueName);
    return renamedNames?.get(uniqueName) ?? uniqueName;
  };

  // Class-local method names (see GenerateVerbOptionsParams). The bare,
  // pre-reservation spelling is the class-local candidate: a globally
  // suffixed name (e.g. `getStatus2`) must not leak a phantom "2" into a
  // class whose tag never saw the first `getStatus`.
  const bareOperationName = operationName;
  operationName = reserve(
    bareOperationName,
    reservedOperationNames,
    renamedOperationNames,
  );
  typeName = reserve(typeName, reservedTypeNames, renamedTypeNames);
  const baseMethodName = reservedMethodNamesByTag
    ? bareOperationName
    : undefined;

  const splitByContentType = override.splitByContentType;

  if (splitByContentType && requestBody) {
    const bodies = getBodiesByContentType({
      requestBody,
      operationName: typeName,
      context,
      contentType: override.contentType,
    });

    const results: GeneratorVerbOptions[] = [];
    for (const bodyEntry of bodies) {
      const { contentTypeSuffix, ...body } = bodyEntry;
      const suffixedName = contentTypeSuffix
        ? reserve(
            `${operationName}With${contentTypeSuffix}`,
            reservedOperationNames,
            renamedOperationNames,
          )
        : operationName;
      const suffixedTypeName = contentTypeSuffix
        ? reserve(
            `${typeName}With${contentTypeSuffix}`,
            reservedTypeNames,
            renamedTypeNames,
          )
        : typeName;
      const suffixedMethodName =
        baseMethodName !== undefined && contentTypeSuffix
          ? `${baseMethodName}With${contentTypeSuffix}`
          : baseMethodName;

      const verbOption = await buildVerbOption({
        verb,
        output,
        operation,
        route,
        pathRoute,
        verbParameters,
        context,
        body,
        operationName: suffixedName,
        methodName: suffixedMethodName,
        reservedMethodNamesByTag,
        typeName: suffixedTypeName,
        operationId,
        override,
        tags,
        deprecated,
        description,
        summary,
      });
      results.push(verbOption);
    }
    return results;
  }

  const body = requestBody
    ? getBody({
        requestBody,
        operationName: typeName,
        context,
        contentType: override.contentType,
      })
    : {
        originalSchema: {} as OpenApiRequestBodyObject,
        definition: '',
        implementation: '',
        imports: [],
        schemas: [],
        formData: '',
        formUrlEncoded: '',
        contentType: '',
        isOptional: false,
        isBlob: false,
      };

  const verbOption = await buildVerbOption({
    verb,
    output,
    operation,
    route,
    pathRoute,
    verbParameters,
    context,
    body,
    operationName,
    methodName: baseMethodName,
    reservedMethodNamesByTag,
    typeName,
    operationId,
    override,
    tags,
    deprecated,
    description,
    summary,
  });

  return [verbOption];
}

export interface GenerateVerbsOptionsParams {
  verbs: OpenApiPathItemObject;
  input: NormalizedInputOptions;
  output: NormalizedOutputOptions;
  route: string;
  pathRoute: string;
  context: ContextSpec;
  /** See {@link GenerateVerbOptionsParams.reservedOperationNames}. */
  reservedOperationNames?: Set<string>;
  /** See {@link GenerateVerbOptionsParams.reservedTypeNames}. */
  reservedTypeNames?: Set<string>;
  /** See {@link GenerateVerbOptionsParams.renamedOperationNames}. */
  renamedOperationNames?: ReadonlyMap<string, string>;
  /** See {@link GenerateVerbOptionsParams.renamedOperationNames}. */
  renamedTypeNames?: ReadonlyMap<string, string>;
  /** See {@link GenerateVerbOptionsParams.operationNameResults}. */
  operationNameResults?: Map<string, string | [string, string]>;
  /** See {@link GenerateVerbOptionsParams.reservedMethodNamesByTag}. */
  reservedMethodNamesByTag?: Map<string, Set<string>>;
}

export function generateVerbsOptions({
  verbs,
  input,
  output,
  route,
  pathRoute,
  context,
  reservedOperationNames,
  reservedTypeNames,
  renamedOperationNames,
  renamedTypeNames,
  operationNameResults,
  reservedMethodNamesByTag,
}: GenerateVerbsOptionsParams): Promise<GeneratorVerbsOptions> {
  const additionalOperations = (
    verbs as OpenApiPathItemObject & {
      additionalOperations?: Record<string, unknown>;
    }
  ).additionalOperations;
  if (additionalOperations && typeof additionalOperations === 'object') {
    for (const [method, rawOp] of Object.entries(additionalOperations)) {
      if (!rawOp || typeof rawOp !== 'object') continue;
      const customOp = rawOp as OpenApiOperationObject;
      if (
        input.filters &&
        filteredVerbs(
          { [method]: customOp } as OpenApiPathItemObject,
          input.filters,
        ).length === 0
      ) {
        continue;
      }
      const opSuffix = customOp.operationId ? ` (${customOp.operationId})` : '';
      warnOncePerOutput(
        output,
        `Unsupported OpenAPI feature "additionalOperations" for ${method} ${pathRoute}${opSuffix} — skipped.`,
      );
    }
  }

  return asyncReduce(
    filteredVerbs(verbs, input.filters),
    async (acc, [verb, operation]) => {
      if (isVerb(verb)) {
        const verbOptions = await generateVerbOptions({
          verb,
          output,
          verbParameters: verbs.parameters,
          route,
          pathRoute,
          operation,
          context,
          reservedOperationNames,
          reservedTypeNames,
          renamedOperationNames,
          renamedTypeNames,
          operationNameResults,
          reservedMethodNamesByTag,
        });

        acc.push(...verbOptions);
      }

      return acc;
    },
    [] as GeneratorVerbsOptions,
  );
}
