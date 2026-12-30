import {
  type GeneratorDependency,
  getReferencedIdentifiers,
  stripComments,
} from '@orval/core';

/**
 * The dependencies without the exports that `implementation` does not use. The
 * writers also drop unused imports, but count a name in a URL or a comment.
 */
export const dropUnusedExports = (
  dependencies: readonly GeneratorDependency[],
  implementation: string | undefined,
): GeneratorDependency[] => {
  if (!implementation) return [...dependencies];
  const used = getReferencedIdentifiers(
    stripComments(implementation, { keepTemplateExpressions: true }),
  );
  return dependencies.map((dependency) => ({
    ...dependency,
    // Code uses an aliased import by its alias. An empty alias counts as none.
    exports: dependency.exports.filter(({ name, alias }) =>
      used.has(alias?.length ? alias : name),
    ),
  }));
};
