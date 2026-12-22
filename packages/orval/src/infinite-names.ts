import {
  type ContextSpec,
  type GeneratorVerbOptions,
  getOperationTagKey,
  hasStreamingSuccessResponse,
  type NormalizedOutputOptions,
  OutputClient,
  OutputMode,
  pascal,
  Verbs,
} from '@orval/core';

type InfiniteSuffix = 'Infinite' | 'SuspenseInfinite';

/** What a client emits for an operation, as far as names can collide. */
interface EmittedNames {
  /** `use<Operation>`. */
  hasHook: boolean;
  /** `get<Operation>QueryKey`. */
  hasKey: boolean;
  /** `<Type>QueryResult` and the like. */
  hasTypes: boolean;
  /** Suffixes of the infinite hooks, and of their types if there are any. */
  infiniteSuffixes: InfiniteSuffix[];
  /** `get<Operation>InfiniteQueryKey`. */
  hasInfiniteKey: boolean;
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

/** With a `queryKey` mutator, key functions are only emitted when exported. */
export const emitsQueryKeyFns = ({
  override: { query },
}: Pick<GeneratorVerbOptions, 'override'>): boolean =>
  !query.queryKey || !!query.shouldExportKeys;

/** `undefined` if the client has no infinite helpers. */
const getNamesResolver = async (
  output: NormalizedOutputOptions,
  context: ContextSpec,
): Promise<((verb: GeneratorVerbOptions) => EmittedNames) | undefined> => {
  switch (output.client) {
    case OutputClient.ANGULAR_QUERY:
    case OutputClient.REACT_QUERY:
    case OutputClient.SOLID_QUERY:
    case OutputClient.SVELTE_QUERY:
    case OutputClient.VUE_QUERY: {
      const queryModule = await import('@orval/query');
      return (verb) => {
        const kinds = resolveQueryKinds(queryModule, verb, output, context);
        const infiniteSuffixes: InfiniteSuffix[] = [];
        if (kinds.isQuery && kinds.effectiveUseInfinite) {
          infiniteSuffixes.push('Infinite');
        }
        if (kinds.isQuery && kinds.effectiveUseSuspenseInfiniteQuery) {
          infiniteSuffixes.push('SuspenseInfinite');
        }
        const hasQuery = kinds.isQuery && kinds.effectiveUseQuery;
        const hasKeyFns = emitsQueryKeyFns(verb);
        return {
          hasHook: hasQuery || kinds.isMutation,
          hasKey:
            hasKeyFns &&
            (hasQuery || (kinds.isQuery && kinds.effectiveUseSuspenseQuery)),
          hasTypes: hasQuery,
          infiniteSuffixes,
          hasInfiniteKey: hasKeyFns && infiniteSuffixes.length > 0,
        };
      };
    }
    case OutputClient.SWR: {
      return ({ verb, response, override }) => {
        const hasHook = !hasStreamingSuccessResponse(
          response,
          override.contentType,
        );
        const isQuery = hasHook && verb === Verbs.GET;
        return {
          hasHook,
          hasKey: false,
          hasTypes: isQuery,
          infiniteSuffixes:
            isQuery && override.swr.useInfinite ? ['Infinite'] : [],
          hasInfiniteKey: false,
        };
      };
    }
    case OutputClient.PINIA_COLADA: {
      const { getInfiniteQueryParam } = await import('@orval/pinia-colada');
      return (verb) => {
        const hasInfinite = getInfiniteQueryParam(verb) !== undefined;
        return {
          hasHook: true,
          hasKey: verb.verb === Verbs.GET || verb.verb === Verbs.HEAD,
          // Its types are named after the operation as well.
          hasTypes: false,
          infiniteSuffixes: hasInfinite ? ['Infinite'] : [],
          hasInfiniteKey: hasInfinite,
        };
      };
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

  const resolveNames = await getNamesResolver(output, context);
  if (!resolveNames) return { operationNames, typeNames };

  // The tag modes write one file per tag, where equal names do not collide.
  const isPerTag =
    output.mode === OutputMode.TAGS || output.mode === OutputMode.TAGS_SPLIT;
  const nameKey = (verb: GeneratorVerbOptions, name: string) =>
    JSON.stringify([isPerTag ? getOperationTagKey(verb) : '', name]);

  const infiniteHooks = new Set<string>();
  const infiniteKeys = new Set<string>();
  const infiniteTypes = new Set<string>();
  for (const verb of verbOptions) {
    const { infiniteSuffixes, hasInfiniteKey } = resolveNames(verb);
    const operationName = pascal(verb.operationName);
    for (const suffix of infiniteSuffixes) {
      infiniteHooks.add(nameKey(verb, operationName + suffix));
      infiniteTypes.add(nameKey(verb, pascal(verb.typeName) + suffix));
    }
    if (hasInfiniteKey) {
      infiniteKeys.add(nameKey(verb, `${operationName}Infinite`));
    }
  }

  for (const verb of candidates) {
    const { hasHook, hasKey, hasTypes } = resolveNames(verb);
    const operationKey = nameKey(verb, pascal(verb.operationName));
    if (
      (hasHook && infiniteHooks.has(operationKey)) ||
      (hasKey && infiniteKeys.has(operationKey))
    ) {
      operationNames.push(verb.operationName);
    }
    if (hasTypes && infiniteTypes.has(nameKey(verb, pascal(verb.typeName)))) {
      typeNames.push(verb.typeName);
    }
  }

  return { operationNames, typeNames };
};

/**
 * Maps each of `names` that has no entry yet to a name that is not in
 * `takenNames`. Returns whether it added one. Names are compared in
 * PascalCase, since `petsInfinite2` and `PetsInfinite2` emit the same hooks.
 */
export const addUniqueRenames = (
  renames: Map<string, string>,
  names: readonly string[],
  takenNames: readonly string[],
): boolean => {
  const taken = new Set(
    [...takenNames, ...renames.values()].map((name) => pascal(name)),
  );
  const newNames = names.filter((name) => !renames.has(name));
  for (const name of newNames) {
    let index = 2;
    while (taken.has(pascal(`${name}${index}`))) index += 1;
    const uniqueName = `${name}${index}`;
    taken.add(pascal(uniqueName));
    renames.set(name, uniqueName);
  }
  return newNames.length > 0;
};
