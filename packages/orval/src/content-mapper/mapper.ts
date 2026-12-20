import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { type Config, isObject, isString, withReporter } from '@orval/core';

import pkg from '../../package.json';
import { findConfigFile, loadConfigFile } from '../utils/config';
import { stderrReporter } from '../utils/stderr-reporter';
import {
  generateContentMapperOutput,
  type ProjectForSpec,
  selectProjectForSpec,
} from './generate';
import {
  collectReferencedFiles,
  getDirectRefs,
  getMappedInputs,
  getMapperExtensions,
} from './referenced-files';

// The protocol types follow `typescript/schemas/contentmapper.schema.json`.

export interface InitializeParams {
  locale?: string;
  positionEncodings: string[];
}

export interface InitializeResult {
  positionEncoding: 'utf-16';
  diagnosticSource: string;
}

export interface OpenProjectParams {
  /** The absolute tsconfig path, or `''` when the project has none. */
  configFileName: string;
  projectHandle: string;
  /** The `options` of the tsconfig `contentMappers` entry. */
  options?: unknown;
  compilerOptions?: unknown;
}

export interface OptionDiagnostic {
  path: (string | number)[];
  messageText: string;
  code: number;
}

export interface OpenProjectResult {
  configIdentity: string;
  watchedFiles: string[];
  optionDiagnostics?: OptionDiagnostic[];
}

export interface CloseProjectParams {
  projectHandle: string;
}

export interface TransformParams {
  fileName: string;
  content: string;
  projectHandle: string;
}

export interface Diagnostic {
  messageText: string;
  start: number;
  length: number;
  code: number;
}

export interface TransformResult {
  text: string;
  extension: '.ts';
  diagnostics?: Diagnostic[];
}

/** Shown after the `orval` source, such as `orval1002`. */
const DiagnosticCode = {
  invalidOption: 1001,
  configNotLoaded: 1002,
  generationFailed: 1003,
} as const;

const CONFIG_FILE_NAMES = [
  'orval.config.ts',
  'orval.config.js',
  'orval.config.mjs',
  'orval.config.mts',
];

interface MapperOptions {
  config?: string;
  project?: string;
}

type ProjectState =
  | { error: string }
  | {
      config: Config;
      configFilePath: string;
      project?: string;
      /** The selected project of each spec, reused while it still holds. */
      selected: Map<string, ProjectForSpec>;
      /** What every spec's output depends on: the config and the options. */
      outputKey: string;
      /**
       * What each served spec's output also depends on: the files it
       * references and its fallback inputs. A spec missing here is not cached.
       */
      dependencyKeys: Map<string, string>;
      /**
       * What each served spec on disk references directly. Content that
       * references other documents is not cached, as its dependencies are
       * not in the key.
       */
      directRefs: Map<string, string>;
    };

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readOptions(options: unknown): {
  options: MapperOptions;
  diagnostics: OptionDiagnostic[];
} {
  if (options === undefined || options === null) {
    return { options: {}, diagnostics: [] };
  }
  if (!isObject(options) || Array.isArray(options)) {
    return {
      options: {},
      diagnostics: [
        {
          path: [],
          messageText:
            'The options of the orval content mapper must be an object.',
          code: DiagnosticCode.invalidOption,
        },
      ],
    };
  }

  const result: MapperOptions = {};
  const diagnostics: OptionDiagnostic[] = [];
  for (const [key, value] of Object.entries(options)) {
    if (key !== 'config' && key !== 'project') {
      diagnostics.push({
        path: [key],
        messageText: `Unknown option of the orval content mapper: \`${key}\`. The options are \`config\` and \`project\`.`,
        code: DiagnosticCode.invalidOption,
      });
    } else if (isString(value)) {
      result[key] = value;
    } else {
      diagnostics.push({
        path: [key],
        messageText: `The \`${key}\` option of the orval content mapper must be a string.`,
        code: DiagnosticCode.invalidOption,
      });
    }
  }
  return { options: result, diagnostics };
}

function readFileOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function hash(parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

/**
 * The files whose changes alter what the mapper returns, besides the config:
 * the files the served specs reference and the fallback inputs. They are
 * sorted so the config identity does not depend on the reading order. A
 * failure only leaves them unwatched, as the transforms report the errors.
 */
async function getDependencies(
  config: Config,
  workspace: string,
  tsconfigFile: string,
): Promise<{
  contents: [string, string][];
  missing: string[];
  fallbacks: string[];
  dependencyKeys: Map<string, string>;
  directRefs: Map<string, string>;
}> {
  try {
    const { specs, fallbacks } = await withReporter(stderrReporter, () =>
      getMappedInputs(config, workspace, getMapperExtensions(tsconfigFile)),
    );
    const { contents, missing, bySpec, directRefs } =
      await collectReferencedFiles(specs);

    // Each spec's own dependencies, so a change that only another spec
    // depends on leaves its cached output valid.
    const dependencyKeys = new Map<string, string>();
    for (const spec of specs) {
      const key = hash([
        ...(bySpec.get(spec.file) ?? []).flatMap((file) => [
          file,
          contents.get(file) ??
            (missing.has(file) ? '\0missing' : '\0unreadable'),
        ]),
        ...spec.fallbacks.flatMap((file) => [
          file,
          existsSync(file) ? '\0exists' : '\0missing',
        ]),
      ]);
      const other = dependencyKeys.get(spec.file);
      dependencyKeys.set(spec.file, other ? hash([other, key]) : key);
    }

    const byName = (a: string, b: string) => a.localeCompare(b);
    return {
      contents: [...contents].toSorted(([a], [b]) => byName(a, b)),
      missing: [...missing].toSorted(byName),
      fallbacks: fallbacks.toSorted(byName),
      dependencyKeys,
      directRefs,
    };
  } catch {
    return {
      contents: [],
      missing: [],
      fallbacks: [],
      dependencyKeys: new Map(),
      directRefs: new Map(),
    };
  }
}

/**
 * The position of a YAML syntax error in `content`, when the error comes from
 * parsing `content` itself rather than a file it references.
 */
function getYamlErrorPosition(
  error: unknown,
  content: string,
): { start: number; reason: string } | undefined {
  if (!(error instanceof Error) || error.name !== 'YAMLException') return;
  const { mark, reason } = error as Error & {
    mark?: { position?: unknown; buffer?: unknown };
    reason?: unknown;
  };
  if (
    typeof mark?.position !== 'number' ||
    !isString(mark.buffer) ||
    !mark.buffer.startsWith(content)
  ) {
    return;
  }
  return {
    start: Math.min(mark.position, content.length),
    reason: isString(reason) ? reason : error.message,
  };
}

function toFailure(
  messageText: string,
  code: number,
  start = 0,
  length = 0,
): TransformResult {
  return {
    text: '',
    extension: '.ts',
    diagnostics: [{ messageText, start, length, code }],
  };
}

/**
 * The outputs kept, enough for the specs of a project and a few undone
 * edits without holding much memory.
 */
const OUTPUT_CACHE_SIZE = 32;

/**
 * The latest outputs by what they depend on. TypeScript caches outputs by the
 * project's config identity, which changes for every spec when a file one of
 * them references changes. This lets the others skip generating again. The
 * entries are kept in order of use, so the oldest goes first.
 */
type OutputCache = Map<string, string>;

function getOutput(cache: OutputCache, key: string): string | undefined {
  const text = cache.get(key);
  if (text !== undefined) {
    cache.delete(key);
    cache.set(key, text);
  }
  return text;
}

function setOutput(cache: OutputCache, key: string, text: string): void {
  cache.delete(key);
  cache.set(key, text);
  for (const oldest of cache.keys()) {
    if (cache.size <= OUTPUT_CACHE_SIZE) break;
    cache.delete(oldest);
  }
}

/**
 * The handlers of Orval's TypeScript content mapper. Each tsconfig project
 * that registers the mapper is opened with its `contentMappers` options, then
 * each spec of the project is transformed into the types Orval generates for
 * it.
 *
 * Logs go to stderr, because stdout carries the messages to TypeScript.
 */
export function createContentMapper() {
  const projects = new Map<string, ProjectState>();
  const outputs: OutputCache = new Map();

  return {
    initialize({ positionEncodings }: InitializeParams): InitializeResult {
      if (!positionEncodings.includes('utf-16')) {
        throw new Error(
          'The orval content mapper needs the utf-16 position encoding.',
        );
      }
      return { positionEncoding: 'utf-16', diagnosticSource: 'orval' };
    },

    async openProject({
      configFileName,
      projectHandle,
      options: rawOptions,
    }: OpenProjectParams): Promise<OpenProjectResult> {
      const { options, diagnostics } = readOptions(rawOptions);
      const identityParts = [pkg.version, JSON.stringify(rawOptions ?? null)];
      const optionDiagnostics =
        diagnostics.length > 0 ? diagnostics : undefined;

      if (!configFileName) {
        projects.set(projectHandle, {
          error:
            'The orval content mapper needs a tsconfig, which the orval config is found from.',
        });
        return { configIdentity: hash(identityParts), watchedFiles: [] };
      }
      if (diagnostics.length > 0) {
        projects.set(projectHandle, {
          error: `The options of the orval content mapper in ${configFileName} are invalid.`,
        });
        return {
          configIdentity: hash(identityParts),
          watchedFiles: [],
          optionDiagnostics,
        };
      }

      const root = path.dirname(configFileName);
      let configFilePath: string;
      try {
        configFilePath = findConfigFile(options.config, root);
      } catch (error) {
        projects.set(projectHandle, { error: getErrorMessage(error) });
        // Watch where the config would be, so creating it reopens the project.
        const watchedFiles = options.config
          ? [path.resolve(root, options.config)]
          : CONFIG_FILE_NAMES.map((name) => path.join(root, name));
        return {
          configIdentity: hash([...identityParts, ...watchedFiles]),
          watchedFiles,
        };
      }

      const identity = [
        ...identityParts,
        configFilePath,
        readFileOrEmpty(configFilePath),
      ];
      const watchedFiles = [configFilePath];
      try {
        const config = await withReporter(stderrReporter, () =>
          loadConfigFile(configFilePath),
        );
        const state = {
          config,
          configFilePath,
          project: options.project,
          selected: new Map<string, ProjectForSpec>(),
          outputKey: hash(identity),
          dependencyKeys: new Map<string, string>(),
          directRefs: new Map<string, string>(),
        };
        projects.set(projectHandle, state);

        // TypeScript only knows the spec it maps, so watch the files it
        // references too, or their changes would not reach the types.
        const dependencies = await getDependencies(
          config,
          path.dirname(configFilePath),
          configFileName,
        );
        state.dependencyKeys = dependencies.dependencyKeys;
        state.directRefs = dependencies.directRefs;
        for (const [file, content] of dependencies.contents) {
          watchedFiles.push(file);
          identity.push(file, content);
        }
        // A missing file is watched so creating it reopens the project.
        watchedFiles.push(...dependencies.missing);
        // Which fallback input exists decides the spec a project reads.
        for (const file of dependencies.fallbacks) {
          watchedFiles.push(file);
          identity.push(file, existsSync(file) ? 'exists' : 'missing');
        }
      } catch (error) {
        projects.set(projectHandle, {
          error: `Failed to load ${configFilePath}: ${getErrorMessage(error)}`,
        });
      }
      return {
        configIdentity: hash(identity),
        watchedFiles: [...new Set(watchedFiles)],
      };
    },

    async transform({
      fileName,
      content,
      projectHandle,
    }: TransformParams): Promise<TransformResult> {
      const state = projects.get(projectHandle);
      if (!state) {
        throw new Error(`Unknown project handle: ${projectHandle}`);
      }
      if ('error' in state) {
        return toFailure(state.error, DiagnosticCode.configNotLoaded);
      }

      return withReporter(stderrReporter, async () => {
        try {
          let project = state.selected.get(fileName);
          // A fallback input that has since appeared takes the spec's place,
          // so select the project again.
          if (
            !project ||
            project.skippedInputs.some((file) => existsSync(file))
          ) {
            state.selected.delete(fileName);
            project = await selectProjectForSpec(
              state.config,
              state.configFilePath,
              fileName,
              state.project,
            );
            state.selected.set(fileName, project);
          }

          const dependencyKey =
            state.directRefs.get(fileName) === getDirectRefs(content)
              ? state.dependencyKeys.get(fileName)
              : undefined;
          const outputKey =
            dependencyKey === undefined
              ? undefined
              : hash([
                  state.outputKey,
                  dependencyKey,
                  project.projectName,
                  fileName,
                  content,
                ]);
          const cached =
            outputKey === undefined ? undefined : getOutput(outputs, outputKey);
          if (cached !== undefined) {
            return { text: cached, extension: '.ts' };
          }

          const text = await generateContentMapperOutput(
            project.workspace,
            project.options,
            project.projectName,
            { specContent: content },
          );
          if (outputKey !== undefined) {
            setOutput(outputs, outputKey, text);
          }
          return { text, extension: '.ts' };
        } catch (error) {
          const yamlError = getYamlErrorPosition(error, content);
          return yamlError
            ? toFailure(
                yamlError.reason,
                DiagnosticCode.generationFailed,
                yamlError.start,
                yamlError.start < content.length ? 1 : 0,
              )
            : toFailure(
                getErrorMessage(error),
                DiagnosticCode.generationFailed,
              );
        }
      });
    },

    closeProject({ projectHandle }: CloseProjectParams): null {
      projects.delete(projectHandle);
      return null;
    },
  };
}
