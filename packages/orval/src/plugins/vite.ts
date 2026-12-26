import type { Plugin } from 'vite';

import { createSpecLoader, DEFAULT_EXTENSIONS } from './load-spec';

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
  const extensions = options.extensions ?? DEFAULT_EXTENSIONS;
  const loadSpec = createSpecLoader(options);
  let root = process.cwd();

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
    load(id) {
      if (!id.endsWith(MODULE_SUFFIX)) return null;
      return loadSpec(id.slice(0, -MODULE_SUFFIX.length), root, (file) => {
        this.addWatchFile(file);
      });
    },
  };
}
