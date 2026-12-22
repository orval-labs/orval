import {
  type ContextSpec,
  type GeneratorVerbOptions,
  getOperationTagKey,
  getUniqueName,
  hasStreamingSuccessResponse,
  type NormalizedOutputOptions,
  OutputClient,
  OutputMode,
  pascal,
  Verbs,
} from '@orval/core';

export interface EmittedHooks {
  /** The client emits hooks or options named after the operation. */
  hasHooks: boolean;
  /** The client also emits the `<Operation>Infinite` helpers. */
  hasInfinite: boolean;
  /**
   * The client emits `<Type>Query*` types, which `<Type>InfiniteQuery*` types
   * of another operation can collide with.
   */
  hasQueryTypes: boolean;
}

export const resolveQueryKinds = (
  queryModule: typeof import('@orval/query'),
  verbOption: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
  context: ContextSpec,
): ReturnType<typeof queryModule.resolveQueryHookKinds> => {
  const {
    verb,
    response,
    override,
    operationId,
    originalOperation,
    queryParams,
    body,
    props,
  } = verbOption;
  return queryModule.resolveQueryHookKinds({
    verb,
    response,
    operation: originalOperation,
    query: override.query,
    operationQueryOptions: output.override.operations[operationId]?.query,
    queryParams,
    body,
    props,
    context,
    contentType: override.contentType,
    isStreamedQuery: queryModule.isStreamedQueryOperation(
      verbOption,
      context,
      output.client,
    ),
    allowsSuspense: queryModule.allowsStreamedSuspense(
      verbOption,
      context,
      output.client,
    ),
  });
};

/** `undefined` if the client has no infinite helpers. */
const getHooksResolver = async (
  output: NormalizedOutputOptions,
  context: ContextSpec,
): Promise<((verb: GeneratorVerbOptions) => EmittedHooks) | undefined> => {
  switch (output.client) {
    case OutputClient.ANGULAR_QUERY:
    case OutputClient.REACT_QUERY:
    case OutputClient.SOLID_QUERY:
    case OutputClient.SVELTE_QUERY:
    case OutputClient.VUE_QUERY: {
      const queryModule = await import('@orval/query');
      return (verb) => {
        const kinds = resolveQueryKinds(queryModule, verb, output, context);
        return {
          hasHooks: kinds.isQuery || kinds.isMutation,
          hasInfinite:
            kinds.isQuery &&
            (kinds.effectiveUseInfinite ||
              kinds.effectiveUseSuspenseInfiniteQuery),
          hasQueryTypes: kinds.isQuery,
        };
      };
    }
    case OutputClient.SWR: {
      return ({ verb, response, override }) => {
        const hasHooks = !hasStreamingSuccessResponse(
          response,
          override.contentType,
        );
        return {
          hasHooks,
          hasInfinite:
            hasHooks && verb === Verbs.GET && !!override.swr.useInfinite,
          hasQueryTypes: hasHooks && verb === Verbs.GET,
        };
      };
    }
    case OutputClient.PINIA_COLADA: {
      const { getInfiniteQueryParam } = await import('@orval/pinia-colada');
      return (verb) => ({
        hasHooks: true,
        hasInfinite: getInfiniteQueryParam(verb) !== undefined,
        // Its types are named after the operation as well.
        hasQueryTypes: false,
      });
    }
    default: {
      return undefined;
    }
  }
};

/**
 * The operation and type names that another operation's infinite helpers
 * already use: `listPets` with an infinite query emits `useListPetsInfinite`,
 * and so does an operation named `listPetsInfinite`. #4828
 */
export const getInfiniteNameCollisions = async (
  verbOptions: readonly GeneratorVerbOptions[],
  output: NormalizedOutputOptions,
  context: ContextSpec,
): Promise<{ operationNames: string[]; typeNames: string[] }> => {
  const operationNames: string[] = [];
  const typeNames: string[] = [];

  // Most specs have no such name, which needs neither the client nor its hooks.
  const candidates = verbOptions.filter((verb) =>
    [verb.operationName, verb.typeName].some((name) =>
      pascal(name).endsWith('Infinite'),
    ),
  );
  if (candidates.length === 0) return { operationNames, typeNames };

  const resolveHooks = await getHooksResolver(output, context);
  if (!resolveHooks) return { operationNames, typeNames };

  // The tag modes write one file per tag, where equal names do not collide.
  const isPerTag =
    output.mode === OutputMode.TAGS || output.mode === OutputMode.TAGS_SPLIT;
  const helperKey = (verb: GeneratorVerbOptions, name: string) =>
    JSON.stringify([isPerTag ? getOperationTagKey(verb) : '', name]);

  const infinite = verbOptions.filter((verb) => resolveHooks(verb).hasInfinite);
  const helperNames = new Set(
    infinite.map((verb) =>
      helperKey(verb, `${pascal(verb.operationName)}Infinite`),
    ),
  );
  const helperTypeNames = new Set(
    infinite.map((verb) => helperKey(verb, `${pascal(verb.typeName)}Infinite`)),
  );

  for (const verb of candidates) {
    const { hasHooks, hasQueryTypes } = resolveHooks(verb);
    if (
      hasHooks &&
      helperNames.has(helperKey(verb, pascal(verb.operationName)))
    ) {
      operationNames.push(verb.operationName);
    }
    if (
      hasQueryTypes &&
      helperTypeNames.has(helperKey(verb, pascal(verb.typeName)))
    ) {
      typeNames.push(verb.typeName);
    }
  }

  return { operationNames, typeNames };
};

/**
 * Maps each of `names` that has no entry yet to a name that is not in
 * `takenNames`. Returns whether it added one.
 */
export const addUniqueRenames = (
  renames: Map<string, string>,
  names: readonly string[],
  takenNames: readonly string[],
): boolean => {
  const taken = new Set([...takenNames, ...renames.values()]);
  const newNames = names.filter((name) => !renames.has(name));
  for (const name of newNames) {
    const uniqueName = getUniqueName(name, taken);
    taken.add(uniqueName);
    renames.set(name, uniqueName);
  }
  return newNames.length > 0;
};
