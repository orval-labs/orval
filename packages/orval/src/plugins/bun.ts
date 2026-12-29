import { escapeRegExp } from '@orval/core';

import { createSpecLoader, DEFAULT_EXTENSIONS } from './load-spec';

export interface OrvalBunOptions {
  /**
   * Path of the Orval config file, from the current directory. Found there if
   * unset.
   */
  configPath?: string;
  /** The project to use when several projects read the same spec. */
  project?: string;
  /** The spec extensions to serve. Defaults to those of the content mapper. */
  extensions?: string[];
}

/**
 * The part of Bun's `BunPlugin` that the plugin uses. The types of Bun declare
 * globals, so they are not a dependency.
 */
export interface OrvalBunPlugin {
  name: string;
  setup(build: {
    onLoad(
      constraints: { filter: RegExp },
      callback: (args: {
        path: string;
      }) => Promise<{ contents: string; loader: 'ts' }>,
    ): unknown;
  }): void;
}

/**
 * Serve the specs that set `output.contentMapper.client` as modules, so the
 * client imported from a spec runs in Bun and in the output of `Bun.build`. The
 * module is the content that Orval's content mapper serves to TypeScript.
 */
export default function orval(options: OrvalBunOptions = {}): OrvalBunPlugin {
  const extensions = options.extensions ?? DEFAULT_EXTENSIONS;
  const loadSpec = createSpecLoader(options);

  return {
    name: 'orval',
    setup(build) {
      build.onLoad(
        {
          filter: new RegExp(
            `(?:${extensions.map((extension) => escapeRegExp(extension)).join('|')})$`,
          ),
        },
        async ({ path }) => ({
          contents: await loadSpec(path, process.cwd()),
          loader: 'ts',
        }),
      );
    },
  };
}
