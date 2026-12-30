import path from 'node:path';

import { generateModelsInline } from '../generators';
import { OutputMockType, type WriteModeProps } from '../types';
import {
  getContentMapperSchemasImportPath,
  getFileInfo,
  getSchemasImportPath,
  hasSchemaDefinition,
  isFunction,
  isString,
  isSyntheticDefaultImportsAllow,
  upath,
} from '../utils';
import { writeGeneratedFile } from './file';
import {
  getFinalizeMockImplementationOptions,
  filterLocalStrictMockTypeImports,
} from './finalize-mock-implementation';
import { generateImportsForBuilder } from './generate-imports-for-builder';
import {
  filterImportsUsedInImplementation,
  generateClientImports,
  generateInlineModelImports,
  generateOrvalHelperTypes,
  generateTargetMutatorImports,
  getTargetFileInfo,
} from './implementation-parts';
import {
  buildFlatMockIndexFiles,
  buildMockFiles,
  finalizeInlineMockImplementation,
  promoteInlineMockRuntimeImports,
} from './mock-files';
import {
  collectRecoveredSchemaFactoryImports,
  mergeGeneratorImports,
} from './mock-imports';
import { collapseInlineMockOutputs } from './mock-outputs';
import { generateTarget } from './target';

export interface GeneratedFile {
  path: string;
  content: string;
}

export async function writeSingleMode(
  props: WriteModeProps,
): Promise<string[]> {
  try {
    const files = await generateSingleMode(props);

    for (const file of files) {
      await writeGeneratedFile(file.path, file.content);
    }

    return files.map((file) => file.path);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'unknown error';
    throw new Error(
      `Oups... 🍻. An Error occurred while writing file => ${errorMsg}`,
      { cause: error },
    );
  }
}

/**
 * Builds the files of the `single` mode without writing them.
 */
export async function generateSingleMode({
  builder,
  output,
  projectName,
  header,
  needSchema,
  generateSchemasInline,
  schemaTagMap,
  schemaOutputPlan,
}: WriteModeProps): Promise<GeneratedFile[]> {
  const {
    path: targetPath,
    filename,
    dirname,
    extension,
  } = getTargetFileInfo(builder, output);

  const target = await generateTarget(builder, output);

  const { imports, mockOutputs: rawMockOutputs, implementation } = target;

  const isAllowSyntheticDefaultImports = isSyntheticDefaultImportsAllow(
    output.tsconfig,
  );

  // Mock code lands in sibling `<target>.msw.ts` / `<target>.faker.ts`
  // files by default, matching `split`/`tags-split`. `mock.inline: true`
  // opts back into appending mock code to the implementation file.
  const shouldDeinlineMocks = !output.mock.inline;

  const schemaCustomImportPath = getSchemasImportPath(output.schemas);
  const schemasPath = output.schemas
    ? (schemaCustomImportPath ??
      upath.getRelativeImportPath(
        targetPath,
        getFileInfo(
          isString(output.schemas) ? output.schemas : output.schemas.path,
          { extension: output.fileExtension },
        ).dirname,
      ))
    : getContentMapperSchemasImportPath(output, targetPath);

  const relativeSchemasPath =
    schemasPath ??
    './' + filename + '.schemas' + extension.replace(/\.ts$/, '');

  const schemasTarget = output.schemas
    ? getFileInfo(
        isString(output.schemas) ? output.schemas : output.schemas.path,
        { extension: output.fileExtension },
      ).dirname
    : targetPath;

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

  const importsForBuilder = schemasPath
    ? generateImportsForBuilder(
        output,
        normalizedImports,
        relativeSchemasPath,
        schemaTagMap,
        schemaOutputPlan,
      )
    : generateImportsForBuilder(
        output,
        normalizedImports.filter((imp) => !!imp.importPath),
        '.',
      );

  data += await generateClientImports({
    builder,
    output,
    implementation,
    imports: importsForBuilder,
    projectName,
    isAllowSyntheticDefaultImports,
  });

  if (!shouldDeinlineMocks) {
    for (const mockOutput of collapsedMockOutputs) {
      const entry = output.mock.generators.find(
        (g) => !isFunction(g) && g.type === mockOutput.type,
      );
      const finalizeMockOptions = getFinalizeMockImplementationOptions(
        { spec: builder.spec, output },
        mockOutput,
      );
      const finalizedMockImplementation = builder.finalizeMockImplementation
        ? builder.finalizeMockImplementation(
            mockOutput.implementation,
            finalizeMockOptions,
          )
        : mockOutput.implementation;
      const usesSchemaFactories =
        !!entry &&
        !isFunction(entry) &&
        entry.type === OutputMockType.FAKER &&
        entry.schemas === true;
      const recoveredSchemaFactoryImports =
        usesSchemaFactories && output.schemas
          ? collectRecoveredSchemaFactoryImports(
              finalizedMockImplementation,
              builder.schemas.filter(hasSchemaDefinition).map((s) => s.name),
            )
          : [];
      const filteredMockImports = filterLocalStrictMockTypeImports(
        mergeGeneratorImports(
          mockOutput.imports,
          recoveredSchemaFactoryImports,
        ).filter(
          (impMock) =>
            !normalizedImports.some(
              (imp) =>
                imp.name === impMock.name &&
                (imp.alias ?? '') === (impMock.alias ?? ''),
            ),
        ),
        finalizeMockOptions.strictSchemaTypeNames,
      );
      const importsMockForBuilder = schemasPath
        ? generateImportsForBuilder(
            output,
            filteredMockImports,
            relativeSchemasPath,
            schemaTagMap,
            schemaOutputPlan,
            targetPath,
          )
        : generateImportsForBuilder(
            output,
            filteredMockImports.filter((imp) => !!imp.importPath),
            '.',
          );
      data += builder.importsMock({
        implementation: finalizedMockImplementation,
        imports: importsMockForBuilder,
        projectName,
        hasSchemaDir: !!output.schemas,
        isAllowSyntheticDefaultImports,
        options: entry && !isFunction(entry) ? entry : undefined,
      });
    }
  }

  data += generateTargetMutatorImports(target, implementation);

  const inlineModels =
    !output.schemas && needSchema && !generateSchemasInline
      ? generateModelsInline(builder.schemas)
      : '';
  if (inlineModels) {
    data += generateInlineModelImports(builder.schemas, inlineModels, {
      precedingContent: data,
    });
  }

  data += generateOrvalHelperTypes(implementation, {
    spec: builder.spec,
    output,
  });

  if (!output.schemas && needSchema) {
    data += generateSchemasInline
      ? generateSchemasInline(data, implementation)
      : inlineModels;
  }

  data += `${implementation.trim()}\n`;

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

  const files: GeneratedFile[] = [{ path: targetPath, content: data }];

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
        path.join(mockDir, `${filename}.${mockExtension}${extension}`),
    });

    for (const { path: mockFilePath, content } of mockFiles) {
      files.push({ path: mockFilePath, content });
    }

    files.push(
      ...buildFlatMockIndexFiles(mockFiles, { filename, extension, output }),
    );
  }

  return files;
}
