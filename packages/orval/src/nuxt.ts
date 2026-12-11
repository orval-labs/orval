import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { addTemplate, defineNuxtModule } from '@nuxt/kit';
import type { NuxtModule } from '@nuxt/schema';
import type {
  GlobalOptions,
  MutatorOperation,
  Options,
  OptionsExport,
} from '@orval/core';

import { generate } from './generate';
import {
  findConfigFile,
  getConfigProjects,
  loadConfigFile,
} from './utils/config';

export interface ModuleOptions {
  config?: string | OptionsExport;
}

const fetchSource = `import { useRequestFetch } from '#app';

export type ErrorType<E> = Error & { data?: E; status?: number };

type ApiFetch = <T>(url: string, options: RequestInit) => Promise<T>;

export const useApiFetch = (): ApiFetch => useRequestFetch();
`;

const isEventStream = ({ responses }: MutatorOperation) =>
  Object.values(responses).some(
    (response) => response?.content?.['text/event-stream'],
  );

const withNuxtDefaults = (
  options: Options,
  target: string,
  fetchPath: string,
): Options => {
  const output =
    typeof options.output === 'string'
      ? { target: options.output }
      : { ...options.output };
  output.target ??= target;

  const override = output.override;
  if (
    output.client === 'vue-query' &&
    output.httpClient !== 'axios' &&
    !override?.mutator &&
    !override?.mutatorForOperation &&
    override?.fetch?.includeHttpResponseReturnType !== true
  ) {
    const mutator = { path: fetchPath, name: 'useApiFetch' };
    output.override = {
      ...override,
      ...(override?.fetch?.runtimeImplementationStyle === 'shared'
        ? { mutator }
        : {
            mutatorForOperation: (operation: MutatorOperation) =>
              isEventStream(operation) ? undefined : mutator,
          }),
      fetch: { ...override?.fetch, includeHttpResponseReturnType: false },
    };
  }

  return { ...options, output };
};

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

      let workspace = nuxt.options.rootDir;
      let projects: OptionsExport[] = [];
      const globalOptions: GlobalOptions = { throwOnError: !nuxt.options.dev };
      if (typeof config === 'string' || config === undefined) {
        const file = findConfigFile(
          config && path.resolve(nuxt.options.rootDir, config),
        );
        const configFile = await loadConfigFile(file);
        workspace = path.dirname(file);
        projects = getConfigProjects(configFile).map(([, project]) => project);
        globalOptions.failOnWarnings = configFile.failOnWarnings;
        globalOptions.logLevel = configFile.logLevel;
      } else {
        projects = [config];
      }

      for (const project of projects) {
        const options = await (typeof project === 'function'
          ? project()
          : project);
        await generate(
          withNuxtDefaults(
            options,
            path.join(nuxt.options.srcDir, 'gen'),
            fetchPath,
          ),
          workspace,
          globalOptions,
        );
      }
    },
  });

export default module;
