import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  type Config,
  isFunction,
  isUrl,
  type TsconfigContentMapper,
} from '@orval/core';
import { parseTsconfig } from 'get-tsconfig';

import pkg from '../../package.json';
import { getConfigProjects } from '../utils/config';
import { getInputTargets } from './generate';

// What TypeScript maps when a tsconfig entry sets no `extensions`.
const DEFAULT_EXTENSIONS = pkg.typescript.contentMapper.extensions;

/**
 * The value of each `$ref` in JSON or YAML text, up to its fragment. Matching
 * the text rather than parsing it keeps opening a project fast on large specs.
 * A reference it misses, such as one through a YAML alias, is only left
 * unwatched.
 */
const REF_PATTERN = /["']?\$ref["']?\s*:\s*["']?([^\s"'#,{}[\]]+)/g;

/** The extensions the tsconfig maps with Orval's content mapper. */
export function getMapperExtensions(tsconfigFile: string): readonly string[] {
  try {
    const { contentMappers } = parseTsconfig(tsconfigFile) as {
      contentMappers?: TsconfigContentMapper[] | null;
    };
    const extensions = (contentMappers ?? [])
      .filter((mapper) => mapper.package === 'orval')
      .flatMap((mapper) => mapper.extensions ?? DEFAULT_EXTENSIONS);
    return extensions.length > 0 ? extensions : DEFAULT_EXTENSIONS;
  } catch {
    return DEFAULT_EXTENSIONS;
  }
}

/** The local specs of the config's projects that the mapper serves. */
export async function getMappedSpecFiles(
  config: Config,
  workspace: string,
  extensions: readonly string[],
): Promise<string[]> {
  const files = new Set<string>();
  for (const [, optionsExport] of getConfigProjects(config)) {
    const options = await (isFunction(optionsExport)
      ? optionsExport()
      : optionsExport);
    for (const target of getInputTargets(options)) {
      if (
        !isUrl(target) &&
        extensions.some((extension) => target.endsWith(extension))
      ) {
        files.add(path.resolve(workspace, target));
      }
    }
  }
  return [...files];
}

/**
 * The local files that `specFiles` reference with `$ref`, directly or through
 * other referenced files, with their content. The specs themselves are left
 * out unless another file references them, and so are files that do not
 * exist.
 */
export async function collectReferencedFiles(
  specFiles: string[],
): Promise<Map<string, string>> {
  const contents = new Map<string, string>();
  const visited = new Set(specFiles);
  const referenced = new Set<string>();

  let frontier = specFiles;
  while (frontier.length > 0) {
    // Read each level of references in parallel.
    const entries = await Promise.all(
      frontier.map((file) =>
        readFile(file, 'utf8').then(
          (content) => ({ file, content }),
          () => undefined,
        ),
      ),
    );

    const next: string[] = [];
    for (const entry of entries) {
      if (!entry) continue;
      contents.set(entry.file, entry.content);
      for (const [, target] of entry.content.matchAll(REF_PATTERN)) {
        if (isUrl(target)) continue;
        const file = path.resolve(path.dirname(entry.file), target);
        referenced.add(file);
        if (!visited.has(file)) {
          visited.add(file);
          next.push(file);
        }
      }
    }
    frontier = next;
  }

  const result = new Map<string, string>();
  for (const file of referenced) {
    const content = contents.get(file);
    if (content !== undefined) {
      result.set(file, content);
    }
  }
  return result;
}
