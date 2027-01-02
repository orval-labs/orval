import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  createLogger,
  createRunFiles,
  getGeneratedFileCheck,
  hashFile,
  type NormalizedOptions,
  resolveInstalledVersion,
  type RunFiles,
  type RunWarning,
  SupportedFormatter,
  withRunFiles,
} from '@orval/core';

import pkg from '../package.json';
import { getCleanTargets, listCleanTargets } from './clean-targets';
import { logger } from './logger';
import { findUpMultiple } from './utils/find-up';
import { getDefaultFilesHeader } from './utils/options';

/** What the last run of a project depended on and produced. */
interface RunRecord {
  /** Covers everything known before the run: Orval's version and the options. */
  fingerprint: string;
  formatterConfig: string;
  /** Content hash per input file. */
  inputs: Record<string, string>;
  /**
   * Size and modification time per generated file. Hashing them would read
   * every file, which for thousands of files costs many times more.
   */
  outputs: Record<string, string>;
  warnings: RunWarning[];
}

/**
 * Run `generate` unless it would leave every file as it is
 * (`output.skipIfUnchanged`). Whenever that is uncertain, it runs.
 */
export async function skipRunIfUnchanged(
  workspace: string,
  options: NormalizedOptions,
  projectName: string | undefined,
  generate: () => Promise<void>,
): Promise<void> {
  // A check compares with what would be generated, so it has to generate.
  if (!options.output.skipIfUnchanged || getGeneratedFileCheck()) {
    return generate();
  }

  const generateAlways = (reason: string) => {
    logger.verbose(`The next run cannot be skipped: ${reason}`);
    return generate();
  };

  if (options.hooks.afterAllFilesWrite) {
    return generateAlways('hooks.afterAllFilesWrite can do anything');
  }
  if (options.output.docs) {
    return generateAlways('the files of output.docs are not tracked');
  }
  const recordPath = getRecordPath(workspace, options, projectName);
  if (!recordPath) {
    return generateAlways('there is no node_modules to keep the cache in');
  }
  // Taken before the run, which may change the options.
  const fingerprint = getFingerprint(workspace, options, projectName);
  if (!fingerprint) {
    return generateAlways('the config holds a function');
  }

  const { formatter } = options.output;
  const record = readRecord(recordPath);
  if (record && (await isUnchanged(record, fingerprint, options))) {
    // They still apply, and `failOnWarnings` has to fail again.
    for (const { packageName, message } of record.warnings) {
      createLogger(packageName).warn(message);
    }
    logger.info('Nothing changed since the last run, skipped generating');
    return;
  }

  const files = createRunFiles();
  await withRunFiles(files, generate);

  if (files.untrackedInput) {
    logger.verbose(
      `The next run cannot be skipped: ${files.untrackedInput} can change unnoticed`,
    );
  } else {
    writeRecord(recordPath, createRecord(files, fingerprint, formatter));
  }
}

function hash(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/** One file per project, so projects that run at the same time don't collide. */
function getRecordPath(
  workspace: string,
  { output }: NormalizedOptions,
  projectName: string | undefined,
): string | undefined {
  const nodeModules = findUpMultiple('package.json', workspace)
    .map((file) => path.join(path.dirname(file), 'node_modules'))
    .find((directory) => fs.existsSync(directory));
  if (!nodeModules) return;

  const project = hash(
    JSON.stringify([workspace, projectName, output.target, output.schemas]),
  );
  return path.join(nodeModules, '.cache', 'orval', `${project}.json`);
}

const FORMATTER_PACKAGES: Record<SupportedFormatter, string> = {
  [SupportedFormatter.PRETTIER]: 'prettier',
  [SupportedFormatter.BIOME]: '@biomejs/biome',
  [SupportedFormatter.OXFMT]: 'oxfmt',
};

/**
 * The normalized options already hold the evaluated config, the CLI flags, the
 * tsconfig, the package.json and the installed versions. `undefined` when they
 * hold a function, as the values it closes over cannot be compared.
 */
function getFingerprint(
  workspace: string,
  options: NormalizedOptions,
  projectName: string | undefined,
): string | undefined {
  const replaceValue = (_key: string, value: unknown): unknown => {
    // The default is a function too, but only changes with Orval's version.
    if (value === getDefaultFilesHeader) return 'default';
    if (typeof value === 'function') throw new TypeError('Not comparable');
    // JSON turns every regular expression into `{}`. Wrapped, as a string with
    // the same characters filters differently.
    return value instanceof RegExp ? { regExp: String(value) } : value;
  };

  // A monorepo often declares it only in the root package.json, which is not
  // part of the options.
  const { formatter } = options.output;
  const formatterVersion =
    formatter &&
    resolveInstalledVersion(FORMATTER_PACKAGES[formatter], workspace);

  try {
    return hash(
      JSON.stringify(
        [
          pkg.version,
          formatterVersion,
          process.cwd(),
          workspace,
          projectName,
          options,
        ],
        replaceValue,
      ),
    );
  } catch {
    return undefined;
  }
}

async function isUnchanged(
  record: RunRecord,
  fingerprint: string,
  options: NormalizedOptions,
): Promise<boolean> {
  return (
    record.fingerprint === fingerprint &&
    Object.entries(record.inputs).every(
      ([file, content]) => hashFile(file) === content,
    ) &&
    Object.entries(record.outputs).every(
      ([file, state]) => getFileState(file) === state,
    ) &&
    record.formatterConfig ===
      hashFormatterConfig(
        options.output.formatter,
        Object.keys(record.outputs),
      ) &&
    !(await hasFilesToClean(record, options))
  );
}

/** Whether `output.clean` would remove a file that the run does not write. */
async function hasFilesToClean(
  { outputs }: RunRecord,
  options: NormalizedOptions,
): Promise<boolean> {
  if (!options.output.clean) return false;

  const files = await listCleanTargets(await getCleanTargets(options));
  return files.some((file) => {
    const filePath = path.resolve(file);
    return !(filePath in outputs) && fs.existsSync(filePath);
  });
}

function createRecord(
  { inputs, outputs, warnings }: RunFiles,
  fingerprint: string,
  formatter: string | undefined,
): RunRecord {
  return {
    fingerprint,
    formatterConfig: hashFormatterConfig(formatter, [...outputs]),
    // A file the run also wrote, such as a shared barrel, is compared as output.
    inputs: Object.fromEntries(
      [...inputs].filter(([file]) => !outputs.has(file)),
    ),
    outputs: Object.fromEntries(
      [...outputs].map((file) => [file, getFileState(file)]),
    ),
    warnings,
  };
}

function getFileState(filePath: string): string {
  const stats = fs.statSync(filePath, { throwIfNoEntry: false });
  return stats ? `${stats.size}:${stats.mtimeMs}` : 'missing';
}

const FORMATTER_CONFIG_RE =
  /prettier|biome|oxfmt|^(?:\.editorconfig|\.gitignore|package\.(?:json|yaml)|vite\.config\..+)$/;

/**
 * The formatters look for their config in the folders above each file, or
 * above the working directory, so one that is added counts as a change too.
 */
function hashFormatterConfig(
  formatter: string | undefined,
  files: string[],
): string {
  if (!formatter) return '';

  const directories = new Set<string>();
  for (const start of [
    process.cwd(),
    ...files.map((file) => path.dirname(file)),
  ]) {
    let directory = start;
    while (!directories.has(directory)) {
      directories.add(directory);
      directory = path.dirname(directory);
    }
  }

  const configs = [...directories].flatMap((directory) =>
    listFileNames(directory)
      .filter((name) => FORMATTER_CONFIG_RE.test(name))
      .map((name) => path.join(directory, name)),
  );
  return hash(
    JSON.stringify(configs.toSorted().map((file) => [file, hashFile(file)])),
  );
}

function listFileNames(directory: string): string[] {
  try {
    return fs.readdirSync(directory);
  } catch {
    return [];
  }
}

function readRecord(recordPath: string): RunRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(recordPath, 'utf8')) as RunRecord;
  } catch {
    return undefined;
  }
}

function writeRecord(recordPath: string, record: RunRecord): void {
  try {
    fs.mkdirSync(path.dirname(recordPath), { recursive: true });
    fs.writeFileSync(recordPath, JSON.stringify(record));
  } catch (error) {
    // The files are generated, so a read-only node_modules is no failure.
    logger.verbose(`Could not write ${recordPath}: ${String(error)}`);
  }
}
