import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { addTemplate, defineNuxtModule } from '@nuxt/kit';
import type { NuxtModule } from '@nuxt/schema';
import {
  consoleReporter,
  getWarningCount,
  isString,
  isUrl,
  type OptionsExport,
  resetWarnings,
  setLogLevel,
  setProjectName,
  withReporter,
} from '@orval/core';

import { generateSpec } from './generate-spec';
import { logger } from './logger';
import {
  findConfigFile,
  getConfigProjects,
  loadConfigFile,
} from './utils/config';
import { projectFolder, withNuxtDefaults } from './utils/nuxt';
import { normalizeOptions } from './utils/options';

export interface ModuleOptions {
  config?: string | OptionsExport;
}

const fetchSource = `import { useRequestFetch } from '#app';

export type ErrorType<E> = Error & { data?: E; status?: number };

type ApiFetch = <T>(url: string, options: RequestInit) => Promise<T>;

export const useApiFetch = (): ApiFetch => useRequestFetch();
`;

const module: NuxtModule<ModuleOptions, ModuleOptions, false> =
  defineNuxtModule<ModuleOptions>({
    meta: { name: 'orval', configKey: 'orval' },
    async setup({ config }, nuxt) {
      const fetchPath = path.join(nuxt.options.buildDir, 'orval/fetch.ts');
      await mkdir(path.dirname(fetchPath), { recursive: true });
      await writeFile(fetchPath, fetchSource);
      addTemplate({
        filename: 'orval/fetch.ts',
        getContents: () => fetchSource,
        write: true,
      });

      const { dev, rootDir, srcDir } = nuxt.options;
      // `nuxt dev` logs a failure and keeps running; a build fails.
      const fail = (error: unknown) => {
        if (!dev) throw error;
        logger.error(error);
      };

      await withReporter(
        { reporter: consoleReporter, ifUnset: true },
        async () => {
          resetWarnings();
          let workspace = rootDir;
          let projects: [string | undefined, OptionsExport][] = [];
          let failOnWarnings: boolean | undefined;
          try {
            if (typeof config === 'string' || config === undefined) {
              const file = findConfigFile(config, rootDir);
              // `nuxt dev` restarts, and so regenerates, when a watched file changes.
              nuxt.options.watch.push(file);
              const configFile = await loadConfigFile(file);
              workspace = path.dirname(file);
              projects = getConfigProjects(configFile);
              failOnWarnings = configFile.failOnWarnings;
              setLogLevel(configFile.logLevel ?? 'info');
            } else {
              projects = [[undefined, config]];
            }
          } catch (error) {
            fail(error);
            return;
          }

          const defaultTargets = new Map<string, string | undefined>();
          for (const [name, project] of projects) {
            setProjectName(name);
            // With several projects, each gets its own folder.
            const target = path.join(
              srcDir,
              'gen',
              projects.length > 1 && name ? projectFolder(name) : '',
            );
            try {
              const options = await (typeof project === 'function'
                ? project()
                : project);
              const output = options.output;
              if (typeof output !== 'string' && !output?.target) {
                if (defaultTargets.has(target)) {
                  throw new Error(
                    `Projects ${defaultTargets.get(target)} and ${name} both default to ${path.relative(rootDir, target)}, set output.target on one of them`,
                  );
                }
                defaultTargets.set(target, name);
              }
              const normalized = await normalizeOptions(
                withNuxtDefaults(options, target, fetchPath),
                workspace,
              );
              const spec = normalized.input.target;
              if (isString(spec) && !isUrl(spec)) nuxt.options.watch.push(spec);
              await generateSpec(workspace, normalized, name);
            } catch (error) {
              fail(error);
            }
          }
          setProjectName();

          if (failOnWarnings && getWarningCount() > 0) {
            fail(
              new Error(
                `Process failed with ${getWarningCount()} warning(s) due to failOnWarnings option`,
              ),
            );
          }
        },
      );
    },
  });

export default module;
