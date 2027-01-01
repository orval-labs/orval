import {
  asyncReduce,
  buildSchemaTagMap,
  camel,
  conventionName,
  createSchemaOutputPlanForOutput,
  type ContextSpec,
  DATE_STRUCTURAL_SHARING_HELPER_NAME,
  generateVerbImports,
  generateVerbsOptions,
  getBaseUrlRuntimeImports,
  getOperationUrlHelperNames,
  getParameters,
  getQueryParams,
  type GeneratorApiBuilder,
  type GeneratorApiOperations,
  type GeneratorMutator,
  type GeneratorSchema,
  getFullRoute,
  getOperationServers,
  getOperationTagKey,
  getRoute,
  getUniqueName,
  GetterPropType,
  groupBy,
  hasStreamingSuccessResponse,
  STREAMED_QUERY_HELPER_NAME,
  isObject,
  isString,
  createMutationInvalidatesFileFiller,
  createMutationInvalidatesResolver,
  getMutationInvalidatesContext,
  type GeneratorVerbOptions,
  type MutationInvalidatesConfig,
  type MutationInvalidatesContext,
  type MutationInvalidatesOperationKind,
  type NormalizedInputOptions,
  type NormalizedOutputOptions,
  type OpenApiPathItemObject,
  type GeneratorVerbsOptions,
  isInlineSchema,
  OutputClient,
  OutputHttpClient,
  OutputMode,
  resolveRef,
  supportsOperationManifestTypes,
  getUnknownMutationInvalidatesWarnings,
} from '@orval/core';
import { isEventStreamResponse } from '@orval/fetch';

import {
  generateClientFooter,
  generateClientHeader,
  generateClientImports,
  generateClientTitle,
  generateExtraFiles,
  generateOperations,
  getGeneratorClient,
} from './client';
import {
  addUniqueRenames,
  emitsQueryKeyFns,
  getInfiniteNameCollisions,
  resolveQueryKinds,
} from './infinite-names';
import { logger } from './logger';

// API construction only needs Mock when an output actually emits mocks. Keep
// the resolved module for later projects without making it part of startup.
let mockModuleCache: Promise<typeof import('@orval/mock')> | undefined;

const loadMockModule = () => (mockModuleCache ??= import('@orval/mock'));

const MUTATOR_SLOTS = [
  'mutator',
  'formData',
  'formUrlEncoded',
  'paramsSerializer',
  'paramsFilter',
  'fetchReviver',
] as const;

const getMutatorSource = (mutator: GeneratorMutator) =>
  `${mutator.path} ${mutator.default ? 'default' : (mutator.exportName ?? mutator.name)}`;

/**
 * Gives distinct local names to mutators imported from different files (or
 * different exports) when they share a binding name in the same output file.
 * Reuses the `name`/`exportName` convention from `resolveHttpResourceMutators`
 * so every client emits the aliased identifier and `generateMutatorImports`
 * emits `import { orig as alias } from '...'`.
 */
function aliasCollidingMutators(
  verbOptions: GeneratorVerbOptions[],
  output: NormalizedOutputOptions,
): void {
  const isSingleFile =
    output.client === OutputClient.MCP ||
    output.mode === OutputMode.SINGLE ||
    output.mode === OutputMode.SPLIT;
  const files = groupBy(verbOptions, (verbOption) =>
    isSingleFile ? '' : getOperationTagKey(verbOption),
  );

  for (const operations of files.values()) {
    const slots: Array<{
      verbOption: GeneratorVerbOptions;
      slot: (typeof MUTATOR_SLOTS)[number];
      mutator: GeneratorMutator;
      source: string;
      bindingName: string;
    }> = [];
    for (const verbOption of operations) {
      for (const slot of MUTATOR_SLOTS) {
        const mutator = verbOption[slot];
        if (!mutator) continue;
        slots.push({
          verbOption,
          slot,
          mutator,
          source: getMutatorSource(mutator),
          bindingName: mutator.localAlias ?? mutator.name,
        });
      }
    }

    const ownerByBinding = new Map<string, string>();
    const assignedByKey = new Map<string, string>();
    const colliding = new Map<
      string,
      { source: string; bindingName: string }
    >();

    for (const { source, bindingName } of slots) {
      const slotKey = `${source}\0${bindingName}`;
      const owner = ownerByBinding.get(bindingName);
      if (owner === undefined) {
        ownerByBinding.set(bindingName, source);
        assignedByKey.set(slotKey, bindingName);
      } else if (owner === source) {
        assignedByKey.set(slotKey, bindingName);
      } else if (!colliding.has(slotKey)) {
        colliding.set(slotKey, { source, bindingName });
      }
    }

    if (colliding.size === 0) continue;

    // Seed generated operation names only when selecting replacement aliases
    // so non-colliding mutator names stay untouched.
    const aliasTaken = new Set(ownerByBinding.keys());
    for (const operation of operations) {
      if (operation.operationName) aliasTaken.add(operation.operationName);
    }

    for (const [slotKey, { bindingName }] of colliding) {
      const uniqueName = getUniqueName(bindingName, aliasTaken);
      assignedByKey.set(slotKey, uniqueName);
      aliasTaken.add(uniqueName);
    }

    for (const { verbOption, slot, mutator, source, bindingName } of slots) {
      const assignedName = assignedByKey.get(`${source}\0${bindingName}`);
      if (!assignedName || assignedName === bindingName) continue;
      verbOption[slot] = mutator.localAlias
        ? { ...mutator, localAlias: assignedName }
        : mutator.default
          ? { ...mutator, name: assignedName }
          : {
              ...mutator,
              name: assignedName,
              exportName: mutator.exportName ?? mutator.name,
            };
    }
  }
}

/** Tag and operation overrides only reach the verb options, not `output.override`. */
const collectMutationInvalidates = (
  rules: ReadonlyArray<MutationInvalidatesConfig | undefined>,
): MutationInvalidatesConfig => rules.flatMap((list) => list ?? []);

function addManifestHeaderSchemas(
  api: GeneratorApiOperations,
  componentSchemas: GeneratorSchema[],
  pathParameters: ReadonlyMap<string, OpenApiPathItemObject['parameters']>,
  context: ContextSpec,
) {
  const schemaKey = (name: string) =>
    conventionName(name, context.output.namingConvention).toLowerCase();
  const usedNames = new Set(
    [...componentSchemas, ...api.schemas].map(({ name }) => schemaKey(name)),
  );
  for (const verb of api.operationVerbOptions ?? []) {
    const { header } = getParameters({
      parameters: [
        ...(pathParameters.get(verb.pathRoute) ?? []),
        ...(verb.originalOperation.parameters ?? []),
      ],
      context,
      operationContext: {
        route: verb.pathRoute,
        verb: verb.verb,
        operationId: verb.originalOperation.operationId,
      },
    });
    // Allocate these models after the regular schemas so an opt-in cannot
    // take a name already used by a component or another operation parameter.
    for (let index = 1; ; index += 1) {
      const manifestHeaders = getQueryParams({
        queryParams: header,
        operationName:
          index === 1 ? verb.typeName : `${verb.typeName}Request${index}`,
        suffix: index === 1 ? 'headers' : `headers${index}`,
        context,
        disambiguateSchemaNames: true,
      });
      if (!manifestHeaders) break;
      const name = schemaKey(manifestHeaders.schema.name);
      const dependencyNames = manifestHeaders.deps.map((dep) =>
        schemaKey(dep.name),
      );
      if (
        usedNames.has(name) ||
        dependencyNames.includes(name) ||
        dependencyNames.some((dependencyName) => usedNames.has(dependencyName))
      ) {
        continue;
      }
      usedNames.add(name);
      for (const dependencyName of dependencyNames)
        usedNames.add(dependencyName);
      verb.manifestHeaders = manifestHeaders;
      api.schemas.push(manifestHeaders.schema, ...manifestHeaders.deps);
      break;
    }
  }
}

export async function getApiBuilder({
  input,
  output,
  context,
  componentSchemas,
}: {
  input: NormalizedInputOptions;
  output: NormalizedOutputOptions;
  context: ContextSpec;
  /**
   * Schemas from `components.schemas`. The caller merges them ahead of the
   * operation-derived ones. The schema→tag map needs the complete list.
   */
  componentSchemas: GeneratorSchema[];
}): Promise<GeneratorApiBuilder> {
  // The fallback callbacks preserve the builder contract for non-mock outputs
  // while avoiding an unnecessary dynamic import.
  const mock =
    output.mock.generators.length > 0 ? await loadMockModule() : undefined;
  // Module-level helpers that generated files may declare alongside the
  // operations; an `operationName` override could otherwise return one.
  // With `httpClient: 'ky'` the files import `ky`, unless a global mutator
  // issues the requests.
  const helperOperationNames = [
    'globalThis',
    DATE_STRUCTURAL_SHARING_HELPER_NAME,
    STREAMED_QUERY_HELPER_NAME,
    ...(output.httpClient === OutputHttpClient.KY && !output.override.mutator
      ? ['ky']
      : []),
  ];
  const renamedOperationNames = new Map<string, string>();
  const renamedTypeNames = new Map<string, string>();
  const operationNameResults = new Map<string, string | [string, string]>();
  const resolvePathEntries = async () => {
    const pathEntries: Array<{
      pathRoute: string;
      resolvedVerbs: OpenApiPathItemObject;
      verbsOptions: GeneratorVerbsOptions;
    }> = [];
    const reservedOperationNames = new Set<string>(helperOperationNames);
    const reservedTypeNames = new Set<string>();
    // Angular in `tags`/`tags-split` mode renders one service class per tag, so
    // its method names only need per-tag uniqueness. Its module-level
    // `httpResource` functions are named from the globally reserved `typeName`.
    // Every other client/mode emits module-level names and keeps the global set.
    const reservedMethodNamesByTag =
      output.client === OutputClient.ANGULAR &&
      (output.mode === OutputMode.TAGS || output.mode === OutputMode.TAGS_SPLIT)
        ? new Map<string, Set<string>>()
        : undefined;

    for (const [pathRoute, verbs] of Object.entries(context.spec.paths ?? {})) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      if (!verbs) {
        continue;
      }

      const route = getRoute(pathRoute);
      let resolvedVerbs: OpenApiPathItemObject = verbs;

      if (!isInlineSchema(verbs)) {
        const { schema }: { schema: OpenApiPathItemObject } = resolveRef(
          verbs,
          context,
        );

        resolvedVerbs = schema;
      }

      let verbsOptions = await generateVerbsOptions({
        verbs: resolvedVerbs,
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
      });

      // GitHub #564 check if we want to exclude deprecated operations
      if (output.override.useDeprecatedOperations === false) {
        verbsOptions = verbsOptions.filter((verb) => !verb.deprecated);
      }

      pathEntries.push({ pathRoute, resolvedVerbs, verbsOptions });
    }

    return pathEntries;
  };

  // Which operations emit infinite helpers is only known once they are all
  // resolved. An operation named like such a helper is therefore renamed
  // afterwards and the operations are resolved again. Only outputs with a
  // `target` emit helpers. A transformer can insist on a name, which ends the
  // loop with a warning. #4828
  let pathEntries = await resolvePathEntries();
  while (output.target) {
    const verbOptions = pathEntries.flatMap(({ verbsOptions }) => [
      ...verbsOptions,
    ]);
    const collisions = await getInfiniteNameCollisions(
      verbOptions,
      output,
      context,
    );
    const hasNewOperationNames = addUniqueRenames(
      renamedOperationNames,
      collisions.operationNames,
      [
        ...helperOperationNames,
        ...verbOptions.map(({ operationName }) => operationName),
      ],
    );
    const hasNewTypeNames = addUniqueRenames(
      renamedTypeNames,
      collisions.typeNames,
      verbOptions.map(({ typeName }) => typeName),
    );
    if (!hasNewOperationNames && !hasNewTypeNames) {
      for (const [kind, names] of [
        ['operation', collisions.operationNames],
        ['type', collisions.typeNames],
      ] as const) {
        for (const name of new Set(names)) {
          logger.warn(
            `The ${kind} name '${name}' is also used by the infinite query helpers of another operation, so the generated code has duplicate exports. It could not be renamed because a transformer sets it. Return a different name from the transformer.`,
          );
        }
      }
      break;
    }
    pathEntries = await resolvePathEntries();
  }

  // `asyncReduce` returns array-likes that `flatMap` does not spread.
  const allVerbOptions = pathEntries.flatMap(({ verbsOptions }) => [
    ...verbsOptions,
  ]);
  const allOperationNames = allVerbOptions.map(
    ({ operationName }) => operationName,
  );

  // A function needs every operation, so it is resolved here into static rules.
  const topLevelInvalidates = output.override.query.mutationInvalidates;
  const hasInvalidates = [
    topLevelInvalidates,
    ...allVerbOptions.map(({ override }) => override.query.mutationInvalidates),
  ].some(Boolean);
  const queryModule = hasInvalidates ? await import('@orval/query') : undefined;
  const kindCache = new Map<
    GeneratorVerbOptions,
    MutationInvalidatesOperationKind
  >();
  const kindOf = (verbOption: GeneratorVerbOptions) => {
    if (!queryModule) return undefined;
    if (kindCache.has(verbOption)) return kindCache.get(verbOption);

    const { response, override } = verbOption;
    const {
      isQuery,
      isMutation,
      effectiveUseQuery,
      effectiveUseSuspenseQuery,
      effectiveUseInfinite,
      effectiveUseSuspenseInfiniteQuery,
    } = resolveQueryKinds(queryModule, verbOption, output, context);
    // An SSE stream may never end. Its refetch would keep the mutation that
    // invalidates it pending, so it is not offered as a target.
    const isEventStream = isEventStreamResponse(response, context, override);
    const hasKeyFns = emitsQueryKeyFns(verbOption);
    const kind: MutationInvalidatesOperationKind = isMutation
      ? 'mutation'
      : isQuery
        ? {
            plainKey:
              hasKeyFns &&
              !isEventStream &&
              (effectiveUseQuery || effectiveUseSuspenseQuery),
            infiniteKey:
              hasKeyFns &&
              (effectiveUseInfinite || effectiveUseSuspenseInfiniteQuery),
          }
        : undefined;
    kindCache.set(verbOption, kind);
    return kind;
  };
  let invalidatesContext: MutationInvalidatesContext | undefined;
  const resolveRules = createMutationInvalidatesResolver(() => {
    invalidatesContext ??= getMutationInvalidatesContext(
      allVerbOptions,
      kindOf,
    );
    return invalidatesContext;
  });
  const topLevelRules = resolveRules(topLevelInvalidates);
  const verbRules = new Map(
    allVerbOptions.map((verbOption) => [
      verbOption,
      resolveRules(verbOption.override.query.mutationInvalidates),
    ]),
  );

  // Checked here because it is the only point that holds every operation of the
  // output at once: the query package sees one verb at a time and cannot tell a
  // name it does not recognise from one that belongs to another verb. The list
  // is post-filter, so a rule naming an operation dropped by
  // `useDeprecatedOperations: false` or an input filter warns too — correctly,
  // since no such operation is generated. Rules can also arrive through a tag
  // or operation override, which replaces rather than extends the top-level
  // array, so every merged list is collected and the warnings deduped.
  for (const warning of getUnknownMutationInvalidatesWarnings({
    mutationInvalidates: collectMutationInvalidates([
      ...new Set([topLevelRules, ...verbRules.values()]),
    ]),
    operationNames: allOperationNames,
  })) {
    logger.warn(warning);
  }

  const fillFiles = createMutationInvalidatesFileFiller({
    operations: allVerbOptions.map((verbOption) => {
      const kind = kindOf(verbOption);
      return {
        operationName: verbOption.operationName,
        tags: verbOption.tags,
        queryKeys: queryModule
          ? typeof kind === 'object'
            ? [
                ...(kind.plainKey ? [verbOption.operationName] : []),
                ...(kind.infiniteKey
                  ? [`${verbOption.operationName}Infinite`]
                  : []),
              ]
            : []
          : undefined,
      };
    }),
    output,
  });
  // Only an ndjson operation with a streamed query can be a local target. The
  // other streaming operations have no query key function, or are SSE streams
  // (see `kindOf`), and none has an infinite key. A target with a `file` points
  // at another output's key and is kept.
  const streamingTargetNames = new Set(
    allVerbOptions
      .filter(({ response, override }) =>
        hasStreamingSuccessResponse(response, override.contentType),
      )
      .flatMap((verbOption) => {
        const { operationName } = verbOption;
        const kind = kindOf(verbOption);
        const hasQueryKey = typeof kind === 'object' && kind.plainKey;
        return [
          ...(hasQueryKey ? [] : [operationName]),
          `${operationName}Infinite`,
        ];
      }),
  );
  const warnedStreamingTargets = new Set<string>();
  const strippedRules = new WeakMap<
    MutationInvalidatesConfig,
    MutationInvalidatesConfig
  >();
  const withoutStreamingTargets = (
    rules: MutationInvalidatesConfig,
  ): MutationInvalidatesConfig => {
    if (streamingTargetNames.size === 0) return rules;
    const cached = strippedRules.get(rules);
    if (cached) return cached;

    const stripped = rules.map((rule) => {
      const invalidates = rule.invalidates.filter((target) => {
        if (!isString(target) && target.file) return true;
        const query = isString(target) ? target : target.query;
        if (!streamingTargetNames.has(query)) return true;
        if (!warnedStreamingTargets.has(query)) {
          warnedStreamingTargets.add(query);
          logger.warn(
            `mutationInvalidates target '${query}' is a streaming operation, ` +
              'which cannot be invalidated after a mutation. Skipping it.',
          );
        }
        return false;
      });
      return invalidates.length === rule.invalidates.length
        ? rule
        : { ...rule, invalidates };
    });
    const result = stripped.every((rule, index) => rule === rules[index])
      ? rules
      : stripped;
    strippedRules.set(rules, result);
    return result;
  };

  // A target lists its arguments by position, and only its operation tells
  // their keys in a single argument. There are none for separate arguments.
  // An operation named like the infinite query of another one comes later, so
  // that its own keys win.
  const argumentKeysOf = new Map(
    ['Infinite', ''].flatMap((suffix) =>
      allVerbOptions.map(
        (verbOption) =>
          [
            camel(`get-${verbOption.operationName}${suffix}-query-key`),
            queryModule?.getQueryKeyArgumentKeys(verbOption, output) ?? [],
          ] as const,
      ),
    ),
  );
  const keyedRules = new WeakMap<
    MutationInvalidatesConfig,
    MutationInvalidatesConfig
  >();
  const withArgumentKeys = (
    rules: MutationInvalidatesConfig,
  ): MutationInvalidatesConfig => {
    const cached = keyedRules.get(rules);
    if (cached) return cached;

    const result = rules.map((rule) => ({
      ...rule,
      invalidates: rule.invalidates.map((target) => {
        if (isString(target) || target.file || !target.params) return target;
        const argumentKeys = argumentKeysOf.get(
          camel(`get-${target.query}-query-key`),
        );
        return argumentKeys ? { ...target, argumentKeys } : target;
      }),
    }));
    keyedRules.set(rules, result);
    return result;
  };

  const withResolvedInvalidates = (
    verbOption: GeneratorVerbOptions,
  ): GeneratorVerbOptions => {
    const rules = verbRules.get(verbOption);
    const filled =
      rules && fillFiles(withArgumentKeys(withoutStreamingTargets(rules)));
    if (filled === verbOption.override.query.mutationInvalidates) {
      return verbOption;
    }
    return {
      ...verbOption,
      override: {
        ...verbOption.override,
        query: { ...verbOption.override.query, mutationInvalidates: filled },
      },
    };
  };
  const resolvedPathEntries = pathEntries.map((entry) => ({
    ...entry,
    verbsOptions: [...entry.verbsOptions].map(withResolvedInvalidates),
  }));

  if (output.target) {
    const { resolveVerbOptions } = await getGeneratorClient(
      output.client,
      output,
    );
    const allVerbOptions = resolvedPathEntries.flatMap(
      ({ verbsOptions }) => verbsOptions,
    );
    aliasCollidingMutators(allVerbOptions, output);
    await resolveVerbOptions?.(allVerbOptions, output, context);
  }

  const helperOptions = resolvedPathEntries.flatMap(({ verbsOptions }) =>
    verbsOptions.filter(({ mutator }) => !mutator),
  );
  const helperNames = getOperationUrlHelperNames(
    allOperationNames,
    helperOptions.map(({ operationName }) => operationName),
  );
  const helperNamesByOption = new Map(
    helperOptions.map((verbOption, index) => [verbOption, helperNames[index]]),
  );

  // Collect every component, inline, operation-derived schema, and custom
  // helper binding up front so runtime validation picks a collision-free value
  // alias for `Error`.
  const reservedSchemaNames = new Set<string>([
    ...componentSchemas.map(({ name }) => name),
    ...allOperationNames,
  ]);
  const reserveImport = (imp?: { name?: string; alias?: string }) => {
    if (!imp) return;
    if (imp.name) reservedSchemaNames.add(imp.name);
    if (imp.alias) reservedSchemaNames.add(imp.alias);
  };
  const reserveHelper = (helper?: {
    name?: string;
    hasErrorType?: boolean;
    errorTypeName?: string;
    bodyTypeName?: string;
  }) => {
    if (!helper) return;
    if (helper.name) reservedSchemaNames.add(helper.name);
    if (helper.hasErrorType && helper.errorTypeName) {
      reservedSchemaNames.add(helper.errorTypeName);
    }
    if (helper.bodyTypeName) reservedSchemaNames.add(helper.bodyTypeName);
  };
  for (const imp of getBaseUrlRuntimeImports(output.baseUrl)) {
    reserveImport(imp);
  }
  for (const fmt of Object.values(output.override.formatType ?? {})) {
    reserveImport(fmt?.import);
    reserveImport(fmt?.encodeImport);
    reserveImport(fmt?.decodeImport);
    reserveImport(fmt?.zod?.transformImport);
    reserveImport(fmt?.zod?.codecImport);
  }
  reserveHelper(output.override.query.queryKey);
  reserveHelper(output.override.query.queryOptions);
  reserveHelper(output.override.query.mutationOptions);
  for (const { verbsOptions } of resolvedPathEntries) {
    for (const {
      queryParams,
      headers,
      body,
      response,
      props,
      mutator,
      paramsSerializer,
      paramsFilter,
      formData,
      formUrlEncoded,
      fetchReviver,
      override,
    } of verbsOptions) {
      for (const param of props) {
        if (param.type === GetterPropType.NAMED_PATH_PARAMS) {
          reservedSchemaNames.add(param.schema.name);
        }
      }
      if (queryParams) {
        reservedSchemaNames.add(queryParams.schema.name);
        for (const dep of queryParams.deps) reservedSchemaNames.add(dep.name);
      }
      if (headers) {
        reservedSchemaNames.add(headers.schema.name);
        for (const dep of headers.deps) reservedSchemaNames.add(dep.name);
      }
      for (const schema of [...body.schemas, ...response.schemas]) {
        reservedSchemaNames.add(schema.name);
      }
      for (const imp of [...body.imports, ...response.imports]) {
        reserveImport(imp);
      }
      reserveHelper(mutator);
      reserveHelper(paramsSerializer);
      reserveHelper(paramsFilter);
      reserveHelper(formData);
      reserveHelper(formUrlEncoded);
      reserveHelper(fetchReviver);
      reserveHelper(override.query.queryKey);
      reserveHelper(override.query.queryOptions);
      reserveHelper(override.query.mutationOptions);
    }
  }
  context.reservedSchemaNames = reservedSchemaNames;

  const api = await asyncReduce(
    resolvedPathEntries,
    async (acc, { pathRoute, verbsOptions }) => {
      const resolvedVerbOptions = verbsOptions.map((verbOption) => {
        const urlHelperName = helperNamesByOption.get(verbOption);
        return {
          ...verbOption,
          ...(urlHelperName ? { urlHelperName } : {}),
          reservedSchemaNames,
        };
      });
      const schemas: GeneratorSchema[] = [];
      for (const {
        queryParams,
        headers,
        body,
        response,
        props,
      } of resolvedVerbOptions) {
        schemas.push(
          ...props.flatMap((param) =>
            param.type === GetterPropType.NAMED_PATH_PARAMS ? param.schema : [],
          ),
        );
        if (queryParams) {
          schemas.push(queryParams.schema, ...queryParams.deps);
        }
        if (headers) {
          schemas.push(headers.schema, ...headers.deps);
        }

        schemas.push(...body.schemas, ...response.schemas);
      }

      acc.schemas.push(...schemas);
      for (const verbOption of resolvedVerbOptions) {
        acc.verbOptions[verbOption.operationId] = verbOption;
        acc.operationVerbOptions?.push(verbOption);
      }

      // `schemas` without `target` is a schemas-only output: keep the
      // operation-derived schemas and verb options but emit no operations.
      if (!output.target) {
        return acc;
      }
      // One call per verb: verbs of the same path can have different `servers`.
      for (const verbOption of resolvedVerbOptions) {
        const verbOperations = await generateOperations(
          output.client,
          [verbOption],
          {
            route: getFullRoute(
              verbOption.route,
              getOperationServers(verbOption, context),
              output.baseUrl,
            ),
            pathRoute,
            override: output.override,
            context,
            output: output.target,
          },
          output,
        );

        for (const [key, value] of Object.entries(verbOperations)) {
          let operationKey = key;
          let counter = 1;
          while (Object.hasOwn(acc.operations, operationKey)) {
            operationKey = `${key}::${++counter}`;
          }
          acc.operations[operationKey] = value;
        }
      }

      return acc;
    },
    {
      operations: {},
      verbOptions: {},
      operationVerbOptions: [],
      schemas: [],
    } as GeneratorApiOperations,
  );

  if (
    !output.headers &&
    output.operationManifest?.requestHeaders &&
    supportsOperationManifestTypes(output)
  ) {
    addManifestHeaderSchemas(
      api,
      componentSchemas,
      new Map(
        pathEntries.map(({ pathRoute, resolvedVerbs }) => [
          pathRoute,
          resolvedVerbs.parameters,
        ]),
      ),
      context,
    );
  }

  // Built here, and not in `writeSpecs`, because the extra files below need it.
  // Use the merged schema list: it must match `WriteSpecBuilder.schemas`.
  const schemaTagMap =
    isObject(output.schemas) && output.schemas.splitByTags
      ? buildSchemaTagMap(
          // A schemas-only output has no operations; their verb imports carry
          // the same schema references.
          output.target
            ? Object.values(api.operations).map((operation) => ({
                imports: operation.imports,
                tags: operation.tags,
              }))
            : (api.operationVerbOptions ?? []).map((verbOption) => ({
                imports: generateVerbImports(verbOption),
                tags: verbOption.tags,
              })),
          [...componentSchemas, ...api.schemas],
        )
      : undefined;

  // Built here for the same reason as the tag map: the extra files below are
  // rendered before any mode writer runs, and `writeSpecs` reads this one plan
  // off the builder rather than deriving a second.
  const schemaOutputPlan = createSchemaOutputPlanForOutput(
    [...componentSchemas, ...api.schemas],
    output,
    schemaTagMap,
  );

  // Client extra files sit next to the operations, which a schemas-only
  // output does not emit.
  const extraFiles = output.target
    ? await generateExtraFiles(
        output.client,
        api.verbOptions,
        output,
        context,
        schemaTagMap,
        schemaOutputPlan,
      )
    : [];

  return {
    operations: api.operations,
    schemas: api.schemas,
    schemaTagMap,
    schemaOutputPlan,
    verbOptions: api.verbOptions,
    operationVerbOptions: api.operationVerbOptions,
    title: generateClientTitle,
    header: generateClientHeader,
    footer: generateClientFooter,
    imports: generateClientImports,
    importsMock: mock?.generateMockImports ?? (() => ''),
    finalizeMockImplementation: mock?.dedupeStrictMockTypeDeclarations,
    extraFiles,
  };
}
