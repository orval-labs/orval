import fs from 'node:fs/promises';
import path from 'node:path';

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
  OutputMockType,
  removeFilesAndEmptyFolders,
  upath,
} from '@orval/core';

import { logger } from './logger';
import { namesAFile } from './utils/options';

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

interface CleanTargets {
  /** Files that are removed when they exist. */
  files: string[];
  globs: {
    patterns: string[];
    directory: string;
    options?: ListFilesOptions;
  }[];
  /** Mock directories that are left alone, as they are symbolic links. */
  symbolicLinks: string[];
}

/** What `output.clean` removes before the files are written. */
async function getCleanTargets(
  options: NormalizedOptions,
): Promise<CleanTargets> {
  const targets: CleanTargets = { files: [], globs: [], symbolicLinks: [] };
  const extraPatterns = Array.isArray(options.output.clean)
    ? options.output.clean
    : [];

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
      targets.files.push(
        schemas.path,
        upath.join(
          getFileInfo(schemas.path).dirname,
          `__params__${options.output.schemaFileExtension}`,
        ),
      );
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

  const mockDirectories = getConfiguredMockDirectories(options.output.mock).map(
    toComparablePath,
  );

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

    targets.globs.push({
      patterns: [
        '**/*',
        '!**/*.d.ts',
        ...extraPatterns,
        ...nestedMockPatterns,
        ...debugFilePatterns,
      ],
      directory,
    });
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
      targets.symbolicLinks.push(directory);
      continue;
    }

    targets.globs.push({
      patterns: mockPatterns,
      directory,
      options: { followSymbolicLinks: false },
    });
  }

  return targets;
}

async function listTargetFiles({
  files,
  globs,
}: CleanTargets): Promise<string[]> {
  const matches = await Promise.all(
    globs.map(({ patterns, directory, options }) =>
      listFilesMatching(patterns, directory, options),
    ),
  );
  return [...files, ...matches.flat()];
}

/** The files `output.clean` removes. Some of them may not exist. */
export async function listFilesToClean(
  options: NormalizedOptions,
): Promise<string[]> {
  return options.output.clean
    ? listTargetFiles(await getCleanTargets(options))
    : [];
}

/** Remove what the previous run left behind (`output.clean`). */
export async function cleanOutput(options: NormalizedOptions): Promise<void> {
  if (!options.output.clean) return;

  const targets = await getCleanTargets(options);
  for (const directory of targets.symbolicLinks) {
    logger.warn(
      `Skipped cleaning "${directory}": the configured mock path is a symbolic link.`,
    );
  }

  const check = getGeneratedFileCheck();
  if (check) {
    // A check removes nothing; what `clean` would remove is recorded so a
    // file the run no longer produces can be reported as obsolete.
    for (const file of await listTargetFiles(targets)) {
      check.obsoleteCandidates.add(file);
    }
    return;
  }

  await Promise.all(targets.files.map((file) => fs.rm(file, { force: true })));
  for (const { patterns, directory, options } of targets.globs) {
    await removeFilesAndEmptyFolders(patterns, directory, options);
  }
  logger.info('Cleaning output folder');
}

/** The file `contentMapper.debugOutputPath` writes the served module to, if any. */
export function getContentMapperDebugFile(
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
