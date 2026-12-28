import path from 'node:path';

import { OutputClient, type WriteModeProps } from '../types';
import {
  getContentMapperSchemasImportPath,
  getImportExtension,
  getSchemasImportPath,
  isString,
  isSyntheticDefaultImportsAllow,
  upath,
} from '../utils';
import { writeGeneratedFile } from './file';
import { generateImportsForBuilder } from './generate-imports-for-builder';
import {
  generateClientImports,
  generateOrvalHelperTypes,
  generateTargetMutatorImports,
  getTargetFileInfo,
  writeStandaloneSchemasFile,
} from './implementation-parts';
import { buildFlatMockIndexFiles, buildSplitMockFiles } from './mock-files';
import { generateTarget } from './target';

export async function writeSplitMode({
  builder,
  output,
  projectName,
  header,
  needSchema,
  generateSchemasInline,
  schemaTagMap,
  schemaOutputPlan,
}: WriteModeProps): Promise<string[]> {
  try {
    const {
      path: targetPath,
      filename,
      dirname,
      extension,
    } = getTargetFileInfo(builder, output);

    const target = await generateTarget(builder, output);
    const { imports, implementation, mockOutputsFull } = target;

    let implementationData = header;

    const schemaCustomImportPath = getSchemasImportPath(output.schemas);
    const relativeSchemasPath = output.schemas
      ? (schemaCustomImportPath ??
        // `output.schemas(.path)` is a directory. Resolve the relative import
        // to it directly (with the file extension kept) so the path stays
        // correct even when the directory does not exist on disk yet and when
        // its name contains a dot, e.g. `*.schemas` (#3624). Deriving it from
        // `getFileInfo(...).dirname` collapsed to `./.` in those cases.
        upath.getRelativeImportPath(
          targetPath,
          isString(output.schemas) ? output.schemas : output.schemas.path,
          true,
        ))
      : (getContentMapperSchemasImportPath(output, targetPath) ??
        './' +
          filename +
          '.schemas' +
          getImportExtension(output.schemaFileExtension, output.tsconfig));

    const schemasTarget = output.schemas
      ? // `output.schemas(.path)` already *is* the schemas directory. Use it
        // directly rather than `getFileInfo(...).dirname`, which collapses to
        // the parent directory when the name contains a dot, e.g. `*.schemas`
        // (#3624) — that broke the mock files' schema imports derived from
        // `schemasTarget` via `resolveMockSchemasPath`. For a dot-free name
        // `getFileInfo(...).dirname` returns the same directory, so existing
        // output is unchanged.
        isString(output.schemas)
        ? output.schemas
        : output.schemas.path
      : path.join(
          dirname,
          filename +
            '.schemas' +
            getImportExtension(output.schemaFileExtension, output.tsconfig),
        );

    const isAllowSyntheticDefaultImports = isSyntheticDefaultImportsAllow(
      output.tsconfig,
    );

    const importsForBuilder = generateImportsForBuilder(
      output,
      imports,
      relativeSchemasPath,
      schemaTagMap,
      schemaOutputPlan,
    );

    implementationData += await generateClientImports({
      builder,
      output,
      implementation,
      imports: importsForBuilder,
      projectName,
      isAllowSyntheticDefaultImports,
    });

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

    implementationData += generateTargetMutatorImports(target, implementation);
    implementationData += generateOrvalHelperTypes(
      implementation,
      output.override.useReadonlyArrays,
    );
    implementationData += `\n${implementation}`;

    const implementationFilename =
      filename +
      (OutputClient.ANGULAR === output.client ? '.service' : '') +
      extension;

    const implementationPath = path.join(dirname, implementationFilename);
    await writeGeneratedFile(implementationPath, implementationData);

    const mockFiles = buildSplitMockFiles({
      builder,
      output,
      projectName,
      header,
      schemaTagMap,
      schemaOutputPlan,
      isAllowSyntheticDefaultImports,
      dirname,
      extension,
      schemasTarget,
      schemaCustomImportPath,
      mockOutputsFull,
      resolveFilePath: (mockDir, mockExtension) =>
        path.join(mockDir, `${filename}.${mockExtension}${extension}`),
    });

    const mockPaths: string[] = [];
    for (const { path: mockFilePath, content } of mockFiles) {
      await writeGeneratedFile(mockFilePath, content);
      mockPaths.push(mockFilePath);
    }

    const indexMockFiles = buildFlatMockIndexFiles(mockFiles, {
      filename,
      extension,
      output,
    });
    const indexMockPaths: string[] = [];
    for (const { path: indexMockPath, content } of indexMockFiles) {
      await writeGeneratedFile(indexMockPath, content);
      indexMockPaths.push(indexMockPath);
    }

    return [
      implementationPath,
      ...(schemasPath ? [schemasPath] : []),
      ...mockPaths,
      ...indexMockPaths,
    ];
  } catch (error) {
    throw new Error(
      `Oups... 🍻. An Error occurred while splitting => ${String(error)}`,
      { cause: error },
    );
  }
}
