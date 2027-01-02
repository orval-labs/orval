#!/usr/bin/env node
import path from 'node:path';

import { Option, program } from '@commander-js/extra-typings';
import {
  collectOutdatedGeneratedFiles,
  type Config,
  consoleReporter,
  createGeneratedFileCheck,
  getWarningCount,
  isString,
  LOG_LEVELS,
  type LogLevel,
  type NormalizedOptions,
  type OptionsExport,
  OutputClient,
  OutputMode,
  resetWarnings,
  resolveLogLevel,
  setLogLevel,
  setProjectName,
  startMessage,
  SupportedFormatter,
  withGeneratedFileCheck,
  withReporter,
} from '@orval/core';

import pkg from '../../package.json';
import {
  generateContentMapperOutput,
  loadProjectForSpec,
} from '../content-mapper/generate';
import { generateSpec } from '../generate-spec';
import { logger } from '../logger';
import {
  findConfigFile,
  getConfigProjects,
  loadConfigFile,
} from '../utils/config';
import { normalizeOptions } from '../utils/options';
import { stderrReporter } from '../utils/stderr-reporter';
import { startWatcher } from '../utils/watcher';
const orvalMessage = startMessage({
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
});

async function printContentMapperOutput(
  specPath: string,
  options: {
    config?: string;
    project?: string[];
    verbose?: true;
    quiet?: true;
    logLevel?: LogLevel;
    failOnWarnings?: true;
  },
) {
  await withReporter(stderrReporter, async () => {
    if (options.project && options.project.length > 1) {
      logger.error('--print-content-mapper takes one project at most');
      process.exit(1);
    }

    setLogLevel(
      resolveLogLevel({
        verbose: options.verbose,
        quiet: options.quiet,
        logLevel: options.logLevel,
      }),
    );

    let content: string;
    let configFailOnWarnings: boolean | undefined;
    try {
      const project = await loadProjectForSpec(specPath, {
        config: options.config,
        project: options.project?.[0],
      });
      const { workspace, projectName, options: normalizedOptions } = project;
      configFailOnWarnings = project.failOnWarnings;
      setProjectName(projectName);
      content = await generateContentMapperOutput(
        workspace,
        normalizedOptions,
        projectName,
      );
      setProjectName();
    } catch (error) {
      logger.error(error);
      process.exit(1);
    }

    if (
      (options.failOnWarnings ?? configFailOnWarnings) &&
      getWarningCount() > 0
    ) {
      logger.error(
        `Process exited with ${getWarningCount()} warning(s) due to failOnWarnings`,
      );
      process.exit(1);
    }

    process.stdout.write(content);
  });
}

const cli = program
  .name('orval')
  .description(
    'Instantly generate TypeScript clients from your OpenAPI specification',
  )
  .version(pkg.version);

cli
  .addOption(
    new Option('-o, --output <path>', 'output file destination').conflicts([
      'config',
      'project',
    ]),
  )
  .addOption(
    new Option(
      '-i, --input <path>',
      'input file (yaml or json openapi specs)',
    ).conflicts(['config', 'project']),
  )
  .addOption(
    new Option(
      '-c, --config <path>',
      'override flags by a config file',
    ).conflicts(['input', 'output']),
  )
  .addOption(
    new Option(
      '-p, --project <name...>',
      'focus one or more projects of the config',
    ).conflicts(['input', 'output']),
  )
  .addOption(
    new Option('-m, --mode <name>', 'default mode that will be used').choices(
      Object.values(OutputMode),
    ),
  )
  .option(
    '-w, --watch [paths...]',
    'Watch mode, if path is not specified, it watches the input target',
  )
  .addOption(
    new Option('--client <name>', 'default client that will be used').choices(
      Object.values(OutputClient),
    ),
  )
  .option('--mock', 'activate mock generation (msw handlers + faker factories)')
  .option('--clean [paths...]', 'Clean output directory')
  .option(
    '--skip-if-unchanged',
    'Skip projects whose config, input files and generated files are unchanged since the last run',
  )
  .option('--no-skip-if-unchanged', 'Always generate, whatever the config says')
  .addOption(
    new Option(
      '--formatter <name>',
      'Format generated files (prettier, biome, oxfmt)',
    ).choices(Object.values(SupportedFormatter)),
  )
  .option('--tsconfig <path>', 'path to your tsconfig file')
  .addOption(
    new Option('--verbose', 'Set the log level to verbose').conflicts([
      'quiet',
      'logLevel',
    ]),
  )
  .addOption(
    new Option('--quiet', 'Set the log level to warn').conflicts([
      'verbose',
      'logLevel',
    ]),
  )
  .addOption(
    new Option('--log-level <level>', 'Set the log level')
      .choices(LOG_LEVELS)
      .conflicts(['verbose', 'quiet']),
  )
  .option(
    '--fail-on-warnings',
    'Exit with error code 1 when warnings are emitted',
  )
  .addOption(
    new Option(
      '--print-content-mapper <path>',
      'Print what the content mapper returns for a spec file to stdout without writing any file; the config project whose input is that file is used',
    ).conflicts([
      'input',
      'output',
      'mode',
      'watch',
      'client',
      'mock',
      'clean',
      'skipIfUnchanged',
      'formatter',
      'tsconfig',
      'outdated',
    ]),
  )
  .addOption(
    new Option(
      '--outdated',
      'Compare generated output with existing files without writing; list files that are missing, outdated or obsolete and exit with code 1 when any are found',
    ).conflicts(['watch']),
  )
  .action(async (options) => {
    if (options.printContentMapper !== undefined) {
      await printContentMapperOutput(options.printContentMapper, options);
      return;
    }

    await withReporter(consoleReporter, async () => {
      const check = options.outdated ? createGeneratedFileCheck() : undefined;
      // The flag wins; the config file value is read in the config branch.
      let failOnWarnings: boolean | undefined = options.failOnWarnings;
      const run = async () => {
        resetWarnings();

        if (isString(options.input) && isString(options.output)) {
          setLogLevel(
            resolveLogLevel({
              verbose: options.verbose,
              quiet: options.quiet,
              logLevel: options.logLevel,
            }),
          );
          logger.info(orvalMessage);

          let normalizedOptions: NormalizedOptions;
          try {
            normalizedOptions = await normalizeOptions({
              input: options.input,
              output: {
                target: options.output,
                clean: options.clean,
                skipIfUnchanged: options.skipIfUnchanged,
                formatter: options.formatter,
                mock: options.mock,
                client: options.client,
                mode: options.mode,
                tsconfig: options.tsconfig,
              },
            });

            await generateSpec(process.cwd(), normalizedOptions);
          } catch (error) {
            logger.error(error);
            process.exit(1);
          }

          if (options.watch) {
            await startWatcher(
              options.watch,
              async () => {
                resetWarnings();
                try {
                  await generateSpec(process.cwd(), normalizedOptions);
                } catch (error) {
                  logger.error(error);
                  process.exit(1);
                }
                if (options.failOnWarnings && getWarningCount() > 0) {
                  logger.error(
                    `Process exited with ${getWarningCount()} warning(s) due to --fail-on-warnings flag`,
                  );
                  process.exit(1);
                }
              },
              normalizedOptions.input.target as string,
            );
          }
        } else {
          setLogLevel(
            resolveLogLevel({
              verbose: options.verbose,
              quiet: options.quiet,
              logLevel: options.logLevel,
            }),
          );

          let configFilePath: string;
          let configFile: Config;
          let projects: Record<string, OptionsExport>;
          try {
            configFilePath = findConfigFile(options.config);
            configFile = await loadConfigFile(configFilePath);
            projects = Object.fromEntries(getConfigProjects(configFile));
          } catch (error) {
            logger.error(error);
            process.exit(1);
          }
          const workspace = path.dirname(configFilePath);

          setLogLevel(
            resolveLogLevel({
              verbose: options.verbose,
              quiet: options.quiet,
              logLevel: options.logLevel ?? configFile.logLevel,
            }),
          );
          failOnWarnings = options.failOnWarnings ?? configFile.failOnWarnings;
          logger.info(orvalMessage);

          const missingProjects = options.project?.filter(
            (p) => !Object.hasOwn(projects, p),
          );

          if (missingProjects?.length) {
            logger.error(
              `Project not found in config: ${missingProjects.join(', ')}`,
            );
            process.exit(1);
          }

          const configs = Object.entries(projects).filter(
            ([projectName]) =>
              // only filter by project if specified
              !Array.isArray(options.project) ||
              options.project.includes(projectName),
          );

          let hasErrors = false;
          for (const [projectName, config] of configs) {
            setProjectName(projectName);
            let normalizedOptions: NormalizedOptions | undefined;

            try {
              normalizedOptions = await normalizeOptions(
                config,
                workspace,
                options,
              );
              await generateSpec(workspace, normalizedOptions, projectName);
            } catch (error) {
              hasErrors = true;
              logger.error(error);
            }

            if (options.watch !== undefined && normalizedOptions) {
              const watchedOptions = normalizedOptions;
              const fileToWatch = isString(watchedOptions.input.target)
                ? watchedOptions.input.target
                : undefined;

              await startWatcher(
                options.watch,
                async () => {
                  resetWarnings();
                  try {
                    await generateSpec(workspace, watchedOptions, projectName);
                  } catch (error) {
                    logger.error(error);
                  }
                  if (failOnWarnings && getWarningCount() > 0) {
                    logger.error(
                      `Process exited with ${getWarningCount()} warning(s) due to failOnWarnings`,
                    );
                    process.exit(1);
                  }
                },
                fileToWatch,
              );
            }
          }

          setProjectName(); // clears project name

          if (hasErrors) {
            logger.error('One or more project failed, see above for details');
            process.exit(1);
          }
        }
      };
      await (check ? withGeneratedFileCheck(check, run) : run());

      if (check) {
        const outdated = await collectOutdatedGeneratedFiles(check);
        if (outdated.length > 0) {
          for (const file of outdated) {
            logger.error(
              `${file.status}: ${path.relative(process.cwd(), file.path)}`,
            );
          }
          logger.error(
            `Process exited with ${outdated.length} outdated generated file(s) due to --outdated flag`,
          );
          process.exit(1);
        }
        logger.info('All generated files are up to date');
      }

      if (failOnWarnings && getWarningCount() > 0) {
        logger.error(
          `Process exited with ${getWarningCount()} warning(s) due to failOnWarnings`,
        );
        process.exit(1);
      }
    });
  });

await cli.parseAsync(process.argv);
