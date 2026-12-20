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
 * Each `$ref` in JSON or YAML text that points to another document: a quoted
 * value up to its closing quote, or a plain value up to a space. Local
 * pointers, such as `#/components/...`, do not match, so the many of a large
 * spec cost nothing. Matching the text rather than parsing it keeps opening a
 * project fast. A reference it misses, such as one through a YAML alias, is
 * only left unwatched.
 */
const REF_PATTERN =
  /["']?\$ref["']?\s*:\s*(?:"(?!#)([^"\n]*)"|'(?!#)([^'\n]*)'|([^\s"'#,{}[\]]+))/g;

/** The documents the `$ref`s of `content` point to, without fragments. */
function getRefDocuments(content: string): string[] {
  const documents: string[] = [];
  for (const match of content.matchAll(REF_PATTERN)) {
    // Only the group of the value's quoting takes part in the match.
    const [, doubleQuoted, singleQuoted, plain] = match as (
      | string
      | undefined
    )[];
    const document = (doubleQuoted ?? singleQuoted ?? plain ?? '').split(
      '#',
    )[0];
    if (document) {
      documents.push(document);
    }
  }
  return documents;
}

/**
 * The documents `content` references directly, in a form to compare: an
 * unsaved edit that keeps them has the dependencies of the spec on disk.
 */
export function getDirectRefs(content: string): string {
  return [...new Set(getRefDocuments(content))].toSorted().join('\n');
}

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
  /** The local fallback inputs listed before it, which must not exist. */
  fallbacks: string[];
}

export interface MappedInputs {
  /** The local specs of the config's projects that the mapper serves. */
  specs: MappedSpec[];
  /**
   * The local fallback inputs whose existence decides which spec a project
   * reads: all but the last of a list that holds a served spec.
   */
  fallbacks: string[];
}

/** The inputs of the config's projects that matter to the mapper. */
export async function getMappedInputs(
  config: Config,
  workspace: string,
  extensions: readonly string[],
): Promise<MappedInputs> {
  const specs: MappedSpec[] = [];
  const fallbacks = new Set<string>();
  for (const [, optionsExport] of getConfigProjects(config)) {
    const options = await (isFunction(optionsExport)
      ? optionsExport()
      : optionsExport);
    const allowedRefs =
      isString(options.input) || Array.isArray(options.input)
        ? []
        : (options.input?.parserOptions?.externalRefs?.allow ?? []);
    const targets = getInputTargets(options);
    const served = targets.filter(
      (target) =>
        !isUrl(target) &&
        extensions.some((extension) => target.endsWith(extension)),
    );
    const localTargets = targets.map((target) =>
      isUrl(target) ? undefined : path.resolve(workspace, target),
    );
    for (const target of served) {
      const index = targets.indexOf(target);
      const before = localTargets
        .slice(0, index)
        .filter((file) => file !== undefined);
      specs.push({
        file: path.resolve(workspace, target),
        allowedRefs,
        fallbacks: before,
      });
      for (const file of before) {
        fallbacks.add(file);
      }
    }
  }
  return { specs, fallbacks: [...fallbacks] };
}

export interface ReferencedFiles {
  /** The referenced files that could be read, with their content. */
  contents: Map<string, string>;
  /** The referenced files that do not exist, so creating one is noticed. */
  missing: Set<string>;
  /**
   * The files each spec references, directly or not, sorted. A spec that
   * several projects read gets the files of them all.
   */
  bySpec: Map<string, string[]>;
  /** What each spec on disk references directly, as `getDirectRefs` gives. */
  directRefs: Map<string, string>;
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
  specs: Pick<MappedSpec, 'file' | 'allowedRefs'>[],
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
  const referencedBySpec = new Map<string, Set<string>>();

  await Promise.all(
    specs.map(async ({ file: spec, allowedRefs }) => {
      let ownReferenced = referencedBySpec.get(spec);
      if (!ownReferenced) {
        ownReferenced = new Set();
        referencedBySpec.set(spec, ownReferenced);
      }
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
          for (const target of getRefDocuments(result.content)) {
            if (isUrl(target)) continue;
            const refFile = path.resolve(path.dirname(file), target);
            if (!isAllowed(refFile)) continue;
            referenced.add(refFile);
            ownReferenced.add(refFile);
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

  const bySpec = new Map<string, string[]>();
  const directRefs = new Map<string, string>();
  for (const [spec, files] of referencedBySpec) {
    bySpec.set(
      spec,
      [...files].toSorted((a, b) => a.localeCompare(b)),
    );
    const result = await read(spec);
    directRefs.set(
      spec,
      typeof result === 'string' ? '' : getDirectRefs(result.content),
    );
  }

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
  return { contents, missing, bySpec, directRefs };
}
