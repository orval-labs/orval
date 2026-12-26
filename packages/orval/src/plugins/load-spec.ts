import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { type Config, type NormalizedOptions, OutputClient } from '@orval/core';

import pkg from '../../package.json';
import {
  generateContentMapperModule,
  selectProjectForSpec,
} from '../content-mapper/generate';
import { collectReferencedFiles } from '../content-mapper/referenced-files';
import { findConfigFile, loadConfigFile } from '../utils/config';

export const DEFAULT_EXTENSIONS: readonly string[] =
  pkg.typescript.contentMapper.extensions;

export interface SpecLoaderOptions {
  configPath?: string;
  project?: string;
}

/** Returns the module of the spec, as TypeScript. */
export type SpecLoader = (
  specPath: string,
  /** Where the config file is found, and `configPath` is resolved from. */
  root: string,
  /** Called with each file, other than the spec, that the module depends on. */
  onDependency?: (file: string) => void,
) => Promise<string>;

/** The files other than the spec that a project generates its module from. */
async function getDependencies(
  specPath: string,
  { input, output: { client, override } }: NormalizedOptions,
): Promise<string[]> {
  const { bySpec } = await collectReferencedFiles([
    {
      file: specPath,
      allowedRefs: input.parserOptions?.externalRefs?.allow ?? [],
    },
  ]);
  const files = [...(bySpec.get(specPath) ?? [])];

  // The module embeds the skills that the MCP server serves.
  if (client === OutputClient.MCP && override.mcp.skills) {
    const entries = await readdir(override.mcp.skills.path, {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.isFile()) files.push(path.join(entry.parentPath, entry.name));
    }
  }
  return files;
}

/**
 * Load the specs that set `output.contentMapper.client` as modules, for the
 * plugins of bundlers and runtimes. The module is the content that Orval's
 * content mapper serves to TypeScript.
 */
export function createSpecLoader({
  configPath,
  project: projectName,
}: SpecLoaderOptions): SpecLoader {
  // The loaded config, until the config file changes.
  const configs = new Map<string, { content: string; config: Config }>();

  const getConfig = async (configFilePath: string) => {
    const content = await readFile(configFilePath, 'utf8');
    const cached = configs.get(configFilePath);
    if (cached?.content === content) return cached.config;
    const config = await loadConfigFile(configFilePath);
    configs.set(configFilePath, { content, config });
    return config;
  };

  return async (specPath, root, onDependency) => {
    try {
      const configFilePath = findConfigFile(configPath, root);
      onDependency?.(configFilePath);
      const project = await selectProjectForSpec(
        await getConfig(configFilePath),
        configFilePath,
        specPath,
        projectName,
      );
      if (!project.options.output.contentMapper?.client) {
        throw new Error(
          `Project ${project.projectName} does not set \`output.contentMapper.client\`, so ${specPath} has no client to import`,
        );
      }

      // Before generating, so fixing a file that fails it is noticed.
      if (onDependency) {
        for (const file of await getDependencies(specPath, project.options)) {
          onDependency(file);
        }
      }

      const { text } = await generateContentMapperModule(
        project.workspace,
        project.options,
        project.projectName,
        { specContent: await readFile(specPath, 'utf8') },
      );
      return text;
    } catch (error) {
      throw new Error(
        `[orval] ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };
}
