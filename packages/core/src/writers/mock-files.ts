import path from 'node:path';

import {
  type GeneratorImport,
  type GeneratorMockOutput,
  type GeneratorMockOutputFull,
  type MswMockOptions,
  OutputMockType,
  type WriteModeProps,
} from '../types';
import {
  getContentMapperSchemasImportPath,
  getImportExtension,
  hasSchemaDefinition,
  isFunction,
  upath,
} from '../utils';
import { getMockFileExtensionByTypeName } from '../utils/file-extensions';
import { writeGeneratedFile } from './file';
import {
  filterLocalStrictMockTypeImports,
  getFinalizeMockImplementationOptions,
} from './finalize-mock-implementation';
import { generateImportsForBuilder } from './generate-imports-for-builder';
import {
  collectRecoveredSchemaFactoryImports,
  mergeGeneratorImports,
} from './mock-imports';
import {
  buildCrossFileFakerImports,
  buildFakerReexportStatement,
  collapseMswFakerFullOutputs,
  flattenMockOutput,
} from './mock-outputs';
import {
  assertUniqueMockHandlerNames,
  getFakerEntry,
  getMockDir,
  getMockHandlersName,
  resolveMockSchemasPath,
} from './mock-utils';

export interface BuiltMockFile {
  path: string;
  content: string;
  mockExtension: OutputMockType;
  mockDir: string;
  handlerName?: string;
}

export interface TagMockIndexEntry {
  ext: OutputMockType;
  mockDir: string;
  /** Tag directory → name of the tag's MSW handler list. */
  tags: Map<string, string>;
}

interface BuildMockFilesBaseOptions extends Pick<
  WriteModeProps,
  | 'builder'
  | 'output'
  | 'projectName'
  | 'header'
  | 'schemaTagMap'
  | 'schemaOutputPlan'
> {
  isAllowSyntheticDefaultImports: boolean;
  dirname: string;
  schemasTarget: string;
  schemaCustomImportPath?: string;
  resolveFilePath: (mockDir: string, mockExtension: OutputMockType) => string;
}

function renderMockFile({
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
  resolveFilePath,
  mockOutput,
  resolveCrossFileFakerImports,
  handlerName,
}: BuildMockFilesBaseOptions & {
  mockOutput: GeneratorMockOutput;
  resolveCrossFileFakerImports?: (
    mockFilePath: string,
    implementation: string,
  ) => GeneratorImport[];
  handlerName?: string;
}): BuiltMockFile | undefined {
  const rawEntry = output.mock.generators.find((g) =>
    isFunction(g)
      ? mockOutput.type === OutputMockType.MSW
      : g.type === mockOutput.type,
  );
  if (!rawEntry) return undefined;

  const mockExtension = getMockFileExtensionByTypeName(rawEntry);
  const mockDir = getMockDir(rawEntry, output.mock) ?? dirname;
  const mockFilePath = resolveFilePath(mockDir, mockExtension);

  const mockRelativeSchemasPath =
    getContentMapperSchemasImportPath(output, mockFilePath) ??
    schemaCustomImportPath ??
    resolveMockSchemasPath(mockFilePath, schemasTarget);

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
    !isFunction(rawEntry) &&
    rawEntry.type === OutputMockType.FAKER &&
    rawEntry.schemas === true;
  const recoveredSchemaFactoryImports =
    usesSchemaFactories && output.schemas
      ? collectRecoveredSchemaFactoryImports(
          finalizedMockImplementation,
          builder.schemas.filter(hasSchemaDefinition).map((s) => s.name),
        )
      : [];

  const crossFileFakerImports =
    resolveCrossFileFakerImports?.(mockFilePath, mockOutput.implementation) ??
    [];

  const importsMockForBuilder = generateImportsForBuilder(
    output,
    filterLocalStrictMockTypeImports(
      mergeGeneratorImports(
        mockOutput.imports,
        recoveredSchemaFactoryImports,
        crossFileFakerImports,
      ),
      finalizeMockOptions.strictSchemaTypeNames,
    ),
    mockRelativeSchemasPath,
    schemaTagMap,
    schemaOutputPlan,
    mockFilePath,
  );

  const content =
    header +
    builder.importsMock({
      implementation: finalizedMockImplementation,
      imports: importsMockForBuilder,
      projectName,
      hasSchemaDir: !!output.schemas,
      isAllowSyntheticDefaultImports,
      options: isFunction(rawEntry) ? undefined : rawEntry,
    }) +
    // Re-export the factories so importing them from the msw file keeps working.
    buildFakerReexportStatement(crossFileFakerImports) +
    `\n${finalizedMockImplementation}`;

  return {
    path: mockFilePath,
    content,
    mockExtension,
    mockDir,
    handlerName,
  };
}

/**
 * Renders one mock file per generator for modes without MSW/Faker cross-file
 * factory splitting (`single`, `tags`). Pure — callers decide whether to write
 * the returned files to disk or return them in memory.
 */
export function buildMockFiles({
  mockOutputs,
  ...base
}: BuildMockFilesBaseOptions & {
  mockOutputs: readonly GeneratorMockOutput[];
}): BuiltMockFile[] {
  return mockOutputs.flatMap((mockOutput) => {
    const file = renderMockFile({ ...base, mockOutput });
    return file ? [file] : [];
  });
}

/**
 * Collapses MSW and Faker outputs so response factories live only in `.faker`,
 * wires cross-file imports and re-exports into `.msw`, and renders each mock
 * file for the split modes (`split`, `tags-split`, `tags-operations*`).
 */
export function buildSplitMockFiles({
  mockOutputsFull,
  extension,
  skipEmpty = false,
  ...base
}: BuildMockFilesBaseOptions & {
  mockOutputsFull: GeneratorMockOutputFull[];
  extension: string;
  skipEmpty?: boolean;
}): BuiltMockFile[] {
  const mswGeneratorEntry = base.output.mock.generators.find(
    (g): g is MswMockOptions => !isFunction(g) && g.type === OutputMockType.MSW,
  );
  const collapsedFull = collapseMswFakerFullOutputs(mockOutputsFull, {
    mswOperationResponses: mswGeneratorEntry?.operationResponses,
  });

  const fakerFull = collapsedFull.find((m) => m.type === OutputMockType.FAKER);
  // Only import from the faker file when the collapse actually moved the
  // factories there; importing names that are still declared locally would
  // clash.
  const mswFactoriesMoved =
    !!fakerFull &&
    collapsedFull.some(
      (m) =>
        m.type === OutputMockType.MSW &&
        m.implementation.function.trim().length === 0,
    );
  const fakerImplementation = fakerFull
    ? fakerFull.implementation.function + fakerFull.implementation.handler
    : '';
  const fakerEntry = getFakerEntry(base.output.mock);
  const fakerDir = fakerEntry
    ? (getMockDir(fakerEntry, base.output.mock) ?? base.dirname)
    : base.dirname;
  const fakerFilePath = base.resolveFilePath(fakerDir, OutputMockType.FAKER);
  const fakerImportExtension = getImportExtension(
    extension,
    base.output.tsconfig,
  );

  const files: BuiltMockFile[] = [];
  for (const fullOutput of collapsedFull) {
    const mockOutput = flattenMockOutput(fullOutput);
    if (skipEmpty && mockOutput.implementation.trim().length === 0) continue;

    const file = renderMockFile({
      ...base,
      mockOutput,
      handlerName: fullOutput.implementation.handlerName,
      resolveCrossFileFakerImports:
        mswFactoriesMoved && mockOutput.type === OutputMockType.MSW
          ? (mockFilePath, implementation) =>
              buildCrossFileFakerImports(
                mockFilePath,
                fakerFilePath,
                implementation,
                fakerImplementation,
                fakerImportExtension,
                fakerEntry?.importPath,
              )
          : undefined,
    });
    if (file) files.push(file);
  }
  return files;
}

/**
 * Returns a copy of `imports` with any binding promoted to a value import when
 * an inline mock imports the same binding at runtime (e.g. an enum or constant).
 */
export function promoteInlineMockRuntimeImports(
  imports: readonly GeneratorImport[],
  collapsedMockOutputs: readonly GeneratorMockOutput[],
): GeneratorImport[] {
  const runtimeImports = new Set(
    collapsedMockOutputs
      .flatMap((m) => m.imports)
      .filter(
        (imp) =>
          imp.values ||
          imp.isConstant ||
          imp.default ||
          imp.namespaceImport ||
          imp.syntheticDefaultImport,
      )
      .map((imp) => `${imp.name}\0${imp.alias ?? ''}`),
  );

  return imports.map((imp) =>
    runtimeImports.has(`${imp.name}\0${imp.alias ?? ''}`)
      ? { ...imp, values: true }
      : imp,
  );
}

/** Joins and finalizes inline mock implementations for `single` and `tags`. */
export function finalizeInlineMockImplementation(
  builder: Pick<
    WriteModeProps['builder'],
    'finalizeMockImplementation' | 'spec'
  >,
  output: WriteModeProps['output'],
  collapsedMockOutputs: readonly GeneratorMockOutput[],
): string | undefined {
  if (collapsedMockOutputs.length === 0) return undefined;

  const implementationMock = collapsedMockOutputs
    .map((m) => m.implementation)
    .join('\n\n');
  return builder.finalizeMockImplementation
    ? builder.finalizeMockImplementation(
        implementationMock,
        getFinalizeMockImplementationOptions(
          { spec: builder.spec, output },
          collapsedMockOutputs,
        ),
      )
    : implementationMock;
}

/**
 * Builds deduplicated `index.<mockExt><ext>` barrel files for flat modes
 * (`single`, `split`).
 */
export function buildFlatMockIndexFiles(
  mockFiles: readonly Pick<BuiltMockFile, 'mockExtension' | 'mockDir'>[],
  {
    filename,
    extension,
    output,
  }: {
    filename: string;
    extension: string;
    output: WriteModeProps['output'];
  },
): { path: string; content: string }[] {
  if (!output.mock.indexMockFiles) return [];

  const importExtension = getImportExtension(
    output.fileExtension,
    output.tsconfig,
  );
  const seen = new Set<string>();
  const indexFiles: { path: string; content: string }[] = [];

  for (const { mockExtension, mockDir } of mockFiles) {
    const key = `${mockExtension}::${mockDir}`;
    if (seen.has(key)) continue;
    seen.add(key);

    indexFiles.push({
      path: path.join(mockDir, `index.${mockExtension}${extension}`),
      content: `export * from './${filename}.${mockExtension}${importExtension}'\n`,
    });
  }

  return indexFiles;
}

/** Records a tag's mock file into the shared per-directory mock index map. */
export function recordTagMockIndexEntry(
  mockIndexEntries: TagMockIndexEntry[],
  mockExtension: OutputMockType,
  mockDir: string,
  tagKey: string,
  handlerName: string,
): void {
  let indexEntry = mockIndexEntries.find(
    (e) => e.ext === mockExtension && e.mockDir === mockDir,
  );
  if (!indexEntry) {
    indexEntry = { ext: mockExtension, mockDir, tags: new Map() };
    mockIndexEntries.push(indexEntry);
  }
  indexEntry.tags.set(tagKey, handlerName);
}

/** Verifies every tag gets a unique MSW handler list name before writing. */
export function assertUniqueTagMockHandlers(
  tagEntries: readonly [string, { mockHandlersName?: string }][],
  output: WriteModeProps['output'],
  formatTag: (tag: string) => string = (tag) => tag,
): void {
  if (
    !output.mock.indexMockFiles ||
    !output.mock.generators.some(
      (g) => isFunction(g) || g.type === OutputMockType.MSW,
    )
  ) {
    return;
  }

  assertUniqueMockHandlerNames(
    new Map(
      tagEntries.map(([tag, { mockHandlersName }]) => {
        const key = formatTag(tag);
        return [key, getMockHandlersName(key, mockHandlersName)];
      }),
    ),
  );
}

/**
 * Writes the `<mockDir>/index.<msw|faker><ext>` barrels for tag modes
 * (`tags`, `tags-split`).
 */
export async function writeTagMockIndexes(
  mockIndexEntries: readonly TagMockIndexEntry[],
  output: WriteModeProps['output'],
  extension: string,
): Promise<string[]> {
  if (!output.mock.indexMockFiles) return [];

  const mockImportExtension = getImportExtension(extension, output.tsconfig);
  const indexPaths: string[] = [];

  for (const { ext, mockDir, tags } of mockIndexEntries) {
    const indexPath = path.join(mockDir, `index.${ext}${extension}`);
    const indexContent = [...tags]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([tag, handlersName]) => {
        const localMockPath = upath.joinSafe(
          './',
          tag,
          tag + '.' + ext + mockImportExtension,
        );
        return ext === OutputMockType.MSW
          ? `export { ${handlersName} } from '${localMockPath}'\n`
          : `export * from '${localMockPath}'\n`;
      })
      .join('');
    await writeGeneratedFile(indexPath, indexContent);
    indexPaths.push(indexPath);
  }

  return indexPaths;
}
