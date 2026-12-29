import path from 'node:path';

import type { WriteModeProps } from '../types';
import {
  getContentMapperSchemasImportPath,
  getFileInfo,
  getImportExtension,
  getSchemasImportPath,
  isFunction,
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
  generateOrvalHelperTypes,
  generateTargetMutatorImports,
  getTargetFileInfo,
  writeStandaloneSchemasFile,
} from './implementation-parts';
import {
  assertUniqueTagMockHandlers,
  buildMockFiles,
  finalizeInlineMockImplementation,
  promoteInlineMockRuntimeImports,
  recordTagMockIndexEntry,
  type TagMockIndexEntry,
  writeTagMockIndexes,
} from './mock-files';
import { collapseInlineMockOutputs } from './mock-outputs';
import { getMockHandlersName } from './mock-utils';
import { generateTargetForTags } from './target-tags';

export async function writeTagsMode({
  builder,
  output,
  projectName,
  header,
  needSchema,
  generateSchemasInline,
  schemaTagMap,
  schemaOutputPlan,
}: WriteModeProps): Promise<string[]> {
  const {
    path: targetPath,
    filename,
    dirname,
    extension,
  } = getTargetFileInfo(builder, output);

  const target = await generateTargetForTags(builder, output);
  const isAllowSyntheticDefaultImports = isSyntheticDefaultImportsAllow(
    output.tsconfig,
  );

  // Mock code lands in `<tag>/<tag>.msw.ts` / `<tag>/<tag>.faker.ts` next to
  // each tag's implementation file by default, matching `split`/`tags-split`.
  // `mock.inline: true` opts back into appending it to the implementation file.
  const shouldDeinlineMocks = !output.mock.inline;
  const mockIndexEntries: TagMockIndexEntry[] = [];

  const schemaCustomImportPath = getSchemasImportPath(output.schemas);
  const schemasPathRelative = output.schemas
    ? (schemaCustomImportPath ??
      upath.getRelativeImportPath(
        targetPath,
        getFileInfo(
          isString(output.schemas) ? output.schemas : output.schemas.path,
          { extension: output.fileExtension },
        ).dirname,
      ))
    : (getContentMapperSchemasImportPath(output, targetPath) ??
      './' +
        filename +
        '.schemas' +
        getImportExtension(output.schemaFileExtension, output.tsconfig));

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

  const tagEntries = Object.entries(target).toSorted(([a], [b]) =>
    a.localeCompare(b),
  );

  if (shouldDeinlineMocks) {
    assertUniqueTagMockHandlers(tagEntries, output, kebab);
  }

  // Every tag shares one schemas file, so it is written once. Without tags it
  // is written only for schemas the client generates itself.
  const schemasPath =
    !output.schemas &&
    needSchema &&
    (tagEntries.length > 0 || generateSchemasInline !== undefined)
      ? path.join(dirname, filename + '.schemas' + output.schemaFileExtension)
      : undefined;

  await writeStandaloneSchemasFile({
    schemasPath,
    header,
    schemas: builder.schemas,
    generateSchemasInline,
  });

  const generatedFilePathsArray = await Promise.all(
    tagEntries.map(async ([tag, target]) => {
      try {
        const { imports, implementation, mockOutputs: rawMockOutputs } = target;

        const implementationImports = filterImportsUsedInImplementation(
          imports,
          implementation,
        );

        const collapsedMockOutputs = shouldDeinlineMocks
          ? []
          : collapseInlineMockOutputs(rawMockOutputs);

        const normalizedImports = shouldDeinlineMocks
          ? implementationImports
          : promoteInlineMockRuntimeImports(
              implementationImports,
              collapsedMockOutputs,
            );

        let data = header;

        const importsForBuilder = generateImportsForBuilder(
          output,
          normalizedImports,
          schemasPathRelative,
          schemaTagMap,
          schemaOutputPlan,
        );

        data += await generateClientImports({
          builder,
          output,
          implementation,
          imports: importsForBuilder,
          projectName,
          isAllowSyntheticDefaultImports,
        });

        const kebabTag = kebab(tag);
        const implementationPath = path.join(
          dirname,
          `${kebabTag}${extension}`,
        );

        if (!shouldDeinlineMocks) {
          for (const mockOutput of collapsedMockOutputs) {
            const entry = output.mock.generators.find(
              (g) => !isFunction(g) && g.type === mockOutput.type,
            );
            const importsMockForBuilder = generateImportsForBuilder(
              output,
              mockOutput.imports.filter(
                (impMock) =>
                  !normalizedImports.some(
                    (imp) =>
                      imp.name === impMock.name &&
                      (imp.alias ?? '') === (impMock.alias ?? ''),
                  ),
              ),
              schemasPathRelative,
              schemaTagMap,
              schemaOutputPlan,
              implementationPath,
            );

            data += builder.importsMock({
              implementation: mockOutput.implementation,
              imports: importsMockForBuilder,
              projectName,
              hasSchemaDir: !!output.schemas,
              isAllowSyntheticDefaultImports,
              options: entry && !isFunction(entry) ? entry : undefined,
            });
          }
        }

        data += generateTargetMutatorImports(target, implementation);
        data += '\n\n';
        data += generateOrvalHelperTypes(
          implementation,
          output.override.useReadonlyArrays,
        );
        data += implementation;

        if (!shouldDeinlineMocks) {
          const finalizedImplementationMock = finalizeInlineMockImplementation(
            builder,
            output,
            collapsedMockOutputs,
          );
          if (finalizedImplementationMock !== undefined) {
            data += '\n\n';
            data += finalizedImplementationMock;
          }
        }

        await writeGeneratedFile(implementationPath, data);

        const extraPaths: string[] = [];

        if (shouldDeinlineMocks) {
          const mockFiles = buildMockFiles({
            builder,
            output,
            projectName,
            header,
            schemaTagMap,
            schemaOutputPlan,
            isAllowSyntheticDefaultImports,
            dirname,
            schemasTarget,
            schemaCustomImportPath,
            mockOutputs: rawMockOutputs,
            resolveFilePath: (mockDir, mockExtension) =>
              path.join(
                mockDir,
                kebabTag,
                `${kebabTag}.${mockExtension}${extension}`,
              ),
          });

          for (const {
            path: mockFilePath,
            content,
            mockExtension,
            mockDir,
          } of mockFiles) {
            await writeGeneratedFile(mockFilePath, content);
            extraPaths.push(mockFilePath);
            recordTagMockIndexEntry(
              mockIndexEntries,
              mockExtension,
              mockDir,
              kebabTag,
              getMockHandlersName(kebabTag, target.mockHandlersName),
            );
          }
        }

        return [implementationPath, ...extraPaths];
      } catch (error) {
        throw new Error(
          `Oups... 🍻. An Error occurred while writing tag ${tag} => ${String(error)}`,
          { cause: error },
        );
      }
    }),
  );

  const mockIndexPaths = shouldDeinlineMocks
    ? await writeTagMockIndexes(mockIndexEntries, output, extension)
    : [];

  return [
    ...new Set([
      ...generatedFilePathsArray.flat(),
      ...mockIndexPaths,
      ...(schemasPath ? [schemasPath] : []),
    ]),
  ];
}
