import os from 'node:os';

import { type GeneratedFileTransform, SupportedFormatter } from '@orval/core';
import { execa, ExecaError } from 'execa';

export type StdinFormatter =
  | typeof SupportedFormatter.BIOME
  | typeof SupportedFormatter.OXFMT;

/** Arguments that make the formatter read stdin and print the result. */
export const getStdinFormatterArgs = (
  formatter: StdinFormatter,
  filePath: string,
): string[] =>
  formatter === SupportedFormatter.BIOME
    ? ['check', '--write', `--stdin-file-path=${filePath}`]
    : [`--stdin-filepath=${filePath}`];

/**
 * Runs at most `limit` tasks at a time. Writers emit files in parallel, and
 * one formatter process per file would otherwise start all at once. A
 * finished task hands its slot straight to the next waiting one.
 */
const createLimiter = (limit: number) => {
  let active = 0;
  const waiting: (() => void)[] = [];

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < limit) {
      active++;
    } else {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        active--;
      }
    }
  };
};

const isMissingBinary = (error: unknown): boolean =>
  error instanceof ExecaError && error.code === 'ENOENT';

/** The formatter's stderr, which explains why it failed or skipped a file. */
const getStderr = (error: unknown): string => {
  const stderr: unknown = error instanceof ExecaError ? error.stderr : '';
  return typeof stderr === 'string' ? stderr.trim() : '';
};

/** oxfmt exits with an error for a file type it cannot format. */
const isUnsupportedFile = (error: unknown): boolean =>
  getStderr(error).includes('Unsupported file type');

/** Biome exits cleanly and prints nothing for a file type it cannot format. */
const isUnhandledByBiome = (stderr: string): boolean =>
  stderr.includes('could not determine the language');

const describeFailure = (error: unknown): string =>
  error instanceof ExecaError
    ? [error.shortMessage, getStderr(error)].filter(Boolean).join('\n')
    : String(error);

/**
 * Formats a generated file through the formatter CLI over stdin, so nothing
 * is written to disk. The real path is passed so the formatter picks the
 * parser, the config and the ignore rules that apply to that file, and a file
 * type the formatter cannot handle keeps its generated content, as on disk.
 *
 * Used by `--outdated`. Any other failure, including a missing formatter,
 * fails the check: unformatted content would be compared with formatted
 * files and report them all as outdated.
 */
export function createStdinFormatterTransform(
  formatter: StdinFormatter,
): GeneratedFileTransform {
  const limit = createLimiter(Math.max(1, os.availableParallelism()));
  // The first failure fails the check, so queued files are not formatted.
  let failure: Error | undefined;

  const run = async (filePath: string, content: string): Promise<string> => {
    let result: { stdout: string; stderr: string };
    try {
      const { stdout, stderr } = await execa(
        formatter,
        getStdinFormatterArgs(formatter, filePath),
        { input: content, stripFinalNewline: false },
      );
      result = { stdout: String(stdout), stderr: String(stderr) };
    } catch (error) {
      if (isUnsupportedFile(error)) {
        return content;
      }
      throw isMissingBinary(error)
        ? new Error(
            `${formatter} not found. --outdated runs it to format the generated files, so install it or unset output.formatter.`,
          )
        : new Error(
            `${formatter} could not format ${filePath}: ${describeFailure(error)}`,
          );
    }

    if (result.stdout !== '' || content.trim() === '') {
      return result.stdout;
    }
    if (isUnhandledByBiome(result.stderr)) {
      return content;
    }
    throw new Error(
      `${formatter} could not format ${filePath}: it printed no output`,
    );
  };

  return (filePath, content) =>
    limit(async () => {
      if (failure) {
        throw failure;
      }
      try {
        return await run(filePath, content);
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error(String(error));
        throw failure;
      }
    });
}
