import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  createLogger,
  createRunTracker,
  getGeneratedFileCheck,
  hashFile,
  type NormalizedOptions,
  resolveInstalledVersion,
  type RunTracker,
  type RunWarning,
  SupportedFormatter,
  withRunTracker,
} from '@orval/core';

import pkg from '../package.json';
import { getCleanTargets, listCleanTargets } from './clean-targets';
import { logger } from './logger';
import { findUpMultiple } from './utils/find-up';
import { getDefaultFilesHeader } from './utils/options';

/**
 * A hash per part of what is known before the run: Orval's version and the
 * options. The keys name the part in the log.
 */
type Setup = Record<string, string>;

/** What the last run of a project depended on and produced. */
interface RunRecord {
  setup: Setup;
  /** Content hash per input file. */
  inputs: Record<string, string>;
  /**
   * Size and modification time per generated file. Hashing them would read
   * every file, which for thousands of files costs many times more.
   */
  outputs: Record<string, string>;
  formatterConfig: string;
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
    logger.info(`Cannot be skipped: ${reason}`);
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
  const setup = getSetup(workspace, options);
  if (!setup) {
    return generateAlways('the config holds a function');
  }

  const { formatter } = options.output;
  const record = readRecord(recordPath);
  if (record) {
    const changes = await getChanges(record, setup, options);
    if (changes.length === 0) {
      // They still apply, and `failOnWarnings` has to fail again.
      for (const { packageName, message } of record.warnings) {
        createLogger(packageName).warn(message);
      }
      logger.info('Nothing changed since the last run, skipped generating');
      return;
    }
    logger.info(`Generating again: ${summarizeChanges(changes)}`);
  }

  const tracker = createRunTracker();
  await withRunTracker(tracker, generate);

  if (tracker.untrackedInput) {
    logger.info(
      `Cannot be skipped: ${tracker.untrackedInput} can change unnoticed`,
    );
  } else {
    writeRecord(recordPath, createRecord(tracker, setup, formatter));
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

const ORVAL_VERSION = 'the Orval version';

/**
 * The normalized options already hold the evaluated config, the CLI flags, the
 * tsconfig, the package.json and the installed versions. `undefined` when they
 * hold a function, as the values it closes over cannot be compared.
 */
function getSetup(
  workspace: string,
  options: NormalizedOptions,
): Setup | undefined {
  const replaceValue = (_key: string, value: unknown): unknown => {
    // The default is a function too, but only changes with Orval's version.
    if (value === getDefaultFilesHeader) return 'default';
    if (typeof value === 'function') throw new TypeError('Not comparable');
    // JSON turns every regular expression into `{}`. Wrapped, as a string with
    // the same characters filters differently.
    return value instanceof RegExp ? { regExp: String(value) } : value;
  };
  const { tsconfig, packageJson, ...output } = options.output;

  // The config comes last, as some of its values follow from the others.
  const parts: Record<string, unknown> = {
    [ORVAL_VERSION]: pkg.version,
    'package.json or an installed version': packageJson,
    'the tsconfig': tsconfig,
    // A monorepo often declares the formatter only in the root package.json,
    // which is not part of the options.
    'the formatter version':
      output.formatter &&
      resolveInstalledVersion(FORMATTER_PACKAGES[output.formatter], workspace),
    'the working directory': process.cwd(),
    'the config or a flag': { ...options, output },
  };

  try {
    return Object.fromEntries(
      Object.entries(parts).map(([name, value]) => [
        name,
        // In an array, as `undefined` has no JSON.
        hash(JSON.stringify([value], replaceValue)),
      ]),
    );
  } catch {
    return undefined;
  }
}

/** What changed since the recorded run, each as a sentence for the log. */
async function getChanges(
  record: RunRecord,
  setup: Setup,
  options: NormalizedOptions,
): Promise<string[]> {
  const changedParts = Object.keys(setup).filter(
    (name) => record.setup[name] !== setup[name],
  );
  // Another version may have written the rest of the record differently.
  if (changedParts.includes(ORVAL_VERSION)) return [`${ORVAL_VERSION} changed`];

  const changes = changedParts.map((name) => `${name} changed`);
  for (const [file, content] of Object.entries(record.inputs)) {
    if (hashFile(file) !== content) changes.push(describeChange(file));
  }
  if (
    record.formatterConfig !==
    hashFormatterConfig(options.output.formatter, Object.keys(record.outputs))
  ) {
    changes.push('the formatter config changed');
  }
  for (const [file, state] of Object.entries(record.outputs)) {
    if (getFileState(file) !== state) changes.push(describeChange(file));
  }
  for (const file of await getFilesToClean(record, options)) {
    changes.push(`${toDisplayPath(file)} would be removed by clean`);
  }
  return changes;
}

/** Names one change only, as removing the output folder changes every file. */
function summarizeChanges([first, ...others]: string[]): string {
  if (others.length === 0) return first;
  return `${first} (and ${others.length} more ${others.length === 1 ? 'change' : 'changes'})`;
}

function describeChange(file: string): string {
  return `${toDisplayPath(file)} ${fs.existsSync(file) ? 'changed' : 'was removed'}`;
}

function toDisplayPath(file: string): string {
  return path.relative(process.cwd(), file);
}

/** The files `output.clean` would remove that the run does not write. */
async function getFilesToClean(
  { outputs }: RunRecord,
  options: NormalizedOptions,
): Promise<string[]> {
  if (!options.output.clean) return [];

  const files = await listCleanTargets(await getCleanTargets(options));
  return files
    .map((file) => path.resolve(file))
    .filter((file) => !(file in outputs) && fs.existsSync(file));
}

function createRecord(
  { inputs, outputs, warnings }: RunTracker,
  setup: Setup,
  formatter: string | undefined,
): RunRecord {
  return {
    setup,
    // A file the run also wrote, such as a shared barrel, is compared as output.
    inputs: Object.fromEntries(
      [...inputs].filter(([file]) => !outputs.has(file)),
    ),
    outputs: Object.fromEntries(
      [...outputs].map((file) => [file, getFileState(file)]),
    ),
    formatterConfig: hashFormatterConfig(formatter, [...outputs]),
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
    const record = JSON.parse(
      fs.readFileSync(recordPath, 'utf8'),
    ) as RunRecord | null;
    // Another version may have written it differently.
    return record?.setup ? record : undefined;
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
