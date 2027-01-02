import fs from 'node:fs/promises';
import path from 'node:path';
import { styleText } from 'node:util';

import {
  escapePath,
  getConfiguredMockDirectories,
  getContentMapperDebugFileName,
  getFileInfo,
  getGeneratedFileCheck,
  isString,
  type ListFilesOptions,
  listFilesMatching,
  type NormalizedOptions,
  OutputClient,
  OutputMockType,
  OutputMode,
  removeFilesAndEmptyFolders,
  trackOutputFile,
  upath,
  withMutatorSourceCache,
} from '@orval/core';

import { generateContentMapperOutput } from './content-mapper/generate';
import { importSpecs } from './import-specs';
import { logger } from './logger';
import { skipRunIfUnchanged } from './skip-if-unchanged';
import { namesAFile } from './utils/options';
import { writeSpecs } from './write-specs';

/**
 * Source extensions that a mock file can carry. `output.fileExtension` selects
 * one of them, but a run after a change of that option must still find the
 * files that the previous extension left behind.
 */
const MOCK_FILE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];

/** An absolute POSIX path, so paths from different options compare equal. */
const toComparablePath = (directory: string): string =>
  upath.resolve(directory);

/**
 * Tells whether `child` names a directory below `parent`. The comparison is
 * per path segment, so `src/api/mocks-extra` is not below `src/api/mocks`.
 */
const isBelow = (parent: string, child: string): boolean => {
  const parentSegments = parent.split('/');
  const childSegments = child.split('/');

  return (
    childSegments.length > parentSegments.length &&
    parentSegments.every((segment, index) => segment === childSegments[index])
  );
};

/** The path of `child` relative to `parent`. Requires `isBelow(parent, child)`. */
const relativeToParent = (parent: string, child: string): string =>
  child.split('/').slice(parent.split('/').length).join('/');

/**
 * Generate client/spec files for a single Orval project.
 *
 * @param workspace - Absolute or relative workspace path used to resolve imports.
 * @param options - Normalized generation options for this project.
 * @param projectName - Optional project name used in generation (imports, writers).
 * @returns A promise that resolves once generation (and optional cleaning) completes.
 *
 * @example
 * await generateSpec(process.cwd(), normalizedOptions, 'my-project');
 */
export async function generateSpec(
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
) {
  return skipRunIfUnchanged(workspace, options, projectName, () =>
    withMutatorSourceCache(() =>
      generateSpecFiles(workspace, options, projectName),
    ),
  );
}

async function generateSpecFiles(
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
) {
  // Checked here and not when normalizing, as the content mapper always
  // generates one module and so accepts any mode.
  if (
    options.output.client === OutputClient.MCP &&
    options.output.mode !== OutputMode.SINGLE
  ) {
    throw new Error(
      styleText(
        'red',
        `\`client: 'mcp'\` only supports \`mode: 'single'\` (got \`${options.output.mode}\`). The split/tags/tags-split modes emit files the MCP server imports from paths that do not exist, so generation would report success while the output fails to compile. Use \`mode: 'single'\` (or omit \`mode\`).`,
      ),
    );
  }

  const check = getGeneratedFileCheck();
  if (check) {
    const reason = options.hooks.afterAllFilesWrite
      ? 'hooks.afterAllFilesWrite runs after generation and may change the files'
      : options.output.docs
        ? 'output.docs writes documentation that is not compared'
        : undefined;
    if (reason) {
      throw new Error(
        `Cannot check for outdated files: ${reason}. Disable it when running the check.`,
      );
    }
  }

  // The spec is imported before anything is cleaned, so a spec that fails to
  // parse (e.g. read mid-write in watch mode) keeps the previous output.
  const writeSpecBuilder = await importSpecs(workspace, options, projectName);

  if (options.output.clean) {
    const extraPatterns = Array.isArray(options.output.clean)
      ? options.output.clean
      : [];
    // A check removes nothing; what `clean` would remove is recorded so a
    // file the run no longer produces can be reported as obsolete.
    const removeOrRecord = check
      ? async (
          patterns: string[],
          directory: string,
          listOptions?: ListFilesOptions,
        ) => {
          for (const file of await listFilesMatching(
            patterns,
            directory,
            listOptions,
          )) {
            check.obsoleteCandidates.add(file);
          }
        }
      : removeFilesAndEmptyFolders;

    // `target` and directory-form `schemas` are Orval's own directories, so
    // they are emptied. A single-mode named schema is an exact file target and
    // is removed directly instead of being used as a glob cwd. A configured
    // mock directory can hold hand-written code, so only Orval's own mock files
    // are removed there. A mock directory below an owned one keeps that
    // protection: the wipe skips it and the prune cleans it.
    const ownedDirectories = new Set<string>();

    if (options.output.target) {
      ownedDirectories.add(
        toComparablePath(getFileInfo(options.output.target).dirname),
      );
    }
    if (options.output.schemas) {
      const schemas = options.output.schemas;
      if (
        !isString(schemas) &&
        schemas.mode === 'single' &&
        namesAFile(schemas.path)
      ) {
        const schemaFiles = [
          schemas.path,
          upath.join(
            getFileInfo(schemas.path).dirname,
            `__params__${options.output.schemaFileExtension}`,
          ),
        ];
        if (check) {
          for (const file of schemaFiles) {
            check.obsoleteCandidates.add(file);
          }
        } else {
          await Promise.all(
            schemaFiles.map((file) => fs.rm(file, { force: true })),
          );
        }
      } else {
        // Directory-form schemas are joined onto directly by their writers.
        // `getFileInfo(...).dirname` would give the parent whenever the last
        // directory segment itself contains a dot.
        ownedDirectories.add(
          toComparablePath(isString(schemas) ? schemas : schemas.path),
        );
      }
    }

    // The debug output is rewritten after the wipe and is never compared, so
    // the wipe leaves it alone: a check would report it as obsolete, and a run
    // would rewrite it every time.
    const debugFile = getContentMapperDebugFile(options);
    const comparableDebugFile = debugFile && toComparablePath(debugFile);

    const mockDirectories = getConfiguredMockDirectories(
      options.output.mock,
    ).map(toComparablePath);

    for (const directory of ownedDirectories) {
      // The relative path is embedded in a glob pattern below, so a mock
      // directory name that itself carries glob metacharacters (e.g.
      // `mocks[legacy]`) must be escaped. Otherwise the negation pattern
      // does not match the literal directory and the wipe below can delete
      // hand-written files inside it.
      const nestedMockPatterns = mockDirectories
        .filter((mockDirectory) => isBelow(directory, mockDirectory))
        .map(
          (mockDirectory) =>
            `!${escapePath(relativeToParent(directory, mockDirectory))}/**`,
        );

      const debugFilePatterns =
        comparableDebugFile && isBelow(directory, comparableDebugFile)
          ? [`!${escapePath(relativeToParent(directory, comparableDebugFile))}`]
          : [];

      await removeOrRecord(
        [
          '**/*',
          '!**/*.d.ts',
          ...extraPatterns,
          ...nestedMockPatterns,
          ...debugFilePatterns,
        ],
        directory,
      );
    }

    // `OutputMockType` gives the name segment that the writers interpolate
    // (`<name>.<type><extension>`), so the patterns cannot drift from what is
    // emitted. `extraPatterns` is left out on purpose: a positive glob there
    // would reach hand-written files that Orval never wrote.
    const mockPatterns = Object.values(OutputMockType).flatMap((type) =>
      [...new Set([options.output.fileExtension, ...MOCK_FILE_EXTENSIONS])].map(
        (extension) => `**/*.${type}${extension}`,
      ),
    );

    for (const directory of mockDirectories) {
      // An owned directory of the same path is emptied above.
      if (ownedDirectories.has(directory)) continue;

      // `followSymbolicLinks: false` only keeps the glob from following a
      // symlink found *below* `directory` — it does not validate `directory`
      // itself. If the configured mock path is a symlink, it would still be
      // used as the glob's cwd, and cleanup would follow it straight through
      // to files outside the workspace. lstat (not stat, so the link itself
      // is inspected rather than its target) and skip it.
      let mockRootStats;
      try {
        mockRootStats = await fs.lstat(directory);
      } catch {
        continue; // Nothing to clean if the directory doesn't exist yet.
      }
      if (mockRootStats.isSymbolicLink()) {
        logger.warn(
          `Skipped cleaning "${directory}": the configured mock path is a symbolic link.`,
        );
        continue;
      }

      await removeOrRecord(mockPatterns, directory, {
        followSymbolicLinks: false,
      });
    }

    if (!check) {
      logger.info('Cleaning output folder');
    }
  }

  await writeSpecs(writeSpecBuilder, workspace, options, projectName);

  // Debug output is for reading, not committing, so a check leaves it out.
  if (options.output.contentMapper?.debugOutputPath && !check) {
    await writeContentMapperDebugOutput(workspace, options, projectName);
  }
}

/** The file `contentMapper.debugOutputPath` writes the served module to, if any. */
function getContentMapperDebugFile(
  options: NormalizedOptions,
): string | undefined {
  const contentMapper = options.output.contentMapper;
  return contentMapper?.debugOutputPath
    ? path.join(
        contentMapper.debugOutputPath,
        getContentMapperDebugFileName(
          contentMapper.specPath,
          contentMapper.client ? 'client' : 'schemas',
        ),
      )
    : undefined;
}

/**
 * Write what the content mapper serves for the spec to
 * `contentMapper.debugOutputPath`. The content is written as generated,
 * without the formatter, the hooks or the trailing whitespace removal of
 * `writeGeneratedFile`, so it matches what TypeScript sees.
 */
async function writeContentMapperDebugOutput(
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
) {
  const filePath = getContentMapperDebugFile(options);
  if (!filePath) return;

  const content = await generateContentMapperOutput(
    workspace,
    options,
    projectName,
  );

  trackOutputFile(filePath);
  // An unchanged file is not rewritten, so watchers are not woken (#3787).
  const existing = await fs.readFile(filePath, 'utf8').catch(() => undefined);
  if (existing !== content) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content);
  }
  logger.info(`Wrote the content mapper output to ${filePath}`);
}
