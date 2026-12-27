// Type-checks every committed fixture that imports Angular against the latest
// release of one Angular version range:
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
 * The `generated/<client>/<fixture>` directories with a file that matches.
 *
 * @param {RegExp} pattern
 */
const findFixtures = (pattern) => [
  ...new Set(
    readdirSync(join(testsRoot, 'generated'), { recursive: true })
      .map(String)
      .filter(
        (file) =>
          file.endsWith('.ts') &&
          pattern.test(
            readFileSync(join(testsRoot, 'generated', file), 'utf8'),
          ),
      )
      .map((file) => ['generated', ...file.split(sep).slice(0, 2)].join('/')),
  ),
];

const fixtures = findFixtures(/['"]@(angular|tanstack\/angular-query)/);

// Inside `tests`, so that `zod`, `msw` and the other packages that do not
// depend on Angular resolve from `tests/node_modules`.
const project = mkdtempSync(join(testsRoot, '.tmp-angular-'));

/** @param {string} command @param {string[]} args */
const run = (command, args) =>
  execFileSync(command, args, { cwd: project, stdio: 'inherit' });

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

// Ctrl+C also stops the running command, which throws and ends in `finally`.
process.on('SIGINT', () => {
  process.exitCode = 1;
});

try {
  for (const path of ['mutators', ...fixtures]) {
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

  for (const name of ['@angular/core', 'typescript']) {
    const { version } = /** @type {{ version: string }} */ (
      JSON.parse(
        readFileSync(
          join(project, 'node_modules', name, 'package.json'),
          'utf8',
        ),
      )
    );
    console.log(`${name} ${version}`);
  }

  typecheck(fixtures);
  // The gate of #3909, which typecheck-generated.mjs runs on the workspace
  // version. `HttpClient` services do not compile under this flag.
  typecheck(findFixtures(/\bhttpResource\b/), {
    exactOptionalPropertyTypes: true,
  });
  console.log(`The Angular fixtures compile on Angular ${angular}`);
} catch (error) {
  process.exitCode = 1;
  console.error(error instanceof Error ? error.message : error);
} finally {
  rmSync(project, { recursive: true, force: true });
}
