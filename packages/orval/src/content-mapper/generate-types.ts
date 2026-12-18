import {
  generateImports,
  generateModelsInline,
  type NormalizedOptions,
  withMutatorSourceCache,
} from '@orval/core';

import { importSpecs } from '../import-specs';
import { getHeader } from '../write-specs';

/**
 * Generate what the content mapper returns for a single Orval project, without
 * writing any file. It differs from the files a normal run writes: it holds
 * only types, and enums are unions.
 *
 * The content holds the models of `components` and the types derived from the
 * operations (parameters, request bodies and responses), after the imports of
 * the types they take from other packages. Client functions, mocks, factory
 * methods and validation schemas are not generated, so the options that place
 * or post-process files (`output.target`, `mode`, `schemas`, `workspace`,
 * `mock`, `clean`, formatter, hooks, docs) have no effect.
 *
 * @param workspace - Absolute or relative workspace path used to resolve imports.
 * @param options - Normalized generation options for this project.
 * @param projectName - Optional project name used in generation.
 * @param specContent - The text of the spec file, read in place of the file
 *   itself, such as an unsaved edit. Relative `$ref`s still resolve from the
 *   file's folder.
 * @returns The generated content.
 *
 * @example
 * const content = await generateContentMapperOutput(process.cwd(), normalizedOptions);
 */
export async function generateContentMapperOutput(
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
  { specContent }: { specContent?: string } = {},
): Promise<string> {
  // Without `output.target` the API builder takes its schemas-only path: it
  // collects the types derived from the operations but generates no client.
  // The field is typed as a string, and the builder tests it for truthiness.
  const typesOnlyOptions: NormalizedOptions = {
    ...options,
    output: {
      ...options.output,
      target: '',
      schemas: undefined,
      operationSchemas: undefined,
      workspace: undefined,
      mock: { ...options.output.mock, generators: [] },
      factoryMethods: undefined,
      // `const` and `enum` emit runtime values, which a content without a
      // runtime module cannot provide.
      override: { ...options.output.override, enumGenerationType: 'union' },
    },
  };

  return withMutatorSourceCache(async () => {
    const builder = await importSpecs(
      workspace,
      typesOnlyOptions,
      projectName,
      { specContent },
    );

    // The models are written together, so only the imports of other packages,
    // such as an `override.formatType` type, are kept.
    const packageImports = builder.schemas
      .flatMap((schema) => schema.imports)
      .filter((imp) => imp.importPath !== undefined);

    return (
      getHeader(typesOnlyOptions.output.override.header, builder.info) +
      generateImports({ imports: packageImports }) +
      (packageImports.length > 0 ? '\n\n' : '') +
      generateModelsInline(builder.schemas)
    );
  });
}
