import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { type Config, OutputClient } from '@orval/core';
import type { Plugin } from 'vite';

import pkg from '../package.json';
import {
  generateContentMapperModule,
  selectProjectForSpec,
} from './content-mapper/generate';
import { collectReferencedFiles } from './content-mapper/referenced-files';
import { findConfigFile, loadConfigFile } from './utils/config';

export interface OrvalViteOptions {
  /** Path of the Orval config file, from the Vite root. Found there if unset. */
  configPath?: string;
  /** The project to use when several projects read the same spec. */
  project?: string;
  /** The spec extensions to serve. Defaults to those of the content mapper. */
  extensions?: string[];
}

// The `.ts` ending makes Vite strip the types of the module, as for the
// `lang.ts` modules of Vue single-file components.
const MODULE_SUFFIX = '?orval&lang.ts';

/**
 * Serve the specs that set `output.contentMapper.client` as modules, so the
 * client imported from a spec runs in the bundle. The module is the content
 * that Orval's content mapper serves to TypeScript.
 */
export default function orval(options: OrvalViteOptions = {}): Plugin {
  const extensions =
    options.extensions ?? pkg.typescript.contentMapper.extensions;
  let root = process.cwd();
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

  return {
    name: 'orval',
    enforce: 'pre',
    configResolved(config) {
      root = config.root;
    },
    async resolveId(source, importer, resolveOptions) {
      if (!extensions.some((extension) => source.endsWith(extension))) {
        return null;
      }
      const resolved = await this.resolve(source, importer, {
        ...resolveOptions,
        skipSelf: true,
      });
      return resolved ? `${resolved.id}${MODULE_SUFFIX}` : null;
    },
    async load(id) {
      if (!id.endsWith(MODULE_SUFFIX)) return null;
      const specPath = id.slice(0, -MODULE_SUFFIX.length);

      try {
        const configFilePath = findConfigFile(options.configPath, root);
        this.addWatchFile(configFilePath);
        const project = await selectProjectForSpec(
          await getConfig(configFilePath),
          configFilePath,
          specPath,
          options.project,
        );
        if (!project.options.output.contentMapper?.client) {
          throw new Error(
            `Project ${project.projectName} does not set \`output.contentMapper.client\`, so ${specPath} has no client to import`,
          );
        }

        const { bySpec } = await collectReferencedFiles([
          {
            file: specPath,
            allowedRefs:
              project.options.input.parserOptions?.externalRefs?.allow ?? [],
          },
        ]);
        for (const file of bySpec.get(specPath) ?? []) {
          this.addWatchFile(file);
        }

        // The module embeds the skills that the MCP server serves.
        const { client, override } = project.options.output;
        if (client === OutputClient.MCP && override.mcp.skills) {
          const entries = await readdir(override.mcp.skills.path, {
            recursive: true,
            withFileTypes: true,
          });
          for (const entry of entries) {
            if (entry.isFile()) {
              this.addWatchFile(path.join(entry.parentPath, entry.name));
            }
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
    },
  };
}
