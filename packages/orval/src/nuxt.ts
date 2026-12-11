import path from 'node:path';

import { defineNuxtModule } from '@nuxt/kit';
import type { NuxtModule } from '@nuxt/schema';
import type { OptionsExport } from '@orval/core';

import { generate } from './generate';

export interface ModuleOptions {
  config?: string | OptionsExport;
}

const module: NuxtModule<ModuleOptions, ModuleOptions, false> =
  defineNuxtModule<ModuleOptions>({
    meta: { name: 'orval', configKey: 'orval' },
    async setup({ config }, nuxt) {
      const file =
        typeof config === 'string'
          ? path.resolve(nuxt.options.rootDir, config)
          : undefined;

      await generate(
        file ?? config,
        file ? path.dirname(file) : nuxt.options.rootDir,
        { throwOnError: !nuxt.options.dev },
      );
    },
  });

export default module;
