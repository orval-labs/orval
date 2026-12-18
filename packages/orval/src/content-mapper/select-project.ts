import path from 'node:path';

import {
  type Config,
  isFunction,
  isString,
  isUrl,
  type NormalizedOptions,
  type Options,
} from '@orval/core';

import {
  findConfigFile,
  getConfigProjects,
  loadConfigFile,
} from '../utils/config';
import { normalizeOptions } from '../utils/options';

export interface ProjectForSpec {
  /** The directory of the config file, which relative paths resolve from. */
  workspace: string;
  projectName: string;
  options: NormalizedOptions;
  /** The config file level `failOnWarnings` setting, when set. */
  failOnWarnings?: boolean;
}

/**
 * The spec files and URLs a project reads, before normalizing: an array input
 * lists fallbacks, and an inline document is left out.
 */
export function getInputTargets(options: Options): string[] {
  const target =
    isString(options.input) || Array.isArray(options.input)
      ? options.input
      : options.input?.target;
  return (Array.isArray(target) ? target : [target]).filter(isString);
}

/**
 * Load the project of an Orval config whose input is `specPath`.
 *
 * @param specPath - The spec file, relative to the current directory.
 * @param config - The config file. Defaults to `orval.config.*` in the current directory.
 * @param project - The project to use when several read `specPath`.
 * @throws When no project, or more than one without `project`, reads `specPath`.
 */
export async function loadProjectForSpec(
  specPath: string,
  { config, project }: { config?: string; project?: string } = {},
): Promise<ProjectForSpec> {
  const configFilePath = findConfigFile(config);
  const configFile = await loadConfigFile(configFilePath);
  return selectProjectForSpec(configFile, configFilePath, specPath, project);
}

/**
 * Select the project of a loaded Orval config whose input is `specPath`.
 *
 * @param configFile - The loaded config.
 * @param configFilePath - The absolute path of the config file.
 * @param specPath - The spec file, relative to the current directory.
 * @param project - The project to use when several read `specPath`.
 * @throws When no project, or more than one without `project`, reads `specPath`.
 */
export async function selectProjectForSpec(
  configFile: Config,
  configFilePath: string,
  specPath: string,
  project?: string,
): Promise<ProjectForSpec> {
  const workspace = path.dirname(configFilePath);
  const specFile = path.resolve(specPath);

  const projects = getConfigProjects(configFile).filter(
    ([name]) => project === undefined || name === project,
  );
  if (project !== undefined && projects.length === 0) {
    throw new Error(`Project not found in ${configFilePath}: ${project}`);
  }

  const matches: ProjectForSpec[] = [];
  for (const [projectName, optionsExport] of projects) {
    const options = await (isFunction(optionsExport)
      ? optionsExport()
      : optionsExport);
    if (
      !getInputTargets(options).some(
        (entry) => !isUrl(entry) && path.resolve(workspace, entry) === specFile,
      )
    ) {
      continue;
    }

    // An array input is a list of fallbacks, and normalizing picks the first
    // one that exists, so only that one counts as the input.
    const normalizedOptions = await normalizeOptions(options, workspace);
    if (normalizedOptions.input.target === specFile) {
      matches.push({
        workspace,
        projectName,
        options: normalizedOptions,
        failOnWarnings: configFile.failOnWarnings,
      });
    }
  }

  if (matches.length === 0) {
    throw new Error(
      project === undefined
        ? `No project in ${configFilePath} has ${specPath} as its input`
        : `Project ${project} in ${configFilePath} does not have ${specPath} as its input`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `Several projects in ${configFilePath} have ${specPath} as their input: ${matches.map(({ projectName }) => projectName).join(', ')}. Choose one of them by its project name`,
    );
  }

  return matches[0];
}
