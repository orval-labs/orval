import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * What one generation read, wrote and warned about, so a later one can tell
 * whether it would produce the same result (`output.skipIfUnchanged`).
 */
export interface RunTracker {
  /** Content hash per absolute path. */
  inputs: Map<string, string>;
  /** Absolute paths. */
  outputs: Set<string>;
  /** What the written files that already existed were before the run. */
  overwritten: Map<string, OverwrittenFile>;
  /** Repeated when a run is skipped. */
  warnings: RunWarning[];
  /** An input that cannot be compared later, such as a URL. */
  untrackedInput?: string;
}

export interface OverwrittenFile {
  /** See `getFileState`. */
  state: string;
  /** See `hashWithoutHeader`. */
  content: string;
}

export interface RunWarning {
  /** The package that logged it. */
  packageName: string;
  message: string;
}

const currentTracker = new AsyncLocalStorage<RunTracker>();

export function createRunTracker(): RunTracker {
  return {
    inputs: new Map(),
    outputs: new Set(),
    overwritten: new Map(),
    warnings: [],
  };
}

export function withRunTracker<T>(
  tracker: RunTracker,
  callback: () => Promise<T>,
): Promise<T> {
  return currentTracker.run(tracker, callback);
}

/** The hash of a file's content, or the error code when it cannot be read. */
export function hashFile(filePath: string): string {
  try {
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? 'unreadable';
  }
}

/** The size and modification time of a file. */
export function getFileState(filePath: string): string {
  const stats = fs.statSync(filePath, { throwIfNoEntry: false });
  return stats ? `${stats.size}:${stats.mtimeMs}` : 'missing';
}

const HEADER_RE = /^\s*\/\*\*[\s\S]*?\*\/\s*/;

/**
 * The hash of generated code without the comment it starts with, which names
 * the API and so differs between projects that write the same file.
 */
export function hashWithoutHeader(content: string): string {
  return createHash('sha256')
    .update(content.replace(HEADER_RE, ''))
    .digest('hex');
}

/**
 * Record a file the output depends on. Call it before reading the file: when
 * the file changes in between, the recorded hash is the old one and the next
 * run generates again.
 */
export function trackInputFile(filePath: string): void {
  const tracker = currentTracker.getStore();
  if (!tracker) return;
  const resolvedPath = path.resolve(filePath);
  // A file the run wrote is compared as output.
  if (tracker.inputs.has(resolvedPath) || tracker.outputs.has(resolvedPath))
    return;
  tracker.inputs.set(resolvedPath, hashFile(resolvedPath));
}

/**
 * Record a file the run writes. Call it before writing, with the content the
 * file has until then.
 */
export function trackOutputFile(
  filePath: string,
  existingContent?: string,
): void {
  const tracker = currentTracker.getStore();
  if (!tracker) return;
  const resolvedPath = path.resolve(filePath);
  // From the second write on, the existing content is the run's own.
  if (tracker.outputs.has(resolvedPath)) return;
  tracker.outputs.add(resolvedPath);
  if (existingContent !== undefined) {
    tracker.overwritten.set(resolvedPath, {
      state: getFileState(resolvedPath),
      content: hashWithoutHeader(existingContent),
    });
  }
}

export function trackWarning(warning: RunWarning): void {
  currentTracker.getStore()?.warnings.push(warning);
}

/**
 * Record an input that cannot be compared later, so the run is never skipped.
 * The description is logged, so leave out URLs, which can hold a token.
 */
export function reportUntrackedInput(description: string): void {
  const tracker = currentTracker.getStore();
  if (tracker) tracker.untrackedInput ??= description;
}
