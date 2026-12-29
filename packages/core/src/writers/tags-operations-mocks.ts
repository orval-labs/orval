import path from 'node:path';

import {
  type GeneratorOperationTarget,
  OutputMockType,
  type WriteModeProps,
} from '../types';
import { getImportExtension, kebab, pascal, upath } from '../utils';
import { writeGeneratedFile } from './file';
import { buildSplitMockFiles } from './mock-files';

export interface TagsOperationsMockIndexEntry {
  ext: OutputMockType;
  mockDir: string;
  operations: { tag: string; opName: string; handlerName: string }[];
}

interface WriteTagsOperationsMockFilesOptions extends Pick<
  WriteModeProps,
  'builder' | 'output' | 'projectName' | 'header' | 'schemaTagMap'
> {
  schemaOutputPlan: WriteModeProps['schemaOutputPlan'];
  isAllowSyntheticDefaultImports: boolean;
  tag: string;
  operation: GeneratorOperationTarget;
  dirname: string;
  extension: string;
  schemasTarget: string;
  schemaCustomImportPath?: string;
  // Shared across every tag and operation, written once by
  // `writeTagsOperationsMockIndexes`.
  mockIndexEntries: TagsOperationsMockIndexEntry[];
}

/**
 * Writes one mock file per generator for an operation in the
 * `tags-operations` modes (`<mockDir>/<tag>/<operation>.<msw|faker><ext>`),
 * and records it for the mock index. As in `split-tags-mode.ts`, when both
 * msw and faker are configured the `get<Op>ResponseMock` factories live in
 * the `.faker` file only, and the `.msw` file imports and re-exports them.
 *
 * @returns The paths of the mock files written.
 */
export async function writeTagsOperationsMockFiles({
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
}: WriteTagsOperationsMockFilesOptions): Promise<string[]> {
  const kebabOperation = kebab(operation.operationName);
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
    mockOutputsFull: operation.mockOutputsFull,
    skipEmpty: true,
    resolveFilePath: (mockDir, mockExtension) =>
      path.join(mockDir, tag, `${kebabOperation}.${mockExtension}${extension}`),
  });

  const mockPaths: string[] = [];

  for (const {
    path: mockFilePath,
    content,
    mockExtension,
    mockDir,
    handlerName,
  } of mockFiles) {
    await writeGeneratedFile(mockFilePath, content);
    mockPaths.push(mockFilePath);

    // The msw index re-exports each operation's handler by name, so an msw
    // output without one has nothing to list.
    if (mockExtension === OutputMockType.MSW && !handlerName) continue;

    let indexEntry = mockIndexEntries.find(
      (e) => e.ext === mockExtension && e.mockDir === mockDir,
    );
    if (!indexEntry) {
      indexEntry = { ext: mockExtension, mockDir, operations: [] };
      mockIndexEntries.push(indexEntry);
    }
    if (
      !indexEntry.operations.some(
        (o) => o.tag === tag && o.opName === kebabOperation,
      )
    ) {
      indexEntry.operations.push({
        tag,
        opName: kebabOperation,
        handlerName: handlerName ?? '',
      });
    }
  }

  return mockPaths;
}

/**
 * Writes the `<mockDir>/index.<msw|faker><ext>` mock indexes for the
 * `tags-operations` modes. Called once, after every tag has added its
 * operations to `mockIndexEntries`: the index lists operations from all tags,
 * so writing it per tag would let concurrent tags overwrite each other.
 *
 * @returns The paths of the indexes written.
 */
export async function writeTagsOperationsMockIndexes(
  mockIndexEntries: readonly TagsOperationsMockIndexEntry[],
  output: WriteModeProps['output'],
  extension: string,
): Promise<string[]> {
  if (!output.mock.indexMockFiles) return [];

  const mockImportExtension = getImportExtension(extension, output.tsconfig);
  const indexPaths: string[] = [];
  for (const { ext, mockDir, operations } of mockIndexEntries) {
    const indexPath = path.join(mockDir, `index.${ext}${extension}`);
    const indexContent = operations
      .toSorted(
        (a, b) =>
          a.tag.localeCompare(b.tag) || a.opName.localeCompare(b.opName),
      )
      .map(({ tag, opName, handlerName }) => {
        const localMockPath = upath.joinSafe(
          './',
          tag,
          opName + '.' + ext + mockImportExtension,
        );
        // Alias by `{tag, opName}` (this entry's dedup key, therefore always
        // unique) rather than re-exporting `handlerName` verbatim:
        // `handlerName` is derived from `operationName`, which a user's
        // `override.operationName` function can map to the same value for
        // multiple operations, producing two identically-named exports in
        // this shared barrel.
        const alias = `${pascal(tag)}${pascal(opName)}MockHandler`;
        return ext === OutputMockType.MSW
          ? `export { ${handlerName} as ${alias} } from '${localMockPath}'\n`
          : `export * from '${localMockPath}'\n`;
      })
      .join('');
    await writeGeneratedFile(indexPath, indexContent);
    indexPaths.push(indexPath);
  }
  return indexPaths;
}
