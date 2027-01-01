import {
  type ClientVerbOptionsResolver,
  generateMutator,
  type GeneratorMutator,
  type GeneratorVerbOptions,
  getOperationTagKey,
  getUniqueName,
  groupBy,
  OutputMode,
} from '@orval/core';

import { getClientOverride } from './http-resource';
import { isRetrievalVerb } from './utils';

/**
 * Resolves `override.angular.httpResource.mutator` for the operations that get
 * an `httpResource` function.
 *
 * With `retrievalClient: 'httpResource'` it replaces the mutator of the
 * operation, which has no service method. With `'both'` the service method
 * keeps that one, and the resource file reads `httpResourceMutator`.
 */
export const resolveHttpResourceMutators: ClientVerbOptionsResolver = async (
  verbOptions,
  output,
  context,
) => {
  const isBoth = output.override.angular.client === 'both';
  const isSingleFile =
    output.mode === OutputMode.SINGLE || output.mode === OutputMode.SPLIT;
  const files = groupBy(verbOptions, (verbOption) =>
    isSingleFile ? '' : getOperationTagKey(verbOption),
  );

  for (const operations of files.values()) {
    const resolved: [GeneratorVerbOptions, GeneratorMutator][] = [];
    // The function that each imported name stands for, or '' when a resource
    // can't share the import.
    const imported = new Map<string, string>();
    const keepName = (name: string, source: string) => {
      const other = imported.get(name) ?? source;
      imported.set(name, other === source ? source : '');
    };

    for (const verbOption of operations) {
      const isRetrieval = isRetrievalVerb(
        verbOption.verb,
        verbOption.operationName,
        getClientOverride(verbOption),
      );
      const mutator = isRetrieval
        ? await generateMutator({
            output: output.target,
            name: verbOption.typeName,
            mutator: verbOption.override.angular.httpResource?.mutator,
            workspace: context.workspace,
            tsconfig: output.tsconfig,
          })
        : undefined;
      if (mutator) {
        resolved.push([verbOption, mutator]);
      } else if (verbOption.mutator && (isRetrieval || !isBoth)) {
        keepName(verbOption.mutator.name, getSource(verbOption.mutator));
      }
      for (const helper of [
        verbOption.formData,
        verbOption.formUrlEncoded,
        verbOption.paramsSerializer,
        verbOption.paramsFilter,
      ]) {
        // The writers import these apart from the mutators.
        if (helper) keepName(helper.name, '');
      }
    }

    for (const [verbOption, mutator] of resolved) {
      const source = getSource(mutator);
      const taken = new Set(
        [...imported].flatMap(([name, other]) =>
          other === source ? [] : [name],
        ),
      );
      const name = getUniqueName(mutator.name, taken);
      imported.set(name, source);
      verbOption[isBoth ? 'httpResourceMutator' : 'mutator'] =
        name === mutator.name
          ? mutator
          : { ...mutator, name, exportName: mutator.name };
    }
  }
};

const getSource = ({
  path,
  default: isDefault,
  name,
  exportName,
}: GeneratorMutator) =>
  `${path} ${isDefault ? 'default' : (exportName ?? name)}`;
