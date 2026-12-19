import type { OrvalReporter } from '@orval/core';

/**
 * Write every log event to stderr, for runs whose stdout carries data: the
 * code of `--print-content-mapper`, or the messages of the content mapper.
 */
export const stderrReporter: OrvalReporter = {
  info: (event) => console.error(event.message),
  warn: (event) => console.error(event.message),
  error: (event) => console.error(event.message),
  verbose: (event) => console.error(event.message),
  debug: (event) => console.error(event.message),
};
