import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  type Config,
  isFunction,
  isString,
  isUrl,
  type TsconfigContentMapper,
} from '@orval/core';
import { parseTsconfig } from 'get-tsconfig';

import pkg from '../../package.json';
import { isAllowedRef } from '../import-specs';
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

/** A local spec the mapper serves, with the `$ref` targets it may read. */
export interface MappedSpec {
  file: string;
  /** `input.parserOptions.externalRefs.allow` of its project. */
  allowedRefs: string[];
}

/** The local specs of the config's projects that the mapper serves. */
export async function getMappedSpecs(
  config: Config,
  workspace: string,
  extensions: readonly string[],
): Promise<MappedSpec[]> {
  const specs: MappedSpec[] = [];
  for (const [, optionsExport] of getConfigProjects(config)) {
    const options = await (isFunction(optionsExport)
      ? optionsExport()
      : optionsExport);
    const allowedRefs =
      isString(options.input) || Array.isArray(options.input)
        ? []
        : (options.input?.parserOptions?.externalRefs?.allow ?? []);
    for (const target of getInputTargets(options)) {
      if (
        !isUrl(target) &&
        extensions.some((extension) => target.endsWith(extension))
      ) {
        specs.push({ file: path.resolve(workspace, target), allowedRefs });
      }
    }
  }
  return specs;
}

export interface ReferencedFiles {
  /** The referenced files that could be read, with their content. */
  contents: Map<string, string>;
  /** The referenced files that do not exist, so creating one is noticed. */
  missing: Set<string>;
}

type ReadResult = { content: string } | 'missing' | 'skipped';

/**
 * Read a regular file. Anything else, such as a FIFO or `/dev/zero`, is
 * skipped, as reading it could block or never end.
 */
async function readRegularFile(file: string): Promise<ReadResult> {
  try {
    if (!(await stat(file)).isFile()) return 'skipped';
    return { content: await readFile(file, 'utf8') };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'missing'
      : 'skipped';
  }
}

/**
 * The local files that `specs` reference with `$ref`, directly or through
 * other referenced files. Only the targets that `externalRefs.allow` permits
 * are followed and read, as when generating. A spec itself is included when
 * another file references it.
 */
export async function collectReferencedFiles(
  specs: MappedSpec[],
): Promise<ReferencedFiles> {
  const reads = new Map<string, Promise<ReadResult>>();
  const read = (file: string) => {
    let result = reads.get(file);
    if (!result) {
      result = readRegularFile(file);
      reads.set(file, result);
    }
    return result;
  };
  const referenced = new Set<string>();

  await Promise.all(
    specs.map(async ({ file: spec, allowedRefs }) => {
      const isAllowed = (file: string) =>
        file === spec ||
        allowedRefs.includes('*') ||
        isAllowedRef(file, allowedRefs, spec);

      const visited = new Set([spec]);
      let frontier = [spec];
      while (frontier.length > 0) {
        // Read each level of references in parallel.
        const results = await Promise.all(
          frontier.map(async (file) => ({ file, result: await read(file) })),
        );

        const next: string[] = [];
        for (const { file, result } of results) {
          if (typeof result === 'string') continue;
          for (const [, target] of result.content.matchAll(REF_PATTERN)) {
            if (isUrl(target)) continue;
            const refFile = path.resolve(path.dirname(file), target);
            if (!isAllowed(refFile)) continue;
            referenced.add(refFile);
            if (!visited.has(refFile)) {
              visited.add(refFile);
              next.push(refFile);
            }
          }
        }
        frontier = next;
      }
    }),
  );

  const contents = new Map<string, string>();
  const missing = new Set<string>();
  for (const file of referenced) {
    const result = await read(file);
    if (result === 'missing') {
      missing.add(file);
    } else if (result !== 'skipped') {
      contents.set(file, result.content);
    }
  }
  return { contents, missing };
}
