import { bindReporter, isBoolean } from '@orval/core';

import { logger } from '../logger';

/**
 * Start a file watcher and invoke an async callback on file changes.
 *
 * If `watchOptions` is falsy the watcher is not started. Supported shapes:
 *  - boolean: when true the `defaultTarget` is watched
 *  - string: a single path to watch
 *  - string[]: an array of paths to watch
 *
 * @param watchOptions - false to disable watching, or a path/paths to watch
 * @param watchFn - async callback executed on change events
 * @param defaultTarget - path(s) to watch when `watchOptions` is `true` (default: '.')
 * @returns Resolves once the watcher has been started (or immediately if disabled)
 *
 * @example
 * await startWatcher(true, async () => { await buildProject(); }, 'src');
 */
export async function startWatcher(
  watchOptions: boolean | string | string[],
  watchFn: () => Promise<void>,
  defaultTarget: string | string[] = '.',
) {
  if (!watchOptions) return;
  const { watch } = await import('chokidar');
  const restore = bindReporter();

  const ignored = ['**/{.git,node_modules}/**'];

  const watchPaths = isBoolean(watchOptions) ? defaultTarget : watchOptions;

  logger.info(
    `Watching for changes in ${
      Array.isArray(watchPaths)
        ? watchPaths.map((v) => '"' + v + '"').join(' | ')
        : '"' + watchPaths + '"'
    }`,
  );

  const watcher = watch(watchPaths, {
    ignorePermissionErrors: true,
    ignored,
  });
  let pendingRun: Promise<void> | undefined;
  watcher.on('ready', () => {
    restore(() => {
      logger.info('Initial scan complete. Watching for changes...');
      watcher.on('all', (type, file) => {
        restore(() => {
          logger.info(`Change detected: ${type} ${file}`);

          const run = () =>
            watchFn().catch((error: unknown) => {
              restore(() => {
                logger.error(error);
              });
            });
          const trackedRun: Promise<void> = (
            pendingRun ? pendingRun.then(run) : run()
          ).finally(() => {
            if (pendingRun === trackedRun) {
              pendingRun = undefined;
            }
          });
          pendingRun = trackedRun;
        });
      });
    });
  });
}
