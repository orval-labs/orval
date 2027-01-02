import fs from 'node:fs/promises';
import path from 'node:path';
import { styleText } from 'node:util';

import {
  getGeneratedFileCheck,
  type NormalizedOptions,
  OutputClient,
  OutputMode,
  removeFilesAndEmptyFolders,
  trackOutputFile,
  withMutatorSourceCache,
} from '@orval/core';

import {
  getCleanTargets,
  getContentMapperDebugFile,
  listCleanTargets,
} from './clean-targets';
import { generateContentMapperOutput } from './content-mapper/generate';
import { importSpecs } from './import-specs';
import { logger } from './logger';
import { skipRunIfUnchanged } from './skip-if-unchanged';
import { writeSpecs } from './write-specs';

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
    const { files, globs, symbolicLinks } = await getCleanTargets(options);
    for (const directory of symbolicLinks) {
      logger.warn(
        `Skipped cleaning "${directory}": the configured mock path is a symbolic link.`,
      );
    }

    if (check) {
      // A check removes nothing; what `clean` would remove is recorded so a
      // file the run no longer produces can be reported as obsolete.
      for (const file of await listCleanTargets({ files, globs })) {
        check.obsoleteCandidates.add(file);
      }
    } else {
      await Promise.all(files.map((file) => fs.rm(file, { force: true })));
      for (const { patterns, directory, options } of globs) {
        await removeFilesAndEmptyFolders(patterns, directory, options);
      }
      logger.info('Cleaning output folder');
    }
  }

  await writeSpecs(writeSpecBuilder, workspace, options, projectName);

  // Debug output is for reading, not committing, so a check leaves it out.
  if (options.output.contentMapper?.debugOutputPath && !check) {
    await writeContentMapperDebugOutput(workspace, options, projectName);
  }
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
