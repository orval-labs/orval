import {
  generateMutator,
  type GeneratorMutator,
  type GeneratorVerbOptions,
  type ContextSpec,
  getOperationTagKey,
  getUniqueName,
  groupBy,
  mergeDeep,
  type NormalizedOutputOptions,
  OutputMode,
  type QueryOptions,
} from '@orval/core';

import { normalizeQueryOptions } from './utils';

export interface ResolvedQueryMutators {
  queryKey?: GeneratorMutator;
  queryOptions?: GeneratorMutator;
  mutationOptions?: GeneratorMutator;
}

const QUERY_MUTATOR_KINDS = [
  'queryKey',
  'queryOptions',
  'mutationOptions',
] as const;

type QueryMutatorKind = (typeof QUERY_MUTATOR_KINDS)[number];

const EXISTING_MUTATOR_SLOTS = [
  'mutator',
  'formData',
  'formUrlEncoded',
  'paramsSerializer',
  'paramsFilter',
  'fetchReviver',
] as const;

const getMutatorSource = (mutator: GeneratorMutator) =>
  `${mutator.path} ${mutator.default ? 'default' : (mutator.exportName ?? mutator.name)}`;

const getOperationCacheKey = (verbOption: GeneratorVerbOptions) =>
  `${verbOption.verb}::${verbOption.pathRoute}::${verbOption.operationName}`;

export function createQueryClientMutatorResolver(queryOptions?: QueryOptions) {
  const resolvedByOperation = new Map<string, ResolvedQueryMutators>();

  const resolveVerbOptions = async (
    verbOptions: GeneratorVerbOptions[],
    output: NormalizedOutputOptions,
    context: ContextSpec,
  ): Promise<void> => {
    resolvedByOperation.clear();
    if (!output.target) return;

    const normalizedQueryOptions = queryOptions
      ? normalizeQueryOptions(queryOptions, context.workspace)
      : undefined;

    const isSingleFile =
      output.mode === OutputMode.SINGLE || output.mode === OutputMode.SPLIT;
    const files = groupBy(verbOptions, (verbOption) =>
      isSingleFile ? '' : getOperationTagKey(verbOption),
    );

    for (const operations of files.values()) {
      const pending: Array<{
        verbOption: GeneratorVerbOptions;
        kind: QueryMutatorKind;
        mutator: GeneratorMutator;
        source: string;
        bindingName: string;
      }> = [];

      const existingSources = new Map<string, string>();
      const ownerByBinding = new Map<string, string>();

      for (const verbOption of operations) {
        for (const slot of EXISTING_MUTATOR_SLOTS) {
          const existing = verbOption[slot];
          if (!existing) continue;
          const source = getMutatorSource(existing);
          const binding = existing.localAlias ?? existing.name;
          if (!existingSources.has(source)) {
            existingSources.set(source, binding);
          }
          if (!ownerByBinding.has(binding)) {
            ownerByBinding.set(binding, source);
          }
        }

        const query = normalizedQueryOptions
          ? mergeDeep(normalizedQueryOptions, verbOption.override.query)
          : verbOption.override.query;

        if (!query.queryKey && !query.queryOptions && !query.mutationOptions) {
          continue;
        }

        const suffixes: Record<QueryMutatorKind, string> = {
          queryKey: 'QueryKey',
          queryOptions: 'QueryOptions',
          mutationOptions: 'MutationOptions',
        };

        for (const kind of QUERY_MUTATOR_KINDS) {
          const config = query[kind];
          if (!config) continue;
          const mutator = await generateMutator({
            output: output.target,
            mutator: config,
            name: `${verbOption.operationName}${suffixes[kind]}`,
            workspace: context.workspace,
            tsconfig: context.output.tsconfig,
          });
          if (!mutator) continue;
          pending.push({
            verbOption,
            kind,
            mutator,
            source: getMutatorSource(mutator),
            bindingName: mutator.localAlias ?? mutator.name,
          });
        }
      }

      if (pending.length === 0) continue;

      const assignedBySource = new Map(existingSources);
      const seenSources = new Set(existingSources.keys());
      const collidingSources: Array<{ source: string; bindingName: string }> =
        [];

      for (const { source, bindingName } of pending) {
        if (seenSources.has(source)) continue;
        seenSources.add(source);
        const owner = ownerByBinding.get(bindingName);
        if (owner === undefined) {
          assignedBySource.set(source, bindingName);
          ownerByBinding.set(bindingName, source);
        } else {
          collidingSources.push({ source, bindingName });
        }
      }

      if (collidingSources.length > 0) {
        const aliasTaken = new Set(ownerByBinding.keys());
        for (const operation of operations) {
          if (operation.operationName) aliasTaken.add(operation.operationName);
        }
        for (const { source, bindingName } of collidingSources) {
          const uniqueName = getUniqueName(bindingName, aliasTaken);
          assignedBySource.set(source, uniqueName);
          aliasTaken.add(uniqueName);
        }
      }

      for (const {
        verbOption,
        kind,
        mutator,
        source,
        bindingName,
      } of pending) {
        const assignedName = assignedBySource.get(source);
        const finalMutator =
          !assignedName || assignedName === bindingName
            ? mutator
            : mutator.localAlias
              ? { ...mutator, localAlias: assignedName }
              : mutator.default
                ? { ...mutator, name: assignedName }
                : {
                    ...mutator,
                    name: assignedName,
                    exportName: mutator.exportName ?? mutator.name,
                  };
        const key = getOperationCacheKey(verbOption);
        const current = resolvedByOperation.get(key) ?? {};
        current[kind] = finalMutator;
        resolvedByOperation.set(key, current);
      }
    }
  };

  const getResolvedMutators = (
    verbOption: GeneratorVerbOptions,
  ): ResolvedQueryMutators | undefined =>
    resolvedByOperation.get(getOperationCacheKey(verbOption));

  return {
    resolveVerbOptions,
    getResolvedMutators,
  };
}
