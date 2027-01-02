import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * What one generation read, wrote and warned about, so a later one can tell
 * whether it would produce the same result (`output.skipIfUnchanged`).
 */
export interface RunFiles {
  /** Content hash per absolute path. */
  inputs: Map<string, string>;
  /** Absolute paths. */
  outputs: Set<string>;
  /** Repeated when a run is skipped. */
  warnings: RunWarning[];
  /** An input that cannot be compared later, such as a URL. */
  untrackedInput?: string;
}

export interface RunWarning {
  /** The package that logged it. */
  packageName: string;
  message: string;
}

const runFiles = new AsyncLocalStorage<RunFiles>();

export function createRunFiles(): RunFiles {
  return { inputs: new Map(), outputs: new Set(), warnings: [] };
}

export function withRunFiles<T>(
  files: RunFiles,
  callback: () => Promise<T>,
): Promise<T> {
  return runFiles.run(files, callback);
}

/** The hash of a file's content, or the error code when it cannot be read. */
export function hashFile(filePath: string): string {
  try {
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? 'unreadable';
  }
}

/**
 * Record a file the output depends on. Call it before reading the file: when
 * the file changes in between, the recorded hash is the old one and the next
 * run generates again.
 */
export function trackInputFile(filePath: string): void {
  const files = runFiles.getStore();
  if (!files) return;
  const resolvedPath = path.resolve(filePath);
  // A file the run wrote is compared as output.
  if (files.inputs.has(resolvedPath) || files.outputs.has(resolvedPath)) return;
  files.inputs.set(resolvedPath, hashFile(resolvedPath));
}

/** Record a file the run writes. */
export function trackOutputFile(filePath: string): void {
  runFiles.getStore()?.outputs.add(path.resolve(filePath));
}

export function trackWarning(warning: RunWarning): void {
  runFiles.getStore()?.warnings.push(warning);
}

/** Record an input that cannot be compared later, so the run is never skipped. */
export function reportUntrackedInput(description: string): void {
  const files = runFiles.getStore();
  if (files) files.untrackedInput ??= description;
}
