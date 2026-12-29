import path from 'node:path';

import { getSchemaLibrary } from '../generators/runtime-validation';
import {
  OutputClient,
  type GeneratorImport,
  type GeneratorSchema,
  type NormalizedOutputOptions,
  type OutputClientFunc,
  type WriteModeProps,
} from '../types';
import {
  getContentMapperSchemasImportPath,
  getFileInfo,
  getImportExtension,
  getSchemasImportPath,
  isString,
  isSyntheticDefaultImportsAllow,
  kebab,
  upath,
} from '../utils';
import { writeGeneratedFile } from './file';
import { generateImportsForBuilder } from './generate-imports-for-builder';
import {
  filterImportsUsedInImplementation,
  generateClientImports,
  generateInlineModelsWithImports,
  generateOrvalHelperTypes,
  generateTargetMutatorImports,
  getTargetFileInfo,
  rebaseRelativeImportPaths,
  writeStandaloneSchemasFile,
} from './implementation-parts';
import {
  type TagsOperationsMockIndexEntry,
  writeTagsOperationsMockFiles,
  writeTagsOperationsMockIndexes,
} from './tags-operations-mocks';
import {
  buildTagHelpersImport,
  createTransitiveSchemaResolver,
  generateTargetForTagsOperations,
} from './target-tags-operations';

const SUPPORTED_CLIENTS = new Set<string>([
  OutputClient.REACT_QUERY,
  OutputClient.SVELTE_QUERY,
  OutputClient.VUE_QUERY,
  OutputClient.SWR,
  OutputClient.FETCH,
]);

export function assertClientSupportsTagsOperations(
  client: OutputClient | OutputClientFunc,
  mode: string,
): void {
  if (typeof client !== 'string' || !SUPPORTED_CLIENTS.has(client)) {
    const clientLabel = typeof client === 'string' ? client : 'custom';
    throw new Error(
      `Output mode '${mode}' is not supported with the '${clientLabel}' client. ` +
        `It requires operations that compile to standalone functions ` +
        `(react-query, svelte-query, vue-query, swr, fetch); '${clientLabel}' ` +
        `groups operations into a shared structure. Use 'tags' or ` +
        `'tags-split' instead.`,
    );
  }
}

/**
 * The fetch factory (`httpClientInjection: 'factory'`) opens and closes one
 * closure around a module's operations, which per-operation files cannot hold.
 */
export function assertNoFetchFactoryInjection(
  output: NormalizedOutputOptions,
  mode: string,
): void {
  if (
    output.client === OutputClient.FETCH &&
    output.override.fetch.httpClientInjection === 'factory'
  ) {
    throw new Error(
      `Output mode '${mode}' is not supported with ` +
        `'override.fetch.httpClientInjection: factory', which wraps a ` +
        `module's operations in one factory. Use 'single', 'split', 'tags' ` +
        `or 'tags-split' instead.`,
    );
  }
}

/**
 * Writes an operation's transitively referenced component schemas to a sibling
 * `<operation>.schemas<ext>` file and reroutes local schema imports to it.
 */
async function writeOperationSchemas({
  resolveSchemas,
  implementationImports,
  tagDir,
  operationFilename,
  dirname,
  header,
  output,
}: {
  resolveSchemas: (names: readonly string[]) => GeneratorSchema[];
  implementationImports: GeneratorImport[];
  tagDir: string;
  operationFilename: string;
  dirname: string;
  header: string;
  output: NormalizedOutputOptions;
}): Promise<{
  resolvedImports: GeneratorImport[];
  operationSchemasPath?: string;
}> {
  const directSchemaNames = implementationImports
    .filter((imp) => !imp.importPath)
    .map((imp) => imp.name);
  const operationSchemas = resolveSchemas(directSchemaNames);
  if (operationSchemas.length === 0) {
    return { resolvedImports: implementationImports };
  }

  const operationSchemasPath = path.join(
    tagDir,
    `${operationFilename}.schemas${output.schemaFileExtension}`,
  );
  const operationSchemasImportPath =
    './' +
    operationFilename +
    '.schemas' +
    getImportExtension(output.schemaFileExtension, output.tsconfig);

  await writeGeneratedFile(
    operationSchemasPath,
    header +
      generateInlineModelsWithImports(operationSchemas, {
        rebase: (imports) =>
          rebaseRelativeImportPaths(imports, {
            dirname,
            importerPath: operationSchemasPath,
          }),
      }),
  );

  const referencedSchemaNames = new Set(operationSchemas.map((s) => s.name));
  // The sibling file holds TypeScript models. A validator used at runtime
  // must come from the schema module, even when it also types the request.
  if (getSchemaLibrary(output)) {
    for (const imp of implementationImports) {
      if (!imp.importPath && imp.values) referencedSchemaNames.delete(imp.name);
    }
  }
  const resolvedImports = implementationImports.map((imp) =>
    !imp.importPath && referencedSchemaNames.has(imp.name)
      ? { ...imp, importPath: operationSchemasImportPath }
      : imp,
  );

  return { resolvedImports, operationSchemasPath };
}

/**
 * Shared writer for `tags-operations` and `tags-operations-split`. Both emit
 * one runtime file per operation under `<dir>/<tag>/<operation><ext>` plus
 * per-tag and root barrels; `splitOperationSchemas` additionally extracts each
 * operation's transitively referenced component schemas into a sibling
 * `<operation>.schemas<ext>` file.
 */
export async function writeTagsOperations(
  {
    builder,
    output,
    projectName,
    header,
    needSchema,
    generateSchemasInline,
    schemaTagMap,
    schemaOutputPlan,
  }: WriteModeProps,
  {
    mode,
    splitOperationSchemas = false,
  }: {
    mode: 'tags-operations' | 'tags-operations-split';
    splitOperationSchemas?: boolean;
  },
): Promise<string[]> {
  assertClientSupportsTagsOperations(output.client, mode);
  assertNoFetchFactoryInjection(output, mode);

  const { filename, dirname, extension } = getTargetFileInfo(builder, output);
  const target = await generateTargetForTagsOperations(builder, output);
  const isAllowSyntheticDefaultImports = isSyntheticDefaultImportsAllow(
    output.tsconfig,
  );

  // Operation files live one directory deeper than `dirname` (under their
  // tag subdirectory), so relative import paths need an extra `../` step —
  // matching how `split-tags-mode.ts` resolves paths for its per-tag
  // subdirectories.
  const schemaCustomImportPath = getSchemasImportPath(output.schemas);
  const schemasPathRelative = output.schemas
    ? (schemaCustomImportPath ??
      upath.getRelativeImportPath(
        path.join(dirname, 'tag', filename + extension),
        getFileInfo(
          isString(output.schemas) ? output.schemas : output.schemas.path,
          { extension: output.fileExtension },
        ).dirname,
        true,
      ))
    : '../' +
      filename +
      '.schemas' +
      getImportExtension(output.schemaFileExtension, output.tsconfig);

  const schemasTarget = output.schemas
    ? getFileInfo(
        isString(output.schemas) ? output.schemas : output.schemas.path,
        { extension: output.fileExtension },
      ).dirname
    : path.join(
        dirname,
        filename +
          '.schemas' +
          getImportExtension(output.schemaFileExtension, output.tsconfig),
      );

  const schemasPath =
    !output.schemas && needSchema
      ? path.join(dirname, filename + '.schemas' + output.schemaFileExtension)
      : undefined;

  await writeStandaloneSchemasFile({
    schemasPath,
    header,
    schemas: builder.schemas,
    generateSchemasInline,
  });

  // The content mapper serves the models, so none are split per operation.
  const resolveSchemas =
    !splitOperationSchemas || output.contentMapper?.schemas
      ? undefined
      : createTransitiveSchemaResolver(builder.schemas);

  const tagEntries = Object.entries(target).toSorted(([a], [b]) =>
    a.localeCompare(b),
  );

  // Accumulated across every tag and written once after `Promise.all`
  // resolves so concurrent tags do not overwrite the shared mock index.
  const mockIndexEntries: TagsOperationsMockIndexEntry[] = [];

  const generatedFilePathsArray = await Promise.all(
    tagEntries.map(async ([tag, { helpers, operations }]) => {
      try {
        const tagDir = path.join(dirname, tag);
        const helperPath = path.join(tagDir, `${tag}.helpers${extension}`);
        const hasHelpers = helpers.implementation.trim().length > 0;
        const helperImportPath =
          './' +
          tag +
          '.helpers' +
          getImportExtension(extension, output.tsconfig);

        if (hasHelpers) {
          await writeGeneratedFile(helperPath, header + helpers.implementation);
        }

        const operationFilePaths = await Promise.all(
          operations.map(async (operation) => {
            const operationFilename = kebab(operation.operationName);
            const implementationPath = path.join(
              tagDir,
              `${operationFilename}${extension}`,
            );

            const implementationImports = rebaseRelativeImportPaths(
              filterImportsUsedInImplementation(
                operation.imports,
                operation.implementation,
              ),
              { dirname, importerPath: implementationPath },
            );

            const { resolvedImports, operationSchemasPath } = resolveSchemas
              ? await writeOperationSchemas({
                  resolveSchemas,
                  implementationImports,
                  tagDir,
                  operationFilename,
                  dirname,
                  header,
                  output,
                })
              : { resolvedImports: implementationImports };

            const importsForBuilder = generateImportsForBuilder(
              output,
              resolvedImports,
              // From the operation file itself: the spec can sit anywhere.
              getContentMapperSchemasImportPath(output, implementationPath) ??
                schemasPathRelative,
              schemaTagMap,
              schemaOutputPlan,
            );

            let data = header;
            if (hasHelpers) {
              data += buildTagHelpersImport(
                helpers,
                helperImportPath,
                operation.implementation,
              );
            }
            data += await generateClientImports({
              builder,
              output,
              implementation: operation.implementation,
              imports: importsForBuilder,
              projectName,
              isAllowSyntheticDefaultImports,
            });
            data += generateTargetMutatorImports(
              operation,
              operation.implementation,
              true,
            );
            data += '\n\n';
            data += generateOrvalHelperTypes(
              operation.implementation,
              output.override.useReadonlyArrays,
            );
            data += operation.implementation;

            await writeGeneratedFile(implementationPath, data);

            const extraPaths = await writeTagsOperationsMockFiles({
              builder,
              output,
              projectName,
              header,
              schemaTagMap,
              schemaOutputPlan,
              isAllowSyntheticDefaultImports,
              tag,
              operation,
              dirname,
              extension,
              schemasTarget,
              schemaCustomImportPath,
              mockIndexEntries,
            });

            return {
              operationFilename,
              paths: [
                implementationPath,
                ...(operationSchemasPath ? [operationSchemasPath] : []),
                ...extraPaths,
              ],
            };
          }),
        );

        const indexPaths: string[] = [];
        if (output.indexFiles) {
          const importExtension = getImportExtension(
            extension,
            output.tsconfig,
          );
          // Re-export only runtime files, not per-operation `.schemas` files,
          // so shared component schemas (e.g. `Error`) don't trigger ambiguous
          // wildcard re-exports.
          const barrelContent = operationFilePaths
            .map(
              ({ operationFilename }) =>
                `export * from './${operationFilename}${importExtension}';\n`,
            )
            .join('');
          const indexPath = path.join(tagDir, `index${extension}`);
          await writeGeneratedFile(indexPath, barrelContent);
          indexPaths.push(indexPath);
        }

        return [
          ...(hasHelpers ? [helperPath] : []),
          ...operationFilePaths.flatMap(({ paths }) => paths),
          ...indexPaths,
        ];
      } catch (error) {
        throw new Error(
          `Oups... 🍻. An Error occurred while writing tag ${tag} => ${String(error)}`,
          { cause: error },
        );
      }
    }),
  );

  const mockIndexPaths = await writeTagsOperationsMockIndexes(
    mockIndexEntries,
    output,
    extension,
  );

  let rootIndexPath: string | undefined;
  if (output.indexFiles) {
    const importExtension = getImportExtension(extension, output.tsconfig);
    const rootBarrelContent = tagEntries
      .map(([tag]) => `export * from './${tag}/index${importExtension}';\n`)
      .join('');
    rootIndexPath = path.join(dirname, `index${extension}`);
    await writeGeneratedFile(rootIndexPath, rootBarrelContent);
  }

  return [
    ...(schemasPath ? [schemasPath] : []),
    ...(rootIndexPath ? [rootIndexPath] : []),
    ...generatedFilePathsArray.flat(),
    ...mockIndexPaths,
  ];
}
