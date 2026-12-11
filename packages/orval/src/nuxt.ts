import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { addTemplate, defineNuxtModule } from '@nuxt/kit';
import type { NuxtModule } from '@nuxt/schema';
import type { Options, OptionsExport } from '@orval/core';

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

const withNuxtFetch = (options: Options, fetchPath: string): Options => {
  const { output } = options;
  if (
    typeof output !== 'object' ||
    output.client !== 'vue-query' ||
    output.httpClient === 'axios' ||
    output.override?.mutator
  ) {
    return options;
  }

  return {
    ...options,
    output: {
      ...output,
      override: {
        ...output.override,
        mutator: { path: fetchPath, name: 'useApiFetch' },
        fetch: {
          includeHttpResponseReturnType: false,
          ...output.override?.fetch,
        },
      },
    },
  };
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
      if (typeof config === 'string' || config === undefined) {
        const file = findConfigFile(
          config && path.resolve(nuxt.options.rootDir, config),
        );
        workspace = path.dirname(file);
        projects = getConfigProjects(await loadConfigFile(file)).map(
          ([, project]) => project,
        );
      } else {
        projects = [config];
      }

      for (const project of projects) {
        const options = await (typeof project === 'function'
          ? project()
          : project);
        await generate(withNuxtFetch(options, fetchPath), workspace, {
          throwOnError: !nuxt.options.dev,
        });
      }
    },
  });

export default module;
