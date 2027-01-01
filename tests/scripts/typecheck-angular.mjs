// Generates every fixture that imports Angular as a project on one Angular
// version range would, and type-checks it against that version:
//
//   node ./scripts/typecheck-angular.mjs 21
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { dynamicImport } from '@orval/core';

// The workspace of the fixtures does not depend on this package.
import { getHttpClientOptionsTemplate } from '../../packages/angular/dist/index.mjs';

const angular = process.argv[2];
if (!angular) {
  console.error(
    'Usage: node ./scripts/typecheck-angular.mjs <angular-version>',
  );
  process.exit(1);
}

const testsRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(testsRoot, '..');

const { catalogs, packageManager } =
  /** @type {{ packageManager: string, catalogs: Record<'angular' | 'ts6', Record<string, string>> }} */ (
    JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  );

/**
 * The `.ts` files that match, relative to the `generated` directory of `root`.
 *
 * @param {string} root
 * @param {RegExp} pattern
 */
const findFiles = (root, pattern) =>
  readdirSync(join(root, 'generated'), { recursive: true })
    .map(String)
    .filter(
      (file) =>
        file.endsWith('.ts') &&
        pattern.test(readFileSync(join(root, 'generated', file), 'utf8')),
    );

/**
 * The `generated/<client>/<fixture>` directories that hold the files.
 *
 * @param {string[]} files
 */
const toFixtures = (files) => [
  ...new Set(
    files.map((file) =>
      ['generated', ...file.split(sep).slice(0, 2)].join('/'),
    ),
  ),
];

// Inside `tests`, so that `zod`, `msw` and the other packages that do not
// depend on Angular resolve from `tests/node_modules`.
const project = mkdtempSync(join(testsRoot, '.tmp-angular-'));
process.on('exit', () => {
  rmSync(project, { recursive: true, force: true });
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    process.exit(1);
  });
}

/** @param {string} command @param {string[]} args */
const run = (command, args) =>
  execFileSync(command, args, { cwd: project, stdio: 'inherit' });

/** @param {string} config @param {string[]} projects @param {string} version */
const generate = (config, projects, version) => {
  const log = stripVTControlCharacters(
    execFileSync(
      'node',
      [
        join(repoRoot, 'packages/orval/dist/bin/orval.mjs'),
        '--verbose',
        `--config=configs/${config}`,
        '--project',
        ...projects,
      ],
      {
        cwd: project,
        encoding: 'utf8',
        maxBuffer: Infinity,
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    ),
  );
  if (!log.includes(`Detected @angular/core v${version}\n`)) {
    throw new Error(
      `Orval did not detect the installed @angular/core ${version} for ${config}`,
    );
  }
};

/** @param {string[]} include @param {Record<string, unknown>} [options] */
const typecheck = (include, options) => {
  console.log(
    `Type-checking ${include.length} fixtures ${JSON.stringify(options ?? {})}`,
  );
  writeFileSync(
    join(project, 'tsconfig.json'),
    JSON.stringify({
      extends: '../tsconfig.json',
      compilerOptions: {
        // The date fixtures use `Temporal`.
        lib: ['es2022', 'dom', 'esnext.temporal'],
        ...options,
      },
      include,
    }),
  );
  run('node', ['node_modules/typescript/bin/tsc', '--noEmit']);
};

try {
  for (const path of [
    'configs',
    'mutators',
    'specifications',
    'transformers',
  ]) {
    cpSync(join(testsRoot, path), join(project, path), { recursive: true });
  }

  writeFileSync(
    join(project, 'package.json'),
    JSON.stringify({
      private: true,
      packageManager,
      dependencies: {
        '@angular/common': angular,
        '@angular/core': angular,
        '@tanstack/angular-query': catalogs.angular['@tanstack/angular-query'],
        rxjs: catalogs.angular.rxjs,
        // Angular does not support TypeScript 7, which the workspace uses.
        typescript: catalogs.ts6.typescript,
      },
    }),
  );
  // The root bunfig.toml sets `minimumReleaseAge`. Bun only reads it from the
  // working directory unless told otherwise.
  run('bun', [
    'install',
    `--config=${join(repoRoot, 'bunfig.toml')}`,
    '--linker=hoisted',
    '--ignore-scripts',
  ]);

  /** @param {string} name */
  const installedVersion = (name) =>
    /** @type {{ version: string }} */ (
      JSON.parse(
        readFileSync(
          join(project, 'node_modules', name, 'package.json'),
          'utf8',
        ),
      )
    ).version;
  const version = installedVersion('@angular/core');
  console.log(`@angular/core ${version}`);
  console.log(`typescript ${installedVersion('typescript')}`);

  // Orval reads the installed version of each dependency that the package.json
  // above the config declares, so it needs the ones the fixtures use as well.
  cpSync(join(testsRoot, 'package.json'), join(project, 'package.json'));
  for (const config of readdirSync(join(project, 'configs'))) {
    /** @type {Record<string, { output?: { client?: string } }>} */
    const options = await dynamicImport(join(project, 'configs', config));
    const projects = Object.keys(options).filter((name) =>
      options[name].output?.client?.startsWith('angular'),
    );
    if (projects.length > 0) generate(config, projects, version);
  }

  const importsAngular = /['"]@(angular|tanstack\/angular-query)/;
  const files = findFiles(project, importsAngular);
  const missing = findFiles(testsRoot, importsAngular).filter(
    (file) => !files.includes(file),
  );
  if (missing.length > 0) {
    throw new Error(
      `Committed files that import Angular, but were not generated or no longer import it:\n${missing.join('\n')}`,
    );
  }

  // The `http` option has to take exactly the options of this Angular version.
  const template = getHttpClientOptionsTemplate(
    { dependencies: { '@angular/core': version } },
    undefined,
    { isExact: true },
  );
  const imports = [
    'HttpClient',
    'HttpClientCommonOptions',
    'HttpContext',
    'HttpHeaders',
    'HttpParams',
  ].filter((name) => name === 'HttpClient' || template.includes(name));
  writeFileSync(
    join(project, 'generated/http-client-options.ts'),
    `import type { ${imports.join(', ')} } from '@angular/common/http';
${template}
type AngularOptions = Omit<NonNullable<Parameters<HttpClient['get']>[1]>, 'observe' | 'responseType'>;
export const accepted: Required<AngularOptions> = {} as Required<HttpClientOptions>;
export const generated: Required<HttpClientOptions> = {} as Required<AngularOptions>;
`,
  );

  typecheck([...toFixtures(files), 'generated/http-client-options.ts']);
  // The gate of #3909, which typecheck-generated.mjs runs on the workspace
  // version. `HttpClient` services do not compile under this flag.
  typecheck(toFixtures(findFiles(project, /\bhttpResource\b/)), {
    exactOptionalPropertyTypes: true,
  });
  console.log(`The Angular fixtures compile on Angular ${angular}`);
} catch (error) {
  process.exitCode = 1;
  // Orval reports its errors on stdout, which `generate` captures.
  if (error instanceof Error && 'stdout' in error && error.stdout) {
    console.error(error.stdout);
  }
  console.error(error instanceof Error ? error.message : error);
}
